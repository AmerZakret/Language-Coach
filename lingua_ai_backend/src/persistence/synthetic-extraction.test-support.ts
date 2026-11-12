import { mongo } from 'mongoose';
import {
  canonical,
  collections,
  limit,
  reject,
  sourceBundle,
  type Collection,
  type SourcePin,
} from './rehearsal-contract';

// Only loopback disposable Mongo, an already authenticated read-only client,
// and a pre-created synthetic database. No URI, export command or Atlas path.
export async function extractSynthetic(
  client: mongo.MongoClient,
  pin: SourcePin,
  confirmation: 'synthetic-m6-read-only-extraction',
): Promise<string> {
  if (
    confirmation !== 'synthetic-m6-read-only-extraction' ||
    !/^synthetic-m6-[0-9a-f]{32}$/.test(pin.syntheticId) ||
    client.options.hosts.some(
      (h) => !h.host || !['127.0.0.1', 'localhost', '::1'].includes(h.host),
    )
  )
    reject('EXTRACTION_CONFIGURATION');
  const db = client.db('lc_m6_synthetic_' + pin.syntheticId.slice(13));
  const status = (await db.command({ connectionStatus: 1 })) as {
    authInfo?: {
      authenticatedUsers?: unknown;
      authenticatedUserRoles?: unknown;
    };
  };
  if (
    canonical(status.authInfo?.authenticatedUsers) !==
      canonical([{ user: 'syntheticReader', db: db.databaseName }]) ||
    canonical(status.authInfo?.authenticatedUserRoles) !==
      canonical([{ role: 'read', db: db.databaseName }])
  )
    reject('SOURCE_READ_ROLE');
  const inventory = async () => {
    const names = (await db.listCollections({}, { nameOnly: true }).toArray())
      .map((c) => c.name)
      .sort();
    if (canonical(names) !== canonical([...collections].sort()))
      reject('SOURCE_COLLECTIONS');
  };
  await inventory();
  const session = client.startSession();
  const raw = {} as Record<Collection, Buffer[]>;
  let count = 0,
    bytes = 0;
  try {
    session.startTransaction({ readConcern: { level: 'snapshot' } });
    for (const c of collections) {
      raw[c] = [];
      const cursor = db.collection(c).find({}, { session, raw: true });
      try {
        for await (const document of cursor) {
          if (
            !Buffer.isBuffer(document) ||
            document.length > limit.document ||
            ++count > limit.rows ||
            (bytes += document.length) > limit.bytes / 2
          )
            reject('EXTRACTION_LIMIT');
          raw[c].push(Buffer.from(document));
        }
      } finally {
        await cursor.close();
      }
    }
    // Abort the read-only transaction: no write or control transition is issued.
    await session.abortTransaction();
    await inventory();
    return sourceBundle(raw, pin);
  } finally {
    await session.endSession();
  }
}
