import type { ErrorResponse } from '@job-crawler/contracts';
import { rateLimit } from 'express-rate-limit';

/** Per-IP limits (req.ip, from Caddy's X-Forwarded-For with trust proxy 1). Counts are kept in memory: one replica. */
export function perIp(limit: number, windowMinutes: number) {
  return rateLimit({
    windowMs: windowMinutes * 60_000,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (_req, res) => {
      const body: ErrorResponse = { error: { code: 'rate_limited', message: 'Too many requests, try again later' } };
      res.status(429).json(body);
    },
  });
}
