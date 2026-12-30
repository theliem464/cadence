import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { API, clearRateLimits, createTestApp, expectError, makeClient, registerUser, type TestContext } from './helpers';
import { PushService, WebPushProvider, type PushProvider } from '../src/modules/notifications/push.service';

let ctx: TestContext;
const originalProvider: PushProvider = { kind: 'mock', async send() {} };

beforeAll(async () => {
  ctx = await createTestApp();
  const push = ctx.app.get(PushService);
  // Lưu provider mặc định (mock) để khôi phục sau mỗi test
  (originalProvider as { send: PushProvider['send'] }).send = async () => {};
  void push;
});
afterAll(async () => {
  await ctx.close();
});
beforeEach(async () => {
  await clearRateLimits(ctx);
});
afterEach(() => {
  // khôi phục transport mock mặc định cho các file/test khác không bị ảnh hưởng
  const push = ctx.app.get(PushService);
  push.useProvider({ kind: 'mock', async send() {} });
});

async function subscribe(client: Awaited<ReturnType<typeof registerUser>>['client'], endpoint: string): Promise<string> {
  const res = await client.post(`${API}/me/push-subscriptions`, {
    endpoint,
    keys: { p256dh: 'BOr1nX7Q2s6mYt3vP9kLcE5wZa8uHd4fGj2nQx7rT1sV5wY9zA3bC6dE8fG0hJ2k', auth: 'auth-secret-0123456789' },
  });
  if (res.status !== 201) throw new Error(`subscribe failed ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.id as string;
}

describe('Web Push thật (VAPID): cấu hình, transport web-push, xử lý 404/410 và failure_count', () => {
  it('GET /me/push-subscriptions/vapid-public-key trả khóa công khai (cần đăng nhập)', async () => {
    const user = await registerUser(ctx, 'vapid');
    const anon = makeClient(ctx);
    expectError(await anon.get(`${API}/me/push-subscriptions/vapid-public-key`), 401);
    const res = await user.client.get(`${API}/me/push-subscriptions/vapid-public-key`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      publicKey: process.env.VAPID_PUBLIC_KEY,
      enabled: true,
      transport: 'mock',
    });
  });

  it('WebPushProvider gửi đúng payload JSON + vapidDetails qua web-push sender', async () => {
    const sent: Array<{ sub: unknown; payload: string; options: Record<string, unknown> }> = [];
    const fakeSender = (async (sub: unknown, payload: string, options: Record<string, unknown>) => {
      sent.push({ sub, payload, options });
      return { statusCode: 201, body: '', headers: {} };
    }) as unknown as typeof import('web-push').sendNotification;
    const vapid = { subject: 'mailto:test@cadence.local', publicKey: 'pub-key', privateKey: 'priv-key' };
    const provider = new WebPushProvider(vapid, fakeSender);
    expect(provider.kind).toBe('webpush');
    await provider.send(
      { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', p256dh: 'p256dh-key', authSecret: Buffer.from('auth-secret') },
      { title: 'Tiêu đề', body: 'Nội dung', data: { url: '/notes/123', kind: 'comment' } },
    );
    expect(sent).toHaveLength(1);
    expect(sent[0].sub).toEqual({
      endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
      keys: { p256dh: 'p256dh-key', auth: Buffer.from('auth-secret').toString('base64url') },
    });
    expect(JSON.parse(sent[0].payload)).toEqual({
      title: 'Tiêu đề',
      body: 'Nội dung',
      data: { url: '/notes/123', kind: 'comment' },
      url: '/notes/123',
    });
    expect(sent[0].options).toMatchObject({ vapidDetails: vapid, TTL: 3600, urgency: 'normal' });
  });

  it('sendToUser: 410 Gone → tắt ngay; lỗi mạng → tắt sau 5 lần; thành công → ghi last_success_at', async () => {
    const user = await registerUser(ctx, 'pushreal');
    const push = ctx.app.get(PushService);
    const goneId = await subscribe(user.client, `https://push.example.test/gone/${Date.now()}`);
    const flakyId = await subscribe(user.client, `https://push.example.test/flaky/${Date.now()}`);
    const calls: string[] = [];
    push.useProvider({
      kind: 'webpush',
      async send(sub) {
        calls.push(sub.endpoint);
        if (sub.endpoint.includes('/gone/')) {
          const err = new Error('Gone') as Error & { statusCode: number };
          err.statusCode = 410;
          throw err;
        }
        throw new Error('network down');
      },
    });

    expect(await push.sendToUser(user.userId, { title: 'T', body: 'B' })).toBe(0);
    const rows1 = await ctx.prisma.$queryRaw<Array<{ id: string; is_active: boolean; failure_count: number }>>`
      SELECT id, is_active, failure_count FROM push_subscriptions WHERE user_id = ${user.userId}::uuid`;
    const gone1 = rows1.find((r) => r.id === goneId)!;
    const flaky1 = rows1.find((r) => r.id === flakyId)!;
    expect(gone1).toMatchObject({ is_active: false, failure_count: 1 });
    expect(flaky1).toMatchObject({ is_active: true, failure_count: 1 });

    // 4 lần lỗi nữa → flaky bị tắt sau lần thứ 5; gone không bị gọi lại
    for (let i = 0; i < 4; i++) await push.sendToUser(user.userId, { title: 'T', body: 'B' });
    const rows2 = await ctx.prisma.$queryRaw<Array<{ id: string; is_active: boolean; failure_count: number }>>`
      SELECT id, is_active, failure_count FROM push_subscriptions WHERE user_id = ${user.userId}::uuid`;
    expect(rows2.find((r) => r.id === goneId)).toMatchObject({ is_active: false, failure_count: 1 });
    expect(rows2.find((r) => r.id === flakyId)).toMatchObject({ is_active: false, failure_count: 5 });
    expect(calls.filter((e) => e.includes('/gone/')).length).toBe(1);
    expect(calls.filter((e) => e.includes('/flaky/')).length).toBe(5);

    // Thiết bị mới + transport thành công → gửi được, last_success_at có giá trị
    const okEndpoint = `https://push.example.test/ok/${Date.now()}`;
    const okId = await subscribe(user.client, okEndpoint);
    push.useProvider({ kind: 'webpush', async send() {} });
    expect(await push.sendToUser(user.userId, { title: 'T', body: 'B' })).toBe(1);
    const okRow = await ctx.prisma.$queryRaw<Array<{ is_active: boolean; failure_count: number; last_success_at: Date | null }>>`
      SELECT is_active, failure_count, last_success_at FROM push_subscriptions WHERE id = ${okId}::uuid`;
    expect(okRow[0].is_active).toBe(true);
    expect(okRow[0].failure_count).toBe(0);
    expect(okRow[0].last_success_at).not.toBeNull();
  });

  it('notify qua kênh PUSH dùng transport đã cấu hình (không còn phụ thuộc Redis outbox khi bật web-push)', async () => {
    const alice = await registerUser(ctx, 'pushnotif');
    const bob = await registerUser(ctx, 'pushcommenter');
    const endpoint = `https://push.example.test/notify/${Date.now()}`;
    await subscribe(alice.client, endpoint);
    const push = ctx.app.get(PushService);
    const delivered: Array<{ endpoint: string; title: string; body: string }> = [];
    push.useProvider({
      kind: 'webpush',
      async send(sub, payload) {
        delivered.push({ endpoint: sub.endpoint, title: payload.title, body: payload.body });
      },
    });
    await alice.client.patch(`${API}/me/notification-preferences`, {
      items: [
        { type: 'NEW_COMMENT', channel: 'PUSH', isEnabled: true },
        { type: 'NEW_COMMENT', channel: 'IN_APP', isEnabled: false },
        { type: 'NEW_COMMENT', channel: 'EMAIL', isEnabled: false },
      ],
    });
    const note = await alice.client.post(`${API}/notes`, { title: 'Note push thật', contentJson: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'x' }] }] } });
    expect(note.status).toBe(201);
    await ctx.prisma.resourceMember.create({ data: { note_id: note.body.id, user_id: bob.userId, role: 'COMMENTER', granted_by: alice.userId } });
    const comment = await bob.client.post(`${API}/comments`, { resourceType: 'NOTE', resourceId: note.body.id, body: 'Bình luận đẩy web push' });
    expect(comment.status).toBe(201);
    expect(delivered.some((d) => d.endpoint === endpoint && d.body.includes('Bình luận đẩy web push'))).toBe(true);
  });
});
