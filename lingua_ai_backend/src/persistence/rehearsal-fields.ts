import type { Collection } from './rehearsal-contract';

export type Kind =
  | 'oid'
  | 'owner'
  | 'text'
  | 'uint'
  | 'number'
  | 'bool'
  | 'date'
  | 'json'
  | 'uuid';
export interface MigrationField {
  source: string;
  column: string;
  kind: Kind;
  required: boolean;
}
const common =
  '__v:document_version:uint createdAt:created_at:date updatedAt:updated_at:date';
const id = '_id:id:oid!';
const owner = 'userId:user_id:oid!';
const receipt =
  'operationId:operation_id:text! requestHash:request_hash:text! dataTimelineId:data_timeline_id:uuid';
// Explicit mappings audited against M2 SQL and M3 field lists. No schema inference.
const definitions: Record<Collection, readonly [string, string]> = {
  users: [
    'users',
    `${id} name:name:text! email:email:text! passwordHash:password_hash:text! isGuest:is_guest:bool level:stored_level:text totalXp:total_xp:uint progressEpoch:progress_epoch:uint progressWriteRevision:progress_write_revision:uint streak:streak:uint targetLanguage:target_language:text xpPerLanguage:xp_per_language:json levelPerLanguage:level_per_language:json ${common}`,
  ],
  lessons: [
    'lessons',
    `${id} id:lesson_id:text! targetLanguage:target_language:text! title:title:text! description:description:text! category:category:text! difficulty:difficulty:text! level:level:text order:sort_order:number duration:duration:number! xpReward:xp_reward:uint! questions:questions:json ${common}`,
  ],
  progresses: [
    'progresses',
    `${id} ${owner} lessonId:lesson_id:text! status:status:text score:score:number! targetLanguage:target_language:text awardedXp:awarded_xp:uint progressEpoch:progress_epoch:uint ${common}`,
  ],
  progressresets: [
    'progress_resets',
    `${id} ${owner} operationId:operation_id:text! expectedEpoch:expected_epoch:uint! progressEpoch:progress_epoch:uint! dataTimelineId:data_timeline_id:uuid ${common}`,
  ],
  flashcards: [
    'flashcards',
    `${id} ${owner} targetWord:target_word:text! turkishTranslation:turkish_translation:text! targetLanguage:target_language:text nativeLanguage:native_language:text nativeTranslation:native_translation:text exampleSentence:example_sentence:text note:note:text interval:review_interval:number easinessFactor:easiness_factor:number nextReviewDate:next_review_date:date reviewCount:review_count:uint history:history:json aiContext:ai_context:json ${common}`,
  ],
  flashcardoperations: [
    'flashcard_operations',
    `${id} ${owner} operationType:operation_type:text! ${receipt} resourceId:resource_id:oid! ${common}`,
  ],
  communityposts: [
    'community_posts',
    `${id} userId:user_id:owner! userName:stored_user_name:text! learningLanguage:learning_language:text! text:body_text:text imageUrl:image_url:text revision:revision:uint ${common}`,
  ],
  mutationreceipts: [
    'mutation_receipts',
    `${id} userId:user_id:owner! operationType:operation_type:text! ${receipt} result:result:json ${common}`,
  ],
  chatmessages: [
    'chat_messages',
    `${id} ${owner} targetLanguage:target_language:text! role:role:text! message:message:text! ${common}`,
  ],
  chatbarriers: [
    'chat_barriers',
    `${id} userId:user_id:owner! targetLanguage:target_language:text! revision:revision:uint __v:document_version:uint`,
  ],
  timelinecontrolevents: [
    'application_timeline_events',
    '_id:event_id:uuid! request:request:json! previousTimelineId:previous_timeline_id:uuid resultVersion:result_version:uint! resultState:result_state:text! timestamp:recorded_at:date!',
  ],
  timelinecontrol: [
    'application_timeline_control',
    '_id:singleton:text! dataTimelineId:data_timeline_id:uuid! writeState:write_state:text! controlVersion:control_version:uint! fenceVersion:fence_version:uint! createdAt:created_at:date! updatedAt:updated_at:date! lastEventId:last_event_id:uuid! sourceTimelineId:source_timeline_id:uuid',
  ],
  progressauditrepairs: [
    'progress_audit_repairs',
    `${id} type:repair_type:text! ${owner} status:status:text! auditedAt:audited_at_text:text! appliedAt:applied_at:date! progressEpoch:progress_epoch:uint! progressWriteRevision:progress_write_revision:uint languageLevelsAbsent:language_levels_absent:bool! beforeFingerprint:before_fingerprint:text! afterFingerprint:after_fingerprint:text! fields:fields:json! before:before_state:json! after:after_state:json! rolledBackAt:rolled_back_at:date`,
  ],
};
export const migrationFields = Object.fromEntries(
  Object.entries(definitions).map(([c, [table, spec]]) => [
    c,
    {
      table,
      fields: spec.split(' ').map((token) => {
        const [source, column, raw] = token.split(':');
        return {
          source,
          column,
          kind: raw.replace('!', '') as Kind,
          required: raw.endsWith('!'),
        };
      }),
    },
  ]),
) as Record<Collection, { table: string; fields: MigrationField[] }>;
// Virtual fields retain their presence in legacy_meta while likes split out.
export const communityVirtual = [
  { source: 'likes', column: 'projected_likes', kind: 'json', required: false },
  {
    source: 'likesCount',
    column: 'projected_likes_count',
    kind: 'uint',
    required: false,
  },
] as const;
