import {
  checkCvFileName,
  CreateProfileRequest,
  CvTextRequest,
  CvUploadedRequest,
  CvUploadRequest,
  type CvFileResponse,
  type CvUploadResponse,
  EMPTY_PROFILE_DATA,
  type JobData,
  type JobName,
  MAX_CV_BYTES,
  PASTED_CV_FILE_NAME,
  type Profile,
  ProfileId,
  type ProfileList,
  UpdateProfileRequest,
} from '@job-crawler/contracts';
import { missingFields } from '@job-crawler/core';
import { type Db, schema } from '@job-crawler/db';
import type { Storage } from '@job-crawler/storage';
import { and, asc, eq, sql } from 'drizzle-orm';
import { Router } from 'express';
import { coverLetterPrefix } from '../cover-letters/routes';
import { checkProfileLimit } from '../billing/limits';
import { HttpError } from '../errors';

const { profiles, users } = schema;

// Everything a route returns or checks: the vector stays out, it is large and only the worker needs it.
const columns = {
  id: profiles.id,
  userId: profiles.userId,
  name: profiles.name,
  isActive: profiles.isActive,
  data: profiles.data,
  missing: profiles.missing,
  cvFilePath: profiles.cvFilePath,
  cvFileName: profiles.cvFileName,
  parseStatus: profiles.parseStatus,
  parseError: profiles.parseError,
  embedded: sql<boolean>`${profiles.embedding} is not null`,
  createdAt: profiles.createdAt,
  updatedAt: profiles.updatedAt,
};
type Row = Omit<typeof profiles.$inferSelect, 'embedding'> & { embedded: boolean };

const toProfile = (row: Row): Profile => ({
  id: row.id,
  name: row.name,
  isActive: row.isActive,
  data: row.data,
  missing: row.missing,
  cvFileName: row.cvFileName,
  parseStatus: row.parseStatus,
  parseError: row.parseError,
  embedded: row.embedded,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

// Another user's profile is "not found", not "forbidden": ids don't reveal what exists.
const missing = () => new HttpError(404, 'not_found', 'No such profile');
const noBucket = () => new HttpError(503, 'unavailable', 'CV uploads are not set up on the server');

/** Files are PUT as opaque bytes: the bucket never serves them as a web page. */
const UPLOAD_TYPE = 'application/octet-stream';
/** One object per profile, so a new CV replaces the old one only once it has arrived. */
const cvKey = (userId: string, profileId: string) => `cv/${userId}/${profileId}/cv`;
/** Longer than any parse can run with its retries; past this the worker is taken to have died on it. */
const STUCK_AFTER_MS = 60 * 60 * 1000;
/** Long enough to read it once, straight after asking. */
const CV_FILE_LINK_SECONDS = 120;

export interface ProfileDeps {
  db: Db;
  storage?: Storage;
  sendJob<N extends JobName>(name: N, data: JobData<N>): Promise<string | null>;
  now?: () => Date;
}

/**
 * /profiles. Mounted after requireAuth; every query is scoped to the signed-in user. Files go straight to the bucket
 * through a presigned PUT, then the worker reads and parses them.
 */
export function profileRoutes({ db, storage, sendJob, now = () => new Date() }: ProfileDeps): Router {
  const router = Router();
  const userOf = (req: { auth?: { userId: string } }) => req.auth!.userId;

  const owned = (id: string, userId: string) => and(eq(profiles.id, id), eq(profiles.userId, userId));

  async function ownProfile(req: { auth?: { userId: string }; params: Record<string, unknown> }): Promise<Row> {
    const id = ProfileId.safeParse(req.params['id']);
    if (!id.success) throw missing();
    const [row] = await db
      .select(columns)
      .from(profiles)
      .where(owned(id.data, userOf(req)));
    if (!row) throw missing();
    return row;
  }

  const parsing = (row: Row) =>
    (row.parseStatus === 'pending' || row.parseStatus === 'parsing') &&
    now().getTime() - row.updatedAt.getTime() < STUCK_AFTER_MS;

  function notWhileParsing(row: Row) {
    if (parsing(row)) throw new HttpError(409, 'conflict', 'This profile is still being read from its CV');
  }

  /** Marks the CV as queued and queues it. */
  async function startParse(row: Row, cvFilePath: string, cvFileName: string): Promise<Row> {
    const [queued] = await db
      .update(profiles)
      .set({ cvFilePath, cvFileName, parseStatus: 'pending', parseError: null })
      .where(eq(profiles.id, row.id))
      .returning(columns);
    try {
      await sendJob('cv.parse', { profileId: row.id });
    } catch (err) {
      await db
        .update(profiles)
        .set({ parseStatus: 'failed', parseError: 'Something went wrong. Please try again.' })
        .where(eq(profiles.id, row.id));
      throw err;
    }
    return queued!;
  }

  router.get('/profiles', async (req, res) => {
    const rows = await db
      .select(columns)
      .from(profiles)
      .where(eq(profiles.userId, userOf(req)))
      .orderBy(asc(profiles.createdAt), asc(profiles.id));
    const body: ProfileList = { profiles: rows.map(toProfile) };
    res.json(body);
  });

  router.post('/profiles', async (req, res) => {
    const input = CreateProfileRequest.parse(req.body);
    const userId = userOf(req);
    await checkProfileLimit(db, userId);
    const row = await db.transaction(async (tx) => {
      // One at a time per user, so "exactly one active" holds.
      await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update');
      const [active] = await tx
        .select({ id: profiles.id })
        .from(profiles)
        .where(and(eq(profiles.userId, userId), eq(profiles.isActive, true)));
      const [created] = await tx
        .insert(profiles)
        .values({
          userId,
          name: input.name,
          isActive: !active,
          data: EMPTY_PROFILE_DATA,
          missing: missingFields(EMPTY_PROFILE_DATA),
        })
        .returning(columns);
      return created!;
    });
    res.status(201).json(toProfile(row));
  });

  router.get('/profiles/:id', async (req, res) => {
    res.json(toProfile(await ownProfile(req)));
  });

  // Saving what the person reviewed. New data means a new vector, so the old one goes until the worker has made it.
  router.patch('/profiles/:id', async (req, res) => {
    const row = await ownProfile(req);
    const input = UpdateProfileRequest.parse(req.body);
    if (input.data) notWhileParsing(row);
    const [updated] = await db
      .update(profiles)
      .set({
        ...(input.name === undefined ? {} : { name: input.name }),
        ...(input.data === undefined ? {} : { data: input.data, missing: missingFields(input.data), embedding: null }),
      })
      .where(eq(profiles.id, row.id))
      .returning(columns);
    if (input.data) await sendJob('profile.embed', { profileId: row.id });
    res.json(toProfile(updated!));
  });

  router.post('/profiles/:id/activate', async (req, res) => {
    const row = await ownProfile(req);
    const activated = await db.transaction(async (tx) => {
      await tx.select({ id: users.id }).from(users).where(eq(users.id, row.userId)).for('update');
      await tx
        .update(profiles)
        .set({ isActive: false })
        .where(and(eq(profiles.userId, row.userId), eq(profiles.isActive, true)));
      const [updated] = await tx
        .update(profiles)
        .set({ isActive: true })
        .where(owned(row.id, row.userId))
        .returning(columns);
      return updated;
    });
    // Deleted between the two queries.
    if (!activated) throw missing();
    res.json(toProfile(activated));
  });

  router.delete('/profiles/:id', async (req, res) => {
    const row = await ownProfile(req);
    await db.transaction(async (tx) => {
      await tx.select({ id: users.id }).from(users).where(eq(users.id, row.userId)).for('update');
      const [deleted] = await tx
        .delete(profiles)
        .where(owned(row.id, row.userId))
        .returning({ isActive: profiles.isActive });
      if (!deleted?.isActive) return;
      // The oldest one left takes over.
      const [next] = await tx
        .select({ id: profiles.id })
        .from(profiles)
        .where(eq(profiles.userId, row.userId))
        .orderBy(asc(profiles.createdAt), asc(profiles.id))
        .limit(1);
      if (next) await tx.update(profiles).set({ isActive: true }).where(eq(profiles.id, next.id));
    });
    if (row.cvFilePath && storage) await storage.delete(row.cvFilePath);
    if (storage) await storage.deletePrefix(coverLetterPrefix(row.userId, row.id));
    res.status(204).end();
  });

  // A file: an upload URL now; the worker starts once the extension says the upload is done.
  router.post('/profiles/:id/cv', async (req, res) => {
    if (!storage) throw noBucket();
    const row = await ownProfile(req);
    const input = CvUploadRequest.parse(req.body);
    const problem = checkCvFileName(input.fileName);
    if (problem) throw new HttpError(400, 'invalid_request', problem);
    notWhileParsing(row);
    const body: CvUploadResponse = {
      // The declared size is signed: a bigger (or different) file is refused by the bucket.
      url: await storage.presignPut(cvKey(row.userId, row.id), { contentType: UPLOAD_TYPE, contentLength: input.size }),
      contentType: UPLOAD_TYPE,
    };
    res.status(201).json(body);
  });

  router.post('/profiles/:id/cv/uploaded', async (req, res) => {
    if (!storage) throw noBucket();
    const row = await ownProfile(req);
    const { fileName } = CvUploadedRequest.parse(req.body);
    const problem = checkCvFileName(fileName);
    if (problem) throw new HttpError(400, 'invalid_request', problem);
    notWhileParsing(row);
    const key = cvKey(row.userId, row.id);
    const object = await storage.head(key);
    if (!object || object.size === 0) throw new HttpError(400, 'invalid_request', 'The upload did not arrive');
    if (object.size > MAX_CV_BYTES) {
      await storage.delete(key);
      throw new HttpError(400, 'invalid_request', 'Too large (the limit is 10 MB)');
    }
    res.status(202).json(toProfile(await startParse(row, key, fileName)));
  });

  // The CV file, for autofill to attach to a form: a short-lived link the extension reads straight from the bucket.
  router.get('/profiles/:id/cv/file', async (req, res) => {
    if (!storage) throw noBucket();
    const row = await ownProfile(req);
    if (!row.cvFilePath || !row.cvFileName || row.cvFileName === PASTED_CV_FILE_NAME) {
      throw new HttpError(404, 'not_found', 'This profile has no CV file');
    }
    const body: CvFileResponse = {
      url: await storage.presignGet(row.cvFilePath, { expiresIn: CV_FILE_LINK_SECONDS }),
      fileName: row.cvFileName,
    };
    res.json(body);
  });

  // Pasted text takes the file's path from here on: the worker reads it from the bucket, the job carries only the id.
  router.post('/profiles/:id/cv/text', async (req, res) => {
    if (!storage) throw noBucket();
    const row = await ownProfile(req);
    const { text } = CvTextRequest.parse(req.body);
    notWhileParsing(row);
    const key = cvKey(row.userId, row.id);
    await storage.put(key, text, { contentType: UPLOAD_TYPE });
    res.status(202).json(toProfile(await startParse(row, key, PASTED_CV_FILE_NAME)));
  });

  return router;
}
