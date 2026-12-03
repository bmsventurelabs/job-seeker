import { randomUUID } from 'node:crypto';
import { ConsentRequest, type HealthResponse, type MeResponse, PRIVACY_POLICY_VERSION } from '@job-crawler/contracts';
import { schema } from '@job-crawler/db';
import { eq } from 'drizzle-orm';
import express from 'express';
import helmet from 'helmet';
import type { Logger } from 'pino';
import { pinoHttp } from 'pino-http';
import { type ApplicationDeps, applicationRoutes } from './applications/routes';
import { type AutofillRouteDeps, autofillRoutes } from './autofill/routes';
import { type BillingDeps, billingPublicRoutes, billingRoutes } from './billing/routes';
import { type CoverLetterDeps, coverLetterRoutes } from './cover-letters/routes';
import { requireAuth } from './auth/require-auth';
import { type AuthDeps, authRoutes } from './auth/routes';
import { errorHandler, HttpError, notFound } from './errors';
import { type JobDeps, jobRoutes } from './jobs/routes';
import { type ProfileDeps, profileRoutes } from './profiles/routes';
import { type SettingsDeps, settingsRoutes } from './settings/routes';

export interface AppDeps {
  logger: Logger;
  version: string;
  /** True when the database answers. */
  checkDb(): Promise<boolean>;
  /** Sign-in and everything behind it. Absent only in tests of the bare app. */
  auth?: AuthDeps;
  /** Mastra's routes (mastra/routes.ts), mounted behind sign-in at /mastra. */
  mastra?: express.Express;
  /** /profiles and CV uploads, behind sign-in. */
  profiles?: ProfileDeps;
  /** /profiles/:id/jobs, behind sign-in. */
  jobs?: JobDeps;
  /** /profiles/:id/autofill and its answers, behind sign-in. */
  autofill?: AutofillRouteDeps;
  /** /profiles/:id/cover-letter, behind sign-in. */
  coverLetters?: CoverLetterDeps;
  /** /applications, the tracker, behind sign-in. */
  applications?: ApplicationDeps;
  /** /settings, /alerts and DELETE /me (delete my data), behind sign-in. */
  settings?: SettingsDeps;
  /** The unlimited plan: /billing behind sign-in, and the checkout pages and PayFast's notifications before it. */
  billing?: BillingDeps;
}

// Accept the caller's request id (Caddy and Cloudflare don't add one) only if it looks like an id.
const REQUEST_ID = /^[\w-]{8,64}$/;

// Request logs never carry a secret. Query strings hold Google's code and state; headers hold bearer tokens and the
// Google state cookie (with the PKCE verifier); redirects to the extension hold login codes. So the path is logged
// without its query, and these headers as "[redacted]".
const SECRET_HEADERS = ['authorization', 'cookie', 'set-cookie', 'location'];

function redactHeaders(headers: Record<string, unknown> | undefined) {
  if (!headers) return headers;
  const safe = { ...headers };
  for (const name of SECRET_HEADERS) if (name in safe) safe[name] = '[redacted]';
  return safe;
}

const logSerializers = {
  req: (req: { url?: string; query?: unknown; headers?: Record<string, unknown> }) => ({
    ...req,
    url: req.url?.split('?')[0],
    query: undefined,
    headers: redactHeaders(req.headers),
  }),
  res: (res: { headers?: Record<string, unknown> }) => ({ ...res, headers: redactHeaders(res.headers) }),
};

export function createApp({
  logger,
  version,
  checkDb,
  auth,
  mastra,
  profiles,
  jobs,
  autofill,
  coverLetters,
  applications,
  settings,
  billing,
}: AppDeps): express.Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1); // Caddy sets X-Forwarded-For to the visitor's address (deploy/Caddyfile)
  // No CORS middleware on purpose: the only client is the extension's service worker, which has host permission.
  app.use(helmet());

  app.get('/healthz', async (_req, res) => {
    const dbUp = await checkDb();
    const body: HealthResponse = { ok: dbUp, service: 'api', version, db: dbUp ? 'ok' : 'down' };
    res.status(dbUp ? 200 : 503).json(body);
  });

  // Registered after /healthz: Docker checks it every few seconds, which would bury real requests in the log.
  app.use(
    pinoHttp({
      logger,
      serializers: logSerializers,
      genReqId: (req, res) => {
        const given = req.headers['x-request-id'];
        const id = typeof given === 'string' && REQUEST_ID.test(given) ? given : randomUUID();
        res.setHeader('X-Request-Id', id);
        return id;
      },
    }),
  );
  app.use(express.json({ limit: '1mb' }));

  if (billing) app.use(billingPublicRoutes(billing));

  if (auth) {
    const { router, tokens, store } = authRoutes(auth);
    app.use(router);

    // Everything from here on needs a signed-in user.
    app.use(requireAuth(tokens));

    app.get('/me', async (req, res) => {
      const user = await store.getUser(req.auth!.userId);
      if (!user) throw new HttpError(401, 'unauthorized', 'Sign in again');
      const body: MeResponse = {
        id: user.id,
        email: user.email,
        name: user.name,
        avatarUrl: user.avatarUrl,
        consented: user.privacyPolicyVersion === PRIVACY_POLICY_VERSION,
      };
      res.json(body);
    });

    app.post('/me/consent', async (req, res) => {
      const { version } = ConsentRequest.parse(req.body);
      await auth.db
        .update(schema.users)
        .set({ privacyConsentAt: new Date(), privacyPolicyVersion: version })
        .where(eq(schema.users.id, req.auth!.userId));
      res.status(204).end();
    });

    // Until the person has agreed to the privacy policy, nothing of theirs is stored or sent to the AI.
    app.use(async (req, _res, next) => {
      // Delete my data needs no consent: someone who won't agree can still leave.
      if (req.method === 'DELETE' && req.path === '/me') return next();
      const user = await store.getUser(req.auth!.userId);
      if (!user) throw new HttpError(401, 'unauthorized', 'Sign in again');
      if (user.privacyPolicyVersion !== PRIVACY_POLICY_VERSION) {
        throw new HttpError(403, 'consent_required', 'Agree to the privacy policy first.');
      }
      next();
    });

    if (profiles) app.use(profileRoutes(profiles));
    if (jobs) app.use(jobRoutes(jobs));
    if (autofill) app.use(autofillRoutes(autofill));
    if (coverLetters) app.use(coverLetterRoutes(coverLetters));
    if (applications) app.use(applicationRoutes(applications));
    if (settings) app.use(settingsRoutes(settings));
    if (billing) app.use(billingRoutes(billing));
    if (mastra) app.use('/mastra', mastra);
  }

  app.use(notFound);
  app.use(errorHandler);
  return app;
}
