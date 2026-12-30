import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  API,
  clearRateLimits,
  createTestApp,
  doc,
  expectError,
  registerUser,
  type TestContext,
} from './helpers';
import { diffLines } from '../src/modules/notes/versions.service';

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

const textDoc = (...lines: string[]) => ({
  type: 'doc',
  content: lines.map((t) => ({ type: 'paragraph', content: [{ type: 'text', text: t }] })),
});

describe('diffLines (thuần)', () => {
  it('tạo hunk equal/add/remove đúng với LCS', () => {
    const hunks = diffLines(['a', 'b', 'c', 'd'], ['a', 'x', 'c', 'd', 'e']);
    expect(hunks).toEqual([
      { type: 'equal', lines: ['a'] },
      { type: 'remove', lines: ['b'] },
      { type: 'add', lines: ['x'] },
      { type: 'equal', lines: ['c', 'd'] },
      { type: 'add', lines: ['e'] },
    ]);
    expect(diffLines(['a'], ['a'])).toEqual([{ type: 'equal', lines: ['a'] }]);
    expect(diffLines([], ['a', 'b'])).toEqual([{ type: 'add', lines: ['a', 'b'] }]);
    expect(diffLines(['a', 'b'], [])).toEqual([{ type: 'remove', lines: ['a', 'b'] }]);
  });
});

describe('Version History: auto snapshot, lưu mốc, xem, diff, rollback', () => {
  it('auto snapshot tối đa 1 bản/10 phút, lưu mốc thủ công, xem & diff', async () => {
    const { client, userId } = await registerUser(ctx, 'ver');
    const created = (await client.post(`${API}/notes`, { title: 'Bản 1', contentJson: textDoc('dòng 1', 'dòng 2') })).body;
    expect(created.version).toBe(1);

    // PATCH đầu tiên → version 2, sinh snapshot AUTO cho version 2
    const v2 = await client.patch(`${API}/notes/${created.id}`, { version: 1, title: 'Bản 2', contentJson: textDoc('dòng 1', 'dòng 2 đã sửa', 'dòng 3') });
    expect(v2.status).toBe(200);
    expect(v2.body.version).toBe(2);
    // PATCH tiếp trong vòng 10 phút → version 3 nhưng KHÔNG sinh thêm snapshot AUTO
    const v3 = await client.patch(`${API}/notes/${created.id}`, { version: 2, title: 'Bản 3', contentJson: textDoc('dòng 1', 'dòng 2 đã sửa', 'dòng 3', 'dòng 4') });
    expect(v3.status).toBe(200);
    expect(v3.body.version).toBe(3);

    const list1 = await client.get(`${API}/notes/${created.id}/versions`);
    expect(list1.status).toBe(200);
    expect(list1.body.items).toHaveLength(1);
    expect(list1.body.items[0]).toMatchObject({ versionNumber: 2, kind: 'AUTO', sourceVersion: 1, title: 'Bản 2' });
    expect(list1.body.items[0].createdBy).toEqual({ id: userId, displayName: 'Test ver' });
    expect(list1.body.items[0]).not.toHaveProperty('contentJson');
    const autoV2 = list1.body.items[0];

    // "Lưu mốc" thủ công → snapshot version 3 kind MANUAL
    const manual = await client.post(`${API}/notes/${created.id}/versions`);
    expect(manual.status).toBe(201);
    expect(manual.body).toMatchObject({ versionNumber: 3, kind: 'MANUAL', title: 'Bản 3' });
    expect(manual.body.contentText).toContain('dòng 4');
    // lưu mốc lần 2 cùng version → không tạo trùng
    const manualAgain = await client.post(`${API}/notes/${created.id}/versions`);
    expect(manualAgain.status).toBe(201);
    expect(manualAgain.body.id).toBe(manual.body.id);

    // xem chi tiết 1 version
    const detail = await client.get(`${API}/notes/${created.id}/versions/${autoV2.id}`);
    expect(detail.status).toBe(200);
    expect(detail.body).toMatchObject({ versionNumber: 2, title: 'Bản 2', kind: 'AUTO' });
    expect(JSON.stringify(detail.body.contentJson)).toContain('dòng 2 đã sửa');
    expect(detail.body.contentText).toContain('dòng 3');

    // diff v2 → v3: thêm 'dòng 4', đổi title
    const diff = await client.get(`${API}/notes/${created.id}/versions/diff?from=${autoV2.id}&to=${manual.body.id}`);
    expect(diff.status).toBe(200);
    expect(diff.body.titleChanged).toEqual({ changed: true, from: 'Bản 2', to: 'Bản 3' });
    expect(diff.body.stats.added).toBe(1);
    expect(diff.body.stats.removed).toBe(0);
    expect(diff.body.hunks.some((h: { type: string; lines: string[] }) => h.type === 'add' && h.lines.includes('dòng 4'))).toBe(true);

    // phân trang cursor (mới → cũ)
    const p1 = await client.get(`${API}/notes/${created.id}/versions?limit=1`);
    expect(p1.body.items.map((v: { versionNumber: number }) => v.versionNumber)).toEqual([3]);
    expect(p1.body.nextCursor).toBeTruthy();
    const p2 = await client.get(`${API}/notes/${created.id}/versions?limit=1&cursor=${encodeURIComponent(p1.body.nextCursor)}`);
    expect(p2.body.items.map((v: { versionNumber: number }) => v.versionNumber)).toEqual([2]);
    expect(p2.body.nextCursor).toBeNull();

    // version không thuộc note → 404
    const other = (await client.post(`${API}/notes`, { title: 'Note khác' })).body;
    expectError(await client.get(`${API}/notes/${other.id}/versions/${autoV2.id}`), 404, 'NOT_FOUND');
    expectError(await client.get(`${API}/notes/${created.id}/versions/diff?from=${autoV2.id}&to=not-a-uuid`), 400, 'VALIDATION_ERROR');
  });

  it('rollback tạo version MỚI (không sửa lịch sử), nội dung trở về bản cũ; auto snapshot sau rollback', async () => {
    const { client } = await registerUser(ctx, 'rb');
    const created = (await client.post(`${API}/notes`, { title: 'Gốc', contentJson: textDoc('A', 'B') })).body;
    const v2 = (await client.patch(`${API}/notes/${created.id}`, { version: 1, title: 'Sửa', contentJson: textDoc('A', 'X', 'C') })).body;
    // snapshot AUTO ở version 2
    const versions = (await client.get(`${API}/notes/${created.id}/versions`)).body.items;
    const snap2 = versions.find((v: { versionNumber: number }) => v.versionNumber === 2);
    expect(snap2.kind).toBe('AUTO');

    const rb = await client.post(`${API}/notes/${created.id}/versions/${snap2.id}/rollback`);
    expect(rb.status).toBe(200);
    expect(rb.body.ok).toBe(true);
    expect(rb.body.note.version).toBe(3);
    expect(rb.body.note.title).toBe('Sửa');
    expect(rb.body.note.contentText).toBe('A\nX\nC'); // plain text của bản version 2
    // version 3 là ROLLBACK trỏ source_version 2; version 2 giữ nguyên
    const after = (await client.get(`${API}/notes/${created.id}/versions`)).body.items;
    const v3row = after.find((v: { versionNumber: number }) => v.versionNumber === 3);
    expect(v3row).toMatchObject({ kind: 'ROLLBACK', sourceVersion: 2 });
    expect(after.find((v: { id: string }) => v.id === snap2.id)).toBeTruthy();
    // note hiện tại
    const cur = (await client.get(`${API}/notes/${created.id}`)).body;
    expect(cur.version).toBe(3);
    expect(cur.title).toBe('Sửa');
    expect(cur.contentText).toBe('A\nX\nC');
    // optimistic lock với version cũ vẫn hoạt động
    expectError(await client.patch(`${API}/notes/${created.id}`, { version: 2, title: 'x' }), 409, 'VERSION_CONFLICT');
    // rollback version không tồn tại → 404
    expectError(await client.post(`${API}/notes/${created.id}/versions/00000000-0000-4000-8000-00000000ffff/rollback`), 404, 'NOT_FOUND');
    void v2;
  });

  it('phân quyền version: VIEWER xem được nhưng không rollback/lưu mốc; stranger 404; note khóa 403 NOTE_LOCKED', async () => {
    const { client: owner, userId: ownerId } = await registerUser(ctx, 'vowner');
    const { client: viewer, userId: viewerId } = await registerUser(ctx, 'vviewer');
    const { client: stranger } = await registerUser(ctx, 'vstranger');
    const note = (await owner.post(`${API}/notes`, { title: 'Chia sẻ', contentJson: doc('nội dung') })).body;
    const snap = (await owner.post(`${API}/notes/${note.id}/versions`)).body;
    await ctx.prisma.resourceMember.create({ data: { note_id: note.id, user_id: viewerId, role: 'VIEWER', granted_by: ownerId } });
    await owner.patch(`${API}/notes/${note.id}`, { version: 1, contentJson: doc('nội dung mới') });
    const snap2 = (await owner.post(`${API}/notes/${note.id}/versions`)).body;

    // viewer: xem list, chi tiết, diff được
    expect((await viewer.get(`${API}/notes/${note.id}/versions`)).status).toBe(200);
    expect((await viewer.get(`${API}/notes/${note.id}/versions/${snap.id}`)).status).toBe(200);
    expect((await viewer.get(`${API}/notes/${note.id}/versions/diff?from=${snap.id}&to=${snap2.id}`)).status).toBe(200);
    // viewer không được lưu mốc / rollback → 403
    expectError(await viewer.post(`${API}/notes/${note.id}/versions`), 403, 'FORBIDDEN');
    expectError(await viewer.post(`${API}/notes/${note.id}/versions/${snap.id}/rollback`), 403, 'FORBIDDEN');
    // stranger → 404 mọi thao tác
    expectError(await stranger.get(`${API}/notes/${note.id}/versions`), 404, 'NOT_FOUND');
    expectError(await stranger.get(`${API}/notes/${note.id}/versions/${snap.id}`), 404, 'NOT_FOUND');
    expectError(await stranger.post(`${API}/notes/${note.id}/versions`), 404, 'NOT_FOUND');
    expectError(await stranger.post(`${API}/notes/${note.id}/versions/${snap.id}/rollback`), 404, 'NOT_FOUND');
    // khóa note (mô phỏng bằng SQL) → viewer & owner đều bị 403 NOTE_LOCKED khi xem version/export
    await ctx.prisma.$executeRaw`UPDATE notes SET is_locked = true, lock_pin_hash = 'x', locked_at = now() WHERE id = ${note.id}::uuid`;
    expectError(await owner.get(`${API}/notes/${note.id}/versions`), 403, 'NOTE_LOCKED');
    expectError(await owner.get(`${API}/notes/${note.id}/versions/${snap.id}`), 403, 'NOTE_LOCKED');
    expectError(await owner.get(`${API}/notes/${note.id}/versions/diff?from=${snap.id}&to=${snap2.id}`), 403, 'NOTE_LOCKED');
    expectError(await viewer.get(`${API}/notes/${note.id}/versions`), 403, 'NOTE_LOCKED');
    // mở khóa lại → bình thường
    await ctx.prisma.$executeRaw`UPDATE notes SET is_locked = false, lock_pin_hash = NULL, locked_at = NULL WHERE id = ${note.id}::uuid`;
    expect((await owner.get(`${API}/notes/${note.id}/versions`)).status).toBe(200);
  });
});