import { randomBytes } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { WritingReportProof } from './writing-report-proof';

describe('writing report evidence', () => {
  const first = '111111111111111111111111';
  const second = '222222222222222222222222';
  const proof = new WritingReportProof(
    new ConfigService({
      JWT_SECRET: randomBytes(36).toString('hex'),
    }),
  );

  afterEach(() => jest.useRealTimers());

  test('authorizes only the owner and bounds the evidence', () => {
    const signed = proof.issue(first, 'a'.repeat(1000));
    expect(proof.verify(first, signed).evidence).toHaveLength(400);
    expect(() => proof.verify(second, signed)).toThrow(
      'Invalid writing report evidence.',
    );
    expect(() => proof.verify(first, 'x' + signed)).toThrow(
      'Invalid writing report evidence.',
    );
  });

  test('expires without contacting an AI provider', () => {
    jest.useFakeTimers();
    const signed = proof.issue(first, 'Synthetic feedback');
    jest.setSystemTime(Date.now() + 24 * 60 * 60 * 1000);
    expect(() => proof.verify(first, signed)).toThrow(
      'Invalid writing report evidence.',
    );
  });
});
