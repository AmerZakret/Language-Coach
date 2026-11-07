import { createHash } from 'node:crypto';
import { tryTargetLanguage } from '../common/target-language';
export const COMMUNITY_OWNER = 'aaaaaaaaaaaaaaaaaaaaaaaa',
  COMMUNITY_OTHER = 'bbbbbbbbbbbbbbbbbbbbbbbb',
  COMMUNITY_THIRD = 'cccccccccccccccccccccccc';
export const COMMUNITY_NOW = new Date('2025-07-08T09:10:11.123Z');
export const COMMUNITY_TIMELINE = '11111111-1111-4111-8111-111111111111';
export const syntheticImageBytes = Buffer.from(
  'synthetic-community-image-fixture',
);
export const imageFingerprint = {
  imageHash: createHash('sha256').update(syntheticImageBytes).digest('hex'),
  imageMime: 'image/png',
  imageExtension: 'png' as const,
};
export type CommunityContractCommand =
  | {
      type: 'community-create';
      authorName: string;
      learningLanguage: string;
      text?: string | null;
      image?: boolean;
    }
  | {
      type: 'community-update';
      id: string;
      expectedRevision: number;
      text?: string | null;
      removeImage?: boolean;
      image?: boolean;
    }
  | { type: 'community-delete'; id: string; expectedRevision: number }
  | { type: 'community-reaction'; id: string; liked: boolean };
export interface CommunityContractAdapter {
  mutate(
    owner: string,
    c: CommunityContractCommand,
    key: string,
  ): Promise<unknown>;
  feed(
    owner: string,
    page?: number,
    limit?: number,
    language?: string,
  ): Promise<unknown>;
  find(id: string): Promise<unknown>;
  rename(owner: string, name: string): Promise<void>;
  time(offset: number): void;
}
export function publicCommunityResult(value: unknown) {
  const raw = value as Record<string, unknown>;
  return raw && typeof raw === 'object' && 'learningLanguage' in raw
    ? {
        ...raw,
        learningLanguage:
          tryTargetLanguage(raw.learningLanguage) ?? raw.learningLanguage,
      }
    : value;
}
export function normalizeCommunity(value: unknown, membershipSets = false) {
  const plain: unknown = JSON.parse(JSON.stringify(value)),
    ids = new Map<string, string>(),
    images = new Map<string, string>();
  const walk = (v: unknown, key = ''): unknown => {
    if (Array.isArray(v)) {
      const rows = v.map((x) => walk(x));
      return key === 'likes' && membershipSets ? rows.sort() : rows;
    }
    if (v && typeof v === 'object')
      return Object.fromEntries(
        Object.entries(v).map(([k, x]) => [k, walk(x, k)]),
      );
    if (typeof v === 'string' && key === '_id') {
      if (!/^[0-9a-f]{24}$/.test(v)) throw Error('Invalid public ObjectId');
      if (!ids.has(v)) ids.set(v, 'generated-' + (ids.size + 1));
      return ids.get(v);
    }
    if (typeof v === 'string' && v.startsWith('synthetic://community/')) {
      if (!images.has(v)) images.set(v, 'synthetic-image-' + (images.size + 1));
      return images.get(v);
    }
    return v;
  };
  return walk(plain);
}
export async function communityContract(a: CommunityContractAdapter) {
  const r: Record<string, unknown> = {},
    create: CommunityContractCommand = {
      type: 'community-create',
      authorName: 'Stored author',
      learningLanguage: 'English',
      text: 'post \\ \0',
    };
  a.time(0);
  const post = (await a.mutate(COMMUNITY_OWNER, create, 'create')) as {
    _id: string;
  };
  r.create = post;
  r.createReplay = await a.mutate(
    COMMUNITY_OWNER,
    { ...create, learningLanguage: 'en' },
    'create',
  );
  a.time(100);
  await a.mutate(
    COMMUNITY_OTHER,
    { type: 'community-reaction', id: post._id, liked: true },
    'like',
  );
  a.time(200);
  r.like = await a.mutate(
    COMMUNITY_OWNER,
    { type: 'community-reaction', id: post._id, liked: true },
    'like',
  );
  r.afterLikes = await a.find(post._id);
  a.time(300);
  r.repeatDesired = await a.mutate(
    COMMUNITY_OWNER,
    { type: 'community-reaction', id: post._id, liked: true },
    'like-new',
  );
  a.time(400);
  r.unlike = await a.mutate(
    COMMUNITY_OTHER,
    { type: 'community-reaction', id: post._id, liked: false },
    'unlike',
  );
  a.time(500);
  r.relike = await a.mutate(
    COMMUNITY_OTHER,
    { type: 'community-reaction', id: post._id, liked: true },
    'relike',
  );
  r.afterRelike = await a.find(post._id);
  a.time(600);
  r.edit = await a.mutate(
    COMMUNITY_OWNER,
    {
      type: 'community-update',
      id: post._id,
      expectedRevision: 0,
      text: 'edited',
    },
    'edit',
  );
  a.time(700);
  r.newEdit = await a.mutate(
    COMMUNITY_OWNER,
    {
      type: 'community-update',
      id: post._id,
      expectedRevision: 1,
      text: 'newer',
    },
    'edit-new',
  );
  r.oldEdit = await a.mutate(
    COMMUNITY_OWNER,
    {
      type: 'community-update',
      id: post._id,
      expectedRevision: 0,
      text: 'edited',
    },
    'edit',
  );
  await a.rename(COMMUNITY_OWNER, 'Latest author');
  r.feed = await a.feed(COMMUNITY_OTHER, 1, 10, 'en');
  a.time(800);
  r.delete = await a.mutate(
    COMMUNITY_OWNER,
    { type: 'community-delete', id: post._id, expectedRevision: 2 },
    'delete',
  );
  r.deletedReplay = await a.mutate(
    COMMUNITY_OWNER,
    { type: 'community-delete', id: post._id, expectedRevision: 2 },
    'delete',
  );
  r.frozenCreate = await a.mutate(COMMUNITY_OWNER, create, 'create');
  r.frozenReaction = await a.mutate(
    COMMUNITY_OTHER,
    { type: 'community-reaction', id: post._id, liked: true },
    'like',
  );
  a.time(900);
  const imagePost = (await a.mutate(
    COMMUNITY_OWNER,
    {
      type: 'community-create',
      authorName: 'Image author',
      learningLanguage: 'de',
      text: null,
      image: true,
    },
    'image',
  )) as { _id: string };
  r.image = imagePost;
  r.imageReplay = await a.mutate(
    COMMUNITY_OWNER,
    {
      type: 'community-create',
      authorName: 'Image author',
      learningLanguage: 'de',
      text: null,
      image: true,
    },
    'image',
  );
  a.time(1000);
  r.imageEdit = await a.mutate(
    COMMUNITY_OWNER,
    {
      type: 'community-update',
      id: imagePost._id,
      expectedRevision: 0,
      text: 'caption',
      removeImage: true,
    },
    'image-remove',
  );
  a.time(1100);
  r.imageReplace = await a.mutate(
    COMMUNITY_OWNER,
    {
      type: 'community-update',
      id: imagePost._id,
      expectedRevision: 1,
      image: true,
    },
    'image-replace',
  );
  r.imageFeed = await a.feed(COMMUNITY_OTHER, 1, 1, 'all');
  a.time(1200);
  r.imageDelete = await a.mutate(
    COMMUNITY_OWNER,
    { type: 'community-delete', id: imagePost._id, expectedRevision: 2 },
    'image-delete',
  );
  r.empty = await a.feed(COMMUNITY_OWNER);
  return r;
}
