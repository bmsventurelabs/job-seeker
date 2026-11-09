import { z } from 'zod';

// Every non-2xx JSON response from the api has this shape.
export const ErrorResponse = z.object({
  error: z.object({
    // invalid_grant: a sign-in code, link or verifier that is wrong, used or expired (start again).
    // unauthorized: no valid access token, or a dead refresh token (sign in again).
    // consent_required: the person hasn't agreed to the current privacy policy.
    // plan_limit: past the free plan's limit; the unlimited plan has none.
    // conflict: not possible in the current state (an upload not started, parts still missing).
    code: z.enum([
      'invalid_request',
      'invalid_grant',
      'unauthorized',
      'consent_required',
      'plan_limit',
      'not_found',
      'conflict',
      'rate_limited',
      'unavailable',
      'internal',
    ]),
    message: z.string(),
    // Field-level problems for invalid_request.
    issues: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
  }),
});
export type ErrorResponse = z.infer<typeof ErrorResponse>;
