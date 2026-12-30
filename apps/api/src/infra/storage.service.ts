import { Injectable, Logger } from '@nestjs/common';
import { createHash, createHmac, timingSafeEqual } from 'crypto';
import { createReadStream, promises as fs, type ReadStream } from 'fs';
import * as path from 'path';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { cfg } from '../config';
import { ApiError } from '../common/api-error';

export interface PresignedUpload {
  url: string;
  method: 'PUT';
  headers: Record<string, string>;
  expiresAt: string;
}

export interface PresignedDownload {
  url: string;
  method: 'GET';
  expiresAt: string;
}

export interface LocalTokenPayload {
  /** operation: put | get */
  o: 'put' | 'get';
  /** object key */
  k: string;
  /** expiry (epoch seconds) */
  e: number;
  /** content type */
  m: string;
  /** original filename */
  n?: string;
  /** max bytes (put) */
  mx?: number;
  /** content disposition (get) */
  d?: 'inline' | 'attachment';
}

const KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._\-/]{0,300}$/;

function assertValidKey(key: string): void {
  if (!KEY_RE.test(key) || key.includes('..') || key.includes('//')) {
    throw ApiError.badRequest('VALIDATION_ERROR', { issues: [{ path: 'key', message: 'Invalid storage key' }] });
  }
}

function storageSecret(): Buffer {
  return createHash('sha256').update(`cadence-storage:${cfg.encryptionKey || cfg.jwtAccessSecret}`).digest();
}

function swapOrigin(url: string, fromEndpoint: string, toEndpoint: string): string {
  if (!fromEndpoint || !toEndpoint || fromEndpoint === toEndpoint) return url;
  const from = fromEndpoint.replace(/\/+$/, '');
  const to = toEndpoint.replace(/\/+$/, '');
  return url.startsWith(from) ? `${to}${url.slice(from.length)}` : url;
}

/**
 * Lưu trữ object (attachment, avatar) theo mẫu presigned URL ngắn hạn (≤5 phút):
 *  - driver `s3`: S3/MinIO thật qua @aws-sdk/client-s3 + s3-request-presigner (PUT/GET trực tiếp tới S3).
 *  - driver `local` (dev/test): URL presigned trỏ về API `/api/v1/storage/local/{put|get}/{token}`,
 *    token ký HMAC-SHA256 bằng khóa dẫn xuất từ ENCRYPTION_KEY — cùng hợp đồng với S3 (method, headers, expiresAt)
 *    nhưng không cần MinIO khi phát triển/kiểm thử.
 */
@Injectable()
export class StorageService {
  private readonly logger = new Logger('Storage');
  private readonly driver: 'local' | 's3';
  private s3Client: S3Client | null = null;

  constructor() {
    this.driver = cfg.storage.driver;
  }

  get isLocal(): boolean {
    return this.driver === 'local';
  }

  get localRoot(): string {
    return path.resolve(cfg.storage.localDir);
  }

  private getS3(): S3Client {
    if (!this.s3Client) {
      const s3 = cfg.storage.s3;
      if (!s3.endpoint || !s3.bucket) throw new Error('S3 storage requires S3_ENDPOINT and S3_BUCKET');
      this.s3Client = new S3Client({
        region: s3.region,
        endpoint: s3.endpoint,
        forcePathStyle: s3.forcePathStyle,
        credentials: { accessKeyId: s3.accessKey, secretAccessKey: s3.secretKey },
        // Tương thích S3 của Supabase Storage / nhiều S3-compatible khác: không gửi/không đòi CRC32 checksum mặc định
        requestChecksumCalculation: 'WHEN_REQUIRED',
        responseChecksumValidation: 'WHEN_REQUIRED',
      });
    }
    return this.s3Client;
  }

  // ------------------------------------------------------------------ local token
  private sign(payloadB64: string): string {
    return createHmac('sha256', storageSecret()).update(payloadB64).digest('base64url');
  }

  private makeLocalToken(payload: LocalTokenPayload): string {
    const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    return `${body}.${this.sign(body)}`;
  }

  verifyLocalToken(token: string, op: 'put' | 'get'): LocalTokenPayload {
    const dot = token.indexOf('.');
    if (dot <= 0 || dot !== token.length - 44) throw ApiError.forbidden('STORAGE_URL_INVALID');
    const body = token.slice(0, dot);
    const sig = token.slice(dot + 1);
    const expected = this.sign(body);
    const a = Buffer.from(sig, 'utf8');
    const b = Buffer.from(expected, 'utf8');
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw ApiError.forbidden('STORAGE_URL_INVALID');
    let payload: LocalTokenPayload;
    try {
      payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as LocalTokenPayload;
    } catch {
      throw ApiError.forbidden('STORAGE_URL_INVALID');
    }
    if (payload.o !== op || typeof payload.k !== 'string' || typeof payload.e !== 'number') {
      throw ApiError.forbidden('STORAGE_URL_INVALID');
    }
    if (payload.e * 1000 <= Date.now()) throw ApiError.forbidden('STORAGE_URL_INVALID');
    assertValidKey(payload.k);
    return payload;
  }

  // ------------------------------------------------------------------ presign
  async presignUpload(key: string, opts: { mimeType: string; maxBytes: number; fileName?: string; expiresIn?: number }): Promise<PresignedUpload> {
    assertValidKey(key);
    const expiresIn = opts.expiresIn ?? 300;
    const expiresAt = new Date(Date.now() + expiresIn * 1000).toISOString();
    if (this.driver === 'local') {
      const token = this.makeLocalToken({
        o: 'put',
        k: key,
        e: Math.floor(Date.now() / 1000) + expiresIn,
        m: opts.mimeType,
        ...(opts.fileName ? { n: opts.fileName } : {}),
        mx: opts.maxBytes,
      });
      return {
        url: `/${cfg.apiPrefix}/storage/local/put/${token}`,
        method: 'PUT',
        headers: { 'Content-Type': opts.mimeType },
        expiresAt,
      };
    }
    const s3 = cfg.storage.s3;
    const url = await getSignedUrl(
      this.getS3(),
      new PutObjectCommand({ Bucket: s3.bucket, Key: key, ContentType: opts.mimeType }),
      { expiresIn },
    );
    return {
      url: swapOrigin(url, s3.endpoint, s3.publicEndpoint),
      method: 'PUT',
      headers: { 'Content-Type': opts.mimeType },
      expiresAt,
    };
  }

  async presignDownload(
    key: string,
    opts: { mimeType: string; fileName: string; disposition?: 'inline' | 'attachment'; expiresIn?: number },
  ): Promise<PresignedDownload> {
    assertValidKey(key);
    const expiresIn = opts.expiresIn ?? 300;
    const expiresAt = new Date(Date.now() + expiresIn * 1000).toISOString();
    const disposition = opts.disposition ?? 'attachment';
    if (this.driver === 'local') {
      const token = this.makeLocalToken({
        o: 'get',
        k: key,
        e: Math.floor(Date.now() / 1000) + expiresIn,
        m: opts.mimeType,
        n: opts.fileName,
        d: disposition,
      });
      return { url: `/${cfg.apiPrefix}/storage/local/get/${token}`, method: 'GET', expiresAt };
    }
    const s3 = cfg.storage.s3;
    const url = await getSignedUrl(
      this.getS3(),
      new GetObjectCommand({
        Bucket: s3.bucket,
        Key: key,
        ResponseContentType: opts.mimeType,
        ResponseContentDisposition: `${disposition}; filename*=UTF-8''${encodeURIComponent(opts.fileName)}`,
      }),
      { expiresIn },
    );
    return { url: swapOrigin(url, s3.endpoint, s3.publicEndpoint), method: 'GET', expiresAt };
  }

  // ------------------------------------------------------------------ local object IO
  private localPath(key: string): string {
    assertValidKey(key);
    const full = path.resolve(this.localRoot, key);
    if (!full.startsWith(this.localRoot + path.sep)) {
      throw ApiError.badRequest('VALIDATION_ERROR', { issues: [{ path: 'key', message: 'Invalid storage key' }] });
    }
    return full;
  }

  async putLocalObject(key: string, data: Buffer): Promise<void> {
    const full = this.localPath(key);
    await fs.mkdir(path.dirname(full), { recursive: true });
    const tmp = `${full}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(tmp, data);
    await fs.rename(tmp, full);
  }

  async getLocalObjectStream(key: string): Promise<{ stream: ReadStream; size: number } | null> {
    const full = this.localPath(key);
    try {
      const st = await fs.stat(full);
      if (!st.isFile()) return null;
      return { stream: createReadStream(full), size: st.size };
    } catch {
      return null;
    }
  }

  // ------------------------------------------------------------------ generic object IO (server-side)
  async statObject(key: string): Promise<{ size: number } | null> {
    assertValidKey(key);
    if (this.driver === 'local') {
      try {
        const st = await fs.stat(this.localPath(key));
        return st.isFile() ? { size: st.size } : null;
      } catch {
        return null;
      }
    }
    try {
      const out = await this.getS3().send(new HeadObjectCommand({ Bucket: cfg.storage.s3.bucket, Key: key }));
      return { size: Number(out.ContentLength ?? 0) };
    } catch {
      return null;
    }
  }

  /** Đọc toàn bộ object vào bộ nhớ (chỉ dùng cho file ≤ maxBytes, ví dụ kiểm tra magic bytes / sha256). */
  async getObjectBuffer(key: string, maxBytes: number): Promise<Buffer | null> {
    assertValidKey(key);
    if (this.driver === 'local') {
      let st;
      try {
        st = await fs.stat(this.localPath(key));
      } catch {
        return null;
      }
      if (!st.isFile()) return null;
      if (st.size > maxBytes) throw ApiError.unprocessable('FILE_TOO_LARGE', { maxBytes });
      return fs.readFile(this.localPath(key));
    }
    try {
      const out = await this.getS3().send(new GetObjectCommand({ Bucket: cfg.storage.s3.bucket, Key: key }));
      const body = out.Body as { [Symbol.asyncIterator]?: () => AsyncIterator<Uint8Array> } | undefined;
      if (!body || typeof body[Symbol.asyncIterator] !== 'function') return null;
      const chunks: Buffer[] = [];
      let total = 0;
      for await (const chunk of body as AsyncIterable<Uint8Array>) {
        total += chunk.length;
        if (total > maxBytes) throw ApiError.unprocessable('FILE_TOO_LARGE', { maxBytes });
        chunks.push(Buffer.from(chunk));
      }
      return Buffer.concat(chunks);
    } catch (err) {
      if (err instanceof ApiError) throw err;
      const status = (err as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode;
      if (status === 404) return null;
      this.logger.warn(`S3 getObject lỗi: ${(err as Error).message}`);
      return null;
    }
  }

  async deleteObject(key: string): Promise<void> {
    try {
      assertValidKey(key);
      if (this.driver === 'local') {
        await fs.rm(this.localPath(key), { force: true });
        return;
      }
      await this.getS3().send(new DeleteObjectCommand({ Bucket: cfg.storage.s3.bucket, Key: key }));
    } catch (err) {
      this.logger.warn(`Xóa object ${key} thất bại: ${(err as Error).message}`);
    }
  }
}
