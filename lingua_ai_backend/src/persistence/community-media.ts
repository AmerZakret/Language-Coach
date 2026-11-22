import { randomUUID } from 'node:crypto';
import { dataProperties, invalid } from './domain-row-mapping';
import {
  mutationAdmission,
  mutationFailure,
  type MutationTestAdmission,
} from './mutation-receipts.repository';

export interface SyntheticImageFingerprint {
  imageHash: string;
  imageMime: string;
  imageExtension: 'png' | 'jpg' | 'jpeg' | 'webp';
}
export interface PreparedCommunityImage {
  readonly syntheticPreparedImageBrand: unique symbol;
}
// Compatibility name for existing fixture-only callers; real capabilities are
// minted by an independent implementation of the port, never a synthetic class.
export type SyntheticPreparedImage = PreparedCommunityImage;
export interface SyntheticImageEvidence extends SyntheticImageFingerprint {
  readonly url: string;
}
export interface CommunityMediaPort {
  capture(
    cap: PreparedCommunityImage,
    owner: string,
    admission: MutationTestAdmission,
  ): SyntheticImageEvidence;
  link(image: SyntheticImageEvidence): void;
  assertSyntheticRemoval(url: string | null | undefined): void;
}
// This capability models fixture metadata ONLY. It is not an object-store permit,
// uploader, deletion intent or M4 reference authorization. No I/O/callback exists.
export class SyntheticCommunityMedia {
  private readonly images = new WeakMap<
    SyntheticPreparedImage,
    SyntheticImageEvidence & { owner: string; key: string; timeline: string }
  >();
  private readonly references = new Set<string>();
  private readonly captured = new WeakSet<SyntheticImageEvidence>();
  prepare(
    owner: string,
    options: MutationTestAdmission,
    input: SyntheticImageFingerprint,
  ): SyntheticPreparedImage {
    if (typeof owner !== 'string' || !/^[0-9a-f]{24}$/.test(owner))
      return invalid();
    const admission = mutationAdmission(options);
    dataProperties(input, ['imageHash', 'imageMime', 'imageExtension']);
    const { imageHash, imageMime, imageExtension } = input;
    if (
      typeof imageHash !== 'string' ||
      !/^[0-9a-f]{64}$/.test(imageHash) ||
      typeof imageMime !== 'string' ||
      !['png', 'jpg', 'jpeg', 'webp'].includes(imageExtension) ||
      !(
        imageExtension === 'jpg' || imageExtension === 'jpeg'
          ? ['image/jpeg', 'image/jpg']
          : ['image/' + imageExtension]
      ).includes(imageMime.toLowerCase())
    )
      return invalid();
    const cap = Object.freeze({}) as SyntheticPreparedImage;
    const url =
      'synthetic://community/' +
      randomUUID() +
      '.' +
      (imageExtension === 'jpeg' ? 'jpg' : imageExtension);
    this.images.set(
      cap,
      Object.freeze({
        owner,
        key: admission.operationId,
        timeline: admission.dataTimelineId,
        imageHash,
        imageMime,
        imageExtension,
        url,
      }),
    );
    return cap;
  }
  capture(
    cap: SyntheticPreparedImage,
    owner: string,
    admission: MutationTestAdmission,
  ): SyntheticImageEvidence {
    const image = this.images.get(cap);
    if (
      !image ||
      image.owner !== owner ||
      image.key !== admission.operationId ||
      image.timeline !== admission.dataTimelineId
    )
      return invalid();
    const evidence = Object.freeze({
      imageHash: image.imageHash,
      imageMime: image.imageMime,
      imageExtension: image.imageExtension,
      url: image.url,
    });
    this.captured.add(evidence);
    return evidence;
  }
  link(image: SyntheticImageEvidence) {
    if (!this.captured.has(image)) return invalid();
    this.references.add(image.url);
  }
  assertSyntheticRemoval(url: string | null | undefined) {
    if (url && !this.references.has(url))
      return mutationFailure('MEDIA_INTEGRATION_REQUIRED', 503);
    // Preserve the synthetic reference evidence even after SQL rollback/deletion.
    // No assumption that DB absence authorizes deleting object bytes is made.
  }
}
