import { mongo } from 'mongoose';
import {
  canonical,
  collections,
  digest,
  parseBundle,
  sourceBundle,
  type SourceBundle,
} from './rehearsal-contract';
import { convertSynthetic, rowsForImport } from './synthetic-converter';
import {
  rehearsalOwner,
  rehearsalPin,
  syntheticBson,
  syntheticDocuments,
} from './rehearsal-fixture.test-support';

const convert = (docs = syntheticDocuments()) =>
  convertSynthetic(
    sourceBundle(syntheticBson(docs), rehearsalPin),
    rehearsalPin,
  );
describe('bounded offline synthetic BSON converter', () => {
  test('accounts for every domain, stable IDs, null/absence, Unicode, histories and deleted resources', () => {
    const p = convert();
    expect(p.quarantine).toEqual([]);
    expect(p.status).toBe('COMPLETE');
    expect(
      collections.every(
        (c) =>
          p.counts[c].source === p.counts[c].accepted &&
          !p.counts[c].quarantined,
      ),
    ).toBe(true);
    expect(Object.keys(p.tableCounts)).toHaveLength(14);
    const rs = rowsForImport(p);
    expect(rs.find((r) => r.table === 'users')!.values.name).toBe(
      'İpek\\0\\\\😀e\u0301',
    );
    const legacy = rs.filter((r) => r.table === 'users')[1].values;
    const meta = JSON.parse(legacy.legacy_meta as string) as {
      null: string[];
      absent: string[];
    };
    expect(meta.null).toEqual(['level', 'targetLanguage']);
    expect(meta.absent).toContain('createdAt');
    expect(rs.find((r) => r.table === 'mutation_receipts')!.values.result).toBe(
      'null',
    );
    expect(
      rs.find((r) => r.table === 'flashcard_operations')!.values.resource_id,
    ).toBe('0000000000000000000003e7');
  });
  test('repeated and reordered extraction has identical manifest and plan', () => {
    const docs = syntheticDocuments(),
      a = sourceBundle(syntheticBson(docs), rehearsalPin);
    collections.forEach((c) => docs[c].reverse());
    expect(sourceBundle(syntheticBson(docs), rehearsalPin)).toBe(a);
    expect(canonical(convertSynthetic(a, rehearsalPin))).toBe(
      canonical(convertSynthetic(a, rehearsalPin)),
    );
  });
  test('private conversion plan cannot be forged or mutated through returned rows', () => {
    const p = convert(),
      before = canonical(rowsForImport(p));
    rowsForImport(p)[0].values.name = 'changed';
    expect(canonical(rowsForImport(p))).toBe(before);
    expect(() => rowsForImport({ ...p })).toThrow('QUARANTINE');
    expect(Object.isFrozen(p.tableDigests)).toBe(true);
  });
  test.each([
    'unknown',
    'number',
    'owner',
    'history',
    'receipt',
    'likes',
    'date',
    'string-id',
    'unsafe-long',
    'negative-zero',
    'decimal',
    'required-null',
  ])('%s is quarantined without omitting a source record', (kind) => {
    const d = syntheticDocuments();
    if (kind === 'unknown') d.users[0].unknown = true;
    if (kind === 'number') d.users[0].totalXp = NaN;
    if (kind === 'owner') d.progresses[0].userId = rehearsalOwner;
    if (kind === 'history') d.flashcards[0].history = [{ date: new Date() }];
    if (kind === 'receipt') delete d.mutationreceipts[0].result;
    if (kind === 'likes')
      d.communityposts[0].likes = [rehearsalOwner, rehearsalOwner];
    if (kind === 'date') d.lessons[0].createdAt = new Date('12000-01-01');
    if (kind === 'string-id') d.users[0]._id = rehearsalOwner;
    if (kind === 'unsafe-long')
      d.users[0].totalXp = mongo.BSON.Long.fromString('9007199254740992');
    if (kind === 'negative-zero')
      d.lessons[0].duration = new mongo.BSON.Double(-0);
    if (kind === 'decimal')
      d.lessons[0].duration = mongo.BSON.Decimal128.fromString('1.25');
    if (kind === 'required-null') d.users[0].email = null;
    const p = convert(d);
    expect(p.status).toBe('QUARANTINED');
    expect(p.quarantine.length).toBeGreaterThan(0);
    expect(() => rowsForImport(p)).toThrow('QUARANTINE');
    for (const c of collections)
      expect(p.counts[c].source).toBe(
        p.counts[c].accepted + p.counts[c].quarantined,
      );
    expect(JSON.stringify(p.quarantine)).not.toContain('synthetic-hash');
  });
  test('quarantines all collisions and dependent records, never picks a winner', () => {
    const d = syntheticDocuments();
    d.users[1].email = d.users[0].email;
    const p = convert(d);
    expect(p.counts.users).toEqual({ source: 2, accepted: 0, quarantined: 2 });
    expect(p.counts.progresses.quarantined).toBe(1);
    expect(p.counts.communityposts.quarantined).toBe(2);
  });
  test.each([
    'schema',
    'identity',
    'inventory',
    'pin',
    'duplicate-key',
    'extra-collection',
    'raw-corruption',
  ])('rejects %s manifest/input corruption', (kind) => {
    const raw = sourceBundle(syntheticBson(), rehearsalPin),
      b = JSON.parse(raw) as SourceBundle;
    let input: string = raw,
      pin = rehearsalPin;
    if (kind === 'schema') {
      b.schema = 'a'.repeat(64);
      input = canonical(b);
    }
    if (kind === 'identity') {
      b.identity = 'b'.repeat(64);
      input = canonical(b);
    }
    if (kind === 'inventory') {
      b.inventory.users.count++;
      input = canonical(b);
    }
    if (kind === 'pin') pin = { ...pin, controlVersion: 2 };
    if (kind === 'duplicate-key')
      input = raw.replace('"format":', '"format":"wrong","format":');
    if (kind === 'extra-collection') {
      (b.documents as Record<string, unknown>).extra = [];
      input = canonical(b);
    }
    if (kind === 'raw-corruption') {
      b.documents.users[0] = 'malformed';
      input = canonical(b);
    }
    expect(() => parseBundle(input, pin)).toThrow('REHEARSAL_');
  });
  test('duplicate BSON member names are quarantined before deserialization can discard one', () => {
    const raw = syntheticBson();
    const one = Buffer.from(mongo.BSON.serialize({ name: 'x' }));
    const doc = Buffer.concat([
      Buffer.alloc(4),
      one.subarray(4, -1),
      one.subarray(4),
    ]);
    doc.writeInt32LE(doc.length);
    raw.users.push(doc);
    const p = convertSynthetic(sourceBundle(raw, rehearsalPin), rehearsalPin);
    expect(p.quarantine.some((q) => q.rawSha256 === digest(doc))).toBe(true);
  });
  test.each([
    'open',
    'stale',
    'missing-event',
    'missing-control',
    'null-source-timeline',
  ])('rejects %s control provenance', (kind) => {
    const d = syntheticDocuments();
    if (kind === 'open') d.timelinecontrol[0].writeState = 'OPEN';
    if (kind === 'stale') d.timelinecontrol[0].controlVersion = 0;
    if (kind === 'missing-event') d.timelinecontrolevents = [];
    if (kind === 'missing-control') d.timelinecontrol = [];
    if (kind === 'null-source-timeline')
      d.timelinecontrol[0].sourceTimelineId = null;
    if (kind === 'missing-control')
      expect(() => convert(d)).toThrow('SOURCE_CONTROL_MISSING');
    else expect(convert(d).status).toBe('QUARANTINED');
  });
  test('quarantine capacity is bounded with a complete reason for every unsupported input', () => {
    const d = syntheticDocuments();
    d.chatmessages = Array.from({ length: 100 }, (_, i) => ({
      _id: new mongo.ObjectId(i.toString(16).padStart(24, '0')),
      bad: true,
    }));
    const p = convert(d);
    expect(p.counts.chatmessages.quarantined).toBe(100);
    expect(
      p.quarantine.filter((q) => q.collection === 'chatmessages'),
    ).toHaveLength(100);
  });
  test.each(['_id', 'date', 'score'])(
    'SELF-REVIEW: history %s cannot pass JSON validation and fail M3 hydration later',
    (field) => {
      const d = syntheticDocuments();
      d.flashcards[0].history = [{ _id: null, [field]: 'wrong-bson-type' }];
      const p = convert(d);
      expect(p.counts.flashcards.quarantined).toBe(1);
      expect(() => rowsForImport(p)).toThrow('QUARANTINE');
    },
  );
  test('SELF-REVIEW: total source records beyond the quarantine capacity refuse the whole artifact', () => {
    const raw = syntheticBson();
    raw.chatmessages = Array.from({ length: 5001 }, () =>
      Buffer.from(mongo.BSON.serialize({ invalid: true })),
    );
    expect(() =>
      convertSynthetic(sourceBundle(raw, rehearsalPin), rehearsalPin),
    ).toThrow('INVENTORY');
  });
  test('SELF-REVIEW: likes expansion cannot exceed the target transaction row bound', () => {
    const docs = syntheticDocuments(),
      post = docs.communityposts[0];
    docs.communityposts = Array.from({ length: 3400 }, (_, i) => ({
      ...post,
      _id: new mongo.ObjectId((1000 + i).toString(16).padStart(24, '0')),
    }));
    expect(() => convert(docs)).toThrow('TARGET_ROW_LIMIT');
  });
});
