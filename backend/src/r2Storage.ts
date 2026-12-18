import {
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

export interface ObjectStorageClient {
  createPresignedUploadUrl(params: {
    objectKey: string;
    contentType: string;
    contentLength: number;
    expiresInSeconds: number;
  }): Promise<string>;
  headObject(objectKey: string): Promise<{ exists: boolean; contentLength: number }>;
  createPresignedDownloadUrl(params: {
    objectKey: string;
    fileName: string;
    expiresInSeconds: number;
  }): Promise<string>;
  deleteObjects(objectKeys: string[]): Promise<void>;
}

export interface R2Config {
  accountId?: string;
  endpoint?: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucketName: string;
}

export function readR2ConfigFromEnv(): R2Config | null {
  const accountId = process.env.R2_ACCOUNT_ID?.trim();
  const endpoint = process.env.R2_ENDPOINT?.trim();
  const accessKeyId = process.env.R2_ACCESS_KEY_ID?.trim();
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY?.trim();
  const bucketName = process.env.R2_BUCKET_NAME?.trim();

  if ((!accountId && !endpoint) || !accessKeyId || !secretAccessKey || !bucketName) {
    return null;
  }

  return {
    accountId,
    endpoint,
    accessKeyId,
    secretAccessKey,
    bucketName,
  };
}

function buildContentDisposition(fileName: string): string {
  const asciiFallback = fileName
    .replace(/[^\x20-\x7E]/g, '_')
    .replace(/["\\]/g, '_')
    .slice(0, 180) || 'download';
  const encodedUtf8 = encodeURIComponent(fileName).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodedUtf8}`;
}

export class CloudflareR2Storage implements ObjectStorageClient {
  private readonly client: S3Client;
  private readonly bucket: string;

  constructor(config: R2Config) {
    const endpoint =
      config.endpoint || `https://${config.accountId}.r2.cloudflarestorage.com`;

    this.bucket = config.bucketName;
    this.client = new S3Client({
      region: 'auto',
      endpoint,
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
      // Disable flexible checksum headers that require extra CORS preflight headers in browsers
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
    });
  }

  public async createPresignedUploadUrl(params: {
    objectKey: string;
    contentType: string;
    contentLength: number;
    expiresInSeconds: number;
  }): Promise<string> {
    const cmd = new PutObjectCommand({
      Bucket: this.bucket,
      Key: params.objectKey,
      ContentType: params.contentType,
      ContentLength: params.contentLength,
    });

    return getSignedUrl(this.client, cmd, { expiresIn: params.expiresInSeconds });
  }

  public async headObject(objectKey: string): Promise<{ exists: boolean; contentLength: number }> {
    try {
      const res = await this.client.send(
        new HeadObjectCommand({
          Bucket: this.bucket,
          Key: objectKey,
        }),
      );
      return {
        exists: true,
        contentLength: Number(res.ContentLength ?? 0),
      };
    } catch (err: unknown) {
      const status = (err as { $metadata?: { httpStatusCode?: number } })?.$metadata
        ?.httpStatusCode;
      if (status === 404) {
        return { exists: false, contentLength: 0 };
      }
      throw err;
    }
  }

  public async createPresignedDownloadUrl(params: {
    objectKey: string;
    fileName: string;
    expiresInSeconds: number;
  }): Promise<string> {
    const cmd = new GetObjectCommand({
      Bucket: this.bucket,
      Key: params.objectKey,
      ResponseContentDisposition: buildContentDisposition(params.fileName),
    });

    return getSignedUrl(this.client, cmd, { expiresIn: params.expiresInSeconds });
  }

  public async deleteObjects(objectKeys: string[]): Promise<void> {
    const unique = Array.from(new Set(objectKeys.filter(Boolean)));
    if (unique.length === 0) return;

    // S3 DeleteObjects supports up to 1000 keys per call
    for (let i = 0; i < unique.length; i += 1000) {
      const batch = unique.slice(i, i + 1000);
      await this.client.send(
        new DeleteObjectsCommand({
          Bucket: this.bucket,
          Delete: {
            Objects: batch.map((Key) => ({ Key })),
            Quiet: true,
          },
        }),
      );
    }
  }
}
