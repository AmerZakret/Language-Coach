export interface MediaLedgerEvidence {
  id: string;
  public_name: string;
  environment: string;
  namespace: string;
  bucket: string;
  storage_identity: string;
  object_key: string;
  timeline_id: string;
  generation: string;
  verified_timeline: string;
  verified_generation: string;
  owner_hash: string;
  sha256: string;
  bytes: number;
  content_type: string;
  version_id: string | null;
  status: string;
  create_effect: string;
  delete_effect: string | null;
  delete_operation: string | null;
  create_status: string;
  create_valid: boolean;
  delete_status: string | null;
  delete_valid: boolean | null;
  last_event: string | null;
  events_sha256: string | null;
  events_count: string;
}
export interface SyntheticVersionObservation {
  scope: 'synthetic-version-only';
  objectId: string;
  storageIdentity: string;
  key: string;
  version: string | null;
  sha256: string | null;
  bytes: number | null;
  contentType: string | null;
  state: 'PRESENT' | 'ABSENT' | 'UNKNOWN';
}
