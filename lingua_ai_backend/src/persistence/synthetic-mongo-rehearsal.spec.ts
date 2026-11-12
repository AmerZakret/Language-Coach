import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { mongo } from 'mongoose';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { collections, sourceBundle } from './rehearsal-contract';
import { convertSynthetic } from './synthetic-converter';
import { extractSynthetic } from './synthetic-extraction.test-support';
import {
  rehearsalPin,
  syntheticDocuments,
} from './rehearsal-fixture.test-support';

describe('real disposable Mongo source, read-only extraction and conversion', () => {
  jest.setTimeout(120000);
  let replica: MongoMemoryReplSet,
    root: mongo.MongoClient,
    reader: mongo.MongoClient;
  const dbName = 'lc_m6_synthetic_' + rehearsalPin.syntheticId.slice(13);
  const rootPassword = randomBytes(24).toString('hex');
  const readerPassword = randomBytes(24).toString('hex');
  beforeAll(async () => {
    replica = await MongoMemoryReplSet.create({
      replSet: {
        count: 1,
        auth: {
          enable: true,
          customRootName: 'syntheticRoot',
          customRootPwd: rootPassword,
        },
      },
    });
    root = await new mongo.MongoClient(replica.getUri(), {
      auth: { username: 'syntheticRoot', password: rootPassword },
      authSource: 'admin',
    }).connect();
    const db = root.db(dbName),
      docs = syntheticDocuments();
    for (const c of collections) await db.collection(c).insertMany(docs[c]);
    await db.command({
      createUser: 'syntheticReader',
      pwd: readerPassword,
      roles: [{ role: 'read', db: dbName }],
    });
    reader = await new mongo.MongoClient(replica.getUri(), {
      auth: { username: 'syntheticReader', password: readerPassword },
      authSource: dbName,
    }).connect();
  });
  afterAll(async () => {
    await reader?.close();
    await root?.close();
    await replica?.stop();
  });
  async function inventory() {
    const raw = {} as Parameters<typeof sourceBundle>[0];
    for (const c of collections)
      raw[c] = (await root
        .db(dbName)
        .collection(c)
        .find({}, { raw: true })
        .toArray()) as unknown as Buffer[];
    return sourceBundle(raw, rehearsalPin);
  }
  test('authenticated read role cannot mutate the synthetic source', async () => {
    await expect(
      reader.db(dbName).collection('users').insertOne({ forbidden: true }),
    ).rejects.toMatchObject({ code: 13 });
    await expect(
      extractSynthetic(root, rehearsalPin, 'synthetic-m6-read-only-extraction'),
    ).rejects.toThrow('SOURCE_READ_ROLE');
  });
  test('all 13 families extract consistently, convert completely and leave BSON unchanged', async () => {
    const before = await inventory();
    const artifact = await extractSynthetic(
      reader,
      rehearsalPin,
      'synthetic-m6-read-only-extraction',
    );
    expect(artifact).toBe(before);
    const plan = convertSynthetic(artifact, rehearsalPin);
    expect(plan.status).toBe('COMPLETE');
    expect(plan.quarantine).toEqual([]);
    expect(await inventory()).toBe(before);
    if (process.env.APPLICATION_PG_EXPORT_M6_REHEARSAL === 'true') {
      const dir = resolve(
        __dirname,
        '../../../.release-validation/migration-m6-a',
      );
      mkdirSync(dir, { recursive: true });
      writeFileSync(resolve(dir, 'mongo-source.json'), artifact, {
        flag: 'wx',
      });
      writeFileSync(
        resolve(dir, 'mongo-conversion.json'),
        JSON.stringify(plan, null, 2),
        { flag: 'wx' },
      );
      writeFileSync(
        resolve(dir, 'mongo-extraction.json'),
        JSON.stringify(
          {
            source: rehearsalPin,
            families: collections.length,
            beforeAfterBsonEqual: true,
            readOnlyRoleEnforced: true,
            atlasAccess: false,
          },
          null,
          2,
        ),
        { flag: 'wx' },
      );
    }
  });
  test('extra source collection prevents an incomplete extraction success', async () => {
    await root
      .db(dbName)
      .collection('unsupported')
      .insertOne({ synthetic: true });
    await expect(
      extractSynthetic(
        reader,
        rehearsalPin,
        'synthetic-m6-read-only-extraction',
      ),
    ).rejects.toThrow('SOURCE_COLLECTIONS');
  });
});
