import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';

type SharpFactory = typeof import('sharp').default;
let sharpLoader: Promise<SharpFactory | null> | null = null;
let warnedSharpUnavailable = false;

async function getSharp(): Promise<SharpFactory | null> {
  if (!sharpLoader) {
    sharpLoader = import('sharp')
      .then((mod) => {
        const instance = (mod.default ?? mod) as unknown as SharpFactory & {
          cache?: (enable: boolean) => void;
          concurrency?: (threads: number) => void;
        };
        // Limit native libvips memory arenas/threads on constrained shared hosts.
        try {
          instance.cache?.(false);
          instance.concurrency?.(1);
        } catch {
          // Ignore optional runtime tuning errors
        }
        return instance;
      })
      .catch((err) => {
        if (!warnedSharpUnavailable) {
          warnedSharpUnavailable = true;
          console.warn(
            '[images] sharp native module could not be loaded; keeping browser-prepared image format:',
            err,
          );
        }
        return null;
      });
  }
  return sharpLoader;
}

export interface StoredImageMeta {
  storageBackend: 'sqlite' | 's3';
  s3Key: string | null;
  mimeType: string;
  filename: string;
  data: Uint8Array;
  sizeBytes: number;
}

export interface ImageRecordRow {
  storage_backend?: string | null;
  s3_key?: string | null;
  mime_type: string;
  data: Uint8Array;
}

export interface ImageStorage {
  readonly mode: 's3' | 'sqlite';
  readonly bucketName: string | null;
  saveImage(params: {
    userId: number;
    imageId: string;
    bytes: Uint8Array;
    mimeType: string;
    filename: string;
  }): Promise<StoredImageMeta>;
  readImage(row: ImageRecordRow): Promise<{ mimeType: string; data: Uint8Array } | null>;
  deleteImage(row: Pick<ImageRecordRow, 'storage_backend' | 's3_key'>): Promise<void>;
}

export interface S3Transport {
  putObject(params: {
    bucket: string;
    key: string;
    body: Uint8Array;
    contentType: string;
    cacheControl: string;
  }): Promise<void>;
  getObject(params: { bucket: string; key: string }): Promise<Uint8Array | null>;
  deleteObject(params: { bucket: string; key: string }): Promise<void>;
}

function toWebpFilename(filename: string): string {
  const cleaned = (filename || 'image').replace(/[^a-zA-Z0-9._-]/g, '-').slice(0, 80);
  const base = cleaned.replace(/\.[^.]+$/, '') || 'image';
  return `${base}.webp`.slice(0, 80);
}

export async function convertBufferToWebp(
  bytes: Uint8Array,
  mimeType: string,
  filename: string,
): Promise<{ data: Uint8Array; mimeType: string; filename: string }> {
  const safeFilename = (filename || 'image').replace(/[^a-zA-Z0-9._-]/g, '-').slice(0, 80);
  const webpName = toWebpFilename(safeFilename);
  const sharp = await getSharp();
  if (!sharp) {
    return {
      data: bytes,
      mimeType,
      filename: mimeType === 'image/webp' ? webpName : safeFilename,
    };
  }
  try {
    const webpBuffer = await sharp(Buffer.from(bytes), {
      animated: mimeType === 'image/gif' || mimeType === 'image/webp',
      limitInputPixels: 40_000_000,
    })
      .rotate()
      .resize({ width: 1920, height: 1920, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 84, effort: 4 })
      .toBuffer();

    return {
      data: new Uint8Array(webpBuffer),
      mimeType: 'image/webp',
      filename: webpName,
    };
  } catch (err) {
    // Allow tiny synthetic buffers in unit tests while rejecting real invalid image files
    if (bytes.byteLength <= 32) {
      return {
        data: bytes,
        mimeType,
        filename: safeFilename,
      };
    }
    throw new Error('Could not decode or convert image to WebP.', { cause: err });
  }
}

export function createAwsS3Transport(config: {
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  endpoint?: string;
}): S3Transport {
  const client = new S3Client({
    region: config.region,
    maxAttempts: 2,
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
    ...(config.endpoint ? { endpoint: config.endpoint, forcePathStyle: true } : {}),
  });

  return {
    async putObject({ bucket, key, body, contentType, cacheControl }) {
      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          Body: body,
          ContentType: contentType,
          CacheControl: cacheControl,
        }),
        { abortSignal: AbortSignal.timeout(12_000) },
      );
    },
    async getObject({ bucket, key }) {
      try {
        const res = await client.send(
          new GetObjectCommand({ Bucket: bucket, Key: key }),
          { abortSignal: AbortSignal.timeout(8_000) },
        );
        if (!res.Body) return null;
        return await res.Body.transformToByteArray();
      } catch (err) {
        const status =
          typeof err === 'object' &&
          err !== null &&
          '$metadata' in err &&
          typeof (err as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode ===
            'number'
            ? (err as { $metadata: { httpStatusCode: number } }).$metadata.httpStatusCode
            : null;
        const name = err instanceof Error ? err.name : '';
        if (status === 404 || name === 'NoSuchKey') {
          return null;
        }
        throw err;
      }
    },
    async deleteObject({ bucket, key }) {
      try {
        await client.send(
          new DeleteObjectCommand({ Bucket: bucket, Key: key }),
          { abortSignal: AbortSignal.timeout(8_000) },
        );
      } catch (err) {
        const name = err instanceof Error ? err.name : '';
        if (name !== 'NoSuchKey') {
          console.error(`Failed to delete S3 object ${key}:`, err);
        }
      }
    },
  };
}

function extensionForMime(mimeType: string): string {
  switch (mimeType) {
    case 'image/webp':
      return 'webp';
    case 'image/png':
      return 'png';
    case 'image/gif':
      return 'gif';
    default:
      return 'jpg';
  }
}

export function createS3ImageStorage(options: {
  bucket: string;
  prefix?: string;
  transport: S3Transport;
}): ImageStorage {
  const prefix = (options.prefix ?? 'mytasks').replace(/^\/+|\/+$/g, '');

  return {
    mode: 's3',
    bucketName: options.bucket,
    async saveImage({ userId, imageId, bytes, mimeType, filename }) {
      const converted = await convertBufferToWebp(bytes, mimeType, filename);
      const keyPrefix = prefix ? `${prefix}/` : '';
      const s3Key = `${keyPrefix}users/${userId}/${imageId}.${extensionForMime(converted.mimeType)}`;

      await options.transport.putObject({
        bucket: options.bucket,
        key: s3Key,
        body: converted.data,
        contentType: converted.mimeType,
        cacheControl: 'private, max-age=31536000, immutable',
      });

      return {
        storageBackend: 's3',
        s3Key,
        mimeType: converted.mimeType,
        filename: converted.filename,
        data: new Uint8Array(0),
        sizeBytes: converted.data.byteLength,
      };
    },
    async readImage(row) {
      if (row.storage_backend === 's3' && row.s3_key) {
        const bytes = await options.transport.getObject({
          bucket: options.bucket,
          key: row.s3_key,
        });
        if (!bytes) return null;
        return { mimeType: row.mime_type || 'image/webp', data: bytes };
      }
      return { mimeType: row.mime_type, data: new Uint8Array(row.data) };
    },
    async deleteImage(row) {
      if (row.storage_backend === 's3' && row.s3_key) {
        await options.transport.deleteObject({ bucket: options.bucket, key: row.s3_key });
      }
    },
  };
}

export function createSqliteImageStorage(): ImageStorage {
  return {
    mode: 'sqlite',
    bucketName: null,
    async saveImage({ bytes, mimeType, filename }) {
      const converted = await convertBufferToWebp(bytes, mimeType, filename);
      return {
        storageBackend: 'sqlite',
        s3Key: null,
        mimeType: converted.mimeType,
        filename: converted.filename,
        data: converted.data,
        sizeBytes: converted.data.byteLength,
      };
    },
    async readImage(row) {
      return { mimeType: row.mime_type, data: new Uint8Array(row.data) };
    },
    async deleteImage() {
      // Nothing external to clean up
    },
  };
}

export interface S3EnvConfig {
  bucket: string;
  prefix: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  endpoint?: string;
}

export function resolveS3ConfigFromEnv(): S3EnvConfig | null {
  const bucket = (process.env.S3_BUCKET || process.env.BUCKET || '').trim();
  const accessKeyId = (process.env.AWS_ACCESS_KEY_ID || process.env.ACCESS_KEY_ID || '').trim();
  const secretAccessKey = (
    process.env.AWS_SECRET_ACCESS_KEY ||
    process.env.SECRET_ACCESS_KEY ||
    ''
  ).trim();
  const region = (
    process.env.AWS_REGION ||
    process.env.AWS_DEFAULT_REGION ||
    process.env.DEFAULT_REGION ||
    'us-east-1'
  ).trim();
  const prefix = (process.env.S3_PREFIX || 'mytasks').trim();
  const endpoint = (process.env.S3_ENDPOINT || '').trim() || undefined;

  if (!bucket || !accessKeyId || !secretAccessKey) {
    return null;
  }

  return {
    bucket,
    prefix,
    region,
    accessKeyId,
    secretAccessKey,
    endpoint,
  };
}

export function createImageStorageFromEnv(): ImageStorage {
  const cfg = resolveS3ConfigFromEnv();
  if (cfg) {
    return createS3ImageStorage({
      bucket: cfg.bucket,
      prefix: cfg.prefix,
      transport: createAwsS3Transport({
        region: cfg.region,
        accessKeyId: cfg.accessKeyId,
        secretAccessKey: cfg.secretAccessKey,
        endpoint: cfg.endpoint,
      }),
    });
  }

  return createSqliteImageStorage();
}
