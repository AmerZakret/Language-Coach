import type { ApplicationIdentity } from './pg-config';

export function inactiveJwtScope(identity: ApplicationIdentity) {
  return Object.freeze({
    issuer: 'language-coach-inactive-wp1',
    audience: `inactive:${identity.environment}:${identity.storageIdentity}:${identity.databaseInstanceId}`,
  });
}
