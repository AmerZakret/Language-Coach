import { MutationTimeline } from '../operations/mutation-timeline';
import {
  BadRequestException,
  Injectable,
  Optional,
  PayloadTooLargeException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { denyMediaDeletion } from './media-deletion';
import { constants } from 'node:fs';
import { open, mkdir, realpath, lstat } from 'node:fs/promises';
import {
  extname,
  join,
  resolve,
  relative,
  isAbsolute,
  dirname,
  basename,
  sep,
} from 'node:path';
import sharp from 'sharp';
import { telemetry } from '../operations/telemetry';
import { SharedCommunityStorage } from './shared-community.storage';

export const COMMUNITY_IMAGE_LIMIT = 5 * 1024 * 1024;
export const COMMUNITY_PIXEL_LIMIT = 16_000_000;
export const COMMUNITY_IMAGE_PREFIX = '/uploads/community/';
type RasterFormat = 'jpeg' | 'png' | 'webp';
const extensions = { jpeg: 'jpg', png: 'png', webp: 'webp' } as const;
// Retain access to historical server-generated raster names, but never serve
// arbitrary files (including HTML/SVG left by the old MIME-only uploader).
export const COMMUNITY_IMAGE_NAME =
  /^(?:[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}|post-\d+-\d+)\.(?:jpg|jpeg|png|webp)$/i;

export function resolveUploadRoot(): string {
  return resolve(
    process.env.UPLOAD_ROOT?.trim() || join(process.cwd(), 'uploads'),
  );
}
function contains(root: string, candidate: string): boolean {
  const path = relative(root, candidate);
  return (
    path !== '' &&
    path !== '..' &&
    !path.startsWith(`..${sep}`) &&
    !isAbsolute(path)
  );
}
function detectedFormat(buffer: Buffer): RasterFormat | undefined {
  if (
    buffer.length >= 8 &&
    buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  )
    return 'png';
  if (
    buffer.length >= 3 &&
    buffer[0] === 255 &&
    buffer[1] === 216 &&
    buffer[2] === 255
  )
    return 'jpeg';
  if (
    buffer.length >= 12 &&
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WEBP' &&
    buffer.readUInt32LE(4) === buffer.length - 8
  )
    return 'webp';
}

@Injectable()
export class CommunityImageStorage {
  constructor(
    @Optional() private readonly timeline?: MutationTimeline,
    @Optional() private readonly sharedStorage?: SharedCommunityStorage,
  ) {}
  shared() {
    return (
      this.sharedStorage?.enabled() === true ||
      process.env.UPLOAD_STORAGE_BACKEND === 'S3'
    );
  }
  async checkSharedAvailability() {
    if (!this.sharedStorage) throw new ServiceUnavailableException();
    await this.sharedStorage.checkAvailability();
  }
  async readShared(url: string) {
    if (!this.sharedStorage) throw new ServiceUnavailableException();
    const result = await this.sharedStorage.read(url);
    // Revalidate bytes before serving; metadata alone is not a raster proof.
    await this.normalize({
      buffer: result.buffer,
      originalname: url.split('/').pop(),
      mimetype: result.contentType,
    } as Express.Multer.File);
    return result;
  }
  async prepareDelete(
    url: string | undefined,
    operation: string | undefined,
    owner: string,
  ) {
    if (!url || !this.shared()) return;
    if (!operation || !this.sharedStorage)
      throw new ServiceUnavailableException();
    await this.sharedStorage.prepareDelete(url, operation, owner);
  }
  async retain(imageUrl: string) {
    if (this.shared()) {
      if (!this.sharedStorage) throw new ServiceUnavailableException();
      return this.sharedStorage.retain(imageUrl);
    }
  }
  private async admitFileWrite() {
    if (!this.timeline)
      throw new ServiceUnavailableException({
        code: 'BACKEND_NOT_READY',
        message: 'Backend is temporarily unavailable.',
      });
    await this.timeline.fresh();
  }
  private async fileEffect<T>(
    kind: 'upload-store' | 'upload-remove',
    work: (check: () => Promise<void>) => Promise<T>,
  ): Promise<T> {
    if (!this.timeline)
      throw new ServiceUnavailableException({
        code: 'BACKEND_NOT_READY',
        message: 'Backend is temporarily unavailable.',
      });
    return this.timeline.fileEffect(kind, work);
  }
  readonly root = resolveUploadRoot();
  private readonly verified = new Map<string, string>();

  async normalize(
    file: Express.Multer.File,
  ): Promise<{ buffer: Buffer; extension: string }> {
    if (!Buffer.isBuffer(file.buffer) || !file.buffer.length)
      throw new BadRequestException('Invalid image content');
    if (file.buffer.length > COMMUNITY_IMAGE_LIMIT)
      throw new PayloadTooLargeException('Image exceeds 5 MB');
    const format = detectedFormat(file.buffer);
    const extension = extname(file.originalname).toLowerCase();
    const allowedExtensions =
      format === 'jpeg' ? ['.jpg', '.jpeg'] : [`.${format}`];
    const allowedMimes =
      format === 'jpeg' ? ['image/jpeg', 'image/jpg'] : [`image/${format}`];
    if (
      !format ||
      !allowedExtensions.includes(extension) ||
      !allowedMimes.includes(file.mimetype.toLowerCase())
    )
      throw new BadRequestException(
        'Image content, MIME and extension must agree: JPEG, PNG or WebP',
      );
    try {
      const image = sharp(file.buffer, {
        failOn: 'warning',
        limitInputPixels: COMMUNITY_PIXEL_LIMIT,
      }).timeout({ seconds: 5 });
      const metadata = await image.metadata();
      if (
        metadata.format !== format ||
        !metadata.width ||
        !metadata.height ||
        (metadata.pages || 1) !== 1
      )
        throw new Error('Invalid or animated image');
      // Decode and re-encode: reject corrupt pixels and discard original metadata
      // and trailing/polyglot content. Preserve EXIF orientation in the pixels.
      const buffer = await image.rotate().toFormat(format).toBuffer();
      if (buffer.length > COMMUNITY_IMAGE_LIMIT)
        throw new PayloadTooLargeException('Normalized image exceeds 5 MB');
      return { buffer, extension: extensions[format] };
    } catch (error) {
      if (error instanceof PayloadTooLargeException) throw error;
      throw new BadRequestException(
        'Invalid, animated or oversized image dimensions',
      );
    }
  }

  private candidate(imageUrl: string): string {
    if (!imageUrl.startsWith(COMMUNITY_IMAGE_PREFIX))
      throw new Error('Unsafe image reference');
    const name = imageUrl.slice(COMMUNITY_IMAGE_PREFIX.length);
    if (!COMMUNITY_IMAGE_NAME.test(name))
      throw new Error('Unsafe image filename');
    const candidate = resolve(this.root, 'community', name);
    if (!contains(this.root, candidate))
      throw new Error('Image outside upload root');
    return candidate;
  }

  private async checkDirectory(candidate: string): Promise<void> {
    const root = await realpath(this.root);
    const parent = await realpath(dirname(candidate));
    if (!contains(root, parent))
      throw new Error('Image directory outside upload root');
  }

  async store(file: Express.Multer.File, owner?: string): Promise<string> {
    const image = await this.normalize(file);
    if (this.shared()) {
      if (!this.sharedStorage || !owner)
        throw new ServiceUnavailableException();
      return this.sharedStorage.create(image, owner);
    }
    return this.fileEffect('upload-store', async (check) => {
      await this.admitFileWrite();
      await check();
      await mkdir(join(this.root, 'community'), { recursive: true });
      for (let attempt = 0; attempt < 3; attempt++) {
        const url = `${COMMUNITY_IMAGE_PREFIX}${randomUUID()}.${image.extension}`;
        const candidate = this.candidate(url);
        await this.checkDirectory(candidate);
        await this.admitFileWrite();
        let handle: Awaited<ReturnType<typeof open>>;
        try {
          await check();
          handle = await open(candidate, 'wx', 0o600);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue;
          throw error;
        }
        try {
          await check();
          await handle.writeFile(image.buffer);
          await handle.close();
          await lstat(candidate);
          return url;
        } catch (error) {
          await handle.close().catch(() => {});
          // Even a failed/unpublished write gains no deletion authority from
          // local ownership. Retain partial bytes; serving requires a live post.
          throw error;
        }
      }
      throw new ServiceUnavailableException(
        'Unable to allocate image filename',
      );
    });
  }

  remove(imageUrl: string): Promise<void> {
    void imageUrl;
    return Promise.resolve().then(denyMediaDeletion);
  }

  async assertServeable(imageUrl: string): Promise<void> {
    await this.readFilesystem(imageUrl);
  }

  // Validate and return bytes from the same open handle.
  async readFilesystem(imageUrl: string) {
    const candidate = this.candidate(imageUrl);
    const root = await realpath(this.root);
    const expected = join(root, 'community', basename(candidate));
    if ((await realpath(candidate)) !== expected)
      throw new Error('Unsafe image path');
    const stat = await lstat(candidate);
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      stat.size <= 0 ||
      stat.size > COMMUNITY_IMAGE_LIMIT
    )
      throw new Error('Unsafe image file');
    const fingerprint = (value: typeof stat) =>
      `${value.ino}:${value.nlink}:${value.size}:${value.mtimeMs}:${value.ctimeMs}`;
    const original = fingerprint(stat);
    const handle = await open(
      expected,
      constants.O_RDONLY |
        (constants.O_NOFOLLOW ?? 0) |
        (constants.O_NONBLOCK ?? 0),
    );
    const extension = extname(candidate).toLowerCase();
    const contentType = ['.jpg', '.jpeg'].includes(extension)
      ? 'image/jpeg'
      : `image/${extension.slice(1)}`;
    try {
      const opened = await handle.stat();
      // Windows lstat reports a zero device number, while fstat reports the
      // volume. Compare it when both APIs supply one.
      if (
        !opened.isFile() ||
        fingerprint(opened) !== original ||
        (stat.dev !== 0 && opened.dev !== 0 && stat.dev !== opened.dev)
      )
        throw new Error('Image changed before read');
      const buffer = Buffer.alloc(stat.size);
      for (let offset = 0; offset < buffer.length; ) {
        const { bytesRead } = await handle.read(
          buffer,
          offset,
          buffer.length - offset,
          offset,
        );
        if (!bytesRead) throw new Error('Incomplete image read');
        offset += bytesRead;
      }
      if (
        fingerprint(await handle.stat()) !== original ||
        (await realpath(candidate)) !== expected ||
        fingerprint(await lstat(candidate)) !== original
      )
        throw new Error('Image changed during read');
      // Cache validation by byte digest so filesystem timestamps cannot permit
      // changed content to inherit an earlier validation.
      const digest = createHash('sha256').update(buffer).digest('hex');
      if (this.verified.get(candidate) !== digest) {
        await this.normalize({
          buffer,
          originalname: basename(candidate),
          mimetype: contentType,
        } as Express.Multer.File);
        if (this.verified.size >= 128) {
          const oldest = this.verified.keys().next();
          if (!oldest.done) this.verified.delete(oldest.value);
        }
        this.verified.set(candidate, digest);
      }
      return { buffer, contentType };
    } finally {
      await handle.close();
    }
  }

  async cleanup(
    imageUrl: string | undefined,
    operation: string,
  ): Promise<void> {
    if (!imageUrl) return;
    try {
      await this.remove(imageUrl);
    } catch (error) {
      // Cleanup is best effort. Preserve the original application error or the
      // successful DB result; do not log arbitrary stored paths or file bytes.
      const code = (error as NodeJS.ErrnoException).code;
      telemetry.emit(
        'upload.cleanup_failed',
        {
          domain: operation,
          failureCategory: 'filesystem_or_containment',
          code:
            code &&
            [
              'EACCES',
              'EPERM',
              'ENOSPC',
              'EROFS',
              'ENOENT',
              'EIO',
              'EXDEV',
            ].includes(code)
              ? code
              : 'UNCLASSIFIED',
        },
        'warn',
      );
    }
  }
}
