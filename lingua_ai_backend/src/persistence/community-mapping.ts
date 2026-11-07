import {
  type Field,
  invalid,
  legacyMetadata,
  mapDomainRow,
} from './domain-row-mapping';
export const communityFields = [
  ['_id', 'id', 'id'],
  ['userId', 'user_id', 'id'],
  ['userName', 'stored_user_name', 'text'],
  ['learningLanguage', 'learning_language', 'text'],
  ['text', 'body_text', 'text'],
  ['imageUrl', 'image_url', 'text'],
  ['likes', 'projected_likes', 'json'],
  ['likesCount', 'projected_likes_count', 'counter'],
  ['revision', 'revision', 'counter'],
  ['__v', 'document_version', 'counter'],
  ['createdAt', 'created_at', 'date'],
  ['updatedAt', 'updated_at', 'date'],
] as const satisfies readonly Field[];
export interface CommunityPostRecord {
  _id: string;
  userId: string;
  userName: string;
  learningLanguage: string;
  text?: string | null;
  imageUrl?: string | null;
  likes: string[] | null;
  likesCount: number | null;
  revision?: number | null;
  __v?: number | null;
  createdAt?: Date | null;
  updatedAt?: Date | null;
}
export function communityRow(
  raw: Record<string, unknown>,
): CommunityPostRecord {
  const meta = legacyMetadata(raw.legacy_meta, communityFields),
    members = raw.like_members;
  if (
    !Array.isArray(members) ||
    members.some(
      (id: unknown) => typeof id !== 'string' || !/^[0-9a-f]{24}$/.test(id),
    ) ||
    new Set(members).size !== members.length
  )
    return invalid();
  if (
    members.length &&
    (meta.absent.includes('likes') ||
      meta.null.includes('likes') ||
      meta.absent.includes('likesCount') ||
      meta.null.includes('likesCount'))
  )
    return invalid();
  const row = {
    ...raw,
    projected_likes:
      meta.absent.includes('likes') || meta.null.includes('likes')
        ? null
        : members,
    projected_likes_count:
      meta.absent.includes('likesCount') || meta.null.includes('likesCount')
        ? null
        : members.length,
  };
  return mapDomainRow(row, communityFields, {
    likes: [],
    likesCount: 0,
    revision: 0,
  }) as unknown as CommunityPostRecord;
}
