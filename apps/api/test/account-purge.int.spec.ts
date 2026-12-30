import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  API,
  STRONG_PASSWORD,
  clearRateLimits,
  createTestApp,
  makeClient,
  registerUser,
  type TestContext,
} from './helpers';
import { purgeAccounts } from '../../worker/src/purge';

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

describe('Purge tài khoản PENDING_DELETION với login_logs/audit_logs append-only', () => {
  it('purgeAccounts xóa user, ẩn danh hóa login_logs/audit_logs; trigger vẫn chặn sửa nội dung/xóa log', async () => {
    const user = await registerUser(ctx, 'purge');
    const email = user.email;

    // Tạo dữ liệu: note, folder, 1 lần đăng nhập sai (login_logs có failure_reason) + 1 lần đăng nhập đúng
    const note = await user.client.post(`${API}/notes`, { title: 'Note sắp purge', contentJson: { type: 'doc', content: [] } });
    expect(note.status).toBe(201);
    const folder = await user.client.post(`${API}/folders`, { name: 'Folder sắp purge' });
    expect(folder.status).toBe(201);
    await makeClient(ctx).post(`${API}/auth/login`, { identifier: email, password: 'Wrong-Pass-123' });
    await clearRateLimits(ctx);
    await makeClient(ctx).post(`${API}/auth/login`, { identifier: email, password: STRONG_PASSWORD });

    const loginBefore = await ctx.prisma.$queryRaw<
      Array<{ id: string; user_id: string | null; email_attempted: string | null; ip_address: string | null; failure_reason: string | null }>
    >`SELECT id, user_id::text AS user_id, email_attempted::text AS email_attempted, ip_address::text AS ip_address, failure_reason
      FROM login_logs WHERE user_id = ${user.userId}::uuid ORDER BY created_at`;
    expect(loginBefore.length).toBeGreaterThanOrEqual(2);
    expect(loginBefore.some((r) => r.failure_reason !== null)).toBe(true);
    const auditBefore = await ctx.prisma.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM audit_logs WHERE actor_id = ${user.userId}::uuid OR target_user_id = ${user.userId}::uuid`;
    expect(auditBefore.length).toBeGreaterThan(0);

    // Xóa mềm tài khoản (DELETE /me yêu cầu xác thực lại bằng mật khẩu)
    const del = await user.client.delete(`${API}/me`, { password: STRONG_PASSWORD });
    expect(del.status).toBe(200);

    // Chưa tới hạn purge (30 ngày): không bị xóa
    expect(await purgeAccounts(ctx.prisma, 30, new Date())).toBe(0);
    expect(await ctx.prisma.user.findUnique({ where: { id: user.userId } })).not.toBeNull();

    // Lùi deleted_at về quá khứ xa để chỉ user này đủ điều kiện purge (không đụng user PENDING_DELETION của test khác đang chạy song song)
    await ctx.prisma.$executeRaw`UPDATE users SET deleted_at = '2000-01-01T00:00:00Z'::timestamptz WHERE id = ${user.userId}::uuid`;
    const purged = await purgeAccounts(ctx.prisma, 30, new Date());
    expect(purged).toBeGreaterThanOrEqual(1);
    expect(await ctx.prisma.user.findUnique({ where: { id: user.userId } })).toBeNull();
    expect(await ctx.prisma.note.findUnique({ where: { id: note.body.id } })).toBeNull();
    expect(await ctx.prisma.folder.findUnique({ where: { id: folder.body.id } })).toBeNull();

    // Log vẫn được giữ (append-only) nhưng đã ẩn danh hóa PII + user ref
    const ids = loginBefore.map((r) => r.id);
    const loginAfter = await ctx.prisma.$queryRaw<
      Array<{ id: string; user_id: string | null; email_attempted: string | null; ip_address: string | null; device_name: string | null; browser: string | null; os: string | null; failure_reason: string | null }>
    >`SELECT id, user_id::text AS user_id, email_attempted::text AS email_attempted, ip_address::text AS ip_address, device_name, browser, os, failure_reason
      FROM login_logs WHERE id = ANY(${ids}::uuid[]) ORDER BY created_at`;
    expect(loginAfter.length).toBe(loginBefore.length);
    for (const row of loginAfter) {
      expect(row.user_id).toBeNull();
      expect(row.email_attempted).toBeNull();
      expect(row.ip_address).toBeNull();
      expect(row.device_name).toBeNull();
      expect(row.browser).toBeNull();
      expect(row.os).toBeNull();
    }
    const auditAfter = await ctx.prisma.$queryRaw<Array<{ id: string; actor_id: string | null; target_user_id: string | null; ip_address: string | null; user_agent: string | null; action: string }>>`
      SELECT id, actor_id::text AS actor_id, target_user_id::text AS target_user_id, ip_address::text AS ip_address, user_agent, action
      FROM audit_logs WHERE id = ANY(${auditBefore.map((r) => r.id)}::uuid[])`;
    expect(auditAfter.length).toBe(auditBefore.length);
    for (const row of auditAfter) {
      expect(row.actor_id).toBeNull();
      expect(row.target_user_id).toBeNull();
    }

    // Trigger append-only vẫn bảo vệ: không thể sửa nội dung, xóa hay truncate log
    const failedLog = loginAfter.find((r) => r.failure_reason !== null)!;
    const someLoginId = loginAfter[0].id;
    const someAuditId = auditAfter[0].id;
    await expect(ctx.prisma.$executeRaw`UPDATE login_logs SET success = false WHERE id = ${someLoginId}::uuid`).rejects.toThrow(/append-only/);
    await expect(ctx.prisma.$executeRaw`UPDATE login_logs SET device_name = 'hacked' WHERE id = ${someLoginId}::uuid`).rejects.toThrow(/append-only/);
    await expect(ctx.prisma.$executeRaw`DELETE FROM login_logs WHERE id = ${someLoginId}::uuid`).rejects.toThrow(/append-only/);
    await expect(ctx.prisma.$executeRaw`UPDATE audit_logs SET action = 'hacked' WHERE id = ${someAuditId}::uuid`).rejects.toThrow(/append-only/);
    await expect(ctx.prisma.$executeRaw`UPDATE audit_logs SET changes = '{}'::jsonb WHERE id = ${someAuditId}::uuid`).rejects.toThrow(/append-only/);
    await expect(ctx.prisma.$executeRaw`DELETE FROM audit_logs WHERE id = ${someAuditId}::uuid`).rejects.toThrow(/append-only/);

    // Ẩn danh hóa (đưa cột nullable về NULL) vẫn được phép
    await ctx.prisma.$executeRaw`UPDATE login_logs SET failure_reason = NULL WHERE id = ${failedLog.id}::uuid`;
    const cleared = await ctx.prisma.$queryRaw<Array<{ failure_reason: string | null }>>`
      SELECT failure_reason FROM login_logs WHERE id = ${failedLog.id}::uuid`;
    expect(cleared[0].failure_reason).toBeNull();
  });
});
