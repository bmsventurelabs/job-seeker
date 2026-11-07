import { z } from 'zod';

// GET /healthz: 200 when the service and its database are up, 503 otherwise (the deploy check in deploy/deploy.sh).
export const HealthResponse = z.object({
  ok: z.boolean(),
  service: z.string(),
  version: z.string(),
  db: z.enum(['ok', 'down']),
});
export type HealthResponse = z.infer<typeof HealthResponse>;
