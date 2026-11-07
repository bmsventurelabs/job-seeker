import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

/** A random secret for a link, login code or refresh token: 32 bytes, base64url. */
export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

/** Six digits, zero-padded, uniformly random. */
export function sixDigitCode(): string {
  return randomInt(0, 1_000_000).toString().padStart(6, '0');
}

/** How every secret is stored: SHA-256, hex. The secrets are random, so no salt or slow hash is needed. */
export function hashSecret(secret: string): string {
  return createHash('sha256').update(secret).digest('hex');
}

/** PKCE S256 (RFC 7636): base64url(sha256(verifier)). */
export function pkceChallenge(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url');
}

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function verifierMatches(verifier: string, challenge: string): boolean {
  return safeEqual(pkceChallenge(verifier), challenge);
}
