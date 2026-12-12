import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { BadRequestException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

const proofLifetimeMs = 24 * 60 * 60 * 1000;

@Injectable()
export class WritingReportProof {
  constructor(private readonly config: ConfigService) {}

  private mac(purpose: string, input: string): string {
    return createHmac('sha256', this.config.getOrThrow<string>('JWT_SECRET'))
      .update(purpose)
      .update('\0')
      .update(input)
      .digest('base64url');
  }

  emailDigest(email: string): string {
    return this.mac('lugani-recovery-email-v1', email.trim().toLowerCase());
  }

  issue(owner: string, feedback: string): string {
    const payload = Buffer.from(
      JSON.stringify({
        owner,
        id: randomUUID(),
        evidence: feedback.slice(0, 400),
        until: Date.now() + proofLifetimeMs,
      }),
    ).toString('base64url');
    return payload + '.' + this.mac('lugani-writing-report-v1', payload);
  }

  verify(owner: string, proof: string): { id: string; evidence: string } {
    const [payload, signature] = proof.split('.');
    if (
      !/^[\w-]{1,3200}\.[\w-]{43}$/.test(proof) ||
      !timingSafeEqual(
        Buffer.from(signature),
        Buffer.from(this.mac('lugani-writing-report-v1', payload)),
      )
    ) {
      throw new BadRequestException('Invalid writing report evidence.');
    }
    const value = JSON.parse(
      Buffer.from(payload, 'base64url').toString('utf8'),
    ) as {
      owner: string;
      id: string;
      evidence: string;
      until: number;
    };
    if (value.owner !== owner || value.until <= Date.now()) {
      throw new BadRequestException('Invalid writing report evidence.');
    }
    return { id: value.id, evidence: value.evidence };
  }
}
