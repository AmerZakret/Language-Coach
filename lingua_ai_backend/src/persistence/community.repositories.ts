import { maxLength } from 'class-validator';
import type { ApplicationDatabase } from './application-database';
import type { FoundationTx } from './application-transaction';
import {
  dataProperties,
  invalid,
  legacyMetadata,
  objectIdParameter,
  present,
} from './domain-row-mapping';
import { decodePayloadText, encodePayloadText } from './pg-row-mapping';
import {
  disposableRepositoryScope,
  repositoryQuery,
  type DisposableRepositoryScope,
} from './repository-scope';
import {
  PgMutationReceiptsRepository,
  mutationAdmission,
  mutationFailure,
  mutationRequestHash,
  assertMutationReceipt,
  type MutationTestAdmission,
} from './mutation-receipts.repository';
import { nextChatId } from './chat-mapping';
import { PgCommunityReferenceReader } from './community-references.repository';
import {
  communityFields,
  communityRow,
  type CommunityPostRecord,
} from './community-mapping';
import {
  SyntheticCommunityMedia,
  type CommunityMediaPort,
  type SyntheticPreparedImage,
} from './community-media';
import {
  tryTargetLanguage,
  targetLanguageQuery,
} from '../common/target-language';

export type CommunityOperationType =
  | 'community-create'
  | 'community-update'
  | 'community-delete'
  | 'community-reaction';
export type CommunityMutation =
  | {
      type: 'community-create';
      authorName: string;
      learningLanguage: string;
      text?: string | null;
      image?: SyntheticPreparedImage;
    }
  | {
      type: 'community-update';
      id: string;
      expectedRevision: number;
      text?: string | null;
      removeImage?: boolean;
      image?: SyntheticPreparedImage;
    }
  | { type: 'community-delete'; id: string; expectedRevision: number }
  | { type: 'community-reaction'; id: string; liked: boolean };
export interface CommunityFeed {
  items: (CommunityPostRecord & { likedByMe: boolean })[];
  page: number;
  limit: number;
  total: number;
  hasMore: boolean;
}
export interface CommunityRepository {
  findOne(tx: FoundationTx, id: string): Promise<CommunityPostRecord>;
  feed(
    tx: FoundationTx,
    principal: string,
    page?: number,
    limit?: number,
    language?: string,
  ): Promise<CommunityFeed>;
  mutate(
    tx: FoundationTx,
    principal: string,
    command: CommunityMutation,
    options: MutationTestAdmission,
  ): Promise<unknown>;
}
const selection = `SELECT p.*,COALESCE((SELECT jsonb_agg(l.user_id ORDER BY l.ordinal) FROM lc_app.community_likes l WHERE l.post_id=p.id),'[]'::jsonb) AS like_members FROM lc_app.community_posts p`;
const operations = [
  'community-create',
  'community-update',
  'community-delete',
  'community-reaction',
] as const;
function principalId(value: string) {
  if (typeof value !== 'string' || !/^[0-9a-f]{24}$/.test(value))
    return invalid();
  return value;
}
function postId(value: unknown) {
  if (typeof value !== 'string' || !/^[0-9a-f]{24}$/i.test(value))
    return mutationFailure('INVALID_POST_ID', 400);
  return objectIdParameter(value);
}
function textValue(value: unknown): string | null | undefined {
  if (value === undefined || value === null) return value;
  if (typeof value !== 'string' || !maxLength(value, 1000)) return invalid();
  encodePayloadText(value);
  return value;
}
export class PgCommunityRepository implements CommunityRepository {
  private readonly receipts: PgMutationReceiptsRepository<CommunityOperationType>;
  constructor(
    private readonly scope: DisposableRepositoryScope,
    private readonly media: CommunityMediaPort,
    private readonly clock: () => Date,
  ) {
    this.receipts = new PgMutationReceiptsRepository(scope, operations);
  }
  private now() {
    const date = this.clock();
    if (!(date instanceof Date) || !Number.isFinite(date.getTime()))
      return invalid();
    return new Date(date);
  }
  private async row(tx: FoundationTx, id: string, lock = false) {
    const result = await repositoryQuery<Record<string, unknown>>(
      this.scope,
      tx,
      selection + ' WHERE p.id=$1' + (lock ? ' FOR UPDATE OF p' : ''),
      [id],
    );
    return result.rows[0];
  }
  async findOne(tx: FoundationTx, id: string) {
    const row = await this.row(tx, postId(id));
    if (!row) return mutationFailure('COMMUNITY_POST_NOT_FOUND', 404);
    return communityRow(row);
  }
  async feed(
    tx: FoundationTx,
    principal: string,
    page = 1,
    limit = 10,
    language?: string,
  ) {
    principalId(principal);
    if (
      !Number.isInteger(page) ||
      page < 1 ||
      page > 10000 ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 50 ||
      (language !== undefined && typeof language !== 'string')
    )
      return invalid();
    const filter =
      language && language.trim() !== '' && language.toLowerCase() !== 'all'
        ? tryTargetLanguage(language)
        : undefined;
    if (
      language &&
      language.trim() !== '' &&
      language.toLowerCase() !== 'all' &&
      !filter
    )
      return invalid();
    const result = await repositoryQuery<Record<string, unknown>>(
      this.scope,
      tx,
      selection + ' ORDER BY p.created_at DESC NULLS LAST,p.id DESC',
    );
    const matching = result.rows.filter(
      (row) =>
        !filter ||
        targetLanguageQuery(filter).test(
          decodePayloadText(row.learning_language as string),
        ),
    );
    const rows = matching
      .slice((page - 1) * limit, page * limit)
      .map(communityRow);
    const ids = [...new Set(rows.map((row) => row.userId))];
    const users = await repositoryQuery<{ id: string; name: string | null }>(
      this.scope,
      tx,
      'SELECT id,name FROM lc_app.users WHERE id=ANY($1::text[])',
      [ids],
    );
    const names = new Map(
      users.rows.map((user) => [
        user.id,
        user.name === null ? null : decodePayloadText(user.name),
      ]),
    );
    return {
      items: rows.map((row) => {
        if (!Array.isArray(row.likes)) return invalid();
        return {
          ...row,
          userName: names.get(row.userId) || row.userName,
          learningLanguage:
            tryTargetLanguage(row.learningLanguage) ?? row.learningLanguage,
          likedByMe: row.likes.includes(principal),
        };
      }),
      page,
      limit,
      total: matching.length,
      hasMore: page * limit < matching.length,
    };
  }
  async mutate(
    tx: FoundationTx,
    principal: string,
    command: CommunityMutation,
    options: MutationTestAdmission,
  ) {
    const owner = principalId(principal),
      admission = mutationAdmission(options);
    dataProperties(command, [
      'type',
      'id',
      'authorName',
      'learningLanguage',
      'expectedRevision',
      'liked',
      'text',
      'removeImage',
      'image',
    ]);
    const type = command.type;
    if (!operations.includes(type)) return invalid();
    dataProperties(
      command,
      type === 'community-create'
        ? ['type', 'authorName', 'learningLanguage', 'text', 'image']
        : type === 'community-update'
          ? ['type', 'id', 'expectedRevision', 'text', 'removeImage', 'image']
          : type === 'community-delete'
            ? ['type', 'id', 'expectedRevision']
            : ['type', 'id', 'liked'],
    );
    const originalId = 'id' in command ? command.id : undefined;
    const id = type === 'community-create' ? undefined : postId(originalId);
    const text = 'text' in command ? textValue(command.text) : undefined;
    const image =
      'image' in command && command.image !== undefined
        ? this.media.capture(command.image, owner, admission)
        : undefined;
    const fingerprint = image
      ? {
          imageHash: image.imageHash,
          imageMime: image.imageMime,
          imageExtension: image.imageExtension,
        }
      : {};
    const expectedRevision =
      'expectedRevision' in command ? command.expectedRevision : undefined;
    if (
      (type === 'community-update' || type === 'community-delete') &&
      (!Number.isSafeInteger(expectedRevision) || expectedRevision! < 0)
    )
      return mutationFailure('INVALID_RESOURCE_REVISION', 400);
    const liked = 'liked' in command ? command.liked : undefined;
    if (type === 'community-reaction' && typeof liked !== 'boolean')
      return invalid();
    const removeImage =
      type === 'community-update' ? (command.removeImage ?? false) : false;
    if (typeof removeImage !== 'boolean') return invalid();
    const language =
      type === 'community-create'
        ? tryTargetLanguage(command.learningLanguage)
        : undefined;
    const author = type === 'community-create' ? command.authorName : undefined;
    if (
      type === 'community-create' &&
      (!language || typeof author !== 'string' || !author.length)
    )
      return invalid();
    if (author !== undefined) encodePayloadText(author);
    if (type === 'community-create' && !text && !image)
      return mutationFailure('POST_CONTENT_REQUIRED', 400);
    const hash = mutationRequestHash(
      type === 'community-create'
        ? { language, text, ...fingerprint }
        : type === 'community-update'
          ? {
              id: originalId,
              text,
              removeImage,
              expectedRevision,
              ...fingerprint,
            }
          : type === 'community-delete'
            ? { id: originalId, expectedRevision }
            : { id: originalId, liked },
    );
    const actor = await repositoryQuery(
      this.scope,
      tx,
      'SELECT id FROM lc_app.users WHERE id=$1 FOR UPDATE',
      [owner],
    );
    if (!actor.rowCount)
      return mutationFailure('AUTHENTICATED_USER_NOT_FOUND', 404);
    const receipt = await this.receipts.findReceipt(
      tx,
      owner,
      type,
      admission.operationId,
    );
    if (receipt) {
      assertMutationReceipt(receipt, admission, hash);
      return receipt.result;
    }
    let result: unknown;
    if (type === 'community-create') {
      const now = this.now();
      if (image) this.media.link(image);
      const meta = {
        v: 1,
        absent: [
          ...(text === undefined ? ['text'] : []),
          ...(!image ? ['imageUrl'] : []),
        ],
        null: text === null ? ['text'] : [],
        bsonTypes: {},
        defaultProjection: [],
      };
      const created = await repositoryQuery<{ id: string }>(
        this.scope,
        tx,
        `INSERT INTO lc_app.community_posts(id,user_id,stored_user_name,learning_language,language_key,body_text,image_url,created_at,updated_at,legacy_meta)
         VALUES($1,$2,$3,$4,$4,$5,$6,$7,$7,$8) RETURNING id`,
        [
          nextChatId(),
          owner,
          encodePayloadText(author!),
          language,
          text == null ? null : encodePayloadText(text),
          image ? encodePayloadText(image.url) : null,
          now,
          JSON.stringify(meta),
        ],
      );
      result = communityRow(await this.row(tx, created.rows[0].id));
    } else {
      const raw = await this.row(tx, id!, true);
      if (!raw) return mutationFailure('COMMUNITY_POST_NOT_FOUND', 404);
      const post = communityRow(raw);
      if (type !== 'community-reaction' && post.userId !== owner)
        return mutationFailure('COMMUNITY_POST_FORBIDDEN', 403);
      if (type === 'community-reaction') {
        if (liked)
          await repositoryQuery(
            this.scope,
            tx,
            `INSERT INTO lc_app.community_likes(post_id,user_id,ordinal)
             SELECT $1::lc_app.object_id,$2::lc_app.object_id,COALESCE(MAX(ordinal),-1)+1
             FROM lc_app.community_likes WHERE post_id=$1::lc_app.object_id
             HAVING NOT EXISTS(SELECT 1 FROM lc_app.community_likes WHERE post_id=$1::lc_app.object_id AND user_id=$2::lc_app.object_id)
             ON CONFLICT(post_id,user_id) DO NOTHING`,
            [id, owner],
          );
        else
          await repositoryQuery(
            this.scope,
            tx,
            'DELETE FROM lc_app.community_likes WHERE post_id=$1 AND user_id=$2',
            [id, owner],
          );
        const meta = present(legacyMetadata(raw.legacy_meta, communityFields), [
          'likes',
          'likesCount',
          'updatedAt',
        ]);
        await repositoryQuery(
          this.scope,
          tx,
          'UPDATE lc_app.community_posts SET updated_at=$1,legacy_meta=$2 WHERE id=$3',
          [this.now(), JSON.stringify(meta), id],
        );
        const current = communityRow(await this.row(tx, id!));
        result = {
          likesCount: current.likesCount,
          likedByMe: current.likes!.includes(owner),
        };
      } else {
        if ((post.revision ?? 0) !== expectedRevision)
          return mutationFailure('STALE_RESOURCE_REVISION', 409);
        if (type === 'community-delete') {
          this.media.assertSyntheticRemoval(post.imageUrl);
          await repositoryQuery(
            this.scope,
            tx,
            'DELETE FROM lc_app.community_posts WHERE id=$1 AND user_id=$2',
            [id, owner],
          );
          result = { success: true };
        } else {
          if (image || removeImage)
            this.media.assertSyntheticRemoval(post.imageUrl);
          const nextText = text === undefined ? post.text : text;
          if (!nextText && !image && (removeImage || !post.imageUrl))
            return mutationFailure('POST_CONTENT_REQUIRED', 400);
          const revision = expectedRevision + 1;
          if (!Number.isSafeInteger(revision)) return invalid();
          const writes = new Map<string, unknown>([
            ['revision', revision],
            ['updatedAt', this.now()],
          ]);
          if (text !== undefined) writes.set('text', text);
          if (image) {
            this.media.link(image);
            writes.set('imageUrl', image.url);
          } else if (removeImage) writes.set('imageUrl', undefined);
          const meta = legacyMetadata(raw.legacy_meta, communityFields);
          // Mongoose save materializes missing defaults; array defaults version.
          for (const key of ['likes', 'likesCount'] as const)
            if (meta.absent.includes(key) && !writes.has(key))
              writes.set(key, post[key]);
          if (meta.absent.includes('likes')) {
            const version = (post.__v ?? 0) + 1;
            if (post.__v === null || !Number.isSafeInteger(version))
              return invalid();
            writes.set('__v', version);
          }
          const keys = [...writes.keys()],
            updated = present(meta, keys);
          if (writes.has('imageUrl') && writes.get('imageUrl') === undefined)
            updated.absent.push('imageUrl');
          if (writes.has('text') && writes.get('text') === null)
            updated.null.push('text');
          const values: unknown[] = [id, owner],
            assignments: string[] = [];
          for (const [field, column, kind] of communityFields) {
            if (
              !writes.has(field) ||
              field === 'likes' ||
              field === 'likesCount'
            )
              continue;
            const value = writes.get(field);
            values.push(
              value == null
                ? null
                : kind === 'text'
                  ? encodePayloadText(value as string)
                  : value,
            );
            assignments.push(column + '=$' + values.length);
          }
          values.push(JSON.stringify(updated));
          assignments.push('legacy_meta=$' + values.length);
          await repositoryQuery(
            this.scope,
            tx,
            `UPDATE lc_app.community_posts SET ${assignments.join(',')} WHERE id=$1 AND user_id=$2`,
            values,
          );
          result = communityRow(await this.row(tx, id!));
        }
      }
    }
    const frozen = JSON.parse(JSON.stringify(result)) as unknown;
    return (
      await this.receipts.insertComplete(tx, owner, {
        operationType: type,
        operationId: admission.operationId,
        requestHash: hash,
        dataTimelineId: admission.dataTimelineId,
        result: frozen,
      })
    ).result;
  }
}
export function createDisposableCommunity(
  database: ApplicationDatabase,
  confirmation: 'synthetic-community-tests' | undefined,
  effects: { now?: () => Date } = {},
) {
  const { scope, transactions } = disposableRepositoryScope(
    database,
    confirmation,
  );
  dataProperties(effects, ['now']);
  if (effects.now !== undefined && typeof effects.now !== 'function')
    return invalid();
  const clock = effects.now ?? (() => new Date()),
    media = new SyntheticCommunityMedia();
  return Object.freeze({
    transactions,
    community: new PgCommunityRepository(scope, media, clock),
    receipts: new PgMutationReceiptsRepository(scope, operations),
    references: new PgCommunityReferenceReader(scope),
    prepareSyntheticImage: (
      owner: string,
      admission: MutationTestAdmission,
      input: Parameters<SyntheticCommunityMedia['prepare']>[2],
    ) => media.prepare(owner, admission, input),
  });
}
