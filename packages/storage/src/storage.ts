import {
  CreateBucketCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  NotFound,
  PutBucketCorsCommand,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { z } from 'zod';

// CVs and cover letters. Garage in production (deploy/compose.yml), MinIO locally; both speak S3.
// Files move between the extension and the bucket directly through presigned URLs, never through the api.

const flag = z
  .enum(['true', 'false', '1', '0'])
  .default('false')
  .transform((v) => v === 'true' || v === '1');

/**
 * The S3_* variables. In production: endpoint, region and path style in deploy/compose.yml; bucket and
 * keys in /etc/jobcrawler/app.env (printed by deploy/garage-init.sh).
 */
export const StorageEnv = z.object({
  S3_ENDPOINT: z.url(),
  S3_REGION: z.string().default('auto'),
  S3_BUCKET: z.string().min(3),
  S3_ACCESS_KEY_ID: z.string().min(1),
  S3_SECRET_ACCESS_KEY: z.string().min(1),
  // MinIO and Garage need path-style URLs (http://host/bucket/key); most hosted S3 is virtual-hosted (bucket.host/key).
  S3_FORCE_PATH_STYLE: flag,
});
export type StorageEnv = z.infer<typeof StorageEnv>;

export interface PresignOptions {
  /** Seconds the URL stays valid. Default 15 minutes. */
  expiresIn?: number;
}

export interface Storage {
  bucket: string;
  /** A URL the client PUTs the file to. The upload must send the same Content-Type. */
  presignPut(key: string, options: PresignOptions & { contentType: string; contentLength?: number }): Promise<string>;
  /** A URL to read the file. */
  presignGet(key: string, options?: PresignOptions & { downloadName?: string }): Promise<string>;
  /** The whole object (an uploaded CV, read by the worker), or null when there is none. */
  get(key: string, options?: { maxBytes?: number }): Promise<Buffer | null>;
  /** Size and type, or null when there is no such object. */
  head(key: string): Promise<{ size: number; contentType?: string } | null>;
  /** Writes a small object from the server. */
  put(key: string, body: string | Uint8Array, options: { contentType: string }): Promise<void>;
  delete(key: string): Promise<void>;
  /** Every object whose key starts with `prefix` (a user's files on "delete my data"). */
  deletePrefix(prefix: string): Promise<number>;
  /** Creates the bucket if it doesn't exist. Local development and tests only (production: garage-init.sh). */
  ensureBucket(): Promise<void>;
  /**
   * Lets these origins (the extension's) PUT CVs and GET them back (to attach to a form) through presigned URLs.
   * Browsers ask the bucket first (CORS), and the extension's host permission covers only the api. Garage refuses every origin until this is set; MinIO allows all
   * of them and doesn't implement it.
   */
  allowBrowserAccess(origins: string[]): Promise<void>;
}

const DEFAULT_EXPIRY = 15 * 60;

export function createStorage(env: StorageEnv): Storage {
  const client = new S3Client({
    endpoint: env.S3_ENDPOINT,
    region: env.S3_REGION,
    forcePathStyle: env.S3_FORCE_PATH_STYLE,
    credentials: { accessKeyId: env.S3_ACCESS_KEY_ID, secretAccessKey: env.S3_SECRET_ACCESS_KEY },
    // Checksums only where S3 requires them. By default the SDK puts a CRC32 of the (unknown, so empty) body
    // into presigned upload URLs, and Garage checks it and refuses every upload made through one.
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
  const Bucket = env.S3_BUCKET;

  return {
    bucket: Bucket,
    presignPut: (key, { contentType, contentLength, expiresIn = DEFAULT_EXPIRY }) =>
      getSignedUrl(
        client,
        new PutObjectCommand({ Bucket, Key: key, ContentType: contentType, ContentLength: contentLength }),
        {
          expiresIn,
          // Without this the type (and the size) isn't part of the signature and anything is accepted.
          signableHeaders: new Set(contentLength === undefined ? ['content-type'] : ['content-type', 'content-length']),
        },
      ),
    presignGet: (key, { expiresIn = DEFAULT_EXPIRY, downloadName } = {}) =>
      getSignedUrl(
        client,
        new GetObjectCommand({
          Bucket,
          Key: key,
          ResponseContentDisposition: downloadName
            ? `attachment; filename*=UTF-8''${encodeURIComponent(downloadName)}`
            : undefined,
        }),
        { expiresIn },
      ),
    async get(key, { maxBytes = Infinity } = {}) {
      try {
        const res = await client.send(new GetObjectCommand({ Bucket, Key: key }));
        if ((res.ContentLength ?? 0) > maxBytes) throw new Error(`object is larger than ${maxBytes} bytes`);
        return Buffer.from(await res.Body!.transformToByteArray());
      } catch (err) {
        if (isNotFound(err) || (err instanceof S3ServiceException && err.name === 'NoSuchKey')) return null;
        throw err;
      }
    },
    async head(key) {
      try {
        const res = await client.send(new HeadObjectCommand({ Bucket, Key: key }));
        return { size: res.ContentLength ?? 0, contentType: res.ContentType };
      } catch (err) {
        if (isNotFound(err)) return null;
        throw err;
      }
    },
    async put(key, body, { contentType }) {
      await client.send(new PutObjectCommand({ Bucket, Key: key, Body: body, ContentType: contentType }));
    },
    async delete(key) {
      await client.send(new DeleteObjectCommand({ Bucket, Key: key }));
    },
    async deletePrefix(prefix) {
      if (!prefix) throw new Error('deletePrefix needs a prefix');
      let deleted = 0;
      let token: string | undefined;
      do {
        const page = await client.send(new ListObjectsV2Command({ Bucket, Prefix: prefix, ContinuationToken: token }));
        const keys = (page.Contents ?? []).map((o) => ({ Key: o.Key! }));
        if (keys.length) {
          await client.send(new DeleteObjectsCommand({ Bucket, Delete: { Objects: keys, Quiet: true } }));
          deleted += keys.length;
        }
        token = page.IsTruncated ? page.NextContinuationToken : undefined;
      } while (token);
      return deleted;
    },
    async ensureBucket() {
      try {
        await client.send(new HeadBucketCommand({ Bucket }));
      } catch (err) {
        if (!isNotFound(err)) throw err;
        await client.send(new CreateBucketCommand({ Bucket }));
      }
    },
    async allowBrowserAccess(origins) {
      await client.send(
        new PutBucketCorsCommand({
          Bucket,
          CORSConfiguration: {
            CORSRules: [
              {
                AllowedOrigins: origins,
                AllowedMethods: ['PUT', 'GET'],
                AllowedHeaders: ['content-type'],
                MaxAgeSeconds: 3600,
              },
            ],
          },
        }),
      );
    },
  };
}

function isNotFound(err: unknown): boolean {
  return err instanceof NotFound || (err instanceof S3ServiceException && err.$metadata.httpStatusCode === 404);
}
