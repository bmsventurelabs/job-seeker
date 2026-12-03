import type { ErrorResponse } from '@job-crawler/contracts';
import type { ErrorRequestHandler, RequestHandler } from 'express';
import { ZodError } from 'zod';

/** An error with a status and code the client should see, thrown from a handler. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorResponse['error']['code'],
    message: string,
  ) {
    super(message);
  }
}

export const notFound: RequestHandler = (_req, res) => {
  const body: ErrorResponse = { error: { code: 'not_found', message: 'Not found' } };
  res.status(404).json(body);
};

/**
 * Last middleware. Express 5 sends errors thrown in async handlers here. A ZodError (validated input)
 * or a body-parser error is the client's fault (400); anything else is logged and hidden (500).
 */
export const errorHandler: ErrorRequestHandler = (err, req, res, next) => {
  if (res.headersSent) return next(err);
  let status = 500;
  let body: ErrorResponse = { error: { code: 'internal', message: 'Internal error' } };

  if (err instanceof HttpError) {
    status = err.status;
    body = { error: { code: err.code, message: err.message } };
  } else if (err instanceof ZodError) {
    status = 400;
    body = {
      error: {
        code: 'invalid_request',
        message: 'Invalid request',
        issues: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      },
    };
  } else if (isClientError(err)) {
    status = err.status;
    body = { error: { code: 'invalid_request', message: err.expose ? err.message : 'Invalid request' } };
  } else {
    req.log.error({ err }, 'request failed');
  }
  res.status(status).json(body);
};

// body-parser and other http-errors style errors carry their own 4xx status.
function isClientError(err: unknown): err is { status: number; expose?: boolean; message: string } {
  const status = (err as { status?: unknown } | null)?.status;
  return typeof status === 'number' && status >= 400 && status < 500;
}
