import { describe, expect, it } from 'vitest';
import { hashSecret, pkceChallenge, randomToken, safeEqual, sixDigitCode, verifierMatches } from './crypto';
import { AccessTokens, makeRefreshToken, parseRefreshToken } from './tokens';

describe('auth crypto', () => {
  it('pkceChallenge is S256 (RFC 7636 appendix B)', () => {
    expect(pkceChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe(
      'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    );
    expect(
      verifierMatches('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk', 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM'),
    ).toBe(true);
    expect(verifierMatches('x'.repeat(43), 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM')).toBe(false);
  });

  it('random tokens and codes have the right shape', () => {
    expect(randomToken()).toMatch(/^[\w-]{43}$/);
    expect(randomToken()).not.toBe(randomToken());
    for (let i = 0; i < 100; i++) expect(sixDigitCode()).toMatch(/^\d{6}$/);
  });

  it('hashSecret is stable hex and safeEqual compares exactly', () => {
    expect(hashSecret('a')).toMatch(/^[0-9a-f]{64}$/);
    expect(hashSecret('a')).toBe(hashSecret('a'));
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
  });
});

describe('tokens', () => {
  const tokens = new AccessTokens('s'.repeat(32), 'https://api.test');
  const claims = { userId: '6f1c1a8e-8a52-4c39-9a52-3c3b8f0a6e11', sessionId: '0b7d2f0c-1e3a-4f6b-8c9d-0a1b2c3d4e5f' };

  it('an access token verifies to its claims', async () => {
    expect(await tokens.verify(await tokens.sign(claims))).toEqual(claims);
  });

  it('expired, wrong-audience, wrong-key and junk tokens are null', async () => {
    const issued = new Date('2026-01-01T00:00:00Z');
    const token = await tokens.sign(claims, issued);
    expect(await tokens.verify(token, new Date(issued.getTime() + 14 * 60_000))).toEqual(claims);
    expect(await tokens.verify(token, new Date(issued.getTime() + 16 * 60_000))).toBeNull();
    expect(await new AccessTokens('s'.repeat(32), 'https://other.test').verify(await tokens.sign(claims))).toBeNull();
    expect(await new AccessTokens('t'.repeat(32), 'https://api.test').verify(await tokens.sign(claims))).toBeNull();
    expect(await tokens.verify('not.a.jwt')).toBeNull();
  });

  it('refresh tokens round-trip and junk is rejected', () => {
    const { token, secret } = makeRefreshToken(claims.sessionId);
    expect(parseRefreshToken(token)).toEqual({ sessionId: claims.sessionId, secret });
    expect(parseRefreshToken('nope')).toBeNull();
    expect(parseRefreshToken(`not-a-uuid.${secret}`)).toBeNull();
    expect(parseRefreshToken(`${claims.sessionId}.short`)).toBeNull();
  });
});
