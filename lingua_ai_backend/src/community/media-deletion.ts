import { ServiceUnavailableException } from '@nestjs/common';

/** No local reference snapshot or authority journal is an all-writer delete fence.
 * There is deliberately no configuration flag, permit factory or ALLOW branch. */
export function denyMediaDeletion(): never {
  throw new ServiceUnavailableException({
    code: 'MEDIA_DELETION_DISABLED',
    message: 'Media is retained pending authoritative reference exclusion.',
  });
}
