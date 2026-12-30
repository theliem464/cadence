import { promises as fs } from 'fs';
import * as path from 'path';
import { DeleteObjectCommand, S3Client } from '@aws-sdk/client-s3';

export interface StorageDeleter {
  deleteObject(key: string): Promise<void>;
}

const KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._\-/]{0,300}$/;

/** Xóa object lưu trữ khi purge vĩnh viễn (cùng driver với API: local | s3). */
export function createStorageDeleter(): StorageDeleter {
  const driver = (process.env.STORAGE_DRIVER ?? 'local') === 's3' ? 's3' : 'local';
  if (driver === 'local') {
    const root = path.resolve(process.env.STORAGE_LOCAL_DIR || path.resolve(process.cwd(), '.tools/storage'));
    return {
      async deleteObject(key: string): Promise<void> {
        if (!KEY_RE.test(key) || key.includes('..')) return;
        const full = path.resolve(root, key);
        if (!full.startsWith(root + path.sep)) return;
        await fs.rm(full, { force: true }).catch(() => undefined);
      },
    };
  }
  const endpoint = process.env.S3_ENDPOINT ?? '';
  const bucket = process.env.S3_BUCKET ?? 'cadence';
  const client = new S3Client({
    region: process.env.S3_REGION ?? 'us-east-1',
    endpoint: endpoint || undefined,
    forcePathStyle: (process.env.S3_FORCE_PATH_STYLE ?? 'true') !== 'false',
    credentials: {
      accessKeyId: process.env.S3_ACCESS_KEY ?? process.env.S3_ACCESS_KEY_ID ?? 'minioadmin',
      secretAccessKey: process.env.S3_SECRET_KEY ?? process.env.S3_SECRET_ACCESS_KEY ?? 'minioadmin',
    },
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
  return {
    async deleteObject(key: string): Promise<void> {
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key })).catch(() => undefined);
    },
  };
}
