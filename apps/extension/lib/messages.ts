import type { MeResponse, PingResult } from '@job-seeker/contracts';

// The panel asks; the service worker answers. The panel never sees a token and never calls the api itself.
export interface Requests {
  'session.get': MeResponse | null;
  'session.signIn': MeResponse;
  'session.signOut': null;
  'mastra.ping': PingResult;
}
export type RequestType = keyof Requests;

export type ErrorCode = 'signed_out' | 'cancelled' | 'unreachable' | 'failed';
export type Reply<T> = { ok: true; data: T } | { ok: false; code: ErrorCode; message: string };
