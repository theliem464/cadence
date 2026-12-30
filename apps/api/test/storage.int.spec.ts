import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createHash } from 'crypto';
import { promises as fs } from 'fs';
import * as path from 'path';
import {
  API,
  clearRateLimits,
  createTestApp,
  doc,
  expectError,
  makeClient,
  registerUser,
  type TestClient,
  type TestContext,
} from './helpers';
import { StorageService } from '../src/infra/storage.service';
import { SettingsService } from '../src/infra/settings.service';
import { LinkPreviewService, isPublicAddress, parseHtmlMeta, type FetchFn, type LookupFn } from '../src/modules/link-preview/link-preview.service';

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

// PNG 1x1 trong suốt hợp lệ
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]), Buffer.from('JFIF\0fake-jpeg-body'), Buffer.from([0xff, 0xd9])]);

async function createNote(client: TestClient, title = 'Note tệp'): Promise<{ id: string; version: number }> {
  const res = await client.post(`${API}/notes`, { title, contentJson: doc('Nội dung ghi chú') });
  if (res.status !== 201) throw new Error(`create note failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
}

async function uploadAttachment(
  client: TestClient,
  noteId: string,
  fileName: string,
  mimeType: string,
  content: Buffer,
  declaredSize = content.length,
): Promise<{ attachmentId: string; uploadUrl: string }> {
  const pre = await client.post(`${API}/notes/${noteId}/attachments/presign`, { fileName, mimeType, sizeBytes: declaredSize });
  if (pre.status !== 201) throw new Error(`presign failed: ${pre.status} ${JSON.stringify(pre.body)}`);
  const put = await client.raw('put', pre.body.uploadUrl, content, { 'Content-Type': mimeType });
  if (put.status !== 200) throw new Error(`upload failed: ${put.status} ${JSON.stringify(put.body)}`);
  const done = await client.post(`${API}/notes/${noteId}/attachments/${pre.body.attachmentId}/complete`);
  if (done.status !== 200) throw new Error(`complete failed: ${done.status} ${JSON.stringify(done.body)}`);
  return { attachmentId: pre.body.attachmentId, uploadUrl: pre.body.uploadUrl };
}

describe('Storage/attachments: presign → PUT → complete (magic bytes, quota) → download → delete', () => {
  it('vòng đời tệp: presign/PUT/complete, sha256, quota, list/download theo quyền, magic bytes, executable, ký URL', async () => {
    const alice = await registerUser(ctx, 'storowner');
    const bob = await registerUser(ctx, 'storbob');
    const stranger = await registerUser(ctx, 'storstranger');
    const note = await createNote(alice.client);

    // --- presign + upload + complete PNG hợp lệ
    const pre = await alice.client.post(`${API}/notes/${note.id}/attachments/presign`, {
      fileName: 'Ảnh đại diện.png',
      mimeType: 'image/png',
      sizeBytes: PNG.length,
    });
    expect(pre.status).toBe(201);
    expect(pre.body).toMatchObject({ mimeType: 'image/png', kind: 'IMAGE', method: 'PUT', headers: { 'Content-Type': 'image/png' } });
    expect(pre.body.uploadUrl).toMatch(/^\/api\/v1\/storage\/local\/put\//);
    const attachmentId = pre.body.attachmentId as string;
    const pending = await ctx.prisma.$queryRaw<Array<{ status: string; file_key: string }>>`
      SELECT status::text AS status, file_key FROM attachments WHERE id = ${attachmentId}::uuid`;
    expect(pending[0].status).toBe('PENDING');
    expect(pending[0].file_key).toContain(`attachments/${note.id}/${attachmentId}/`);

    const put = await alice.client.raw('put', pre.body.uploadUrl, PNG, { 'Content-Type': 'image/png' });
    expect(put.status).toBe(200);
    expect(put.body).toEqual({ ok: true, size: PNG.length });

    // complete
    const done = await alice.client.post(`${API}/notes/${note.id}/attachments/${attachmentId}/complete`);
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({
      id: attachmentId,
      noteId: note.id,
      fileName: 'Ảnh đại diện.png',
      mimeType: 'image/png',
      sizeBytes: PNG.length,
      kind: 'IMAGE',
      canDownload: true,
    });
    const expectedSha = createHash('sha256').update(PNG).digest('hex');
    const row = await ctx.prisma.$queryRaw<Array<{ status: string; sha256: string; size_bytes: bigint }>>`
      SELECT status::text AS status, sha256, size_bytes FROM attachments WHERE id = ${attachmentId}::uuid`;
    expect(row[0].status).toBe('READY');
    expect(row[0].sha256).toBe(expectedSha);
    expect(Number(row[0].size_bytes)).toBe(PNG.length);
    const aliceRow = await ctx.prisma.user.findUniqueOrThrow({ where: { id: alice.userId } });
    expect(Number(aliceRow.storage_used_bytes)).toBe(PNG.length);
    // complete lần 2 (idempotent) không cộng quota lần nữa
    expect((await alice.client.post(`${API}/notes/${note.id}/attachments/${attachmentId}/complete`)).status).toBe(200);
    expect(Number((await ctx.prisma.user.findUniqueOrThrow({ where: { id: alice.userId } })).storage_used_bytes)).toBe(PNG.length);

    // --- list theo quyền
    const ownerList = await alice.client.get(`${API}/notes/${note.id}/attachments`);
    expect(ownerList.status).toBe(200);
    expect(ownerList.body.items).toHaveLength(1);
    expect(ownerList.body.items[0]).toMatchObject({ id: attachmentId, canDownload: true });
    expect(JSON.stringify(ownerList.body)).not.toContain('file_key');
    expectError(await stranger.client.get(`${API}/notes/${note.id}/attachments`), 404);
    expectError(await stranger.client.post(`${API}/notes/${note.id}/attachments/${attachmentId}/complete`), 404);
    expectError(await bob.client.post(`${API}/notes/${note.id}/attachments/presign`, { fileName: 'x.png', mimeType: 'image/png', sizeBytes: 10 }), 404);

    // chia sẻ VIEWER cho bob (chưa bật viewerDownloadEnabled)
    await ctx.prisma.resourceMember.create({ data: { note_id: note.id, user_id: bob.userId, role: 'VIEWER', granted_by: alice.userId } });
    const bobList = await bob.client.get(`${API}/notes/${note.id}/attachments`);
    expect(bobList.status).toBe(200);
    expect(bobList.body.items[0].canDownload).toBe(false);
    expectError(await bob.client.get(`${API}/attachments/${attachmentId}/download`), 403, 'DOWNLOAD_FORBIDDEN');
    expectError(await bob.client.delete(`${API}/attachments/${attachmentId}`), 403);
    expectError(await bob.client.post(`${API}/notes/${note.id}/attachments/presign`, { fileName: 'x.png', mimeType: 'image/png', sizeBytes: 10 }), 403);

    // owner bật viewerDownloadEnabled → bob tải được
    const patch = await alice.client.patch(`${API}/notes/${note.id}`, { version: note.version, viewerDownloadEnabled: true });
    expect(patch.status).toBe(200);
    const dl = await bob.client.get(`${API}/attachments/${attachmentId}/download`);
    expect(dl.status).toBe(200);
    expect(dl.body).toMatchObject({ method: 'GET', fileName: 'Ảnh đại diện.png', mimeType: 'image/png', sizeBytes: PNG.length });
    expect(dl.body.url).toMatch(/^\/api\/v1\/storage\/local\/get\//);
    const fetched = await makeClient(ctx).get(dl.body.url);
    expect(fetched.status).toBe(200);
    expect(fetched.headers['content-type']).toContain('image/png');
    expect(fetched.headers['content-disposition']).toContain('attachment');
    expect(fetched.headers['x-content-type-options']).toBe('nosniff');
    expect(Buffer.compare(fetched.body as Buffer, PNG)).toBe(0);

    // stranger không tải được (404); ký URL sai/hết hạn bị từ chối
    expectError(await stranger.client.get(`${API}/attachments/${attachmentId}/download`), 404);
    const tampered = dl.body.url.slice(0, -1) + (dl.body.url.endsWith('A') ? 'B' : 'A');
    expectError(await makeClient(ctx).get(tampered), 403, 'STORAGE_URL_INVALID');
    const storage = ctx.app.get(StorageService);
    const expired = await storage.presignUpload(pending[0].file_key, { mimeType: 'image/png', maxBytes: 100, expiresIn: -5 });
    expectError(await alice.client.raw('put', expired.url, PNG, { 'Content-Type': 'image/png' }), 403, 'STORAGE_URL_INVALID');
    // PUT sai content-type so với presign
    const preWrong = await alice.client.post(`${API}/notes/${note.id}/attachments/presign`, { fileName: 'w.png', mimeType: 'image/png', sizeBytes: 10 });
    expectError(await alice.client.raw('put', preWrong.body.uploadUrl, PNG, { 'Content-Type': 'text/plain' }), 422, 'FILE_TYPE_MISMATCH');

    // --- khóa note → tải tệp bị chặn (NOTE_LOCKED); stranger vẫn 404
    expect((await alice.client.post(`${API}/notes/${note.id}/lock`, { pin: '482915' })).status).toBe(200);
    expectError(await bob.client.get(`${API}/attachments/${attachmentId}/download`), 403, 'NOTE_LOCKED');
    expectError(await bob.client.get(`${API}/notes/${note.id}/attachments`), 403, 'NOTE_LOCKED');
    expect((await alice.client.post(`${API}/notes/${note.id}/unlock`, { secret: '482915' })).status).toBe(200);
    expect((await alice.client.delete(`${API}/notes/${note.id}/lock`)).status).toBe(200);

    // --- magic bytes sai / thực thi / loại không cho phép / quá lớn
    const fake = Buffer.from('day khong phai anh png');
    const preFake = await alice.client.post(`${API}/notes/${note.id}/attachments/presign`, { fileName: 'fake.png', mimeType: 'image/png', sizeBytes: fake.length });
    expect(preFake.status).toBe(201);
    expect((await alice.client.raw('put', preFake.body.uploadUrl, fake, { 'Content-Type': 'image/png' })).status).toBe(200);
    expectError(await alice.client.post(`${API}/notes/${note.id}/attachments/${preFake.body.attachmentId}/complete`), 422, 'FILE_TYPE_MISMATCH');
    expect(await ctx.prisma.$queryRaw`SELECT id FROM attachments WHERE id = ${preFake.body.attachmentId}::uuid`).toHaveLength(0);

    // PE executable đội lốt PDF
    const exe = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(200, 0x41)]);
    const preExe = await alice.client.post(`${API}/notes/${note.id}/attachments/presign`, { fileName: 'tailieu.pdf', mimeType: 'application/pdf', sizeBytes: exe.length });
    expect(preExe.status).toBe(201);
    expect((await alice.client.raw('put', preExe.body.uploadUrl, exe, { 'Content-Type': 'application/pdf' })).status).toBe(200);
    expectError(await alice.client.post(`${API}/notes/${note.id}/attachments/${preExe.body.attachmentId}/complete`), 422, 'EXECUTABLE_BLOCKED');

    // đuôi thực thi bị chặn ngay khi presign; đuôi không khớp MIME; MIME lạ; quá lớn
    expectError(await alice.client.post(`${API}/notes/${note.id}/attachments/presign`, { fileName: 'virus.exe', mimeType: 'application/pdf', sizeBytes: 100 }), 422, 'EXECUTABLE_BLOCKED');
    expectError(await alice.client.post(`${API}/notes/${note.id}/attachments/presign`, { fileName: 'anh.pdf', mimeType: 'image/png', sizeBytes: 100 }), 422, 'UNSUPPORTED_FILE_TYPE');
    expectError(await alice.client.post(`${API}/notes/${note.id}/attachments/presign`, { fileName: 'a.svg', mimeType: 'image/svg+xml', sizeBytes: 100 }), 422, 'UNSUPPORTED_FILE_TYPE');
    expectError(await alice.client.post(`${API}/notes/${note.id}/attachments/presign`, { fileName: 'big.pdf', mimeType: 'application/pdf', sizeBytes: 26_214_401 }), 422, 'FILE_TOO_LARGE');
    // PUT thiếu tệp → complete báo chưa tải lên
    const preNoFile = await alice.client.post(`${API}/notes/${note.id}/attachments/presign`, { fileName: 'missing.txt', mimeType: 'text/plain', sizeBytes: 10 });
    expectError(await alice.client.post(`${API}/notes/${note.id}/attachments/${preNoFile.body.attachmentId}/complete`), 422, 'FILE_NOT_UPLOADED');

    // --- quota: vượt hạn mức khi presign → 403 QUOTA_EXCEEDED
    const used = Number((await ctx.prisma.user.findUniqueOrThrow({ where: { id: alice.userId } })).storage_used_bytes);
    await ctx.prisma.$executeRaw`UPDATE users SET storage_quota_bytes = ${used + 5} WHERE id = ${alice.userId}::uuid`;
    expectError(await alice.client.post(`${API}/notes/${note.id}/attachments/presign`, { fileName: 'to.png', mimeType: 'image/png', sizeBytes: PNG.length }), 403, 'QUOTA_EXCEEDED');
    // quota bị hạ giữa presign và complete → 403 + dọn object/hàng PENDING
    await ctx.prisma.$executeRaw`UPDATE users SET storage_quota_bytes = ${used + PNG.length} WHERE id = ${alice.userId}::uuid`;
    const preQuota = await alice.client.post(`${API}/notes/${note.id}/attachments/presign`, { fileName: 'race.png', mimeType: 'image/png', sizeBytes: PNG.length });
    expect(preQuota.status).toBe(201);
    await ctx.prisma.$executeRaw`UPDATE users SET storage_quota_bytes = ${used} WHERE id = ${alice.userId}::uuid`;
    expect((await alice.client.raw('put', preQuota.body.uploadUrl, PNG, { 'Content-Type': 'image/png' })).status).toBe(200);
    expectError(await alice.client.post(`${API}/notes/${note.id}/attachments/${preQuota.body.attachmentId}/complete`), 403, 'QUOTA_EXCEEDED');
    expect(await ctx.prisma.$queryRaw`SELECT id FROM attachments WHERE id = ${preQuota.body.attachmentId}::uuid`).toHaveLength(0);
    await ctx.prisma.$executeRaw`UPDATE users SET storage_quota_bytes = 1073741824 WHERE id = ${alice.userId}::uuid`;
    expect(Number((await ctx.prisma.user.findUniqueOrThrow({ where: { id: alice.userId } })).storage_used_bytes)).toBe(used);

    // --- text/markdown hợp lệ (UTF-8)
    const md = Buffer.from('# Tiêu đề\n\nNội dung **markdown** tiếng Việt.', 'utf8');
    const mdRes = await uploadAttachment(alice.client, note.id, 'ghi-chu.md', 'text/markdown', md);
    const mdDl = await alice.client.get(`${API}/attachments/${mdRes.attachmentId}/download`);
    expect(mdDl.status).toBe(200);
    expect((await makeClient(ctx).get(mdDl.body.url)).text).toBe(md.toString('utf8'));
    // text chứa NUL → mismatch
    const preBin = await alice.client.post(`${API}/notes/${note.id}/attachments/presign`, { fileName: 'bin.txt', mimeType: 'text/plain', sizeBytes: 20 });
    expect((await alice.client.raw('put', preBin.body.uploadUrl, Buffer.from('abc\0def'), { 'Content-Type': 'text/plain' })).status).toBe(200);
    expectError(await alice.client.post(`${API}/notes/${note.id}/attachments/${preBin.body.attachmentId}/complete`), 422, 'FILE_TYPE_MISMATCH');

    // --- xóa tệp: trừ quota + xóa object
    const usedBeforeDelete = Number((await ctx.prisma.user.findUniqueOrThrow({ where: { id: alice.userId } })).storage_used_bytes);
    expect((await alice.client.delete(`${API}/attachments/${attachmentId}`)).status).toBe(200);
    expectError(await alice.client.get(`${API}/attachments/${attachmentId}/download`), 404);
    const usedAfterDelete = Number((await ctx.prisma.user.findUniqueOrThrow({ where: { id: alice.userId } })).storage_used_bytes);
    expect(usedAfterDelete).toBe(usedBeforeDelete - PNG.length);
    expect((await makeClient(ctx).get(dl.body.url)).status).toBe(404);
    const listAfter = await alice.client.get(`${API}/notes/${note.id}/attachments`);
    expect(listAfter.body.items.map((i: { id: string }) => i.id)).toEqual([mdRes.attachmentId]);

    // --- xóa vĩnh viễn note: dọn object + trừ quota các tệp còn lại
    expect((await alice.client.delete(`${API}/notes/${note.id}`)).status).toBe(200);
    expect((await alice.client.delete(`${API}/notes/${note.id}/permanent`)).status).toBe(200);
    expect(Number((await ctx.prisma.user.findUniqueOrThrow({ where: { id: alice.userId } })).storage_used_bytes)).toBe(0);
    const mdDl2 = await makeClient(ctx).get(mdDl.body.url);
    expect(mdDl2.status).toBe(404);
  });

  it('public share link: khách tải tệp khi bật allowAttachmentDownload; tắt → 403; note khóa → 403; sai phạm vi → 404', async () => {
    const owner = await registerUser(ctx, 'storshare');
    const note = await createNote(owner.client, 'Note chia sẻ tệp');
    const file = await uploadAttachment(owner.client, note.id, 'tai-lieu.txt', 'text/plain', Buffer.from('nội dung tệp công khai', 'utf8'));
    // note khác cùng owner để thử tệp ngoài phạm vi
    const other = await createNote(owner.client, 'Note khác');
    const otherFile = await uploadAttachment(owner.client, other.id, 'khac.txt', 'text/plain', Buffer.from('khac', 'utf8'));

    const link = await owner.client.post(`${API}/resources/notes/${note.id}/share-links`, {
      permission: 'VIEW',
      allowAttachmentDownload: true,
    });
    expect(link.status).toBe(201);
    const token = link.body.token as string;

    const guest = makeClient(ctx);
    expect((await guest.get(`${API}/public/s/${token}`)).status).toBe(200);
    const dl = await guest.get(`${API}/public/s/${token}/attachments/${file.attachmentId}/download`);
    expect(dl.status).toBe(200);
    expect(dl.body.url).toMatch(/^\/api\/v1\/storage\/local\/get\//);
    const fetched = await makeClient(ctx).get(dl.body.url);
    expect(fetched.status).toBe(200);
    expect(fetched.text).toBe('nội dung tệp công khai');
    // tệp ngoài phạm vi link → 404
    expectError(await guest.get(`${API}/public/s/${token}/attachments/${otherFile.attachmentId}/download`), 404);

    // tắt allowAttachmentDownload → 403
    expect((await owner.client.patch(`${API}/share-links/${link.body.id}`, { allowAttachmentDownload: false })).status).toBe(200);
    expectError(await guest.get(`${API}/public/s/${token}/attachments/${file.attachmentId}/download`), 403, 'DOWNLOAD_FORBIDDEN');
    expect((await owner.client.patch(`${API}/share-links/${link.body.id}`, { allowAttachmentDownload: true })).status).toBe(200);

    // note khóa → 403 NOTE_LOCKED
    expect((await owner.client.post(`${API}/notes/${note.id}/lock`, { pin: '482915' })).status).toBe(200);
    expectError(await guest.get(`${API}/public/s/${token}/attachments/${file.attachmentId}/download`), 403, 'NOTE_LOCKED');
  });
});

describe('Avatar: presign → PUT → complete, hiển thị trong /me, thay thế/xóa, quota', () => {
  it('upload ảnh đại diện, kiểm tra magic bytes, thay thế ảnh cũ và xóa', async () => {
    const user = await registerUser(ctx, 'avatar');
    // presign + upload + complete PNG
    const pre = await user.client.post(`${API}/me/avatar/presign`, { fileName: 'avatar.png', mimeType: 'image/png', sizeBytes: PNG.length });
    expect(pre.status).toBe(200);
    expect(pre.body.key).toMatch(new RegExp(`^avatars/${user.userId}/.+\\.png$`));
    expect(pre.body.uploadUrl).toMatch(/^\/api\/v1\/storage\/local\/put\//);
    expect((await user.client.raw('put', pre.body.uploadUrl, PNG, { 'Content-Type': 'image/png' })).status).toBe(200);
    const done = await user.client.post(`${API}/me/avatar/complete`, { key: pre.body.key });
    expect(done.status).toBe(200);
    expect(done.body.avatarUrl).toMatch(/^\/api\/v1\/storage\/local\/get\//);
    const img = await makeClient(ctx).get(done.body.avatarUrl);
    expect(img.status).toBe(200);
    expect(img.headers['content-type']).toContain('image/png');
    expect(Buffer.compare(img.body as Buffer, PNG)).toBe(0);

    const me = await user.client.get(`${API}/me`);
    expect(me.body.user.avatarKey).toBe(pre.body.key);
    expect(me.body.user.avatarUrl).toBeTruthy();
    expect(Buffer.compare((await makeClient(ctx).get(me.body.user.avatarUrl)).body as Buffer, PNG)).toBe(0);
    const avatarEndpoint = await user.client.get(`${API}/me/avatar`);
    expect(avatarEndpoint.status).toBe(200);
    expect(avatarEndpoint.body.avatarUrl).toBeTruthy();
    const usedAfterFirst = Number((await ctx.prisma.user.findUniqueOrThrow({ where: { id: user.userId } })).storage_used_bytes);
    expect(usedAfterFirst).toBe(PNG.length);

    // thay bằng JPG → ảnh cũ bị xóa, quota = kích thước ảnh mới
    const pre2 = await user.client.post(`${API}/me/avatar/presign`, { fileName: 'moi.jpg', mimeType: 'image/jpeg', sizeBytes: JPG.length });
    expect((await user.client.raw('put', pre2.body.uploadUrl, JPG, { 'Content-Type': 'image/jpeg' })).status).toBe(200);
    const done2 = await user.client.post(`${API}/me/avatar/complete`, { key: pre2.body.key });
    expect(done2.status).toBe(200);
    const usedAfterSecond = Number((await ctx.prisma.user.findUniqueOrThrow({ where: { id: user.userId } })).storage_used_bytes);
    expect(usedAfterSecond).toBe(JPG.length);
    expect((await makeClient(ctx).get(done.body.avatarUrl)).status).toBe(404);

    // key không thuộc user → 403; key không tồn tại → 422; nội dung không phải ảnh → 422
    const other = await registerUser(ctx, 'avatar2');
    const preOther = await other.client.post(`${API}/me/avatar/presign`, { fileName: 'x.png', mimeType: 'image/png', sizeBytes: PNG.length });
    expectError(await user.client.post(`${API}/me/avatar/complete`, { key: preOther.body.key }), 403, 'STORAGE_URL_INVALID');
    expectError(await user.client.post(`${API}/me/avatar/complete`, { key: `avatars/${user.userId}/khong-ton-tai.png` }), 422, 'FILE_NOT_UPLOADED');
    const preBad = await user.client.post(`${API}/me/avatar/presign`, { fileName: 'x.png', mimeType: 'image/png', sizeBytes: 50 });
    expect((await user.client.raw('put', preBad.body.uploadUrl, Buffer.alloc(50, 0x41), { 'Content-Type': 'image/png' })).status).toBe(200);
    expectError(await user.client.post(`${API}/me/avatar/complete`, { key: preBad.body.key }), 422, 'FILE_TYPE_MISMATCH');
    // quá 5MB / MIME không phải ảnh
    expectError(await user.client.post(`${API}/me/avatar/presign`, { fileName: 'big.png', mimeType: 'image/png', sizeBytes: 6 * 1024 * 1024 }), 422, 'FILE_TOO_LARGE');
    expectError(await user.client.post(`${API}/me/avatar/presign`, { fileName: 'a.pdf', mimeType: 'application/pdf', sizeBytes: 10 }), 400, 'VALIDATION_ERROR');

    // xóa avatar → trừ quota, /me không còn avatarUrl
    expect((await user.client.delete(`${API}/me/avatar`)).status).toBe(200);
    expect(Number((await ctx.prisma.user.findUniqueOrThrow({ where: { id: user.userId } })).storage_used_bytes)).toBe(0);
    const me2 = await user.client.get(`${API}/me`);
    expect(me2.body.user.avatarKey).toBeNull();
    expect(me2.body.user.avatarUrl).toBeNull();
    expect((await makeClient(ctx).get(done2.body.avatarUrl)).status).toBe(404);
  });
});

describe('Link preview: SSRF guard + parse metadata', () => {
  const lookupPublic: LookupFn = async () => [{ address: '93.184.216.34', family: 4 }];
  const html = (extra = '') => Buffer.from(
    `<!doctype html><html><head><title>Tiêu đề &amp; trang</title>` +
      `<meta property="og:title" content="OG Title"><meta name="description" content="Mô tả trang">` +
      `<meta property="og:image" content="/img/cover.png"><meta property="og:site_name" content="Example">${extra}</head><body></body></html>`,
    'utf8',
  );

  it('isPublicAddress chặn private/loopback/link-local/metadata/reserved (IPv4 + IPv6)', () => {
    for (const ip of ['93.184.216.34', '8.8.8.8', '1.1.1.1', '2606:4700:4700::1111', '2001:4860:4860::8888']) {
      expect(isPublicAddress(ip), ip).toBe(true);
    }
    for (const ip of [
      '127.0.0.1', '10.0.0.1', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1',
      '0.0.0.0', '224.0.0.1', '255.255.255.255', '198.18.0.1', '::1', '::', 'fe80::1', 'fc00::1', 'fd12::1',
      'ff02::1', '::ffff:127.0.0.1', '::ffff:169.254.169.254', '2001:db8::1', 'not-an-ip', '',
    ]) {
      expect(isPublicAddress(ip), ip).toBe(false);
    }
  });

  it('parseHtmlMeta bóc og/title/description/image tương đối', () => {
    const meta = parseHtmlMeta(html().toString('utf8'), 'https://example.com/bai-viet');
    expect(meta).toEqual({ title: 'OG Title', description: 'Mô tả trang', image: 'https://example.com/img/cover.png', siteName: 'Example' });
    const plain = parseHtmlMeta('<html><head><title>Chỉ có title</title></head></html>', 'https://example.com/');
    expect(plain.title).toBe('Chỉ có title');
    expect(plain.image).toBeNull();
  });

  it('preview: thành công với transport giả, chặn redirect nội bộ, quá nhiều redirect, content-type lạ, DNS nội bộ', async () => {
    const svc = new LinkPreviewService(ctx.app.get(SettingsService));
    const okFetch: FetchFn = async () => ({ status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, body: html() });
    const res = await svc.preview('https://www.youtube.com/watch?v=abc', { lookup: lookupPublic, fetch: okFetch });
    expect(res).toMatchObject({
      url: 'https://www.youtube.com/watch?v=abc',
      finalUrl: 'https://www.youtube.com/watch?v=abc',
      title: 'OG Title',
      description: 'Mô tả trang',
      image: 'https://www.youtube.com/img/cover.png',
      siteName: 'Example',
      embedAllowed: true,
    });
    // domain không trong allowlist nhúng
    const other = await svc.preview('https://example.com/a', { lookup: lookupPublic, fetch: okFetch });
    expect(other.embedAllowed).toBe(false);

    // redirect công khai → IP nội bộ bị chặn
    const redirectToPrivate: FetchFn = async () => ({ status: 302, headers: { location: 'http://127.0.0.1/secret' }, body: Buffer.alloc(0) });
    await expect(svc.preview('https://example.com/a', { lookup: lookupPublic, fetch: redirectToPrivate })).rejects.toMatchObject({ code: 'URL_NOT_ALLOWED' });

    // redirect vượt quá 3 hop
    let hops = 0;
    const loopFetch: FetchFn = async () => {
      hops += 1;
      return { status: 302, headers: { location: `https://example.com/r${hops}` }, body: Buffer.alloc(0) };
    };
    await expect(svc.preview('https://example.com/start', { lookup: lookupPublic, fetch: loopFetch })).rejects.toMatchObject({ code: 'URL_NOT_ALLOWED' });
    expect(hops).toBe(4);

    // content-type không phải HTML
    const jsonFetch: FetchFn = async () => ({ status: 200, headers: { 'content-type': 'application/json' }, body: Buffer.from('{}') });
    await expect(svc.preview('https://example.com/a', { lookup: lookupPublic, fetch: jsonFetch })).rejects.toMatchObject({ code: 'URL_NOT_ALLOWED' });

    // DNS trả về IP nội bộ (kể cả khi có 1 IP public + 1 IP private) → chặn trước khi fetch
    let called = false;
    const spyFetch: FetchFn = async () => {
      called = true;
      return { status: 200, headers: { 'content-type': 'text/html' }, body: html() };
    };
    await expect(
      svc.preview('https://rebind.example/a', { lookup: async () => [{ address: '93.184.216.34', family: 4 }, { address: '10.0.0.7', family: 4 }], fetch: spyFetch }),
    ).rejects.toMatchObject({ code: 'URL_NOT_ALLOWED' });
    expect(called).toBe(false);
    await expect(
      svc.preview('https://intranet.example/a', { lookup: async () => [{ address: '192.168.0.10', family: 4 }], fetch: spyFetch }),
    ).rejects.toMatchObject({ code: 'URL_NOT_ALLOWED' });
    await expect(
      svc.preview('https://v6local.example/a', { lookup: async () => [{ address: '::1', family: 6 }], fetch: spyFetch }),
    ).rejects.toMatchObject({ code: 'URL_NOT_ALLOWED' });
    expect(called).toBe(false);
  });

  it('API POST /link-preview: yêu cầu đăng nhập và chặn URL nội bộ/không hợp lệ', async () => {
    const user = await registerUser(ctx, 'lpuser');
    const anon = makeClient(ctx);
    // Chưa có phiên + chưa có CSRF token → bị guard chặn trước khi tới controller
    expectError(await anon.post(`${API}/link-preview`, { url: 'https://example.com' }), 403, 'CSRF_TOKEN_INVALID');
    const blocked = [
      'http://127.0.0.1/',
      'http://localhost:3000/',
      'http://localhost.localdomain/',
      'http://169.254.169.254/latest/meta-data/',
      'http://[::1]/',
      'http://10.0.0.5/',
      'http://172.16.1.1/',
      'http://192.168.1.1/',
      'http://2130706433/',
      'http://0x7f000001/',
      'http://[::ffff:127.0.0.1]/',
      'ftp://example.com/file',
      'file:///etc/passwd',
      'javascript:alert(1)',
      'http://user:pass@example.com/',
      'not a url',
    ];
    for (const url of blocked) {
      const res = await user.client.post(`${API}/link-preview`, { url });
      expect(res.status, url).toBe(422);
      expect(res.body.error.code, url).toBe('URL_NOT_ALLOWED');
    }
    // Origin lạ vẫn bị chặn bởi CSRF/Origin guard
    expectError(await user.client.raw('post', `${API}/link-preview`, { url: 'https://example.com' }, {}, { origin: 'https://evil.example' }), 403, 'ORIGIN_NOT_ALLOWED');
  });
});

describe('Lưu trữ local: kiểm tra thư mục test tồn tại', () => {
  it('object được ghi dưới STORAGE_LOCAL_DIR (không ghi vào thư mục dev)', async () => {
    const storage = ctx.app.get(StorageService);
    expect(storage.isLocal).toBe(true);
    expect(storage.localRoot.replace(/\\/g, '/')).toContain('.tools/storage-test');
    const st = await fs.stat(path.join(storage.localRoot, 'avatars')).catch(() => null);
    // thư mục avatars đã được tạo bởi test avatar ở trên
    expect(st).not.toBeNull();
  });
});
