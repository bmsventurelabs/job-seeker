// Mastra's Express integration, behind the api's own sign-in check (app.ts mounts this after requireAuth).
import type { Mastra } from '@mastra/core/mastra';
import { MastraServer } from '@mastra/express';
import express, { type RequestHandler } from 'express';
import { notFound } from '../errors';
import { USER_ID } from '.';

/**
 * Mastra's built-in routes list every workflow and read every user's runs, which can't honour "every route checks
 * that the signed-in user owns the row". So only what's listed here is reachable; each phase adds its own, with
 * its ownership check.
 */
const ALLOWED = new Set(['POST /workflows/ping/start-async']);

const onlyAllowed: RequestHandler = (req, res, next) => {
  if (ALLOWED.has(`${req.method} ${req.path}`)) next();
  else notFound(req, res, next);
};

/** Mastra builds its request context from what the client sends, so the signed-in user is set after that. */
class SignedInMastraServer extends MastraServer {
  override createContextMiddleware() {
    const build = super.createContextMiddleware();
    return async (req: express.Request, res: express.Response, next: express.NextFunction) => {
      await build(req, res, (err?: unknown) => {
        if (!err) res.locals.requestContext.set(USER_ID, req.auth!.userId);
        next(err);
      });
    };
  }
}

export async function mastraRoutes(mastra: Mastra): Promise<express.Express> {
  const app = express();
  app.use(onlyAllowed);
  await new SignedInMastraServer({ app, mastra, prefix: '' }).init();
  return app;
}
