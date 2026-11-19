import { decodePayloadText, mapPayloadJson } from './pg-row-mapping';
import { canonical, digest, reject } from './rehearsal-contract';
import { rowsForImport, type Conversion } from './synthetic-converter';

export interface SyntheticMediaObservation {
  url: string;
  owner: string;
  version: string;
  sha256: string;
  state: 'present' | 'pending' | 'unknown';
}
// Evidence classification only. No storage client, delete, upload or completion
// capability. A converted public URL is not an authenticated internal media ID.
export function assessSyntheticMedia(
  plan: Conversion,
  observations: SyntheticMediaObservation[],
) {
  if (observations.length > 5000) reject('MEDIA_LIMIT');
  for (const o of observations)
    if (
      !o ||
      typeof o.url !== 'string' ||
      !/^[0-9a-f]{24}$/.test(o.owner) ||
      !/^synthetic-[A-Za-z0-9._-]{1,64}$/.test(o.version) ||
      !/^[0-9a-f]{64}$/.test(o.sha256) ||
      !['present', 'pending', 'unknown'].includes(o.state)
    )
      reject('MEDIA_OBSERVATION');
  const captured = observations
    .map(({ url, owner, version, sha256, state }) => ({
      url,
      owner,
      version,
      sha256,
      state,
    }))
    .sort((a, b) =>
      canonical(a) < canonical(b) ? -1 : canonical(a) > canonical(b) ? 1 : 0,
    );
  const rows = rowsForImport(plan);
  const references: {
    post?: unknown;
    receipt?: unknown;
    owner: unknown;
    url: string;
    domain: 'post' | 'receipt';
    ownerRole: 'post-author' | 'receipt-principal';
  }[] = rows
    .filter(
      (r) =>
        r.table === 'community_posts' && typeof r.values.image_url === 'string',
    )
    .map((r) => ({
      domain: 'post' as const,
      ownerRole: 'post-author' as const,
      post: r.values.id,
      owner: r.values.user_id,
      url: decodePayloadText(r.values.image_url as string),
    }));
  // Frozen receipts remain authoritative references after the post disappears.
  // Conservatively enumerate every exact local media URL in JSON values; an
  // observation or omission never grants production binding/deletion authority.
  function urls(value: unknown, found: Set<string>) {
    if (typeof value === 'string' && value.startsWith('/uploads/community/'))
      found.add(value);
    else if (Array.isArray(value)) for (const item of value) urls(item, found);
    else if (value && typeof value === 'object')
      for (const item of Object.values(value)) urls(item, found);
  }
  for (const r of rows.filter((row) => row.table === 'mutation_receipts')) {
    const found = new Set<string>();
    const raw = r.values.result;
    urls(
      mapPayloadJson(typeof raw === 'string' ? JSON.parse(raw) : raw, true),
      found,
    );
    for (const url of found)
      references.push({
        domain: 'receipt',
        ownerRole: 'receipt-principal',
        receipt: r.values.id,
        owner: r.values.user_id,
        url,
      });
  }
  const results = references.map((r) => {
    const seen = captured.filter((o) => o.url === r.url);
    const owners = new Set(
      references
        .filter((x) => x.domain === 'post' && x.url === r.url)
        .map((x) => x.owner),
    );
    const state =
      r.domain === 'receipt'
        ? 'receipt-reference-retained-owner-unverified'
        : owners.size > 1 || seen.some((o) => o.owner !== r.owner)
          ? 'owner-conflict'
          : seen.length > 1
            ? 'duplicate-observation'
            : !seen.length
              ? 'missing'
              : seen[0].state === 'present'
                ? 'retained-synthetic-evidence'
                : seen[0].state;
    return {
      ...r,
      state,
      deletionAuthorized: false,
      completionAuthorized: false,
    };
  });
  const unreferenced = captured
    .filter((o) => !references.some((r) => r.url === o.url))
    .map((o) => ({
      url: o.url,
      state: 'unreferenced-retain',
      deletionAuthorized: false,
    }));
  return {
    input: plan.identity,
    observations: captured,
    references: results,
    unreferenced,
    sha256: digest(
      canonical({
        input: plan.identity,
        observations: captured,
        results,
        unreferenced,
      }),
    ),
    productionBindingVerified: false,
  };
}
