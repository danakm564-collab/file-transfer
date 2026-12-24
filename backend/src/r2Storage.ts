import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

export interface ObjectStorageClient {
  createPresignedUploadUrl(params: {
    objectKey: string;
    contentType: string;
    contentLength: number;
    expiresInSeconds: number;
  }): Promise<string>;
  createMultipartUpload(params: {
    objectKey: string;
    contentType: string;
  }): Promise<string>;
  createPresignedPartUrl(params: {
    objectKey: string;
    uploadId: string;
    partNumber: number;
    contentLength: number;
    expiresInSeconds: number;
  }): Promise<string>;
  completeMultipartUpload(params: {
    objectKey: string;
    uploadId: string;
    parts: Array<{ partNumber: number; etag: string }>;
  }): Promise<void>;
  abortMultipartUpload(params: {
    objectKey: string;
    uploadId: string;
  }): Promise<void>;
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
  const asciiFallback =
    fileName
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
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
    });
  }

  // Read-only access check; never list or read any stored user object.
  public async checkReadiness(): Promise<void> {
    await this.client.send(
      new HeadBucketCommand({ Bucket: this.bucket }),
      { abortSignal: AbortSignal.timeout(8_000) },
    );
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

  public async createMultipartUpload(params: {
    objectKey: string;
    contentType: string;
  }): Promise<string> {
    const res = await this.client.send(
      new CreateMultipartUploadCommand({
        Bucket: this.bucket,
        Key: params.objectKey,
        ContentType: params.contentType,
      }),
    );
    if (!res.UploadId) {
      throw new Error('Cloudflare R2 tidak mengembalikan UploadId multipart.');
    }
    return res.UploadId;
  }

  public async createPresignedPartUrl(params: {
    objectKey: string;
    uploadId: string;
    partNumber: number;
    contentLength: number;
    expiresInSeconds: number;
  }): Promise<string> {
    const cmd = new UploadPartCommand({
      Bucket: this.bucket,
      Key: params.objectKey,
      UploadId: params.uploadId,
      PartNumber: params.partNumber,
      ContentLength: params.contentLength,
    });

    return getSignedUrl(this.client, cmd, { expiresIn: params.expiresInSeconds });
  }

  public async completeMultipartUpload(params: {
    objectKey: string;
    uploadId: string;
    parts: Array<{ partNumber: number; etag: string }>;
  }): Promise<void> {
    const sorted = [...params.parts]
      .sort((a, b) => a.partNumber - b.partNumber)
      .map((p) => ({
        PartNumber: p.partNumber,
        ETag: p.etag,
      }));

    await this.client.send(
      new CompleteMultipartUploadCommand({
        Bucket: this.bucket,
        Key: params.objectKey,
        UploadId: params.uploadId,
        MultipartUpload: { Parts: sorted },
      }),
    );
  }

  public async abortMultipartUpload(params: {
    objectKey: string;
    uploadId: string;
  }): Promise<void> {
    try {
      await this.client.send(
        new AbortMultipartUploadCommand({
          Bucket: this.bucket,
          Key: params.objectKey,
          UploadId: params.uploadId,
        }),
      );
    } catch {
      // Ignore NoSuchUpload if already aborted/completed
    }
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
