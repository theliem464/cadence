import { randomUUID } from 'crypto';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { PrismaService } from '../src/infra/prisma.service';
import { RedisService } from '../src/infra/redis.service';

export const ORIGIN = 'http://localhost:3000';
export const API = '/api/v1';
export const STRONG_PASSWORD = 'Str0ng-Pass!2026';
export const SEED_PASSWORD = 'CadenceDemo!2026';
export const SEED_IDS = {
  superAdmin: '00000000-0000-4000-8000-000000000001',
  admin: '00000000-0000-4000-8000-000000000002',
  owner: '00000000-0000-4000-8000-000000000011',
  editor: '00000000-0000-4000-8000-000000000012',
  commenter: '00000000-0000-4000-8000-000000000013',
  viewer: '00000000-0000-4000-8000-000000000014',
  folderWork: '00000000-0000-4000-8000-000000000101',
  folderProjectA: '00000000-0000-4000-8000-000000000102',
  folderMeetings: '00000000-0000-4000-8000-000000000103',
  folderPersonal: '00000000-0000-4000-8000-000000000104',
  calendarWork: '00000000-0000-4000-8000-000000000201',
  calendarNy: '00000000-0000-4000-8000-000000000202',
  calendarEditor: '00000000-0000-4000-8000-000000000203',
  eventKickoff: '00000000-0000-4000-8000-000000006001',
  eventAllDay: '00000000-0000-4000-8000-000000006002',
  eventWeekly: '00000000-0000-4000-8000-000000006003',
};

export function noteId(i: number): string {
  return `00000000-0000-4000-8000-${String(1000 + i).padStart(12, '0')}`;
}

export interface TestContext {
  app: NestExpressApplication;
  prisma: PrismaService;
  redis: RedisService;
  close: () => Promise<void>;
}

export async function createTestApp(): Promise<TestContext> {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({
    bodyParser: false,
    logger: process.env.TEST_LOG === '1' ? ['error', 'warn', 'log'] : false,
  });
  configureApp(app);
  await app.init();
  const prisma = app.get(PrismaService);
  const redis = app.get(RedisService);
  return {
    app,
    prisma,
    redis,
    close: async () => {
      await app.close();
    },
  };
}

export type HttpMethod = 'get' | 'post' | 'patch' | 'put' | 'delete';

export interface TestClient {
  cookies: Record<string, string>;
  get(path: string): Promise<request.Response>;
  post(path: string, body?: unknown, headers?: Record<string, string>): Promise<request.Response>;
  patch(path: string, body?: unknown, headers?: Record<string, string>): Promise<request.Response>;
  put(path: string, body?: unknown, headers?: Record<string, string>): Promise<request.Response>;
  delete(path: string, body?: unknown, headers?: Record<string, string>): Promise<request.Response>;
  raw(method: HttpMethod, path: string, body?: unknown, headers?: Record<string, string>, opts?: { origin?: string | null; csrf?: boolean }): Promise<request.Response>;
}

export const DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36';

export function makeClient(ctx: TestContext, ua: string = DEFAULT_UA): TestClient {
  const client: TestClient = {
    cookies: {},
    raw: async (method, path, body, headers = {}, opts = {}) => {
      const server = ctx.app.getHttpServer();
      let req = request(server)[method](path).set('User-Agent', ua);
      const origin = opts.origin === undefined ? ORIGIN : opts.origin;
      if (origin !== null) req = req.set('Origin', origin);
      const cookieHeader = Object.entries(client.cookies)
        .map(([k, v]) => `${k}=${v}`)
        .join('; ');
      if (cookieHeader) req = req.set('Cookie', cookieHeader);
      if (method !== 'get' && opts.csrf !== false && client.cookies.csrf_token) {
        req = req.set('X-CSRF-Token', client.cookies.csrf_token);
      }
      for (const [k, v] of Object.entries(headers)) req = req.set(k, v);
      if (body !== undefined) req = req.send(body as object);
      const res = await req;
      const setCookie = res.headers['set-cookie'];
      const list: string[] = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
      for (const c of list) {
        const [pair] = c.split(';');
        const idx = pair.indexOf('=');
        const name = pair.slice(0, idx).trim();
        const value = pair.slice(idx + 1).trim();
        if (!value || /Expires=Thu, 01 Jan 1970/i.test(c)) delete client.cookies[name];
        else client.cookies[name] = value;
      }
      return res;
    },
    get: (path, headers) => client.raw('get', path, undefined, headers),
    post: (path, body, headers) => client.raw('post', path, body, headers),
    patch: (path, body, headers) => client.raw('patch', path, body, headers),
    put: (path, body, headers) => client.raw('put', path, body, headers),
    delete: (path, body, headers) => client.raw('delete', path, body, headers),
  };
  return client;
}

export function uniqueEmail(prefix: string): string {
  return `${prefix}-${randomUUID().slice(0, 8)}@test.local`;
}

/** Đăng ký tài khoản mới qua API và trả về client đã có cookie phiên. */
export async function registerUser(
  ctx: TestContext,
  prefix = 'user',
  opts: { ua?: string; displayName?: string; password?: string } = {},
): Promise<{ client: TestClient; email: string; userId: string; password: string }> {
  const client = makeClient(ctx, opts.ua);
  const email = uniqueEmail(prefix);
  const password = opts.password ?? STRONG_PASSWORD;
  const res = await client.post(`${API}/auth/register`, {
    email,
    password,
    displayName: opts.displayName ?? `Test ${prefix}`,
  });
  if (res.status !== 201) throw new Error(`register failed: ${res.status} ${JSON.stringify(res.body)}`);
  return { client, email, userId: res.body.user.id, password };
}

export async function loginUser(ctx: TestContext, identifier: string, password: string, ua?: string): Promise<TestClient> {
  const client = makeClient(ctx, ua);
  const res = await client.post(`${API}/auth/login`, { identifier, password });
  if (res.status !== 200) throw new Error(`login failed: ${res.status} ${JSON.stringify(res.body)}`);
  return client;
}

export async function clearRateLimits(ctx: TestContext): Promise<void> {
  const keys = await ctx.redis.client.keys('rl:*');
  if (keys.length) await ctx.redis.client.del(...keys);
}

export async function readOutbox(ctx: TestContext): Promise<Array<{ to: string; subject: string; text: string; html: string }>> {
  const raw = await ctx.redis.client.lrange('mail:outbox', 0, -1);
  return raw.map((r) => JSON.parse(r) as { to: string; subject: string; text: string; html: string });
}

export const doc = (text: string) => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});

export function expectError(res: request.Response, status: number, code?: string): void {
  if (res.status !== status) {
    throw new Error(`Expected status ${status} but got ${res.status}: ${JSON.stringify(res.body)}`);
  }
  if (code && res.body?.error?.code !== code) {
    throw new Error(`Expected error code ${code} but got ${JSON.stringify(res.body)}`);
  }
  if (!res.body?.error?.requestId && res.body?.error) {
    throw new Error(`Missing requestId in error body: ${JSON.stringify(res.body)}`);
  }
}