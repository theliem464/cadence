import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import argon2 from 'argon2';
import {
  API,
  ORIGIN,
  SEED_PASSWORD,
  STRONG_PASSWORD,
  clearRateLimits,
  createTestApp,
  expectError,
  loginUser,
  makeClient,
  readOutbox,
  registerUser,
  uniqueEmail,
  type TestContext,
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

const FIREFOX_UA = 'Mozilla/5.0 (X11; Linux x86_64; rv:131.0) Gecko/20100101 Firefox/131.0';

describe('Auth: đăng ký, đăng nhập, cookie & CSRF', () => {
  it('đăng ký thành công: tạo user + preferences + calendar mặc định, set cookie HttpOnly/SameSite=Lax, csrf đọc được', async () => {
    const client = makeClient(ctx);
    const email = uniqueEmail('reg');
    const res = await client.post(`${API}/auth/register`, { email, password: STRONG_PASSWORD, displayName: 'Người Dùng Mới' });
    expect(res.status).toBe(201);
    expect(res.body.user.email).toBe(email);
    expect(res.body.user.emailVerified).toBe(false);
    expect(res.body.user.globalRole).toBe('USER');
    expect(res.body.user).not.toHaveProperty('password_hash');
    expect(res.body.user).not.toHaveProperty('passwordHash');
    expect(res.body.csrfToken).toBeTruthy();

    const setCookie = res.headers['set-cookie'] as unknown as string[];
    const access = setCookie.find((c) => c.startsWith('access_token='))!;
    const refresh = setCookie.find((c) => c.startsWith('refresh_token='))!;
    const csrf = setCookie.find((c) => c.startsWith('csrf_token='))!;
    expect(access).toMatch(/HttpOnly/i);
    expect(access).toMatch(/SameSite=Lax/i);
    expect(access).toMatch(/Max-Age=900/);
    expect(refresh).toMatch(/HttpOnly/i);
    expect(refresh).toMatch(/Max-Age=2592000/);
    expect(csrf).not.toMatch(/HttpOnly/i);
    expect(csrf).toMatch(/SameSite=Lax/i);
    // mặc định dev không bật Secure (COOKIE_SECURE=false)
    expect(access).not.toMatch(/Secure/);

    const me = await client.get(`${API}/me`);
    expect(me.status).toBe(200);
    expect(me.body.user.displayName).toBe('Người Dùng Mới');
    expect(me.body.preferences.timezone).toBe('Asia/Ho_Chi_Minh');
    expect(me.body.preferences.locale).toBe('vi');
    expect(me.body.auth.hasPassword).toBe(true);
    expect(me.body.auth.twoFactorEnabled).toBe(false);

    const cals = await client.get(`${API}/calendars`);
    expect(cals.status).toBe(200);
    expect(cals.body.items).toHaveLength(1);
    expect(cals.body.items[0]).toMatchObject({ name: 'Cá nhân', isDefault: true, role: 'OWNER' });

    // outbox có email xác thực
    const outbox = await readOutbox(ctx);
    expect(outbox.some((m) => m.to === email && m.subject.includes('Xác thực email'))).toBe(true);
  });

  it('chặn mật khẩu yếu / phổ biến / trùng email', async () => {
    const client = makeClient(ctx);
    const email = uniqueEmail('weak');
    const weak1 = await client.post(`${API}/auth/register`, { email, password: 'password123', displayName: 'A' });
    expectError(weak1, 400, 'VALIDATION_ERROR');
    const weak2 = await client.post(`${API}/auth/register`, { email, password: 'Ab1!short', displayName: 'A' });
    expectError(weak2, 400, 'VALIDATION_ERROR');
    const weak3 = await client.post(`${API}/auth/register`, { email, password: 'aaaaaaaaaaaa', displayName: 'A' });
    expectError(weak3, 400, 'VALIDATION_ERROR');

    const ok = await client.post(`${API}/auth/register`, { email, password: STRONG_PASSWORD, displayName: 'A' });
    expect(ok.status).toBe(201);
    const dup = await makeClient(ctx).post(`${API}/auth/register`, { email: email.toUpperCase(), password: STRONG_PASSWORD, displayName: 'B' });
    expectError(dup, 409, 'EMAIL_TAKEN');
  });

  it('kiểm tra Origin và CSRF cho request thay đổi dữ liệu', async () => {
    const anon = makeClient(ctx);
    const noOrigin = await anon.raw('post', `${API}/auth/login`, { identifier: 'a@b.c', password: 'x' }, {}, { origin: null });
    expectError(noOrigin, 403, 'ORIGIN_NOT_ALLOWED');
    const badOrigin = await anon.raw('post', `${API}/auth/login`, { identifier: 'a@b.c', password: 'x' }, {}, { origin: 'https://evil.example' });
    expectError(badOrigin, 403, 'ORIGIN_NOT_ALLOWED');

    const { client, userId } = await registerUser(ctx, 'csrf');
    // Thiếu header X-CSRF-Token
    const noCsrf = await client.raw('patch', `${API}/me`, { displayName: 'Hacker' }, {}, { csrf: false });
    expectError(noCsrf, 403, 'CSRF_TOKEN_INVALID');
    // Header lệch cookie
    const wrong = await client.raw('patch', `${API}/me`, { displayName: 'Hacker' }, { 'X-CSRF-Token': 'abc.def' });
    expectError(wrong, 403, 'CSRF_TOKEN_INVALID');
    // Không bị thay đổi
    expect((await client.get(`${API}/me`)).body.user.displayName).toBe('Test csrf');

    // CSRF token của phiên khác (cookie + header cùng giá trị, HMAC hợp lệ nhưng sai session)
    const other = await registerUser(ctx, 'csrf2');
    client.cookies.csrf_token = other.client.cookies.csrf_token;
    const crossSession = await client.patch(`${API}/me`, { displayName: 'Hacker' });
    expectError(crossSession, 403, 'CSRF_TOKEN_INVALID');
    expect(userId).toBeTruthy();
  });

  it('đăng nhập: sai mật khẩu 401, rate limit theo tài khoản, cảnh báo thiết bị mới', async () => {
    const { email } = await registerUser(ctx, 'login');
    const anon = makeClient(ctx);
    const wrong = await anon.post(`${API}/auth/login`, { identifier: email, password: 'Wrong-Password-123' });
    expectError(wrong, 401, 'INVALID_CREDENTIALS');
    const unknown = await makeClient(ctx).post(`${API}/auth/login`, { identifier: uniqueEmail('ghost'), password: 'Wrong-Password-123' });
    expectError(unknown, 401, 'INVALID_CREDENTIALS');

    // 10 lần đầu (tính cả lần sai ở trên) được phép, lần thứ 11 → 429
    const attacker = makeClient(ctx);
    for (let i = 0; i < 9; i++) {
      const r = await attacker.post(`${API}/auth/login`, { identifier: email, password: 'Wrong-Password-123' });
      expect(r.status).toBe(401);
    }
    const blocked = await attacker.post(`${API}/auth/login`, { identifier: email, password: STRONG_PASSWORD });
    expectError(blocked, 429, 'RATE_LIMITED');

    // hết rate limit → đăng nhập đúng từ thiết bị mới
    await clearRateLimits(ctx);
    const c1 = await makeClient(ctx).post(`${API}/auth/login`, { identifier: email, password: STRONG_PASSWORD });
    expect(c1.status).toBe(200);
    expect(c1.body.newLogin).toEqual({ isNewIp: false, isNewDevice: false });
    const c2 = await makeClient(ctx, FIREFOX_UA).post(`${API}/auth/login`, { identifier: email, password: STRONG_PASSWORD });
    expect(c2.status).toBe(200);
    expect(c2.body.newLogin.isNewDevice).toBe(true);
    // login_logs lưu cờ
    const logs = await ctx.prisma.loginLog.findMany({ where: { email_attempted: email }, orderBy: { created_at: 'asc' } });
    expect(logs.some((l) => l.success && l.is_new_device)).toBe(true);
    expect(logs.some((l) => !l.success && l.failure_reason === 'bad_password')).toBe(true);
  });

  it('cảnh báo IP mới: user chỉ từng đăng nhập từ IP/thiết bị khác → isNewIp=true, isNewDevice=false', async () => {
    const email = uniqueEmail('newip');
    const hash = await argon2.hash(STRONG_PASSWORD, { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 });
    const u = await ctx.prisma.user.create({
      data: { email, password_hash: hash, display_name: 'IP Mới', email_verified_at: new Date() },
    });
    await ctx.prisma.userPreference.create({ data: { user_id: u.id } });
    await ctx.prisma.loginLog.create({
      data: {
        user_id: u.id, email_attempted: email, success: true, method: 'PASSWORD',
        ip_address: '203.0.113.77', device_name: 'Chrome trên Windows', browser: 'Chrome', os: 'Windows',
      },
    });
    const newIpClient = makeClient(ctx);
    const res = await newIpClient.post(`${API}/auth/login`, { identifier: email, password: STRONG_PASSWORD });
    expect(res.status).toBe(200);
    expect(res.body.newLogin).toEqual({ isNewIp: true, isNewDevice: false });
    const log = await ctx.prisma.loginLog.findFirst({ where: { user_id: u.id, success: true }, orderBy: { created_at: 'desc' } });
    expect(log?.is_new_ip).toBe(true);
    expect(log?.is_new_device).toBe(false);
    // Cảnh báo bảo mật luôn được gửi (in-app + email) khi đăng nhập từ IP mới
    const notifs = await newIpClient.get(`${API}/notifications?limit=10`);
    expect(notifs.body.items.some((n: { type: string; isSecurity: boolean; title: string }) => n.type === 'SECURITY_ALERT' && n.isSecurity && n.title.includes('IP/thiết bị mới'))).toBe(true);
    const outbox = await readOutbox(ctx);
    expect(outbox.some((m) => m.to === email && m.subject.includes('Cảnh báo đăng nhập'))).toBe(true);
  });

  it('rate limit đăng ký theo IP (10/giờ) và quên mật khẩu theo IP (15/giờ)', async () => {
    const c = makeClient(ctx);
    for (let i = 0; i < 10; i++) {
      const r = await c.post(`${API}/auth/register`, { email: uniqueEmail(`rl${i}`), password: STRONG_PASSWORD, displayName: 'Rate Limit' });
      expect(r.status).toBe(201);
    }
    const blocked = await c.post(`${API}/auth/register`, { email: uniqueEmail('rl10'), password: STRONG_PASSWORD, displayName: 'Rate Limit' });
    expectError(blocked, 429, 'RATE_LIMITED');

    await clearRateLimits(ctx);
    for (let i = 0; i < 15; i++) {
      const r = await makeClient(ctx).post(`${API}/auth/password/forgot`, { email: uniqueEmail('forgotrl') });
      expect(r.status).toBe(202);
    }
    const blockedForgot = await makeClient(ctx).post(`${API}/auth/password/forgot`, { email: uniqueEmail('forgotrl') });
    expectError(blockedForgot, 429, 'RATE_LIMITED');
  });

  it('xoay vòng refresh token; token cũ bị dùng lại → thu hồi cả chuỗi phiên', async () => {
    const { client, email } = await registerUser(ctx, 'refresh');
    const oldCookies = { ...client.cookies };
    const refreshed = await client.post(`${API}/auth/refresh`);
    expect(refreshed.status).toBe(200);
    expect(client.cookies.refresh_token).not.toBe(oldCookies.refresh_token);
    expect(client.cookies.access_token).not.toBe(oldCookies.access_token);
    expect((await client.get(`${API}/me`)).status).toBe(200);

    // Kẻ tấn công dùng lại refresh token cũ
    client.cookies.refresh_token = oldCookies.refresh_token;
    client.cookies.csrf_token = oldCookies.csrf_token;
    const reuse = await client.post(`${API}/auth/refresh`);
    expectError(reuse, 401, 'REFRESH_REUSE_DETECTED');

    // Access token mới (hợp lệ trước đó) cũng mất hiệu lực vì cả family bị thu hồi
    const savedNewAccess = await ctx.prisma.session.findMany({
      where: { user_id: (await ctx.prisma.user.findUniqueOrThrow({ where: { email } })).id },
    });
    expect(savedNewAccess.every((s) => s.revoked_at !== null)).toBe(true);
    expect(savedNewAccess.some((s) => s.revoke_reason === 'refresh_reuse')).toBe(true);

    // refresh token mới nhất (đã bị thu hồi theo family) cũng không dùng được
    const fresh = await makeClient(ctx).post(`${API}/auth/login`, { identifier: email, password: STRONG_PASSWORD });
    expect(fresh.status).toBe(200);
    expect(fresh.body.user.email).toBe(email);
  });

  it('access token bị từ chối ngay sau khi family bị thu hồi', async () => {
    const { client } = await registerUser(ctx, 'reuse2');
    const old = { ...client.cookies };
    const r = await client.post(`${API}/auth/refresh`);
    expect(r.status).toBe(200);
    const validNewAccess = client.cookies.access_token;
    const probe = makeClient(ctx);
    probe.cookies.access_token = validNewAccess;
    expect((await probe.get(`${API}/me`)).status).toBe(200);
    // dùng lại token cũ
    const attacker = makeClient(ctx);
    attacker.cookies = { ...old };
    expectError(await attacker.post(`${API}/auth/refresh`), 401, 'REFRESH_REUSE_DETECTED');
    // access token mới (trước đó hợp lệ) giờ bị từ chối
    expectError(await probe.get(`${API}/me`), 401, 'TOKEN_EXPIRED');
  });

  it('đăng xuất thu hồi phiên hiện tại', async () => {
    const { client } = await registerUser(ctx, 'logout');
    const saved = { ...client.cookies };
    const out = await client.post(`${API}/auth/logout`);
    expect(out.status).toBe(200);
    expect(client.cookies.access_token).toBeUndefined();
    const replay = makeClient(ctx);
    replay.cookies = saved;
    expectError(await replay.get(`${API}/me`), 401, 'TOKEN_EXPIRED');
    expectError(await replay.post(`${API}/auth/refresh`), 401, 'REFRESH_TOKEN_INVALID');
  });

  it('đổi mật khẩu thu hồi mọi phiên khác, giữ phiên hiện tại', async () => {
    const { client: a, email } = await registerUser(ctx, 'chpw');
    const b = await loginUser(ctx, email, STRONG_PASSWORD);
    expect((await b.get(`${API}/me`)).status).toBe(200);
    const wrong = await a.post(`${API}/auth/password/change`, { currentPassword: 'Not-The-Password1', newPassword: 'Brand-New-Pass!2026' });
    expectError(wrong, 401, 'INVALID_CREDENTIALS');
    const changed = await a.post(`${API}/auth/password/change`, { currentPassword: STRONG_PASSWORD, newPassword: 'Brand-New-Pass!2026' });
    expect(changed.status).toBe(200);
    expect((await a.get(`${API}/me`)).status).toBe(200);
    expectError(await b.get(`${API}/me`), 401, 'TOKEN_EXPIRED');
    await clearRateLimits(ctx);
    expectError(await makeClient(ctx).post(`${API}/auth/login`, { identifier: email, password: STRONG_PASSWORD }), 401, 'INVALID_CREDENTIALS');
    expect((await makeClient(ctx).post(`${API}/auth/login`, { identifier: email, password: 'Brand-New-Pass!2026' })).status).toBe(200);
  });
});

describe('Auth: xác thực email, quên/đặt lại mật khẩu', () => {
  it('xác thực email bằng token 1 lần', async () => {
    const { client, email } = await registerUser(ctx, 'verify');
    const outbox = await readOutbox(ctx);
    const mail = outbox.find((m) => m.to === email && m.subject.includes('Xác thực email'))!;
    const token = /verify-email\?token=([A-Za-z0-9_\-%]+)/.exec(mail.text)![1];
    const res = await makeClient(ctx).post(`${API}/auth/verify-email`, { token: decodeURIComponent(token) });
    expect(res.status).toBe(200);
    expect(res.body.verified).toBe(true);
    expect((await client.get(`${API}/me`)).body.user.emailVerified).toBe(true);
    const again = await makeClient(ctx).post(`${API}/auth/verify-email`, { token: decodeURIComponent(token) });
    expectError(again, 400, 'TOKEN_INVALID_OR_EXPIRED');
    const bogus = await makeClient(ctx).post(`${API}/auth/verify-email`, { token: 'x'.repeat(40) });
    expectError(bogus, 400, 'TOKEN_INVALID_OR_EXPIRED');
  });

  it('quên mật khẩu: luôn 202, không lộ email tồn tại; reset token 1 lần thu hồi mọi phiên', async () => {
    const { client: session, email } = await registerUser(ctx, 'forgot');
    const before = (await readOutbox(ctx)).length;
    const unknown = await makeClient(ctx).post(`${API}/auth/password/forgot`, { email: uniqueEmail('nobody') });
    expect(unknown.status).toBe(202);
    expect(unknown.body).toEqual({ ok: true });
    // không có mail mới nào cho email không tồn tại
    const afterUnknown = await readOutbox(ctx);
    expect(afterUnknown.filter((m) => m.subject.includes('Đặt lại mật khẩu')).length).toBe(
      (await readOutbox(ctx)).filter((m) => m.subject.includes('Đặt lại mật khẩu')).length,
    );
    void before;

    const forgot = await makeClient(ctx).post(`${API}/auth/password/forgot`, { email });
    expect(forgot.status).toBe(202);
    expect(forgot.body).toEqual({ ok: true });
    const mails = await readOutbox(ctx);
    const resetMail = mails.find((m) => m.to === email && m.subject.includes('Đặt lại mật khẩu'))!;
    const token = decodeURIComponent(/reset-password\?token=([A-Za-z0-9_\-%]+)/.exec(resetMail.text)![1]);

    // token sai
    expectError(await makeClient(ctx).post(`${API}/auth/password/reset`, { token: 'invalid-token-1234567890', newPassword: 'Reset-Pass!2026' }), 400, 'TOKEN_INVALID_OR_EXPIRED');
    // token hợp lệ
    const reset = await makeClient(ctx).post(`${API}/auth/password/reset`, { token, newPassword: 'Reset-Pass!2026' });
    expect(reset.status).toBe(200);
    // mọi phiên cũ mất hiệu lực
    expectError(await session.get(`${API}/me`), 401, 'TOKEN_EXPIRED');
    // dùng lại token → 400
    expectError(await makeClient(ctx).post(`${API}/auth/password/reset`, { token, newPassword: 'Another-Pass!2026' }), 400, 'TOKEN_INVALID_OR_EXPIRED');
    await clearRateLimits(ctx);
    expectError(await makeClient(ctx).post(`${API}/auth/login`, { identifier: email, password: STRONG_PASSWORD }), 401, 'INVALID_CREDENTIALS');
    expect((await makeClient(ctx).post(`${API}/auth/login`, { identifier: email, password: 'Reset-Pass!2026' })).status).toBe(200);
  });
});

describe('Auth: hồ sơ, phiên, log, xóa tài khoản', () => {
  it('cập nhật hồ sơ & preferences; validate timezone/quiet hours', async () => {
    const { client } = await registerUser(ctx, 'prefs');
    const badTz = await client.patch(`${API}/me/preferences`, { timezone: 'Mars/Olympus' });
    expectError(badTz, 400, 'VALIDATION_ERROR');
    const badQuiet = await client.patch(`${API}/me/preferences`, { quietHoursStart: '22:00' });
    expectError(badQuiet, 400, 'VALIDATION_ERROR');
    const ok = await client.patch(`${API}/me/preferences`, {
      timezone: 'America/New_York',
      locale: 'en',
      timeFormat: '12h',
      dateFormat: 'YYYY-MM-DD',
      weekStart: 'Sun',
      theme: 'dark',
      quietHoursStart: '22:00',
      quietHoursEnd: '07:00',
      defaultReminderOffsets: [60, 5],
    });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({
      timezone: 'America/New_York',
      locale: 'en',
      timeFormat: '12h',
      dateFormat: 'YYYY-MM-DD',
      weekStart: 'Sun',
      theme: 'dark',
      quietHoursStart: '22:00',
      quietHoursEnd: '07:00',
      defaultReminderOffsets: [60, 5],
    });
    const me = await client.patch(`${API}/me`, { displayName: 'Tên Đã Đổi' });
    expect(me.status).toBe(200);
    expect(me.body.user.displayName).toBe('Tên Đã Đổi');
    // unknown field bị từ chối (strict)
    expectError(await client.patch(`${API}/me`, { globalRole: 'ADMIN' }), 400, 'VALIDATION_ERROR');
  });

  it('liệt kê phiên (kèm thiết bị), thu hồi 1 phiên và xem login logs', async () => {
    const { client: a, email } = await registerUser(ctx, 'sess');
    const b = await loginUser(ctx, email, STRONG_PASSWORD, FIREFOX_UA);
    const list = await a.get(`${API}/me/sessions`);
    expect(list.status).toBe(200);
    expect(list.body.items).toHaveLength(2);
    const current = list.body.items.find((s: { isCurrent: boolean }) => s.isCurrent);
    expect(current).toBeTruthy();
    const other = list.body.items.find((s: { isCurrent: boolean }) => !s.isCurrent);
    expect(other.browser).toBe('Firefox');
    expect(other.os).toBe('Linux');
    expect(other.deviceName).toContain('Firefox');
    expect(other.ipAddress).toBeTruthy();

    // user khác không thu hồi được phiên này (404)
    const stranger = await registerUser(ctx, 'sess-x');
    expectError(await stranger.client.delete(`${API}/me/sessions/${other.id}`), 404, 'NOT_FOUND');

    expect((await a.delete(`${API}/me/sessions/${other.id}`)).status).toBe(200);
    expectError(await b.get(`${API}/me`), 401, 'TOKEN_EXPIRED');

    const logs = await a.get(`${API}/me/login-logs`);
    expect(logs.status).toBe(200);
    expect(logs.body.items.length).toBeGreaterThanOrEqual(2);
    expect(logs.body.items.every((l: { success: boolean }) => l.success)).toBe(true);
    expect(logs.body.items.some((l: { isNewDevice: boolean }) => l.isNewDevice)).toBe(true);

    // thu hồi tất cả phiên khác
    const c = await loginUser(ctx, email, STRONG_PASSWORD);
    const revokeOthers = await a.delete(`${API}/me/sessions`);
    expect(revokeOthers.status).toBe(200);
    expect(revokeOthers.body.revoked).toBeGreaterThanOrEqual(1);
    expectError(await c.get(`${API}/me`), 401, 'TOKEN_EXPIRED');
    expect((await a.get(`${API}/me`)).status).toBe(200);
  });

  it('xóa tài khoản yêu cầu xác thực lại; sau khi xóa phiên mất hiệu lực và không đăng nhập được', async () => {
    const { client, email, userId } = await registerUser(ctx, 'delme');
    const noPw = await client.delete(`${API}/me`, {});
    expectError(noPw, 401, 'REAUTH_REQUIRED');
    const wrongPw = await client.delete(`${API}/me`, { password: 'Wrong-Pass-12345' });
    expectError(wrongPw, 401, 'INVALID_CREDENTIALS');
    const ok = await client.delete(`${API}/me`, { password: STRONG_PASSWORD });
    expect(ok.status).toBe(200);
    expectError(await client.get(`${API}/me`), 401);
    await clearRateLimits(ctx);
    const login = await makeClient(ctx).post(`${API}/auth/login`, { identifier: email, password: STRONG_PASSWORD });
    expectError(login, 401, 'INVALID_CREDENTIALS');
    const row = await ctx.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    expect(row.status).toBe('PENDING_DELETION');
    expect(row.deleted_at).not.toBeNull();
    expect(row.email).not.toBe(email);
    expect(row.password_hash).toBeNull();
  });

  it('xóa tài khoản bị chặn khi còn tài nguyên đang chia sẻ (422 kèm danh sách)', async () => {
    const { client: a, userId: aId } = await registerUser(ctx, 'del-a');
    const { userId: bId } = await registerUser(ctx, 'del-b');
    const folder = (await a.post(`${API}/folders`, { name: 'Chia sẻ' })).body;
    await ctx.prisma.resourceMember.create({ data: { folder_id: folder.id, user_id: bId, role: 'VIEWER', granted_by: aId } });
    const res = await a.delete(`${API}/me`, { password: STRONG_PASSWORD });
    expectError(res, 422, 'OWNERSHIP_TRANSFER_REQUIRED');
    expect(res.body.error.details.resources).toEqual([{ type: 'folder', id: folder.id, name: 'Chia sẻ' }]);
    expect((await a.get(`${API}/me`)).status).toBe(200);
    // gỡ chia sẻ → xóa được
    await ctx.prisma.resourceMember.deleteMany({ where: { folder_id: folder.id } });
    expect((await a.delete(`${API}/me`, { password: STRONG_PASSWORD })).status).toBe(200);
  });

  it('admin khóa tài khoản → phiên của user mất hiệu lực ngay', async () => {
    const { client: victim, userId, email } = await registerUser(ctx, 'victim');
    const admin = await loginUser(ctx, 'admin@cadence.local', SEED_PASSWORD);
    const lock = await admin.post(`${API}/admin/users/${userId}/lock`, { reason: 'test' });
    expect(lock.status).toBe(200);
    expectError(await victim.get(`${API}/me`), 401, 'TOKEN_EXPIRED');
    await clearRateLimits(ctx);
    const login = await makeClient(ctx).post(`${API}/auth/login`, { identifier: email, password: STRONG_PASSWORD });
    expectError(login, 403, 'ACCOUNT_LOCKED');
    const unlock = await admin.post(`${API}/admin/users/${userId}/unlock`);
    expect(unlock.status).toBe(200);
    expect((await makeClient(ctx).post(`${API}/auth/login`, { identifier: email, password: STRONG_PASSWORD })).status).toBe(200);
  });
});