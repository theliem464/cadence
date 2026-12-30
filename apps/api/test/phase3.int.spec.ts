import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomInt, randomUUID } from 'crypto';
import { Queue, Worker } from 'bullmq';
import {
  API,
  SEED_PASSWORD,
  clearRateLimits,
  createTestApp,
  doc,
  expectError,
  loginUser,
  makeClient,
  readOutbox,
  registerUser,
  type TestClient,
  type TestContext,
} from './helpers';
import { totpCode } from '../src/modules/auth/totp';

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

async function createNote(client: TestClient, title: string, text: string, folderId?: string): Promise<{ id: string; version: number }> {
  const res = await client.post(`${API}/notes`, {
    ...(folderId ? { folderId } : {}),
    title,
    contentJson: doc(text),
  });
  if (res.status !== 201) throw new Error(`create note failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
}

async function shareNoteWith(noteId: string, ownerId: string, userId: string, role: 'VIEWER' | 'COMMENTER' | 'EDITOR' | 'OWNER') {
  await ctx.prisma.resourceMember.create({ data: { note_id: noteId, user_id: userId, role, granted_by: ownerId } });
}

function uniquePhone(): string {
  return `+849${String(randomInt(0, 100_000_000)).padStart(8, '0')}`;
}

async function latestOtp(phone: string): Promise<string> {
  const raw = await ctx.redis.client.lrange('otp:outbox', 0, 99);
  for (const item of raw) {
    const parsed = JSON.parse(item) as { phone: string; code: string };
    if (parsed.phone === phone) return parsed.code;
  }
  throw new Error(`Không có OTP trong outbox cho ${phone}`);
}

function wrongOtp(code: string): string {
  return code === '000000' ? '111111' : '000000';
}

// ================================================================ 1. Note Lock

describe('Note Lock: PIN/mật khẩu, ẩn nội dung ở mọi đường đọc, mở khóa theo phiên 10 phút', () => {
  it('chỉ OWNER đặt khóa; khóa → ẩn nội dung với list/search/versions/export/comment; unlock theo phiên; gỡ khóa', async () => {
    const owner = await registerUser(ctx, 'lowner');
    const viewer = await registerUser(ctx, 'lviewer');
    const stranger = await registerUser(ctx, 'lstranger');
    const note = await createNote(owner.client, 'Két sắt bí mật', 'Nội dung bí mật của két sắt', undefined);
    await shareNoteWith(note.id, owner.userId, viewer.userId, 'VIEWER');

    // Không phải OWNER không được khóa / gỡ khóa
    expectError(await viewer.client.post(`${API}/notes/${note.id}/lock`, { pin: '482915' }), 403);
    expectError(await stranger.client.post(`${API}/notes/${note.id}/lock`, { pin: '482915' }), 404);
    expectError(await owner.client.post(`${API}/notes/${note.id}/lock`, { pin: '1234' }), 422, 'WEAK_PIN');
    expectError(await owner.client.post(`${API}/notes/${note.id}/lock`, { password: 'short' }), 400, 'VALIDATION_ERROR');

    // Đặt khóa bằng PIN
    const locked = await owner.client.post(`${API}/notes/${note.id}/lock`, { pin: '482915' });
    expect(locked.status).toBe(200);
    expect(locked.body).toEqual({ ok: true, isLocked: true });
    const row = await ctx.prisma.$queryRaw<Array<{ lock_pin_hash: string | null; lock_password_hash: string | null }>>`
      SELECT lock_pin_hash, lock_password_hash FROM notes WHERE id = ${note.id}::uuid`;
    expect(row[0].lock_pin_hash).toBeTruthy();
    expect(row[0].lock_pin_hash).not.toContain('482915');
    expect(row[0].lock_password_hash).toBeNull();

    // Mọi đường đọc nội dung đều bị chặn
    expectError(await owner.client.get(`${API}/notes/${note.id}`), 403, 'NOTE_LOCKED');
    expectError(await viewer.client.get(`${API}/notes/${note.id}`), 403, 'NOTE_LOCKED');
    expectError(await stranger.client.get(`${API}/notes/${note.id}`), 404); // vẫn không lộ ID
    expectError(await owner.client.patch(`${API}/notes/${note.id}`, { title: 'Đổi tên', version: note.version }), 403, 'NOTE_LOCKED');
    expectError(await owner.client.get(`${API}/notes/${note.id}/versions`), 403, 'NOTE_LOCKED');
    expectError(await owner.client.post(`${API}/notes/${note.id}/versions`, { version: note.version }), 403, 'NOTE_LOCKED');
    expectError(await owner.client.post(`${API}/notes/${note.id}/export?format=md`), 403, 'NOTE_LOCKED');
    expectError(
      await owner.client.post(`${API}/comments`, { resourceType: 'NOTE', resourceId: note.id, body: 'Bình luận' }),
      403,
      'NOTE_LOCKED',
    );

    // List ẩn tiêu đề + excerpt
    const listRes = await owner.client.get(`${API}/notes?limit=50`);
    expect(listRes.status).toBe(200);
    const listed = listRes.body.items.find((n: { id: string }) => n.id === note.id);
    expect(listed).toMatchObject({ title: null, excerpt: null, isLocked: true });
    expect(JSON.stringify(listRes.body)).not.toContain('Két sắt');
    expect(JSON.stringify(listRes.body)).not.toContain('Nội dung bí mật');

    // Search không khớp theo nội dung khi khóa, không lộ title/excerpt
    const searchTerm = await owner.client.get(`${API}/search?q=${encodeURIComponent('bí mật')}`);
    expect(searchTerm.status).toBe(200);
    expect(searchTerm.body.items.some((n: { id: string }) => n.id === note.id)).toBe(false);
    const searchAll = await owner.client.get(`${API}/search?limit=50`);
    const item = searchAll.body.items.find((n: { id: string }) => n.id === note.id);
    expect(item).toMatchObject({ title: null, excerpt: null, isLocked: true });

    // Sai mã: đếm attempts, lần thứ 5 khóa 15 phút
    for (let i = 1; i <= 4; i++) {
      const bad = await owner.client.post(`${API}/notes/${note.id}/unlock`, { secret: '000000' });
      expectError(bad, 401, 'INVALID_UNLOCK_SECRET');
      expect(bad.body.error.details.remaining).toBe(5 - i);
    }
    expectError(await owner.client.post(`${API}/notes/${note.id}/unlock`, { secret: '000000' }), 429);
    expectError(await owner.client.post(`${API}/notes/${note.id}/unlock`, { secret: '482915' }), 429);
    // Hết thời gian khóa (mô phỏng) → mở khóa đúng
    await ctx.prisma.$executeRaw`UPDATE notes SET lock_failed_attempts = 0, lock_locked_until = NULL WHERE id = ${note.id}::uuid`;

    // Viewer mở khóa đúng → chỉ phiên viewer được xem
    const viewerUnlock = await viewer.client.post(`${API}/notes/${note.id}/unlock`, { secret: '482915' });
    expect(viewerUnlock.status).toBe(200);
    expect(new Date(viewerUnlock.body.unlockedUntil).getTime()).toBeGreaterThan(Date.now() + 9 * 60_000);
    const viewerGet = await viewer.client.get(`${API}/notes/${note.id}`);
    expect(viewerGet.status).toBe(200);
    expect(viewerGet.body.isLocked).toBe(true);
    expect(JSON.stringify(viewerGet.body.contentJson)).toContain('Nội dung bí mật');
    // Phiên owner chưa mở khóa vẫn bị chặn
    expectError(await owner.client.get(`${API}/notes/${note.id}`), 403, 'NOTE_LOCKED');
    // Viewer không được gỡ khóa
    expectError(await viewer.client.delete(`${API}/notes/${note.id}/lock`), 403);

    // Owner mở khóa đúng
    const ownerUnlock = await owner.client.post(`${API}/notes/${note.id}/unlock`, { secret: '482915' });
    expect(ownerUnlock.status).toBe(200);
    const ownerGet = await owner.client.get(`${API}/notes/${note.id}`);
    expect(ownerGet.status).toBe(200);
    expect(JSON.stringify(ownerGet.body.contentJson)).toContain('Nội dung bí mật');
    expect((await owner.client.patch(`${API}/notes/${note.id}`, { title: 'Két sắt đã mở', version: note.version })).status).toBe(200);
    // Search khớp lại khi đã unlock trong phiên
    const searchUnlocked = await owner.client.get(`${API}/search?q=${encodeURIComponent('bí mật')}`);
    expect(searchUnlocked.body.items.some((n: { id: string }) => n.id === note.id)).toBe(true);
    // Export được khi đã unlock
    const exp = await owner.client.post(`${API}/notes/${note.id}/export?format=md`);
    expect(exp.status).toBe(200);
    expect(exp.body.content).toContain('Nội dung bí mật');

    // Đổi khóa (đặt lại PIN mới) khi đang unlock → mọi phiên phải mở khóa lại
    const relock = await owner.client.post(`${API}/notes/${note.id}/lock`, { password: 'CorrectHorse1' });
    expect(relock.status).toBe(200);
    expectError(await viewer.client.get(`${API}/notes/${note.id}`), 403, 'NOTE_LOCKED');
    expectError(await owner.client.get(`${API}/notes/${note.id}`), 403, 'NOTE_LOCKED');
    expectError(await owner.client.delete(`${API}/notes/${note.id}/lock`), 403, 'NOTE_LOCKED'); // phải unlock trước khi gỡ
    expectError(await owner.client.post(`${API}/notes/${note.id}/unlock`, { secret: '482915' }), 401, 'INVALID_UNLOCK_SECRET');
    expect((await owner.client.post(`${API}/notes/${note.id}/unlock`, { secret: 'CorrectHorse1' })).status).toBe(200);
    expect((await owner.client.get(`${API}/notes/${note.id}`)).status).toBe(200);

    // Gỡ khóa: cần OWNER + đã unlock trong phiên
    expect((await owner.client.delete(`${API}/notes/${note.id}/lock`)).status).toBe(200);
    expect((await viewer.client.get(`${API}/notes/${note.id}`)).status).toBe(200);
    expectError(await owner.client.delete(`${API}/notes/${note.id}/lock`), 409, 'NOT_LOCKED');
    expectError(await stranger.client.get(`${API}/notes/${note.id}`), 404);
  });
});

// ================================================================ 2. Templates

describe('Templates: mẫu hệ thống + mẫu cá nhân, tạo note từ mẫu, chuyển note thành mẫu', () => {
  it('list/get/CRUD, sanitize nội dung, phân quyền chủ sở hữu, dùng mẫu, chuyển từ note', async () => {
    const alice = await registerUser(ctx, 'talice');
    const bob = await registerUser(ctx, 'tbob');

    // 4 mẫu hệ thống đã seed
    const sys = await alice.client.get(`${API}/templates?limit=50`);
    expect(sys.status).toBe(200);
    const sysItems = sys.body.items.filter((t: { isSystem: boolean }) => t.isSystem);
    expect(sysItems.length).toBeGreaterThanOrEqual(4);
    expect(sysItems[0]).toHaveProperty('preview');
    expect(sysItems[0]).not.toHaveProperty('contentJson');
    const sysId = sysItems[0].id as string;
    const sysOne = await alice.client.get(`${API}/templates/${sysId}`);
    expect(sysOne.status).toBe(200);
    expect(sysOne.body).toHaveProperty('contentJson');
    expectError(await alice.client.patch(`${API}/templates/${sysId}`, { name: 'Sửa mẫu hệ thống' }), 403, 'TEMPLATE_READONLY');
    expectError(await alice.client.delete(`${API}/templates/${sysId}`), 403, 'TEMPLATE_READONLY');

    // Tạo mẫu cá nhân với nội dung chứa XSS/javascript: → được sanitize
    const dirty = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Biên bản họp tuần ' },
            { type: 'text', text: 'bấm vào đây', marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }] },
            { type: 'text', text: ' <script>alert(1)</script>' },
          ],
        },
        { type: 'script', content: [{ type: 'text', text: 'alert(2)' }] },
      ],
    };
    const created = await alice.client.post(`${API}/templates`, {
      name: 'Mẫu họp của tôi',
      description: 'Mô tả',
      category: 'MEETING_MINUTES',
      contentJson: dirty,
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ name: 'Mẫu họp của tôi', category: 'MEETING_MINUTES', isSystem: false, ownerId: alice.userId });
    const serialized = JSON.stringify(created.body.contentJson);
    expect(serialized).not.toContain('javascript:');
    expect(serialized).not.toContain('"script"');
    expect(serialized).not.toContain('alert(2)');
    expect(created.body.contentText).toContain('Biên bản họp tuần');
    const tplId = created.body.id as string;

    // Mẫu cá nhân chỉ chủ sở hữu thấy
    const bobList = await bob.client.get(`${API}/templates?limit=50`);
    expect(bobList.body.items.some((t: { id: string }) => t.id === tplId)).toBe(false);
    expectError(await bob.client.get(`${API}/templates/${tplId}`), 404);
    expectError(await bob.client.patch(`${API}/templates/${tplId}`, { name: 'Chiếm' }), 404);
    expectError(await bob.client.delete(`${API}/templates/${tplId}`), 404);
    expectError(await bob.client.post(`${API}/templates/${tplId}/use`, { title: 'Lấy trộm' }), 404);

    // PATCH cập nhật tên + nội dung
    const updated = await alice.client.patch(`${API}/templates/${tplId}`, {
      name: 'Mẫu họp (sửa)',
      contentJson: doc('Nội dung mẫu sau khi sửa'),
    });
    expect(updated.status).toBe(200);
    expect(updated.body.name).toBe('Mẫu họp (sửa)');
    expect(updated.body.contentText).toContain('Nội dung mẫu sau khi sửa');
    // PATCH chỉ tên không mất nội dung
    const renamed = await alice.client.patch(`${API}/templates/${tplId}`, { name: 'Mẫu họp v3' });
    expect(renamed.body.name).toBe('Mẫu họp v3');
    expect(renamed.body.contentText).toContain('Nội dung mẫu sau khi sửa');

    // Dùng mẫu → tạo note (có/không folder)
    const fromTpl = await alice.client.post(`${API}/templates/${tplId}/use`, { title: 'Biên bản 01' });
    expect(fromTpl.status).toBe(201);
    expect(fromTpl.body).toMatchObject({ title: 'Biên bản 01', role: 'OWNER' });
    expect(JSON.stringify(fromTpl.body.contentJson)).toContain('Nội dung mẫu sau khi sửa');
    const folderRes = await alice.client.post(`${API}/folders`, { name: `TplFolder-${randomUUID().slice(0, 8)}` });
    expect(folderRes.status).toBe(201);
    const inFolder = await alice.client.post(`${API}/templates/${tplId}/use`, { folderId: folderRes.body.id });
    expect(inFolder.status).toBe(201);
    expect(inFolder.body.title).toBe('Mẫu họp v3');
    expect(inFolder.body.folderId).toBe(folderRes.body.id);
    // Folder không có quyền → 404
    const bobFolder = await bob.client.post(`${API}/folders`, { name: `BobFolder-${randomUUID().slice(0, 8)}` });
    expectError(await alice.client.post(`${API}/templates/${tplId}/use`, { folderId: bobFolder.body.id }), 404);

    // Dùng mẫu hệ thống
    const fromSys = await alice.client.post(`${API}/templates/${sysId}/use`, {});
    expect(fromSys.status).toBe(201);
    expect(fromSys.body.title).toBe(sysOne.body.name);

    // Chuyển note thành template (chỉ OWNER)
    const note = await createNote(alice.client, 'Note nguồn', 'Nội dung note nguồn để làm mẫu');
    const converted = await alice.client.post(`${API}/notes/${note.id}/convert-to-template`, { name: 'Từ note', category: 'JOURNAL' });
    expect(converted.status).toBe(201);
    expect(converted.body).toMatchObject({ name: 'Từ note', category: 'JOURNAL', isSystem: false });
    expect(converted.body.contentText).toContain('Nội dung note nguồn');
    expectError(await bob.client.post(`${API}/notes/${note.id}/convert-to-template`, { name: 'Chiếm' }), 404);
    await shareNoteWith(note.id, alice.userId, bob.userId, 'EDITOR');
    expectError(await bob.client.post(`${API}/notes/${note.id}/convert-to-template`, { name: 'Không phải chủ' }), 403);

    // Xóa mẫu cá nhân
    const del = await alice.client.delete(`${API}/templates/${tplId}`);
    expect(del.status).toBe(200);
    expectError(await alice.client.get(`${API}/templates/${tplId}`), 404);
    // Mẫu hệ thống vẫn còn
    expect((await alice.client.get(`${API}/templates/${sysId}`)).status).toBe(200);
  });
});

// ================================================================ 3. Search

describe('Tìm kiếm nâng cao: tsvector + không dấu, bộ lọc, phân trang cursor, ẩn note không quyền/đã khóa', () => {
  it('tìm theo tiêu đề/nội dung không dấu, lọc folder/tag/archived/locked/ngày, IDOR, cursor, giới hạn', async () => {
    const alice = await registerUser(ctx, 'salice');
    const bob = await registerUser(ctx, 'sbob');

    const folderRes = await alice.client.post(`${API}/folders`, { name: `SearchFolder-${randomUUID().slice(0, 8)}` });
    expect(folderRes.status).toBe(201);
    const folderId = folderRes.body.id as string;
    const n1 = await createNote(alice.client, 'Kế hoạch họp quý', 'Doanh thu tăng trưởng mạnh mẽ trong năm', folderId);
    const n2 = await createNote(alice.client, 'Ghi chú cá nhân', 'Mua sữa và bánh mì');
    const n3 = await createNote(alice.client, 'Danh sách việc', 'Hoàn thành báo cáo doanh thu tháng 12', folderId);

    // Tag cho n3
    const tagRows = await ctx.prisma.$queryRaw<Array<{ id: string }>>`
      INSERT INTO tags (owner_id, name, color) VALUES (${alice.userId}::uuid, 'finance', '#22c55e') RETURNING id`;
    const tagId = tagRows[0].id;
    await ctx.prisma.$executeRaw`INSERT INTO note_tags (note_id, tag_id) VALUES (${n3.id}::uuid, ${tagId}::uuid)`;
    // n2 archived true
    await ctx.prisma.$executeRaw`
      INSERT INTO note_user_states (user_id, note_id, is_archived) VALUES (${alice.userId}::uuid, ${n2.id}::uuid, true)
      ON CONFLICT (user_id, note_id) DO UPDATE SET is_archived = true`;

    // Không dấu vẫn khớp có dấu
    const r1 = await alice.client.get(`${API}/search?q=${encodeURIComponent('hop')}`);
    expect(r1.status).toBe(200);
    const ids1 = r1.body.items.map((i: { id: string }) => i.id);
    expect(ids1).toContain(n1.id);
    expect(ids1).not.toContain(n2.id);
    expect(r1.body.items.find((i: { id: string }) => i.id === n1.id).excerpt).toContain('Doanh thu');

    // Theo nội dung
    const r2 = await alice.client.get(`${API}/search?q=${encodeURIComponent('doanh thu')}`);
    expect(r2.body.items.map((i: { id: string }) => i.id).sort()).toEqual([n1.id, n3.id].sort());

    // Lọc folder, tag, author
    const rFolder = await alice.client.get(`${API}/search?folderId=${folderId}&limit=50`);
    expect(rFolder.body.items.map((i: { id: string }) => i.id).sort()).toEqual([n1.id, n3.id].sort());
    const rTag = await alice.client.get(`${API}/search?tagId=${tagId}`);
    expect(rTag.body.items.map((i: { id: string }) => i.id)).toEqual([n3.id]);
    const rAuthorOther = await alice.client.get(`${API}/search?authorId=${bob.userId}`);
    expect(rAuthorOther.body.items).toHaveLength(0);

    // Folder của người khác → 404 (không lộ)
    const bobFolder = await bob.client.post(`${API}/folders`, { name: `BobSearch-${randomUUID().slice(0, 8)}` });
    expectError(await alice.client.get(`${API}/search?folderId=${bobFolder.body.id}`), 404);

    // archived filter
    const rArchived = await alice.client.get(`${API}/search?archived=true`);
    expect(rArchived.body.items.map((i: { id: string }) => i.id)).toEqual([n2.id]);
    const rNotArchived = await alice.client.get(`${API}/search?archived=false&limit=50`);
    expect(rNotArchived.body.items.map((i: { id: string }) => i.id)).not.toContain(n2.id);

    // Ngày: khoảng tương lai rỗng, khoảng ngược → 422
    const rFuture = await alice.client.get(`${API}/search?createdFrom=${encodeURIComponent('2099-01-01T00:00:00.000Z')}`);
    expect(rFuture.body.items).toHaveLength(0);
    expectError(
      await alice.client.get(`${API}/search?createdFrom=${encodeURIComponent('2030-01-02T00:00:00.000Z')}&createdTo=${encodeURIComponent('2030-01-01T00:00:00.000Z')}`),
      422,
      'INVALID_RANGE',
    );

    // Ký tự đại diện không làm lộ tất cả
    const rWildcard = await alice.client.get(`${API}/search?q=${encodeURIComponent('%')}`);
    expect(rWildcard.status).toBe(200);
    expect(rWildcard.body.items).toHaveLength(0);

    // Cursor phân trang (limit=1)
    const p1 = await alice.client.get(`${API}/search?limit=1`);
    expect(p1.status).toBe(200);
    expect(p1.body.items).toHaveLength(1);
    expect(p1.body.nextCursor).toBeTruthy();
    const p2 = await alice.client.get(`${API}/search?limit=1&cursor=${encodeURIComponent(p1.body.nextCursor)}`);
    expect(p2.body.items).toHaveLength(1);
    expect(p2.body.items[0].id).not.toBe(p1.body.items[0].id);

    // Bob không thấy gì khi chưa được chia sẻ
    const bobAll = await bob.client.get(`${API}/search?q=${encodeURIComponent('doanh thu')}`);
    expect(bobAll.status).toBe(200);
    expect(bobAll.body.items).toHaveLength(0);

    // Chia sẻ folder cho bob VIEWER → bob tìm thấy note trong folder, nhưng không thấy n2 (không share)
    await ctx.prisma.resourceMember.create({ data: { folder_id: folderId, user_id: bob.userId, role: 'VIEWER', granted_by: alice.userId } });
    const bobShared = await bob.client.get(`${API}/search?q=${encodeURIComponent('doanh thu')}`);
    expect(bobShared.body.items.map((i: { id: string }) => i.id).sort()).toEqual([n1.id, n3.id].sort());
    const bobN2 = await bob.client.get(`${API}/search?q=${encodeURIComponent('sữa')}`);
    expect(bobN2.body.items).toHaveLength(0);

    // Khóa n1: không khớp theo nội dung + bị ẩn title/excerpt; lọc locked=true/false
    expect((await alice.client.post(`${API}/notes/${n1.id}/lock`, { pin: '739251' })).status).toBe(200);
    const rLockedTerm = await alice.client.get(`${API}/search?q=${encodeURIComponent('doanh thu')}`);
    expect(rLockedTerm.body.items.map((i: { id: string }) => i.id)).toEqual([n3.id]);
    const rLockedOnly = await alice.client.get(`${API}/search?locked=true`);
    expect(rLockedOnly.body.items).toHaveLength(1);
    expect(rLockedOnly.body.items[0]).toMatchObject({ id: n1.id, title: null, excerpt: null, isLocked: true });
    expect(JSON.stringify(rLockedOnly.body)).not.toContain('Kế hoạch họp');
    const rUnlockedOnly = await alice.client.get(`${API}/search?locked=false&limit=50`);
    expect(rUnlockedOnly.body.items.map((i: { id: string }) => i.id)).not.toContain(n1.id);
    // Bob cũng không khớp nội dung note đã khóa
    const bobLocked = await bob.client.get(`${API}/search?q=${encodeURIComponent('doanh thu')}`);
    expect(bobLocked.body.items.map((i: { id: string }) => i.id)).toEqual([n3.id]);
  });
});

// ================================================================ 4. Export note

describe('Xuất note (md/json/html)', () => {
  it('xuất đúng định dạng, escape HTML, kiểm tra quyền', async () => {
    const owner = await registerUser(ctx, 'eowner');
    const viewer = await registerUser(ctx, 'eviewer');
    const stranger = await registerUser(ctx, 'estranger');
    const contentJson = {
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Tiêu đề mục' }] },
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Chữ đậm', marks: [{ type: 'bold' }] },
            { type: 'text', text: ' và <b>không phải thẻ</b> & "trích dẫn"' },
          ],
        },
        { type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Mục một' }] }] }] },
      ],
    };
    const noteRes = await owner.client.post(`${API}/notes`, { title: 'Báo cáo <2026>', contentJson });
    expect(noteRes.status).toBe(201);
    const noteId = noteRes.body.id as string;
    await shareNoteWith(noteId, owner.userId, viewer.userId, 'VIEWER');

    const md = await owner.client.post(`${API}/notes/${noteId}/export?format=md`);
    expect(md.status).toBe(200);
    expect(md.body.mime).toBe('text/markdown');
    expect(md.body.filename).toMatch(/^Bao-cao-2026.*\.md$/);
    expect(md.body.content).toContain('# Báo cáo <2026>');
    expect(md.body.content).toContain('## Tiêu đề mục');
    expect(md.body.content).toContain('**Chữ đậm**');
    expect(md.body.content).toContain('- Mục một');

    const json = await owner.client.post(`${API}/notes/${noteId}/export?format=json`);
    expect(json.status).toBe(200);
    const parsed = JSON.parse(json.body.content);
    expect(parsed.title).toBe('Báo cáo <2026>');
    expect(parsed.version).toBe(1);
    expect(parsed.contentJson.type).toBe('doc');

    // VIEWER có export_content → được phép
    const viewerExp = await viewer.client.post(`${API}/notes/${noteId}/export?format=html`);
    expect(viewerExp.status).toBe(200);
    expect(viewerExp.body.mime).toBe('text/html');
    expect(viewerExp.body.content).toContain('<h2>Tiêu đề mục</h2>');
    expect(viewerExp.body.content).toContain('<strong>Chữ đậm</strong>');
    expect(viewerExp.body.content).toContain('&lt;b&gt;không phải thẻ&lt;/b&gt; &amp; &quot;trích dẫn&quot;');
    expect(viewerExp.body.content).not.toContain('<script');
    expect(viewerExp.body.content).toContain('<title>Báo cáo &lt;2026&gt;</title>');
    expect(viewerExp.body.content).toContain('<li><p>Mục một</p></li>');

    expectError(await stranger.client.post(`${API}/notes/${noteId}/export?format=md`), 404);
    expectError(await owner.client.post(`${API}/notes/${noteId}/export?format=pdf`), 400, 'VALIDATION_ERROR');
  });
});

// ================================================================ 5. OTP điện thoại

describe('OTP điện thoại: request/verify, đăng ký & đăng nhập, cooldown, giới hạn lần sai, hết hạn, 2FA', () => {
  it('đăng ký mới bằng OTP, không lưu mã gốc, verify sai/đúng, đăng nhập lại, cooldown', async () => {
    const phone = uniquePhone();
    const anon = makeClient(ctx);
    const req1 = await anon.post(`${API}/auth/otp/request`, { phone });
    expect(req1.status).toBe(202);
    expect(req1.body).toEqual({ ok: true });
    const code1 = await latestOtp(phone);
    expect(code1).toMatch(/^\d{6}$/);
    // DB chỉ lưu hash, không lưu plaintext
    const rows = await ctx.prisma.$queryRaw<Array<{ code_hash: string; consumed_at: Date | null; purpose: string }>>`
      SELECT code_hash, consumed_at, purpose::text AS purpose FROM otp_codes WHERE phone = ${phone} ORDER BY created_at DESC`;
    expect(rows.length).toBe(1);
    expect(rows[0].code_hash).not.toBe(code1);
    expect(rows[0].code_hash).not.toContain(code1);
    expect(rows[0].code_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(rows[0].purpose).toBe('REGISTER');
    expect(rows[0].consumed_at).toBeNull();

    // Gửi lại trong 60s → 429 OTP_COOLDOWN
    expectError(await anon.post(`${API}/auth/otp/request`, { phone }), 429);

    // Verify sai → 400 OTP_INVALID, attempts tăng
    expectError(await anon.post(`${API}/auth/otp/verify`, { phone, code: wrongOtp(code1) }), 400, 'OTP_INVALID');
    const afterBad = await ctx.prisma.$queryRaw<Array<{ attempts: number }>>`
      SELECT attempts FROM otp_codes WHERE phone = ${phone} ORDER BY created_at DESC LIMIT 1`;
    expect(afterBad[0].attempts).toBe(1);

    // Verify đúng → tạo user mới + phiên
    const cli = makeClient(ctx);
    const ok = await cli.post(`${API}/auth/otp/verify`, { phone, code: code1 });
    expect(ok.status).toBe(200);
    expect(ok.body.isNewUser).toBe(true);
    expect(ok.body.user).toMatchObject({ email: null, emailVerified: false, globalRole: 'USER', status: 'ACTIVE' });
    expect(ok.body.user.displayName).toContain(phone.slice(-4));
    expect(ok.body.csrfToken).toBeTruthy();
    expect(cli.cookies.access_token).toBeTruthy();
    const me = await cli.get(`${API}/me`);
    expect(me.status).toBe(200);
    expect(me.body.user.id).toBe(ok.body.user.id);
    expect(me.body.user.email).toBeNull();
    expect(me.body.auth.hasPassword).toBe(false);
    const userId = ok.body.user.id as string;
    const userRow = await ctx.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    expect(userRow.phone).toBe(phone);
    expect(userRow.phone_verified_at).not.toBeNull();
    expect(userRow.password_hash).toBeNull();
    // Có calendar mặc định + preference
    expect(await ctx.prisma.calendar.count({ where: { owner_id: userId, is_default: true } })).toBe(1);
    const consumed = await ctx.prisma.$queryRaw<Array<{ consumed_at: Date | null }>>`
      SELECT consumed_at FROM otp_codes WHERE phone = ${phone} ORDER BY created_at DESC LIMIT 1`;
    expect(consumed[0].consumed_at).not.toBeNull();
    // Dùng lại mã cũ → thất bại
    expectError(await makeClient(ctx).post(`${API}/auth/otp/verify`, { phone, code: code1 }), 400, 'OTP_INVALID');
    // login log method OTP
    const log = await ctx.prisma.loginLog.findFirst({ where: { user_id: userId, success: true }, orderBy: { created_at: 'desc' } });
    expect(log?.method).toBe('OTP');

    // Đăng nhập lại: xóa cooldown (mô phỏng hết 60s) → mã mới → cùng user
    await ctx.redis.client.del(`otp:cooldown:${phone}`);
    expect((await anon.post(`${API}/auth/otp/request`, { phone, purpose: 'LOGIN' })).status).toBe(202);
    const code2 = await latestOtp(phone);
    const raw2 = await ctx.prisma.$queryRaw<Array<{ purpose: string }>>`
      SELECT purpose::text AS purpose FROM otp_codes WHERE phone = ${phone} ORDER BY created_at DESC LIMIT 1`;
    expect(raw2[0].purpose).toBe('LOGIN');
    const cli2 = makeClient(ctx);
    const ok2 = await cli2.post(`${API}/auth/otp/verify`, { phone, code: code2 });
    expect(ok2.status).toBe(200);
    expect(ok2.body.isNewUser).toBe(false);
    expect(ok2.body.user.id).toBe(userId);
    expect(await ctx.prisma.user.count({ where: { phone } })).toBe(1);
  });

  it('quá 5 lần sai → khóa OTP (429); OTP hết hạn → 400; số không tồn tại khi tắt đăng ký không gửi mã', async () => {
    const phone = uniquePhone();
    const anon = makeClient(ctx);
    expect((await anon.post(`${API}/auth/otp/request`, { phone })).status).toBe(202);
    const code = await latestOtp(phone);
    const bad = wrongOtp(code);
    for (let i = 1; i <= 4; i++) {
      expectError(await makeClient(ctx).post(`${API}/auth/otp/verify`, { phone, code: bad }), 400, 'OTP_INVALID');
    }
    expectError(await makeClient(ctx).post(`${API}/auth/otp/verify`, { phone, code: bad }), 429);
    // Hết attempts: mã đúng cũng không dùng được
    expectError(await makeClient(ctx).post(`${API}/auth/otp/verify`, { phone, code }), 429);

    // Hết hạn
    const phone2 = uniquePhone();
    await clearRateLimits(ctx);
    expect((await anon.post(`${API}/auth/otp/request`, { phone: phone2 })).status).toBe(202);
    const code2 = await latestOtp(phone2);
    await ctx.prisma.$executeRaw`UPDATE otp_codes SET expires_at = now() - interval '1 minute' WHERE phone = ${phone2}`;
    expectError(await makeClient(ctx).post(`${API}/auth/otp/verify`, { phone: phone2, code: code2 }), 400, 'OTP_INVALID');

    // Tắt đăng ký: số mới vẫn nhận 202 (không lộ) nhưng không tạo OTP
    const phone3 = uniquePhone();
    await clearRateLimits(ctx);
    await ctx.prisma.$executeRaw`UPDATE system_settings SET value = 'false'::jsonb WHERE key = 'registration_enabled'`;
    try {
      expect((await anon.post(`${API}/auth/otp/request`, { phone: phone3 })).status).toBe(202);
      const raw = await ctx.redis.client.lrange('otp:outbox', 0, 99);
      expect(raw.some((r) => (JSON.parse(r) as { phone: string }).phone === phone3)).toBe(false);
      expectError(await makeClient(ctx).post(`${API}/auth/otp/verify`, { phone: phone3, code: '123456' }), 400, 'OTP_INVALID');
    } finally {
      await ctx.prisma.$executeRaw`UPDATE system_settings SET value = 'true'::jsonb WHERE key = 'registration_enabled'`;
    }
  });

  it('OTP + 2FA: user bật TOTP đăng nhập bằng SĐT phải qua bước 2FA', async () => {
    const user = await registerUser(ctx, 'otp2fa');
    // Bật 2FA
    const setup = await user.client.post(`${API}/auth/2fa/setup`);
    expect(setup.status).toBe(200);
    const secret = setup.body.secret as string;
    const enabled = await user.client.post(`${API}/auth/2fa/enable`, { code: totpCode(secret) });
    expect(enabled.status).toBe(200);
    // Gắn số điện thoại đã xác thực cho user
    const phone = uniquePhone();
    await ctx.prisma.$executeRaw`UPDATE users SET phone = ${phone}, phone_verified_at = now() WHERE id = ${user.userId}::uuid`;

    const anon = makeClient(ctx);
    expect((await anon.post(`${API}/auth/otp/request`, { phone })).status).toBe(202);
    const code = await latestOtp(phone);
    const verify = await anon.post(`${API}/auth/otp/verify`, { phone, code });
    expect(verify.status).toBe(200);
    expect(verify.body.twoFactorRequired).toBe(true);
    expect(verify.body.challengeToken).toBeTruthy();
    expect(verify.body.methods).toEqual(['totp', 'recovery_code']);
    expect(anon.cookies.access_token).toBeUndefined();

    const login2fa = await anon.post(`${API}/auth/login/2fa`, {
      challengeToken: verify.body.challengeToken,
      code: totpCode(secret, Date.now() + 30_000),
    });
    expect(login2fa.status).toBe(200);
    expect(login2fa.body.user.id).toBe(user.userId);
    expect(anon.cookies.access_token).toBeTruthy();
    const log = await ctx.prisma.loginLog.findFirst({ where: { user_id: user.userId, success: true }, orderBy: { created_at: 'desc' } });
    expect(log).toBeTruthy();
  });
});

// ================================================================ 6. Push subscriptions + kênh PUSH

describe('Web Push: đăng ký thiết bị, mã hóa auth secret, gửi qua kênh PUSH khi bật preference', () => {
  it('subscribe/list/delete, không lộ secret, chỉ chủ sở hữu, nhận push khi tắt IN_APP+EMAIL', async () => {
    const alice = await registerUser(ctx, 'pushalice');
    const bob = await registerUser(ctx, 'pushbob');
    const endpoint = `https://push.example.test/sub/${randomUUID()}`;
    const sub = await alice.client.post(`${API}/me/push-subscriptions`, {
      endpoint,
      keys: { p256dh: 'BOr1nX7Q2s6mYt3vP9kLcE5wZa8uHd4fGj2nQx7rT1sV5wY9zA3bC6dE8fG0hJ2k', auth: 'auth-secret-0123456789' },
      deviceName: 'Chrome trên Windows',
    });
    expect(sub.status).toBe(201);
    expect(sub.body.ok).toBe(true);
    const subId = sub.body.id as string;

    // DB không lưu auth secret dạng plaintext
    const stored = await ctx.prisma.$queryRaw<Array<{ auth_secret: Buffer }>>`
      SELECT auth_secret FROM push_subscriptions WHERE id = ${subId}::uuid`;
    expect(Buffer.from(stored[0].auth_secret).toString('utf8')).not.toContain('auth-secret-0123456789');

    const list = await alice.client.get(`${API}/me/push-subscriptions`);
    expect(list.status).toBe(200);
    expect(list.body.items).toHaveLength(1);
    expect(list.body.items[0]).toMatchObject({ id: subId, endpoint, platform: 'WEB', deviceName: 'Chrome trên Windows', isActive: true });
    expect(JSON.stringify(list.body)).not.toContain('auth-secret-0123456789');
    expect(JSON.stringify(list.body)).not.toContain('p256dh');

    // Endpoint http không hợp lệ
    const badProto = await alice.client.post(`${API}/me/push-subscriptions`, {
      endpoint: 'http://push.example.test/insecure',
      keys: { p256dh: 'BOr1nX7Q2s6mYt3vP9kLcE5wZa8uHd4fGj2nQx7rT1sV5wY9zA3bC6dE8fG0hJ2k', auth: 'auth-secret-0123456789' },
    });
    expect(badProto.status).toBeGreaterThanOrEqual(400);
    expect(badProto.status).toBeLessThan(500);

    // Bob không thấy/không xóa được thiết bị của Alice
    expect((await bob.client.get(`${API}/me/push-subscriptions`)).body.items).toHaveLength(0);
    expectError(await bob.client.delete(`${API}/me/push-subscriptions/${subId}`), 404);

    // Bật PUSH, tắt IN_APP + EMAIL cho NEW_COMMENT → chỉ còn kênh push
    const pref = await alice.client.patch(`${API}/me/notification-preferences`, {
      items: [
        { type: 'NEW_COMMENT', channel: 'PUSH', isEnabled: true },
        { type: 'NEW_COMMENT', channel: 'IN_APP', isEnabled: false },
        { type: 'NEW_COMMENT', channel: 'EMAIL', isEnabled: false },
      ],
    });
    expect(pref.status).toBe(200);

    // Alice có note, chia sẻ cho Bob comment → Alice nhận NEW_COMMENT qua push
    const note = await createNote(alice.client, 'Note nhận push', 'Nội dung');
    await shareNoteWith(note.id, alice.userId, bob.userId, 'COMMENTER');
    const mailBefore = (await readOutbox(ctx)).length;
    const comment = await bob.client.post(`${API}/comments`, { resourceType: 'NOTE', resourceId: note.id, body: 'Bình luận kích hoạt push' });
    expect(comment.status).toBe(201);

    const rawPush = await ctx.redis.client.lrange('push:outbox', 0, 99);
    const pushed = rawPush.map((r) => JSON.parse(r) as { endpoint: string; title: string; body: string });
    const mine = pushed.filter((p) => p.endpoint === endpoint);
    expect(mine.length).toBe(1);
    expect(mine[0].title).toBeTruthy();
    expect(mine[0].body).toContain('Bình luận kích hoạt push');
    // Không tạo in-app, không gửi thêm email cho NEW_COMMENT (chỉ có thể có mail khác như security alert)
    const notifList = await alice.client.get(`${API}/notifications?limit=50`);
    expect(notifList.body.items.filter((n: { type: string }) => n.type === 'NEW_COMMENT')).toHaveLength(0);
    const mailAfter = await readOutbox(ctx);
    expect(mailAfter.length).toBe(mailBefore);

    // Xóa thiết bị
    const del = await alice.client.delete(`${API}/me/push-subscriptions/${subId}`);
    expect(del.status).toBe(200);
    expect((await alice.client.get(`${API}/me/push-subscriptions`)).body.items).toHaveLength(0);
  });
});

// ================================================================ 7. Webhooks Telegram/Zalo

describe('Webhook Telegram/Zalo: mã hóa config, host cố định chống SSRF, events, test, dispatch', () => {
  it('CRUD + test + chỉ chủ sở hữu + dispatch theo events + không lộ token', async () => {
    const alice = await registerUser(ctx, 'whalice');
    const bob = await registerUser(ctx, 'whbob');
    const botToken = '123456789:ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghij';

    // Config sai → 422
    expectError(
      await alice.client.post(`${API}/me/webhooks`, { provider: 'TELEGRAM', events: ['NEW_COMMENT'], config: { botToken: 'abc', chatId: 'x' } }),
      422,
      'URL_NOT_ALLOWED',
    );
    // Config chứa URL tùy ý (SSRF) → bị bỏ qua, host vẫn cố định
    const created = await alice.client.post(`${API}/me/webhooks`, {
      provider: 'TELEGRAM',
      events: ['NEW_COMMENT'],
      config: { botToken, chatId: '987654321', url: 'http://169.254.169.254/latest/meta-data' },
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ provider: 'TELEGRAM', targetHost: 'api.telegram.org', events: ['NEW_COMMENT'], isActive: true });
    expect(JSON.stringify(created.body)).not.toContain(botToken);
    expect(JSON.stringify(created.body)).not.toContain('169.254.169.254');
    const whId = created.body.id as string;
    const stored = await ctx.prisma.$queryRaw<Array<{ config_ciphertext: Buffer; leaked: number }>>`
      SELECT config_ciphertext, position(${botToken}::bytea in config_ciphertext) AS leaked FROM webhooks WHERE id = ${whId}::uuid`;
    expect(stored[0].leaked).toBe(0);

    // Bob không thấy/sửa/xóa/test được
    expect((await bob.client.get(`${API}/me/webhooks`)).body.items).toHaveLength(0);
    expectError(await bob.client.patch(`${API}/me/webhooks/${whId}`, { isActive: false }), 404);
    expectError(await bob.client.delete(`${API}/me/webhooks/${whId}`), 404);
    expectError(await bob.client.post(`${API}/me/webhooks/${whId}/test`), 404);

    // Test gửi → outbox
    const testRes = await alice.client.post(`${API}/me/webhooks/${whId}/test`);
    expect(testRes.status).toBe(200);
    expect(testRes.body).toEqual({ ok: true, delivered: true });
    const rawOutbox = async () =>
      (await ctx.redis.client.lrange('webhook:outbox', 0, 199)).map(
        (r) => JSON.parse(r) as { provider: string; webhookId: string; targetHost: string; text: string },
      );
    let outbox = await rawOutbox();
    const testEntries = outbox.filter((e) => e.webhookId === whId);
    expect(testEntries.length).toBe(1);
    expect(testEntries[0]).toMatchObject({ provider: 'TELEGRAM', targetHost: 'api.telegram.org' });
    expect(testEntries[0].text).toContain('thử nghiệm');
    expect(JSON.stringify(testEntries[0])).not.toContain(botToken);
    const listRes = await alice.client.get(`${API}/me/webhooks`);
    expect(listRes.body.items[0].lastDeliveryAt).toBeTruthy();
    expect(listRes.body.items[0].lastError).toBeNull();

    // Dispatch khi có NEW_COMMENT cho Alice (Bob comment trên note của Alice)
    const note = await createNote(alice.client, 'Note nhận webhook', 'Nội dung');
    await shareNoteWith(note.id, alice.userId, bob.userId, 'COMMENTER');
    expect((await bob.client.post(`${API}/comments`, { resourceType: 'NOTE', resourceId: note.id, body: 'Bình luận 1' })).status).toBe(201);
    outbox = await rawOutbox();
    const evt = outbox.filter((e) => e.webhookId === whId && e.text.includes('Note nhận webhook'));
    expect(evt.length).toBe(1);

    // PATCH events không còn NEW_COMMENT → không gửi nữa
    const patched = await alice.client.patch(`${API}/me/webhooks/${whId}`, { events: ['MENTION'] });
    expect(patched.status).toBe(200);
    expect(patched.body.events).toEqual(['MENTION']);
    const countBefore = (await rawOutbox()).filter((e) => e.webhookId === whId).length;
    expect((await bob.client.post(`${API}/comments`, { resourceType: 'NOTE', resourceId: note.id, body: 'Bình luận 2' })).status).toBe(201);
    const countAfter = (await rawOutbox()).filter((e) => e.webhookId === whId).length;
    expect(countAfter).toBe(countBefore);

    // Zalo hợp lệ
    const zalo = await alice.client.post(`${API}/me/webhooks`, {
      provider: 'ZALO',
      events: ['MENTION', 'ACCESS_CHANGED'],
      config: { accessToken: 'zalo-access-token-0123456789', userId: 'zalo-user-001' },
    });
    expect(zalo.status).toBe(201);
    expect(zalo.body.targetHost).toBe('openapi.zalo.me');
    const zaloId = zalo.body.id as string;
    const zaloTest = await alice.client.post(`${API}/me/webhooks/${zaloId}/test`);
    expect(zaloTest.status).toBe(200);
    const zaloEntry = (await rawOutbox()).find((e) => e.webhookId === zaloId);
    expect(zaloEntry).toMatchObject({ provider: 'ZALO', targetHost: 'openapi.zalo.me' });

    // Xóa
    expect((await alice.client.delete(`${API}/me/webhooks/${whId}`)).status).toBe(200);
    expect((await alice.client.get(`${API}/me/webhooks`)).body.items.map((w: { id: string }) => w.id)).toEqual([zaloId]);
    expectError(await alice.client.patch(`${API}/me/webhooks/${whId}`, { isActive: false }), 404);
  });
});

// ================================================================ 8. Admin nâng cao: hàng đợi job

describe('Admin nâng cao: hàng đợi BullMQ (xem trạng thái, job lỗi, thử lại)', () => {
  it('chỉ ADMIN truy cập được; thấy counts + failedJobs; thử lại job lỗi; 404/409 đúng', async () => {
    const user = await registerUser(ctx, 'jobuser');
    expectError(await user.client.get(`${API}/admin/jobs`), 403);
    expectError(await user.client.post(`${API}/admin/jobs/maintenance/1/retry`), 403);

    const admin = await loginUser(ctx, 'admin@cadence.local', SEED_PASSWORD);
    const res = await admin.get(`${API}/admin/jobs`);
    expect(res.status).toBe(200);
    expect(res.body.queues.map((q: { name: string }) => q.name).sort()).toEqual(['email', 'maintenance']);
    for (const q of res.body.queues) {
      expect(q.counts).toMatchObject({
        waiting: expect.any(Number),
        active: expect.any(Number),
        completed: expect.any(Number),
        failed: expect.any(Number),
        delayed: expect.any(Number),
        paused: expect.any(Number),
      });
      expect(Array.isArray(q.failedJobs)).toBe(true);
    }

    // Thêm job thật vào hàng đợi maintenance trên Redis test (DB 1)
    const url = new URL(process.env.REDIS_URL ?? 'redis://localhost:6379/1');
    const connection = {
      host: url.hostname,
      port: Number(url.port || 6379),
      db: url.pathname.length > 1 ? Number(url.pathname.slice(1)) : 0,
    };
    const q = new Queue('maintenance', { connection });
    try {
      const job = await q.add('phase3-test-job', { hello: 1 }, { attempts: 1, removeOnComplete: true, removeOnFail: false });
      const jobId = String(job.id);
      const after = await admin.get(`${API}/admin/jobs`);
      const maint = after.body.queues.find((x: { name: string }) => x.name === 'maintenance');
      expect(maint.counts.waiting + maint.counts.delayed + maint.counts.active).toBeGreaterThanOrEqual(1);

      // Queue lạ / job không tồn tại → 404; job chưa lỗi → 409
      expectError(await admin.post(`${API}/admin/jobs/unknown/${jobId}/retry`), 404);
      expectError(await admin.post(`${API}/admin/jobs/maintenance/khong-ton-tai/retry`), 404);
      expectError(await admin.post(`${API}/admin/jobs/maintenance/${jobId}/retry`), 409, 'JOB_NOT_FAILED');

      // Worker thật xử lý job và ném lỗi → job chuyển sang failed
      const worker = new Worker(
        'maintenance',
        async (j) => {
          if (j.name === 'phase3-test-job') throw new Error('phase3 boom');
          return null;
        },
        { connection, concurrency: 1 },
      );
      try {
        let stateNow = '';
        for (let i = 0; i < 40 && stateNow !== 'failed'; i++) {
          await new Promise((r) => setTimeout(r, 100));
          stateNow = await (await q.getJob(jobId))!.getState();
        }
        expect(stateNow).toBe('failed');
      } finally {
        await worker.close();
      }
      const failedList = await admin.get(`${API}/admin/jobs`);
      const failedQueue = failedList.body.queues.find((x: { name: string }) => x.name === 'maintenance');
      const failedJob = failedQueue.failedJobs.find((j: { id: string }) => j.id === jobId);
      expect(failedJob).toMatchObject({ id: jobId, name: 'phase3-test-job', failedReason: 'phase3 boom', attemptsMade: 1 });
      expect(JSON.stringify(failedJob)).not.toContain('hello');

      // Thử lại → job quay lại hàng đợi
      const retry = await admin.post(`${API}/admin/jobs/maintenance/${jobId}/retry`);
      expect(retry.status).toBe(200);
      expect(retry.body).toMatchObject({ ok: true, queue: 'maintenance', jobId, state: 'waiting' });
      const state = await (await q.getJob(jobId))!.getState();
      expect(['waiting', 'delayed', 'active', 'prioritized']).toContain(state);
      // Audit ghi nhận
      const auditRow = await ctx.prisma.auditLog.findFirst({ where: { action: 'admin.job_retry' }, orderBy: { created_at: 'desc' } });
      expect(auditRow?.resource_type).toBe('job');
      expect(auditRow?.changes).toMatchObject({ queue: 'maintenance', jobId, name: 'phase3-test-job' });
      await (await q.getJob(jobId))!.remove();
    } finally {
      await q.close();
    }
  });
});
