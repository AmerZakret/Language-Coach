import {
  Controller,
  Get,
  Param,
  Res,
  UseGuards,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import type { Response } from 'express';
import type { Connection } from 'mongoose';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import {
  CommunityImageStorage,
  COMMUNITY_IMAGE_NAME,
  COMMUNITY_IMAGE_PREFIX,
} from './community-image.storage';

@Controller('uploads/community')
@UseGuards(JwtAuthGuard)
export class CommunityObjectController {
  constructor(
    private readonly images: CommunityImageStorage,
    @Optional() @InjectConnection() private readonly connection?: Connection,
  ) {}
  @Get(':name')
  async read(@Param('name') name: string, @Res() res: Response) {
    if (!COMMUNITY_IMAGE_NAME.test(name)) throw new NotFoundException();
    const url = COMMUNITY_IMAGE_PREFIX + name;
    const image = this.images.shared()
      ? await this.images.readShared(url)
      : await this.readFilesystem(url);
    res.set({
      'Content-Type': image.contentType,
      'Content-Length': String(image.buffer.length),
      'Cache-Control': 'private, no-store',
      'Content-Disposition': 'inline',
      'X-Content-Type-Options': 'nosniff',
    });
    // Write the validated bytes directly. Express send() could generate an ETag
    // or reuse a conditional response from the old static route.
    res.end(res.req.method === 'HEAD' ? undefined : image.buffer);
  }

  private async readFilesystem(url: string) {
    try {
      // Every current post is visible to signed-in members. Feed language is a
      // filter, and a retained receipt or a file alone grants no read access.
      const reference = await this.connection?.db
        ?.collection('communityposts')
        .findOne(
          { imageUrl: url },
          {
            projection: { _id: 1 },
            maxTimeMS: 5000,
            signal: AbortSignal.timeout(5000),
            readPreference: 'primary',
            readConcern: { level: 'majority' },
          },
        );
      if (reference) return await this.images.readFilesystem(url);
    } catch {
      // Fail closed without disclosing path, data, or database details.
    }
    throw new NotFoundException();
  }
}
