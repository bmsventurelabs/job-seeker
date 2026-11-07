import { decodeIdToken, Google } from 'arctic';

export interface GoogleIdentity {
  sub: string;
  email: string;
  emailVerified: boolean;
  name?: string;
  picture?: string;
}

/** Google sign-in, behind an interface so tests can stand in for Google. */
export interface GoogleAuth {
  authorizationUrl(state: string, codeVerifier: string): URL;
  /** Exchanges the callback's code (with Google's own PKCE verifier) for the signed-in identity. */
  identify(code: string, codeVerifier: string): Promise<GoogleIdentity>;
}

export function googleAuth(clientId: string, clientSecret: string, redirectUri: string): GoogleAuth {
  const google = new Google(clientId, clientSecret, redirectUri);
  return {
    authorizationUrl(state, codeVerifier) {
      const url = google.createAuthorizationURL(state, codeVerifier, ['openid', 'email', 'profile']);
      url.searchParams.set('prompt', 'select_account');
      return url;
    },
    async identify(code, codeVerifier) {
      const tokens = await google.validateAuthorizationCode(code, codeVerifier);
      // Straight from Google's token endpoint over TLS, so the ID token's signature needn't be checked
      // (OpenID Connect Core 3.1.3.7).
      const claims = decodeIdToken(tokens.idToken()) as Record<string, unknown>;
      if (typeof claims.sub !== 'string' || typeof claims.email !== 'string') {
        throw new Error('Google ID token without sub or email');
      }
      return {
        sub: claims.sub,
        email: claims.email,
        emailVerified: claims.email_verified === true,
        name: typeof claims.name === 'string' ? claims.name : undefined,
        picture: typeof claims.picture === 'string' ? claims.picture : undefined,
      };
    },
  };
}
