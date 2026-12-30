import { config as loadEnv } from 'dotenv';
import { resolve } from 'path';

// Nạp .env (không ghi đè biến môi trường đã có — test tự set trước khi import).
for (const candidate of [
  resolve(process.cwd(), '.env'),
  resolve(process.cwd(), '../../.env'),
  resolve(__dirname, '../../../.env'),
]) {
  loadEnv({ path: candidate, override: false });
}

function bool(v: string | undefined, fallback = false): boolean {
  if (v === undefined) return fallback;
  return ['1', 'true', 'yes', 'on'].includes(v.toLowerCase());
}

const webOrigin = process.env.WEB_ORIGIN ?? 'http://localhost:3000';
const corsOrigins = (process.env.CORS_ORIGINS ?? webOrigin)
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

export const cfg = {
  nodeEnv: process.env.NODE_ENV ?? 'development',
  get isProd() {
    return this.nodeEnv === 'production';
  },
  get isTest() {
    return this.nodeEnv === 'test';
  },
  port: Number(process.env.API_PORT ?? process.env.PORT ?? 4000),
  apiPrefix: process.env.API_GLOBAL_PREFIX ?? 'api/v1',
  webOrigin,
  corsOrigins,
  cookieSecure: bool(process.env.COOKIE_SECURE, false) || process.env.NODE_ENV === 'production',
  cookieDomain: process.env.COOKIE_DOMAIN || undefined,
  databaseUrl: process.env.DATABASE_URL ?? '',
  redisUrl: process.env.REDIS_URL ?? 'redis://localhost:6379',
  jwtAccessSecret: process.env.JWT_ACCESS_SECRET ?? '',
  encryptionKey: process.env.ENCRYPTION_KEY ?? '',
  otpPepper: process.env.OTP_PEPPER ?? '',
  publicWebUrl: process.env.PUBLIC_WEB_URL ?? webOrigin,
  trustProxy: bool(process.env.TRUST_PROXY, false),
  mail: {
    host: process.env.MAIL_HOST ?? '',
    port: Number(process.env.MAIL_PORT ?? 1025),
    user: process.env.MAIL_USER ?? '',
    pass: process.env.MAIL_PASS ?? '',
    from: process.env.MAIL_FROM ?? 'Cadence <no-reply@cadence.local>',
    inline: bool(process.env.MAIL_INLINE, false),
  },
  otpProvider: process.env.OTP_PROVIDER ?? 'mock',
  storage: {
    driver: (process.env.STORAGE_DRIVER ?? 'local') === 's3' ? ('s3' as const) : ('local' as const),
    localDir: process.env.STORAGE_LOCAL_DIR || resolve(process.cwd(), '.tools/storage'),
    s3: {
      endpoint: process.env.S3_ENDPOINT ?? '',
      publicEndpoint: process.env.S3_PUBLIC_ENDPOINT || process.env.S3_ENDPOINT || '',
      region: process.env.S3_REGION ?? 'us-east-1',
      accessKey: process.env.S3_ACCESS_KEY ?? process.env.S3_ACCESS_KEY_ID ?? 'minioadmin',
      secretKey: process.env.S3_SECRET_KEY ?? process.env.S3_SECRET_ACCESS_KEY ?? 'minioadmin',
      bucket: process.env.S3_BUCKET ?? 'cadence',
      forcePathStyle: bool(process.env.S3_FORCE_PATH_STYLE, true),
    },
  },
  push: {
    provider: process.env.PUSH_PROVIDER ?? '',
    vapidPublicKey: process.env.VAPID_PUBLIC_KEY ?? '',
    vapidPrivateKey: process.env.VAPID_PRIVATE_KEY ?? '',
    vapidSubject: process.env.VAPID_SUBJECT || 'mailto:admin@cadence.local',
  },
  collab: {
    /**
     * URL WebSocket công khai cho trình duyệt; mặc định ws://localhost:<API_PORT>/collab,
     * hoặc wss://<RENDER_EXTERNAL_HOSTNAME>/collab khi chạy trên Render.
     */
    publicUrl:
      process.env.COLLAB_PUBLIC_URL ||
      (process.env.RENDER_EXTERNAL_HOSTNAME
        ? `wss://${process.env.RENDER_EXTERNAL_HOSTNAME}/collab`
        : `ws://localhost:${process.env.API_PORT ?? process.env.PORT ?? 4000}/collab`),
  },
  logLevel: process.env.LOG_LEVEL ?? 'info',
} as const;

export function assertConfigAtStartup(): void {
  if (!cfg.databaseUrl) throw new Error('DATABASE_URL is required');
  if (!cfg.jwtAccessSecret || cfg.jwtAccessSecret.length < 32) {
    throw new Error('JWT_ACCESS_SECRET must be at least 32 characters');
  }
  if (cfg.isProd && cfg.jwtAccessSecret.includes('change-me')) {
    throw new Error('JWT_ACCESS_SECRET still uses the example value');
  }
  if (!cfg.otpPepper || cfg.otpPepper.length < 16) {
    throw new Error('OTP_PEPPER must be at least 16 characters');
  }
}

export const CSRF_SECRET = (): string => `${cfg.jwtAccessSecret}:csrf`;