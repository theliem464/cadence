import { config } from 'dotenv';
import { resolve } from 'path';

// Chạy 1 lần trước toàn bộ test: reset schema DB test, seed dữ liệu, xóa Redis DB test.
export default async function globalSetup(): Promise<void> {
  config({ path: resolve(__dirname, '../../../.env'), override: false });
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgresql://postgres@localhost:5432/cadence_test?schema=public';

  const { resetDatabase, seed } = await import('@cadence/db');
  await resetDatabase(process.env.DATABASE_URL);
  await seed(process.env.DATABASE_URL, () => undefined);

  const Redis = (await import('ioredis')).default;
  const redis = new Redis(process.env.TEST_REDIS_URL ?? 'redis://localhost:6379/1');
  await redis.flushdb();
  await redis.quit();

  // Dọn thư mục lưu trữ local của test (driver local mô phỏng S3 presigned URL)
  const fs = await import('node:fs');
  const path = await import('node:path');
  const storageDir = path.resolve(__dirname, '../../../.tools/storage-test');
  fs.rmSync(storageDir, { recursive: true, force: true });
  fs.mkdirSync(storageDir, { recursive: true });
}