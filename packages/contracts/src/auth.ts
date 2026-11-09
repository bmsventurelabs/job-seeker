import { z } from 'zod';

// Sign-in. The extension makes a PKCE verifier and challenge = base64url(sha256(verifier)), signs in through
// chrome.identity.launchWebAuthFlow, gets a one-time code back on its chromiumapp.org address, and exchanges it.

/** RFC 7636: 43–128 unreserved characters. */
export const PkceVerifier = z.string().regex(/^[\w.~-]{43,128}$/);
/** base64url of a SHA-256: 43 characters, no padding. */
export const PkceChallenge = z.string().regex(/^[\w-]{43}$/);
/** A Chrome extension id: 32 letters a–p. */
export const ExtensionId = z.string().regex(/^[a-p]{32}$/);
export const Email = z.string().trim().toLowerCase().pipe(z.email().max(254));

export const GoogleStartQuery = z.object({ challenge: PkceChallenge, extension: ExtensionId });

export const ExchangeRequest = z.object({
  code: z.string().min(1).max(100),
  verifier: PkceVerifier,
  deviceName: z.string().max(100).optional(),
});

export const RefreshRequest = z.object({ refreshToken: z.string().min(1).max(200) });
export const LogoutRequest = RefreshRequest;

export const TokenResponse = z.object({
  accessToken: z.string(),
  /** Seconds until the access token expires. */
  expiresIn: z.number().int(),
  /** Rotates on every refresh; the one used is dead. */
  refreshToken: z.string(),
});
export type TokenResponse = z.infer<typeof TokenResponse>;

/** The privacy policy's date. A new version is agreed to again. */
export const PRIVACY_POLICY_VERSION = '2026-11-09';

export const MeResponse = z.object({
  id: z.uuid(),
  email: z.string(),
  name: z.string().nullable(),
  avatarUrl: z.string().nullable(),
  /** Agreed to this version of the privacy policy. Nothing else works until they have. */
  consented: z.boolean(),
});

/** POST /me/consent: agreeing to the privacy policy, transfer abroad included. */
export const ConsentRequest = z.object({ version: z.literal(PRIVACY_POLICY_VERSION) });
export type MeResponse = z.infer<typeof MeResponse>;
