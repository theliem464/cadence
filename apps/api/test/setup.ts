import { config } from 'dotenv';
import { resolve } from 'path';

config({ path: resolve(__dirname, '../../../.env'), override: false });

// Biến môi trường cho test — đặt TRƯỚC khi các module app được import.
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgresql://postgres@localhost:5432/cadence_test?schema=public';
process.env.REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://localhost:6379/1';
process.env.MAIL_INLINE = 'true';
process.env.MAIL_HOST = '';
process.env.JWT_ACCESS_SECRET = 'test-access-secret-0123456789abcdef0123456789abcdef';
process.env.OTP_PEPPER = 'test-otp-pepper-0123456789abcdef';
process.env.ENCRYPTION_KEY = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
process.env.COOKIE_SECURE = 'false';
process.env.WEB_ORIGIN = 'http://localhost:3000';
process.env.CORS_ORIGINS = 'http://localhost:3000';
process.env.PUBLIC_WEB_URL = 'http://localhost:3000';
process.env.ALLOW_DEMO_SEED = 'true';
process.env.STORAGE_DRIVER = 'local';
process.env.STORAGE_LOCAL_DIR = resolve(__dirname, '../../../.tools/storage-test');
process.env.PUSH_PROVIDER = 'mock';
process.env.VAPID_PUBLIC_KEY = 'BJ97m9GEu7uRiChaJY7i_dXa6fiZ-H_JYhOYyfZVMSwa9WUa0PwebNLT7ZVa6iefiaVPnAVFu1pzyfDWNL5OzG8';
process.env.VAPID_PRIVATE_KEY = 'OEnNwpI_ATSsVn7HeIO-ZWQsQr0KHf6FKX3w1B_Hs94';
process.env.COLLAB_PUBLIC_URL = '';