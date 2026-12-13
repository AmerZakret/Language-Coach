import { createHash } from 'node:crypto';
import type { Connection } from 'mongoose';

export const BETA_RECORDS = 'betarecords';
export const activePost = { hiddenAt: null };

export function recordId(...parts: string[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

export function sessionRecordId(bearer: string): string {
  const [header, payload, signature] = bearer.split('.');
  const canonical = Buffer.from(signature ?? '', 'base64url').toString(
    'base64url',
  );
  return recordId('revoked-session', header ?? '', payload ?? '', canonical);
}

export type BetaRecord = {
  _id: string;
  kind: string;
  status?: string;
  target?: string;
  reporter?: string;
  targetOwner?: string;
  operator?: string;
  reason?: string;
  explanation?: string;
  evidence?: string;
  outcome?: string;
  emailDigest?: string;
  createdAt?: Date;
  physicalDisposition?: 'operator_review_pending';
  resolvedAt?: Date;
  expiresAt?: Date;
};

export function betaRecords(connection: Connection) {
  return connection.db!.collection<BetaRecord>(BETA_RECORDS);
}

export const betaIndexes: import('mongoose').mongo.IndexDescription[] = [
  { key: { expiresAt: 1 }, expireAfterSeconds: 0, name: 'beta_expiry' },
  {
    key: { kind: 1, status: 1, createdAt: 1, _id: 1 },
    name: 'beta_pending',
  },
  { key: { reporter: 1, createdAt: -1 }, name: 'beta_reporter_day' },
  { key: { targetOwner: 1 }, name: 'beta_target_owner' },
];
