import { ConfigService } from '@nestjs/config';
import { UnauthorizedException } from '@nestjs/common';
import { randomBytes, generateKeyPairSync } from 'node:crypto';
import { sign } from 'jsonwebtoken';
import type { Request } from 'express';
import { JwtStrategy } from './jwt.strategy';
import type { UsersService } from '../users/users.service';

describe('JWT strategy algorithm and signature admission', () => {
  const secret = randomBytes(64).toString('base64url');
  const owner = 'aabbccddeeff001122334455';
  const payload = { sub: owner, email: 'synthetic@example.invalid' };
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });

  function admitted(token?: string): Promise<boolean> {
    const users = {
      findById: jest.fn((id: string) =>
        Promise.resolve(id === owner ? { _id: owner } : null),
      ),
    } as unknown as UsersService;
    const strategy = new JwtStrategy(
      new ConfigService({ JWT_SECRET: secret }),
      users,
    );
    return new Promise<boolean>((resolve, reject) => {
      strategy.success = () => resolve(true);
      strategy.fail = () => resolve(false);
      strategy.error = (error: Error) => {
        if (error instanceof UnauthorizedException) resolve(false);
        else reject(new Error('Unexpected verifier failure'));
      };
      strategy.authenticate({
        headers: token ? { authorization: `Bearer ${token}` } : {},
      } as Request);
    });
  }

  it.each([
    ['HS256', true],
    ['HS384', false],
    ['HS512', false],
  ] as const)(
    'permits only the issued HS256 algorithm: %s',
    async (algorithm, expected) => {
      const token = sign(payload, secret, { algorithm, expiresIn: '7d' });
      expect(await admitted(token)).toBe(expected);
    },
  );

  it.each(['none', 'RS256'] as const)(
    'rejects %s despite a valid token for that algorithm',
    async (algorithm) => {
      const token =
        algorithm === 'none'
          ? sign(payload, null, { algorithm: 'none', expiresIn: '7d' })
          : sign(payload, rsa.privateKey, {
              algorithm: 'RS256',
              expiresIn: '7d',
            });
      expect(await admitted(token)).toBe(false);
    },
  );

  it('rejects a valid signature from a different key', async () => {
    const otherKey = randomBytes(64).toString('base64url');
    expect(
      await admitted(sign(payload, otherKey, { algorithm: 'HS256' })),
    ).toBe(false);
  });

  it('rejects an expired token', async () => {
    expect(await admitted(sign(payload, secret, { expiresIn: -1 }))).toBe(
      false,
    );
  });

  it('requires a bearer token and an existing valid subject', async () => {
    expect(await admitted()).toBe(false);
    expect(await admitted(sign({ sub: 'invalid' }, secret))).toBe(false);
    expect(
      await admitted(sign({ sub: 'ffffffffffffffffffffffff' }, secret)),
    ).toBe(false);
  });
});
