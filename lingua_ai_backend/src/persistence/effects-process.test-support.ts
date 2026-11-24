import { randomBytes } from 'node:crypto';
// IPC-only independent process; no dotenv, production endpoints or object actuator.
import { ApplicationDatabase } from './application-database';
import { applicationPgConfig, type ApplicationIdentity } from './pg-config';
import { isolatedAuthorityConfig } from './coordination-migrations';
import { IsolatedAuthority } from './isolated-authority';
import {
  IsolatedHighWater,
  witnessConfig,
  type WitnessConfig,
} from './isolated-high-water';
import { EffectJournal } from './effect-journal';
import { repositoryQuery } from './repository-scope';
import { EffectsMedia } from './effects-media';
import type { ObjectConfig } from '../community/object-storage';
import { EffectsInference } from './effects-inference';
import sharp from 'sharp';
import {
  EffectsSpeech,
  type SpeechEffectConfiguration,
} from './effects-speech';
import { readFileSync } from 'node:fs';
interface Input {
  applicationUri: string;
  identity: ApplicationIdentity;
  authorityUri: string;
  witness: WitnessConfig;
  key: string;
  bearer: string;
  action:
    | 'prepare'
    | 'claim'
    | 'claim-hold'
    | 'reference'
    | 'exclude'
    | 'prepare-exclusion'
    | 'upload'
    | 'asr';
  speech?: SpeechEffectConfiguration;
  speechPause?:
    | 'before-native'
    | 'after-native'
    | 'before-result'
    | 'after-result';
  inference?: boolean;
  storage?: ObjectConfig;
  operation?: string;
  id?: string;
  url?: string;
  hold?: boolean;
  raw?: boolean;
  rawOwner?: string;
}
process.once('message', (input: Input) => {
  void (async () => {
    if (
      process.env.APPLICATION_PG_DISPOSABLE !== 'true' ||
      process.env.NODE_ENV !== 'test'
    )
      throw Error('DISPOSABLE_REQUIRED');
    const database = new ApplicationDatabase(
      applicationPgConfig({
        APPLICATION_PG_MODE: 'foundation-test',
        APPLICATION_PG_DISPOSABLE: 'true',
        APPLICATION_DATABASE_URL: input.applicationUri,
        APPLICATION_PG_ENVIRONMENT: input.identity.environment,
        APPLICATION_PG_STORAGE_IDENTITY: input.identity.storageIdentity,
        APPLICATION_PG_INSTANCE_ID: input.identity.databaseInstanceId,
      }),
    );
    const w = input.witness,
      authority = new IsolatedAuthority(
        isolatedAuthorityConfig(input.authorityUri, 'synthetic-m4b-tests'),
        'synthetic-m4b-tests',
        'wp2-runtime',
        new IsolatedHighWater(
          witnessConfig(
            w.connectionString,
            w.identity,
            w.authorityDatabase,
            w.minimumCheckpointId,
            'synthetic-m4e-generation-tests',
          ),
          'synthetic-m4e-generation-tests',
        ),
      );
    const journal = new EffectJournal(
      database,
      authority,
      input.key,
      'isolated-wp2-only',
    );
    const wait = () =>
      new Promise<void>((r) => process.once('message', () => r()));
    let rawSqlState: string | undefined;
    try {
      process.send?.({ event: 'READY' });
      await wait();
      let value: unknown;
      if (input.action === 'asr') {
        const native = global.fetch;
        global.fetch = async (...args: Parameters<typeof fetch>) => {
          const post = args[1]?.method === 'POST';
          if (post && input.speechPause === 'before-native') {
            process.send?.({ event: 'BEFORE_NATIVE' });
            await wait();
          }
          const response = await native(...args);
          if (post) {
            process.send?.({ event: 'NATIVE_RESULT', status: response.status });
            if (input.speechPause === 'after-native') await wait();
          }
          return response;
        };
        const result = journal.result.bind(journal) as typeof journal.result;
        journal.result = async (...args: Parameters<typeof result>) => {
          if (input.speechPause === 'before-result') {
            process.send?.({ event: 'BEFORE_RESULT' });
            await wait();
          }
          const value = await result(...args);
          if (input.speechPause === 'after-result') {
            process.send?.({ event: 'AFTER_RESULT' });
            await wait();
          }
          return value;
        };
        const speech = new EffectsSpeech(
          journal,
          input.speech!,
          'isolated-wp2-only',
        );
        try {
          value = await speech.assess(
            input.bearer,
            input.operation!,
            {
              buffer: readFileSync('/asr-synthetic.wav'),
              mimetype: 'audio/wav',
            } as Express.Multer.File,
            {
              targetText:
                'Hello. I am learning English. This is a synthetic speech test.',
              targetLanguage: 'en',
            },
          );
        } finally {
          speech.close();
          global.fetch = native;
        }
      } else if (input.inference) {
        // Real process/PG/authority, deliberately SIMULATED model transport.
        global.fetch = async () => {
          process.send?.({ event: 'PROVIDER_DISPATCH' });
          if (input.hold) await wait();
          return Response.json({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        grammarScore: 90,
                        vocabularyScore: 90,
                        clarityScore: 90,
                        overallScore: 90,
                        corrections: [],
                        feedback: 'Synthetic',
                        improvedVersion: 'I learn.',
                      }),
                    },
                  ],
                },
              },
            ],
          });
        };
        const e = new EffectsInference(
          journal,
          {
            provider: 'gemini',
            model: 'gemini-3.1-flash-lite',
            apiKey: randomBytes(24).toString('hex'),
            timeoutMs: 20000,
            maxOutputTokens: 512,
          },
          'isolated-wp2-only',
        );
        try {
          await e.writing(input.bearer, input.operation!, {
            topic: 'Learning',
            text: 'I learn.',
            language: 'en',
            targetLanguage: 'en',
          });
          value = { id: input.operation };
        } finally {
          e.close();
        }
      } else if (input.action === 'upload') {
        const buffer = await sharp({
          create: { width: 2, height: 2, channels: 3, background: '#356789' },
        })
          .png()
          .toBuffer();
        const post = await new EffectsMedia(
          journal,
          input.storage!,
          'isolated-wp2-only',
        ).createPost(
          input.bearer,
          input.operation!,
          'English',
          'Cross-process real image',
          {
            buffer,
            mimetype: 'image/png',
            originalname: 'synthetic.png',
            size: buffer.length,
          } as Express.Multer.File,
        );
        value = { id: (post as { _id: string })._id };
      } else if (input.action === 'prepare-exclusion') {
        const media = new EffectsMedia(
          journal,
          input.storage!,
          'isolated-wp2-only',
        );
        const exclude = media.exclude.bind(media) as typeof media.exclude;
        media.exclude = async (...args: Parameters<typeof exclude>) => {
          const guard = await exclude(...args);
          if (input.hold) {
            input.hold = false;
            process.send?.({ event: 'COMMITTED' });
            await wait();
          }
          return guard;
        };
        value = await media.prepareExclusion(
          input.bearer,
          input.id!,
          input.operation!,
        );
      } else if (input.action === 'prepare')
        value = {
          id: (
            await journal.prepare(
              input.bearer,
              'chat',
              input.operation!,
              { message: 'cross-process' },
              {},
            )
          ).id,
        };
      else if (input.action === 'claim' || input.action === 'claim-hold') {
        value = {
          claimed: (await journal.claim(input.bearer, input.id!)).claimed,
        };
        if (input.action === 'claim-hold') {
          process.send?.({ event: 'COMMITTED', value });
          await wait();
        }
      } else {
        if (input.raw) {
          if (!/^[a-f0-9]{24}$/.test(input.rawOwner ?? ''))
            throw Error('RAW_FIXTURE_OWNER_REQUIRED');
          value = await database.withClient(async (c) => {
            await c.query('BEGIN ISOLATION LEVEL READ COMMITTED');
            try {
              const r =
                input.action === 'reference'
                  ? await c.query(
                      'UPDATE lc_app.users SET name=$1 WHERE id=$2 RETURNING id',
                      [input.url, input.rawOwner],
                    )
                  : await c.query('SELECT lc_app.wp2_exclude($1,$2,$3,$4)', [
                      input.id,
                      input.rawOwner,
                      input.operation,
                      'b'.repeat(64),
                    ]);
              if (input.hold) {
                process.send?.({ event: 'HELD' });
                await wait();
              }
              await c.query('COMMIT');
              return { rows: r.rowCount };
            } catch (e) {
              if (
                e instanceof Error &&
                'code' in e &&
                typeof e.code === 'string'
              )
                rawSqlState = e.code;
              await c.query('ROLLBACK');
              throw e;
            }
          });
        } else
          value = await journal.transact(input.bearer, async (tx, owner) => {
            const r =
              input.action === 'reference'
                ? await repositoryQuery(
                    journal.scope,
                    tx,
                    'UPDATE lc_app.users SET name=$1 WHERE id=$2 RETURNING id',
                    [input.url, owner],
                  )
                : await repositoryQuery(
                    journal.scope,
                    tx,
                    'SELECT lc_app.wp2_exclude($1,$2,$3,$4)',
                    [input.id, owner, input.operation, 'b'.repeat(64)],
                  );
            if (input.hold) {
              process.send?.({ event: 'HELD' });
              await wait();
            }
            return { rows: r.rowCount };
          });
      }
      process.send?.({ event: 'RESULT', value });
    } catch (e) {
      process.send?.({
        event: 'DENIED',
        category: e instanceof Error ? e.constructor.name : 'UNKNOWN',
        code:
          rawSqlState ??
          (e instanceof Error && 'code' in e && typeof e.code === 'string'
            ? e.code
            : undefined),
      });
    } finally {
      await database.close();
      await authority.close();
      process.disconnect();
    }
  })().catch(() => {
    process.send?.({ event: 'ERROR' });
    process.disconnect();
  });
});
