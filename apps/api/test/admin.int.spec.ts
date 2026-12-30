import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  API,
  SEED_IDS,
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

async function latestResetToken(email: string): Promise<string> {
  const outbox = await readOutbox(ctx);
  const mail = outbox.find((m) => m.to === email && /reset-password\?token=/.test(m.text));
  if (!mail) throw new Error(`Không tìm thấy email đặt mật khẩu cho ${email}`);
  return decodeURIComponent(/reset-password\?token=([A-Za-z0-9_\-%]+)/.exec(mail.text)![1]);
}

describe('Admin: phân quyền toàn cục & quản lý người dùng', () => {
  it('USER bị 403 ở mọi endpoint /admin/*', async () => {
    const { client } = await registerUser(ctx, 'plain');
    expectError(await client.get(`${API}/admin/dashboard`), 403, 'FORBIDDEN');
    expectError(await client.get(`${API}/admin/users`), 403, 'FORBIDDEN');
    expectError(await client.post(`${API}/admin/users`, { email: uniqueEmail('x'), displayName: 'x' }), 403, 'FORBIDDEN');
    expectError(await client.get(`${API}/admin/audit-logs`), 403, 'FORBIDDEN');
    expectError(await client.get(`${API}/admin/settings`), 403, 'FORBIDDEN');
    expectError(await client.patch(`${API}/admin/settings`, { registration_enabled: false }), 403, 'FORBIDDEN');
    expectError(await client.patch(`${API}/admin/users/${SEED_IDS.admin}/role`, { role: 'SUPER_ADMIN' }), 403, 'FORBIDDEN');
    // chưa đăng nhập → 401
    expectError(await makeClient(ctx).get(`${API}/admin/users`), 401, 'UNAUTHENTICATED');
  });

  it('ADMIN tạo user thường + gửi link đặt mật khẩu; không được tạo ADMIN; SUPER_ADMIN tạo được ADMIN', async () => {
    const admin = await loginUser(ctx, 'admin@cadence.local', SEED_PASSWORD);
    const email = uniqueEmail('created');
    const created = await admin.post(`${API}/admin/users`, { email, displayName: 'Nhân viên mới' });
    expect(created.status).toBe(201);
    expect(created.body.emailSent).toBe(true);
    expect(created.body.user).toMatchObject({ email, displayName: 'Nhân viên mới', globalRole: 'USER' });
    expect(created.body.user).not.toHaveProperty('password_hash');
    // không có mật khẩu trong DB → không đăng nhập bằng mật khẩu bừa được
    await clearRateLimits(ctx);
    expect((await makeClient(ctx).post(`${API}/auth/login`, { identifier: email, password: STRONG_PASSWORD })).status).toBe(401);

    // user dùng link trong email để đặt mật khẩu lần đầu
    const token = await latestResetToken(email);
    expect((await makeClient(ctx).post(`${API}/auth/password/reset`, { token, newPassword: 'First-Login-Pass!2026' })).status).toBe(200);
    await clearRateLimits(ctx);
    expect((await makeClient(ctx).post(`${API}/auth/login`, { identifier: email, password: 'First-Login-Pass!2026' })).status).toBe(200);

    // ADMIN không được tạo ADMIN / SUPER_ADMIN
    expectError(await admin.post(`${API}/admin/users`, { email: uniqueEmail('a2'), displayName: 'A2', role: 'ADMIN' }), 403, 'FORBIDDEN');
    expectError(await admin.post(`${API}/admin/users`, { email: uniqueEmail('a3'), displayName: 'A3', role: 'SUPER_ADMIN' }), 403, 'FORBIDDEN');
    // trùng email → 409
    expectError(await admin.post(`${API}/admin/users`, { email, displayName: 'Trùng' }), 409, 'EMAIL_TAKEN');

    const superAdmin = await loginUser(ctx, 'superadmin@cadence.local', SEED_PASSWORD);
    const admin2Email = uniqueEmail('admin2');
    const admin2 = await superAdmin.post(`${API}/admin/users`, { email: admin2Email, displayName: 'Quản trị 2', role: 'ADMIN' });
    expect(admin2.status).toBe(201);
    expect(admin2.body.user.globalRole).toBe('ADMIN');
    await ctx.prisma.user.delete({ where: { id: admin2.body.user.id } }).catch(() => undefined); // dọn dữ liệu (không chặn nếu có audit FK)
  });

  it('tìm kiếm/lọc user, xem metadata; ADMIN không đọc được nội dung riêng tư', async () => {
    const admin = await loginUser(ctx, 'admin@cadence.local', SEED_PASSWORD);
    const list = await admin.get(`${API}/admin/users?q=owner@cadence.local&role=USER&status=ACTIVE&limit=10`);
    expect(list.status).toBe(200);
    expect(list.body.items.some((u: { email: string }) => u.email === 'owner@cadence.local')).toBe(true);
    expect(list.body.items.every((u: { globalRole: string }) => u.globalRole === 'USER')).toBe(true);

    const detail = await admin.get(`${API}/admin/users/${SEED_IDS.owner}`);
    expect(detail.status).toBe(200);
    expect(detail.body.user.email).toBe('owner@cadence.local');
    expect(detail.body.meta).toHaveProperty('activeSessions');
    expect(JSON.stringify(detail.body)).not.toContain('Chào mừng đến với Cadence'); // không có nội dung note
    // ADMIN gọi API nội dung note của owner → 404 (không tự có quyền đọc)
    expectError(await admin.get(`${API}/notes/00000000-0000-4000-8000-000000001001`), 404, 'NOT_FOUND');
    expectError(await admin.get(`${API}/notes/00000000-0000-4000-8000-000000001001/versions`), 404, 'NOT_FOUND');
    expectError(await admin.get(`${API}/folders/${SEED_IDS.folderPersonal}`), 404, 'NOT_FOUND');
    expectError(await admin.get(`${API}/events/${SEED_IDS.eventKickoff}`), 404, 'NOT_FOUND');
  });

  it('ADMIN không quản lý được tài khoản ADMIN/SUPER_ADMIN; tự khóa mình bị chặn; khóa/mở khóa & thu hồi phiên', async () => {
    const admin = await loginUser(ctx, 'admin@cadence.local', SEED_PASSWORD);
    const { client: victim, userId, email } = await registerUser(ctx, 'lockme');
    expect((await victim.get(`${API}/me`)).status).toBe(200);

    expectError(await admin.post(`${API}/admin/users/${SEED_IDS.superAdmin}/lock`, { reason: 'x' }), 403, 'FORBIDDEN');
    expectError(await admin.post(`${API}/admin/users/${SEED_IDS.admin}/lock`, { reason: 'x' }), 403, 'FORBIDDEN'); // ADMIN không quản lý tài khoản ADMIN (kể cả chính mình)
    expectError(await admin.post(`${API}/admin/users/${SEED_IDS.admin}/sessions/revoke-all`), 403, 'FORBIDDEN'); // tự thu hồi chính mình? xem bên dưới
    expectError(await admin.post(`${API}/admin/users/${SEED_IDS.superAdmin}/password-reset-link`), 403, 'FORBIDDEN');

    // khóa user → phiên mất hiệu lực ngay + login bị 403 ACCOUNT_LOCKED
    const lock = await admin.post(`${API}/admin/users/${userId}/lock`, { reason: 'vi phạm' });
    expect(lock.status).toBe(200);
    expect(lock.body.user.status).toBe('LOCKED');
    expect(lock.body.revokedSessions).toBeGreaterThanOrEqual(1);
    expectError(await victim.get(`${API}/me`), 401, 'TOKEN_EXPIRED');
    await clearRateLimits(ctx);
    expectError(await makeClient(ctx).post(`${API}/auth/login`, { identifier: email, password: STRONG_PASSWORD }), 403, 'ACCOUNT_LOCKED');
    // mở khóa
    expect((await admin.post(`${API}/admin/users/${userId}/unlock`)).body.user.status).toBe('ACTIVE');
    const relogin = await loginUser(ctx, email, STRONG_PASSWORD);
    // thu hồi mọi phiên
    const revoke = await admin.post(`${API}/admin/users/${userId}/sessions/revoke-all`);
    expect(revoke.status).toBe(200);
    expect(revoke.body.revoked).toBeGreaterThanOrEqual(1);
    expectError(await relogin.get(`${API}/me`), 401, 'TOKEN_EXPIRED');
    // gửi link reset mật khẩu cho user
    const sent = await admin.post(`${API}/admin/users/${userId}/password-reset-link`);
    expect(sent.status).toBe(202);
    const token = await latestResetToken(email);
    expect(token.length).toBeGreaterThan(20);
    // quota: không được thấp hơn dung lượng đã dùng
    await ctx.prisma.user.update({ where: { id: userId }, data: { storage_used_bytes: 1_000_000n } });
    expectError(await admin.patch(`${API}/admin/users/${userId}/quota`, { storageQuotaBytes: 500_000 }), 422, 'QUOTA_BELOW_USAGE');
    const quota = await admin.patch(`${API}/admin/users/${userId}/quota`, { storageQuotaBytes: 2_000_000_000 });
    expect(quota.status).toBe(200);
    expect(quota.body.user.storageQuotaBytes).toBe(2_000_000_000);
  });

  it('cấp/thu hồi role chỉ SUPER_ADMIN; luôn giữ ít nhất 1 SUPER_ADMIN; đổi role thu hồi phiên ngay', async () => {
    const admin = await loginUser(ctx, 'admin@cadence.local', SEED_PASSWORD);
    expectError(await admin.patch(`${API}/admin/users/${SEED_IDS.viewer}/role`, { role: 'ADMIN' }), 403, 'FORBIDDEN');

    const superAdmin = await loginUser(ctx, 'superadmin@cadence.local', SEED_PASSWORD);
    // không thể tự hạ khi chỉ còn 1 SUPER_ADMIN
    expectError(await superAdmin.patch(`${API}/admin/users/${SEED_IDS.superAdmin}/role`, { role: 'ADMIN' }), 422, 'LAST_SUPER_ADMIN');
    const check = await ctx.prisma.user.findUniqueOrThrow({ where: { id: SEED_IDS.superAdmin } });
    expect(check.global_role).toBe('SUPER_ADMIN');

    // tạo SUPER_ADMIN thứ hai (kích hoạt qua link đặt mật khẩu), rồi hạ SUPER_ADMIN gốc xuống ADMIN
    const email2 = uniqueEmail('super2');
    const created = await superAdmin.post(`${API}/admin/users`, { email: email2, displayName: 'Super 2', role: 'SUPER_ADMIN' });
    expect(created.status).toBe(201);
    const token = await latestResetToken(email2);
    expect((await makeClient(ctx).post(`${API}/auth/password/reset`, { token, newPassword: 'Super2-Pass!2026' })).status).toBe(200);
    const super2 = await loginUser(ctx, email2, 'Super2-Pass!2026');

    const demote = await super2.patch(`${API}/admin/users/${SEED_IDS.superAdmin}/role`, { role: 'ADMIN' });
    expect(demote.status).toBe(200);
    expect(demote.body.changed).toBe(true);
    expect(demote.body.user.globalRole).toBe('ADMIN');
    // phiên cũ của super admin gốc bị thu hồi ngay → token cũ không còn dùng được
    expectError(await superAdmin.get(`${API}/me`), 401, 'TOKEN_EXPIRED');
    // đăng nhập lại: giờ là ADMIN, không còn gọi được endpoint SUPER_ADMIN
    const demoted = await loginUser(ctx, 'superadmin@cadence.local', SEED_PASSWORD);
    expect((await demoted.get(`${API}/me`)).body.user.globalRole).toBe('ADMIN');
    expectError(await demoted.patch(`${API}/admin/users/${SEED_IDS.viewer}/role`, { role: 'ADMIN' }), 403, 'FORBIDDEN');
    // khôi phục lại vai trò SUPER_ADMIN cho tài khoản gốc (dùng super2)
    expect((await super2.patch(`${API}/admin/users/${SEED_IDS.superAdmin}/role`, { role: 'SUPER_ADMIN' })).body.user.globalRole).toBe('SUPER_ADMIN');
    // dọn: hạ super2 xuống USER để giữ seed gần như ban đầu
    expect((await super2.patch(`${API}/admin/users/${created.body.user.id}/role`, { role: 'USER' })).status).toBe(200);
  });
});

describe('Admin: cấu hình hệ thống, audit log append-only, CSV injection', () => {
  it('tắt đăng ký tự do → register 422; bật lại; đổi số ngày giữ thùng rác áp dụng cho lần xóa mới', async () => {
    const admin = await loginUser(ctx, 'admin@cadence.local', SEED_PASSWORD);
    expect((await admin.patch(`${API}/admin/settings`, { registration_enabled: false })).body.registration_enabled).toBe(false);
    expectError(
      await makeClient(ctx).post(`${API}/auth/register`, { email: uniqueEmail('blocked'), password: STRONG_PASSWORD, displayName: 'Bị chặn' }),
      422,
      'REGISTRATION_DISABLED',
    );
    expect((await admin.patch(`${API}/admin/settings`, { registration_enabled: true })).status).toBe(200);
    expectError(await admin.patch(`${API}/admin/settings`, { trash_retention_days: 0 }), 400, 'VALIDATION_ERROR');
    expectError(await admin.patch(`${API}/admin/settings`, { unknown_key: true }), 400, 'VALIDATION_ERROR');

    // đổi thời gian giữ thùng rác → purgeAt của note xóa mới phản ánh 7 ngày
    expect((await admin.patch(`${API}/admin/settings`, { trash_retention_days: 7 })).body.trash_retention_days).toBe(7);
    const { client } = await registerUser(ctx, 'purge');
    const note = (await client.post(`${API}/notes`, { title: 'Sẽ xóa' })).body;
    const before = Date.now();
    const del = await client.delete(`${API}/notes/${note.id}`);
    expect(del.status).toBe(200);
    const purgeAt = new Date(del.body.purgeAt).getTime();
    const days = (purgeAt - before) / 86_400_000;
    expect(days).toBeGreaterThan(6.99);
    expect(days).toBeLessThan(7.02);
    expect((await admin.patch(`${API}/admin/settings`, { trash_retention_days: 30 })).status).toBe(200);

    // kiểm tra get settings
    const settings = await admin.get(`${API}/admin/settings`);
    expect(settings.status).toBe(200);
    expect(settings.body.trash_retention_days).toBe(30);
    expect(settings.body.default_storage_quota_bytes).toBe(1_073_741_824);
    expect(settings.body).not.toHaveProperty('jwt');
  });

  it('audit log: ghi nhận hành động, ẩn secrets, append-only ở DB, lọc được và xuất CSV chống injection', async () => {
    const admin = await loginUser(ctx, 'admin@cadence.local', SEED_PASSWORD);
    const { client: u, email } = await registerUser(ctx, 'audit');
    // đổi mật khẩu (có mật khẩu trong request) — audit không được chứa mật khẩu
    expect((await u.post(`${API}/auth/password/change`, { currentPassword: STRONG_PASSWORD, newPassword: 'Audit-Pass!2026' })).status).toBe(200);
    // tạo user với displayName chứa công thức CSV độc hại
    const evilName = '=HYPERLINK("http://evil.example","click")';
    const evilEmail = uniqueEmail('csv');
    const created = await admin.post(`${API}/admin/users`, { email: evilEmail, displayName: evilName });
    expect(created.status).toBe(201);

    const logs = await admin.get(`${API}/admin/audit-logs?action=admin.user_create&limit=50`);
    expect(logs.status).toBe(200);
    const row = logs.body.items.find((l: { resourceId: string }) => l.resourceId === created.body.user.id);
    expect(row).toBeTruthy();
    expect(row.action).toBe('admin.user_create');
    expect(row.actorEmail).toBe('admin@cadence.local');
    expect(row.requestId).toBeTruthy();

    const pwLogs = await admin.get(`${API}/admin/audit-logs?action=auth.password_change&limit=20`);
    expect(pwLogs.body.items.length).toBeGreaterThanOrEqual(1);
    const rawJson = JSON.stringify(pwLogs.body);
    expect(rawJson).not.toContain(STRONG_PASSWORD);
    expect(rawJson).not.toContain('Audit-Pass!2026');
    expect(rawJson).not.toContain('password_hash');
    expect(rawJson).not.toContain('access_token');

    // CSV injection: ô bắt đầu bằng = phải được thêm tiền tố ' trước khi quote
    const csvRes = await admin.get(`${API}/admin/audit-logs/export.csv?action=admin.user_create`);
    expect(csvRes.status).toBe(200);
    expect(csvRes.headers['content-type']).toContain('text/csv');
    expect(csvRes.headers['content-disposition']).toContain('attachment; filename="audit-logs-');
    expect(csvRes.text).toContain('created_at');
    expect(csvRes.text).not.toContain(',"=HYPERLINK');
    expect(csvRes.text).toContain('=HYPERLINK'); // dữ liệu vẫn còn trong ô JSON (ô bắt đầu bằng { nên không phải công thức)
    expect(csvRes.text).not.toMatch(/,"=HYPERLINK/);
    expect(csvRes.text).not.toMatch(/,=HYPERLINK/);
    // xuất CSV cũng được audit
    const exportLogs = await admin.get(`${API}/admin/audit-logs?action=audit.export_csv&limit=5`);
    expect(exportLogs.body.items.length).toBeGreaterThanOrEqual(1);

    // append-only: DB từ chối UPDATE/DELETE/TRUNCATE
    const someLog = await ctx.prisma.auditLog.findFirstOrThrow({ where: { id: row.id } });
    await expect(ctx.prisma.auditLog.update({ where: { id: someLog.id }, data: { action: 'tampered' } })).rejects.toThrow();
    await expect(ctx.prisma.auditLog.delete({ where: { id: someLog.id } })).rejects.toThrow();
    await expect(ctx.prisma.loginLog.deleteMany({ where: { email_attempted: email } })).rejects.toThrow();

    // dashboard
    const dash = await admin.get(`${API}/admin/dashboard`);
    expect(dash.status).toBe(200);
    expect(dash.body.users.total).toBeGreaterThanOrEqual(6);
    expect(dash.body.users.locked).toBeGreaterThanOrEqual(0);
    expect(dash.body.notes.total).toBeGreaterThanOrEqual(19);
    expect(dash.body.bookings.total).toBeGreaterThanOrEqual(6);
    expect(dash.body.storage).toHaveProperty('usedBytes');
  });
});