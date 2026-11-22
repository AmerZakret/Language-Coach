import { randomBytes } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { GeminiTextProvider } from './gemini-text-provider';

describe('shared Gemini text provider (deterministic transport only)', () => {
  const values = {
    AI_ENABLED: true,
    GEMINI_API_KEY: randomBytes(24).toString('hex'),
    GEMINI_MODEL: 'gemini-3.1-flash-lite',
    GEMINI_VALIDATION_OUTPUT_LIMIT: 512,
    PROVIDER_MAX_RETRIES: 0,
    PROVIDER_CHAT_TIMEOUT_MS: 500,
    PROVIDER_WRITING_TIMEOUT_MS: 500,
    PROVIDER_FLASHCARD_TIMEOUT_MS: 500,
  };
  const provider = (overrides = {}) =>
    new GeminiTextProvider(new ConfigService({ ...values, ...overrides }));
  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });
  test('uses the fixed Google origin, a header credential, redirect rejection and bounded output', async () => {
    const fetch = jest.spyOn(global, 'fetch').mockResolvedValue(
      Response.json({
        candidates: [
          {
            content: {
              parts: [{ text: '{"reply":"Hello","correction":"Hello"}' }],
            },
          },
        ],
      }),
    );
    expect(await provider().generateReply('Hello', 'en', 'en')).toEqual({
      reply: 'Hello',
      correction: 'Hello',
    });
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent',
    );
    expect(init?.redirect).toBe('error');
    expect(new Headers(init?.headers).get('x-goog-api-key')).toBe(
      values.GEMINI_API_KEY,
    );
    expect(
      (
        JSON.parse(typeof init?.body === 'string' ? init.body : '') as {
          generationConfig: { maxOutputTokens: number };
        }
      ).generationConfig.maxOutputTokens,
    ).toBe(512);
  });
  test.each([
    [401, 'PROVIDER_CONFIGURATION'],
    [403, 'PROVIDER_CONFIGURATION'],
    [404, 'PROVIDER_REJECTED'],
    [429, 'PROVIDER_RATE_LIMITED'],
    [500, 'PROVIDER_UNAVAILABLE'],
  ] as const)(
    'strict context propagates sanitized HTTP %s without fallback or retries',
    async (status, code) => {
      const fetch = jest
        .spyOn(global, 'fetch')
        .mockResolvedValue(
          new Response('Untrusted provider error body', { status }),
        );
      await expect(
        provider().generateContext('apple', 'elma', 'en', true),
      ).rejects.toMatchObject({ code });
      expect(fetch).toHaveBeenCalledTimes(1);
    },
  );
  test.each(['{}', '{"reply":42,"correction":""}', 'invalid JSON'])(
    'rejects malformed chat output: %s',
    async (text) => {
      jest
        .spyOn(global, 'fetch')
        .mockResolvedValue(
          Response.json({ candidates: [{ content: { parts: [{ text }] } }] }),
        );
      await expect(
        provider().generateReply('Hello', 'en', 'en'),
      ).rejects.toMatchObject({ code: 'PROVIDER_INVALID_RESPONSE' });
    },
  );
  test('strict context never falls back on invalid or disabled configuration', async () => {
    const fetch = jest.spyOn(global, 'fetch');
    await expect(
      provider({ AI_ENABLED: false }).generateContext(
        'apple',
        'elma',
        'en',
        true,
      ),
    ).rejects.toMatchObject({ code: 'PROVIDER_CONFIGURATION' });
    expect(fetch).not.toHaveBeenCalled();
    expect(
      await provider({ AI_ENABLED: false }).generateContext(
        'apple',
        'elma',
        'en',
      ),
    ).toMatchObject({ mnemonic: 'Mnemonic not available without API key' });
  });
  test('strict context aborts a timed-out request and never uses the Mongo fallback', async () => {
    jest.useFakeTimers();
    const fetch = jest
      .spyOn(global, 'fetch')
      .mockImplementation(() => new Promise(() => {}));
    const pending = provider()
      .generateContext('apple', 'elma', 'en', true)
      .catch((error) => error as { code: string });
    await jest.advanceTimersByTimeAsync(500);
    expect(await pending).toMatchObject({ code: 'PROVIDER_TIMEOUT' });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][1]?.signal?.aborted).toBe(true);
  });
});
