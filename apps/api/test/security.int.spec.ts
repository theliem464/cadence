import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  API,
  clearRateLimits,
  createTestApp,
  doc,
  expectError,
  makeClient,
  registerUser,
  type TestContext,
  type TestClient,
} from './helpers';

let ctx: TestContext;

beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(async () => {
  await ctx.close();
});
beforeEach(async () => {
  await clearRateLimits(ctx);
});

describe('IDOR: User B gọi mọi endpoint tài nguyên bằng ID của User A đều bị từ chối (404)', () => {
  it('ma trận IDOR đầy đủ cho folder, note, tag, calendar, event, list & filter', async () => {
    const { client: a, userId: aId } = await registerUser(ctx, 'alice');
    const { client: b } = await registerUser(ctx, 'bob');
    const anon = makeClient(ctx);

    const folderA = (await a.post(`${API}/folders`, { name: 'Folder riêng A' })).body;
    const childA = (await a.post(`${API}/folders`, { name: 'Folder con A', parentId: folderA.id })).body;
    const noteA = (
      await a.post(`${API}/notes`, { title: 'Bí mật của A', folderId: folderA.id, contentJson: doc('Nội dung tuyệt mật của A') })
    ).body;
    const rootNoteA = (await a.post(`${API}/notes`, { title: 'Note gốc của A', contentJson: doc('Root secret A') })).body;
    const tagA = (await a.post(`${API}/tags`, { name: 'Tag của A', color: '#123456' })).body;
    const calA = (await a.get(`${API}/calendars`)).body.items[0];
    const eventA = (
      await a.post(`${API}/events`, {
        calendarId: calA.id,
        title: 'Lịch riêng của A',
        description: 'Mô tả lịch riêng A',
        isAllDay: false,
        startAt: '2027-05-01T02:00:00.000Z',
        endAt: '2027-05-01T03:00:00.000Z',
        timezone: 'Asia/Ho_Chi_Minh',
      })
    ).body;
    const folderB = (await b.post(`${API}/folders`, { name: 'Folder của B' })).body;
    const noteB = (await b.post(`${API}/notes`, { title: 'Note của B', folderId: folderB.id })).body;

    const secretFragments = ['Bí mật của A', 'Nội dung tuyệt mật của A', 'Root secret A', 'Lịch riêng của A', 'Mô tả lịch riêng A'];
    const assertDenied = (res: { status: number; body: unknown; text?: string }, expectedStatus: number) => {
      expect(res.status).toBe(expectedStatus);
      const raw = JSON.stringify(res.body);
      for (const s of secretFragments) expect(raw).not.toContain(s);
      if (expectedStatus === 404) expect((res.body as { error: { code: string; requestId: string } }).error.code).toBe('NOT_FOUND');
    };

    // --- Folder A ---
    assertDenied(await b.get(`${API}/folders/${folderA.id}`), 404);
    assertDenied(await b.patch(`${API}/folders/${folderA.id}`, { name: 'hack' }), 404);
    assertDenied(await b.delete(`${API}/folders/${folderA.id}`), 404);
    assertDenied(await b.post(`${API}/folders`, { name: 'Chèn con', parentId: folderA.id }), 404);
    assertDenied(await b.get(`${API}/folders/${folderA.id}/move-impact?to=root`), 404);
    assertDenied(await b.post(`${API}/folders/${folderA.id}/move`, { targetParentId: folderB.id }), 404);
    assertDenied(await b.post(`${API}/folders/${folderA.id}/restore`), 404);
    assertDenied(await b.delete(`${API}/folders/${folderA.id}/permanent`), 404);
    assertDenied(await b.get(`${API}/folders/${childA.id}`), 404);
    assertDenied(await b.get(`${API}/folders?parentId=${folderA.id}`), 200); // list rỗng, không lỗi
    expect((await b.get(`${API}/folders?parentId=${folderA.id}`)).body.items).toHaveLength(0);
    // đưa folder của B vào dưới folder của A (đích không có quyền) → 404
    assertDenied(await b.post(`${API}/folders/${folderB.id}/move`, { targetParentId: folderA.id }), 404);

    // --- Note A ---
    assertDenied(await b.get(`${API}/notes/${noteA.id}`), 404);
    assertDenied(await b.get(`${API}/notes/${rootNoteA.id}`), 404);
    assertDenied(await b.patch(`${API}/notes/${noteA.id}`, { version: 1, title: 'hack', contentJson: doc('hack') }), 404);
    assertDenied(await b.delete(`${API}/notes/${noteA.id}`), 404);
    assertDenied(await b.post(`${API}/notes/${noteA.id}/restore`), 404);
    assertDenied(await b.delete(`${API}/notes/${noteA.id}/permanent`), 404);
    assertDenied(await b.get(`${API}/notes/${noteA.id}/move-impact?to=root`), 404);
    assertDenied(await b.post(`${API}/notes/${noteA.id}/move`, { targetParentId: null }), 404);
    assertDenied(await b.put(`${API}/notes/${noteA.id}/state`, { isPinned: true }), 404);
    assertDenied(await b.put(`${API}/notes/${noteA.id}/tags`, { tagIds: [] }), 404);
    assertDenied(await b.post(`${API}/notes`, { title: 'Chèn vào folder A', folderId: folderA.id }), 404);
    // B chuyển note của B vào folder A → 404
    assertDenied(await b.post(`${API}/notes/${noteB.id}/move`, { targetParentId: folderA.id }), 404);
    // lọc theo folder/tag của A → 404 / rỗng
    assertDenied(await b.get(`${API}/notes?folderId=${folderA.id}`), 404);
    expect((await b.get(`${API}/notes?tagId=${tagA.id}`)).body.items).toHaveLength(0);
    expect((await b.get(`${API}/notes?scope=trash&limit=100`)).body.items.some((n: { id: string }) => n.id === noteA.id || n.id === rootNoteA.id)).toBe(false);

    // --- Tag A ---
    assertDenied(await b.patch(`${API}/tags/${tagA.id}`, { name: 'hack' }), 404);
    assertDenied(await b.delete(`${API}/tags/${tagA.id}`), 404);
    expect((await b.get(`${API}/tags?limit=100`)).body.items.some((t: { id: string }) => t.id === tagA.id)).toBe(false);

    // --- Calendar & Event A ---
    assertDenied(await b.get(`${API}/calendars/${calA.id}`), 404);
    assertDenied(await b.patch(`${API}/calendars/${calA.id}`, { name: 'hack' }), 404);
    assertDenied(await b.delete(`${API}/calendars/${calA.id}`), 404);
    assertDenied(await b.get(`${API}/events/${eventA.id}`), 404);
    assertDenied(await b.patch(`${API}/events/${eventA.id}`, { title: 'hack' }), 404);
    assertDenied(await b.delete(`${API}/events/${eventA.id}`), 404);
    assertDenied(
      await b.post(`${API}/events`, {
        calendarId: calA.id, title: 'Chèn event', isAllDay: false,
        startAt: '2027-05-02T02:00:00.000Z', endAt: '2027-05-02T03:00:00.000Z', timezone: 'Asia/Ho_Chi_Minh',
      }),
      404,
    );
    const bList = await b.get(`${API}/events?from=2027-01-01T00:00:00.000Z&to=2027-12-31T00:00:00.000Z&calendarIds=${calA.id}`);
    expect(bList.status).toBe(200);
    expect(bList.body.items).toHaveLength(0);
    expect((await b.get(`${API}/calendars`)).body.items.some((c: { id: string }) => c.id === calA.id)).toBe(false);
    expect((await b.get(`${API}/events?from=2027-01-01T00:00:00.000Z&to=2027-12-31T00:00:00.000Z`)).body.items.some((e: { id?: string }) => e.id === eventA.id)).toBe(false);

    // --- Bản thân B vẫn dùng bình thường ---
    expect((await b.get(`${API}/notes/${noteB.id}`)).status).toBe(200);
    expect((await b.get(`${API}/folders/${folderB.id}`)).body.role).toBe('OWNER');

    // --- Không đăng nhập ---
    assertDenied(await anon.get(`${API}/folders/${folderA.id}`), 401);
    assertDenied(await anon.get(`${API}/notes/${noteA.id}`), 401);
    assertDenied(await anon.get(`${API}/events/${eventA.id}`), 401);
    assertDenied(await anon.get(`${API}/calendars/${calA.id}`), 401);
    expectError(await anon.get(`${API}/folders`), 401);
    // POST không có phiên + không CSRF token → bị chặn ở lớp CSRF trước lớp xác thực
    assertDenied(await anon.post(`${API}/notes`, { title: 'x' }), 403);

    // Dữ liệu của A vẫn nguyên vẹn sau mọi nỗ lực
    const noteAfter = await a.get(`${API}/notes/${noteA.id}`);
    expect(noteAfter.status).toBe(200);
    expect(noteAfter.body.title).toBe('Bí mật của A');
    expect(noteAfter.body.version).toBe(1);
    const folderAfter = await a.get(`${API}/folders/${folderA.id}`);
    expect(folderAfter.body.parentId).toBeNull();
    const eventAfter = await a.get(`${API}/events/${eventA.id}`);
    expect(eventAfter.body.title).toBe('Lịch riêng của A');
    expect(aId).toBeTruthy();
  });

  it('cookie/CSRF của B không dùng được cho phiên của A và ngược lại (token không thể giả mạo)', async () => {
    const { client: a } = await registerUser(ctx, 'alice2');
    const { client: b } = await registerUser(ctx, 'bob2');
    // Giả mạo: dùng access token của B nhưng csrf của A → bị chặn
    const forged: TestClient = makeClient(ctx);
    forged.cookies = { access_token: b.cookies.access_token, csrf_token: a.cookies.csrf_token };
    expectError(await forged.patch(`${API}/me`, { displayName: 'Giả mạo' }), 403, 'CSRF_TOKEN_INVALID');
    // Access token rác
    const junk = makeClient(ctx);
    junk.cookies = { access_token: 'not-a-jwt', csrf_token: a.cookies.csrf_token };
    expectError(await junk.get(`${API}/me`), 401, 'UNAUTHENTICATED');
    // Refresh token của A trộn csrf (session) của B → từ chối
    const mix = makeClient(ctx);
    mix.cookies = { refresh_token: a.cookies.refresh_token, csrf_token: b.cookies.csrf_token };
    expectError(await mix.post(`${API}/auth/refresh`), 401, 'REFRESH_TOKEN_INVALID');
  });
});

describe('Vận hành: health check & security headers', () => {
  it('/healthz, /readyz trả 200 và header bảo mật đúng', async () => {
    const client = makeClient(ctx);
    const h = await client.get('/healthz');
    expect(h.status).toBe(200);
    expect(h.body.status).toBe('ok');
    const r = await client.get('/readyz');
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ status: 'ready', checks: { database: 'ok', redis: 'ok' } });
    const api = await client.get(`${API}/auth/csrf`);
    expect(api.status).toBe(200);
    expect(api.headers['x-request-id']).toBeTruthy();
    expect(api.headers['content-security-policy']).toContain("default-src 'self'");
    expect(api.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(api.headers['x-content-type-options']).toBe('nosniff');
    expect(api.headers['referrer-policy']).toBe('no-referrer');
    // 404 chuẩn hoá có requestId trùng header
    const nf = await client.get(`${API}/notes/00000000-0000-4000-8000-00000000ffff`);
    // chưa đăng nhập → 401 nhưng vẫn có requestId trong body và header
    expect(nf.status).toBe(401);
    expect(nf.body.error.requestId).toBe(nf.headers['x-request-id']);
  });
});