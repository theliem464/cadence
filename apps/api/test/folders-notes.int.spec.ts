import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  API,
  SEED_IDS,
  SEED_PASSWORD,
  clearRateLimits,
  createTestApp,
  doc,
  expectError,
  loginUser,
  noteId,
  registerUser,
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

describe('RBAC: kế thừa quyền từ folder & ma trận vai trò (dữ liệu seed)', () => {
  it('EDITOR trên folder gốc kế thừa xuống folder con/note; không thấy folder không được chia sẻ', async () => {
    const editor = await loginUser(ctx, 'editor@cadence.local', SEED_PASSWORD);
    const work = await editor.get(`${API}/folders/${SEED_IDS.folderWork}`);
    expect(work.status).toBe(200);
    expect(work.body.role).toBe('EDITOR');
    const sub = await editor.get(`${API}/folders/${SEED_IDS.folderMeetings}`);
    expect(sub.status).toBe(200);
    expect(sub.body.role).toBe('EDITOR');
    expect(sub.body.via).toBe('folder_inherited');
    const note = await editor.get(`${API}/notes/${noteId(4)}`);
    expect(note.status).toBe(200);
    expect(note.body.role).toBe('EDITOR');
    expect(note.body.via).toBe('folder_inherited');
    // note trong folder "Cá nhân" (không chia sẻ) → 404
    expectError(await editor.get(`${API}/folders/${SEED_IDS.folderPersonal}`), 404, 'NOT_FOUND');
    expectError(await editor.get(`${API}/notes/${noteId(12)}`), 404, 'NOT_FOUND');
    // EDITOR sửa nội dung note được
    const patch = await editor.patch(`${API}/notes/${noteId(4)}`, { version: note.body.version, title: 'Kế hoạch dự án A (Hà sửa)' });
    expect(patch.status).toBe(200);
    expect(patch.body.version).toBe(note.body.version + 1);
  });

  it('COMMENTER trên folder: xem được, sửa nội dung/tạo item con bị 403; không thấy folder cha không được cấp', async () => {
    const commenter = await loginUser(ctx, 'commenter@cadence.local', SEED_PASSWORD);
    const note = await commenter.get(`${API}/notes/${noteId(5)}`);
    expect(note.status).toBe(200);
    expect(note.body.role).toBe('COMMENTER');
    expectError(await commenter.patch(`${API}/notes/${noteId(5)}`, { version: note.body.version, title: 'x' }), 403, 'FORBIDDEN');
    expectError(await commenter.post(`${API}/folders`, { name: 'Con', parentId: SEED_IDS.folderProjectA }), 403, 'FORBIDDEN');
    expectError(await commenter.post(`${API}/notes`, { title: 'x', folderId: SEED_IDS.folderProjectA }), 403, 'FORBIDDEN');
    expectError(await commenter.delete(`${API}/notes/${noteId(5)}`), 403, 'FORBIDDEN');
    // folder cha "Công việc" không được cấp trực tiếp cho commenter, chỉ cấp trên "Dự án A"
    expectError(await commenter.get(`${API}/folders/${SEED_IDS.folderWork}`), 404, 'NOT_FOUND');
  });

  it('VIEWER trên folder: chỉ xem; sửa/xóa/tạo con đều 403; có direct grant VIEWER trên note', async () => {
    const viewer = await loginUser(ctx, 'viewer@cadence.local', SEED_PASSWORD);
    const note = await viewer.get(`${API}/notes/${noteId(8)}`);
    expect(note.status).toBe(200);
    expect(note.body.role).toBe('VIEWER');
    expectError(await viewer.patch(`${API}/notes/${noteId(8)}`, { version: note.body.version, title: 'x' }), 403, 'FORBIDDEN');
    expectError(await viewer.delete(`${API}/notes/${noteId(8)}`), 403, 'FORBIDDEN');
    expectError(await viewer.post(`${API}/folders`, { name: 'Con', parentId: SEED_IDS.folderMeetings }), 403, 'FORBIDDEN');
    expectError(await viewer.get(`${API}/notes/${noteId(4)}`), 404, 'NOT_FOUND');
    expectError(await viewer.get(`${API}/notes/${noteId(1)}`), 404, 'NOT_FOUND');
  });

  it('quy tắc ưu tiên: grant trực tiếp trên note được ưu tiên hơn quyền EDITOR kế thừa từ folder', async () => {
    const owner = await loginUser(ctx, 'owner@cadence.local', SEED_PASSWORD);
    const editor = await loginUser(ctx, 'editor@cadence.local', SEED_PASSWORD);
    // editor đang là EDITOR kế thừa trên note 1 (nằm trong folder "Công việc"); hạ xuống VIEWER trực tiếp trên note
    const grant = await ctx.prisma.resourceMember.create({
      data: { note_id: noteId(1), user_id: SEED_IDS.editor, role: 'VIEWER', granted_by: SEED_IDS.owner },
    });
    try {
      const view = await editor.get(`${API}/notes/${noteId(1)}`);
      expect(view.status).toBe(200);
      expect(view.body.role).toBe('VIEWER');
      expect(view.body.via).toBe('direct');
      expectError(await editor.patch(`${API}/notes/${noteId(1)}`, { version: view.body.version, title: 'x' }), 403, 'FORBIDDEN');
      // OWNER folder (owner@) vẫn có OWNER, không bị grant kia ảnh hưởng
      const ownerView = await owner.get(`${API}/notes/${noteId(1)}`);
      expect(ownerView.body.role).toBe('OWNER');
    } finally {
      await ctx.prisma.resourceMember.delete({ where: { id: grant.id } });
    }
  });

  it('OWNER folder luôn có OWNER trên nội dung con, không bị grant thấp hơn ghi đè', async () => {
    const owner = await loginUser(ctx, 'owner@cadence.local', SEED_PASSWORD);
    const grant = await ctx.prisma.resourceMember.create({
      data: { note_id: noteId(4), user_id: SEED_IDS.owner, role: 'VIEWER', granted_by: SEED_IDS.owner },
    });
    try {
      const view = await owner.get(`${API}/notes/${noteId(4)}`);
      expect(view.status).toBe(200);
      expect(view.body.role).toBe('OWNER');
      expect(view.body.via).toBe('folder_owner');
      const patch = await owner.patch(`${API}/notes/${noteId(4)}`, { version: view.body.version, title: 'OWNER sửa trực tiếp' });
      expect(patch.status).toBe(200);
    } finally {
      await ctx.prisma.resourceMember.delete({ where: { id: grant.id } });
    }
  });

  it('EDITOR chỉ được xóa mềm item con (kế thừa từ folder); không được xóa folder gốc hay xóa vĩnh viễn', async () => {
    const editor = await loginUser(ctx, 'editor@cadence.local', SEED_PASSWORD);
    const owner = await loginUser(ctx, 'owner@cadence.local', SEED_PASSWORD);
    expectError(await editor.delete(`${API}/folders/${SEED_IDS.folderWork}`), 403, 'FORBIDDEN');
    // folder con trong folder được edit thì EDITOR được xóa mềm (item con) — kiểm tra bằng kịch bản riêng bên dưới
    expectError(await editor.delete(`${API}/folders/${SEED_IDS.folderPersonal}`), 404, 'NOT_FOUND');

    // EDITOR kế thừa xóa mềm note con trong "Dự án A"
    const del = await editor.delete(`${API}/notes/${noteId(5)}`);
    expect(del.status).toBe(200);
    const inTrash = await owner.get(`${API}/notes?scope=trash&limit=50`);
    expect(inTrash.body.items.some((n: { id: string }) => n.id === noteId(5))).toBe(true);
    // EDITOR không được khôi phục / xóa vĩnh viễn
    expectError(await editor.post(`${API}/notes/${noteId(5)}/restore`), 403, 'FORBIDDEN');
    expectError(await editor.delete(`${API}/notes/${noteId(5)}/permanent`), 403, 'FORBIDDEN');
    // OWNER khôi phục
    expect((await owner.post(`${API}/notes/${noteId(5)}/restore`)).status).toBe(200);
    const active = await owner.get(`${API}/notes?scope=all&limit=50`);
    expect(active.body.items.some((n: { id: string }) => n.id === noteId(5))).toBe(true);
  });
});

describe('Folder: cây, độ sâu 10, chống vòng lặp, trùng tên', () => {
  it('tạo chuỗi 10 cấp OK, cấp 11 bị 422; chống vòng lặp; trùng tên 409; di chuyển cây vượt độ sâu bị 422', async () => {
    const { client } = await registerUser(ctx, 'tree');
    const ids: string[] = [];
    let parentId: string | null = null;
    for (let depth = 1; depth <= 10; depth++) {
      const res = await client.post(`${API}/folders`, { name: `Cấp ${depth}`, parentId });
      expect(res.status).toBe(201);
      expect(res.body.depth).toBe(depth);
      ids.push(res.body.id);
      parentId = res.body.id;
    }
    // cấp 11
    const tooDeep = await client.post(`${API}/folders`, { name: 'Cấp 11', parentId: ids[9] });
    expectError(tooDeep, 422, 'FOLDER_DEPTH_EXCEEDED');
    // di chuyển folder gốc có cây con (chiều cao 9) vào folder ở cấp 2 → độ sâu mới 3 + 9 = 12 > 10
    const X = (await client.post(`${API}/folders`, { name: 'X' })).body;
    const Y = (await client.post(`${API}/folders`, { name: 'Y', parentId: X.id })).body;
    const tooDeepMove = await client.post(`${API}/folders/${ids[0]}/move`, { targetParentId: Y.id });
    expectError(tooDeepMove, 422, 'FOLDER_DEPTH_EXCEEDED');
    // vòng lặp: đưa cấp 1 vào chính nó / con của nó
    expectError(await client.post(`${API}/folders/${ids[0]}/move`, { targetParentId: ids[0] }), 422, 'INVALID_MOVE');
    expectError(await client.post(`${API}/folders/${ids[0]}/move`, { targetParentId: ids[4] }), 422, 'FOLDER_CYCLE');
    expectError(await client.get(`${API}/folders/${ids[0]}/move-impact?to=${ids[3]}`), 422, 'FOLDER_CYCLE');
    // trùng tên trong cùng cha (không phân biệt hoa thường) → 409
    const dup = await client.post(`${API}/folders`, { name: 'cấp 2', parentId: ids[0] });
    expectError(dup, 409, 'DUPLICATE_NAME');
    // cùng tên ở cha khác → OK
    const other = await client.post(`${API}/folders`, { name: 'Cấp 2', parentId: null });
    expect(other.status).toBe(201);
    // note trong cấp 10 vẫn tạo được; chuyển subtree cấp 9 (cao 2: cấp 9→10) vào folder khác ở root sẽ OK
    const root2 = await client.post(`${API}/folders`, { name: 'Nhánh mới', parentId: null });
    expect(root2.status).toBe(201);
    const move = await client.post(`${API}/folders/${ids[8]}/move`, { targetParentId: root2.body.id });
    expect(move.status).toBe(200);
    expect(move.body.folder.depth).toBe(2);
    // con cấp 10 phải được cập nhật depth = 3 (trigger AFTER)
    const child = await ctx.prisma.folder.findUniqueOrThrow({ where: { id: ids[9] } });
    expect(child.depth).toBe(3);
    expect(child.parent_id).toBe(ids[8]);
    // validate dữ liệu
    expectError(await client.post(`${API}/folders`, { name: '' }), 400, 'VALIDATION_ERROR');
    expectError(await client.get(`${API}/folders/not-a-uuid`), 400, 'VALIDATION_ERROR');
  });
});

describe('Di chuyển folder/note: cảnh báo mất/thêm quyền & kiểm tra quyền nguồn + đích', () => {
  it('move folder: báo trước người mất quyền & người được thêm quyền; sau move quyền được áp dụng đúng', async () => {
    const { client: owner, userId: ownerId } = await registerUser(ctx, 'mover');
    const { client: g, userId: gId } = await registerUser(ctx, 'grantee');
    const { client: e, userId: eId } = await registerUser(ctx, 'editor2');
    const { client: s, userId: sId } = await registerUser(ctx, 'stranger');

    const A = (await owner.post(`${API}/folders`, { name: 'A' })).body;
    const B = (await owner.post(`${API}/folders`, { name: 'B', parentId: A.id })).body;
    const C = (await owner.post(`${API}/folders`, { name: 'C' })).body;
    const hiddenD = (await owner.post(`${API}/folders`, { name: 'D riêng tư' })).body;
    const note = (await owner.post(`${API}/notes`, { title: 'Ghi chú trong B', folderId: B.id, contentJson: doc('Nội dung bí mật') })).body;

    // G được VIEWER trên A (kế thừa xuống B và note); E được EDITOR trên C; S không được cấp gì
    await ctx.prisma.resourceMember.createMany({
      data: [
        { folder_id: A.id, user_id: gId, role: 'VIEWER', granted_by: ownerId },
        { folder_id: C.id, user_id: eId, role: 'EDITOR', granted_by: ownerId },
        { folder_id: B.id, user_id: sId, role: 'VIEWER', granted_by: ownerId },
      ],
    });
    expect((await g.get(`${API}/notes/${note.id}`)).body.role).toBe('VIEWER');
    // S có grant trực tiếp trên B → grant đi theo folder B khi di chuyển, vẫn xem được
    expect((await s.get(`${API}/notes/${note.id}`)).body.role).toBe('VIEWER');

    const impact = await owner.get(`${API}/folders/${B.id}/move-impact?to=${C.id}`);
    expect(impact.status).toBe(200);
    expect(impact.body.loses.map((u: { userId: string }) => u.userId)).toEqual([gId]);
    expect(impact.body.gains.map((u: { userId: string }) => u.userId)).toEqual([eId]);

    // người chỉ có EDITOR trên đích nhưng không có quyền xem nguồn → 404 (không lộ ID)
    expectError(await e.post(`${API}/folders/${B.id}/move`, { targetParentId: C.id }), 404, 'NOT_FOUND');
    // VIEWER nguồn không được move
    expectError(await g.post(`${API}/folders/${B.id}/move`, { targetParentId: C.id }), 403, 'FORBIDDEN');
    // owner không có quyền đích nếu đích là folder của người khác
    const foreign = await s.post(`${API}/folders`, { name: 'Của S' });
    expectError(await owner.post(`${API}/folders/${B.id}/move`, { targetParentId: foreign.body.id }), 404, 'NOT_FOUND');

    const moved = await owner.post(`${API}/folders/${B.id}/move`, { targetParentId: C.id });
    expect(moved.status).toBe(200);
    expect(moved.body.folder.parentId).toBe(C.id);
    expect(moved.body.impact.loses.map((u: { userId: string }) => u.userId)).toEqual([gId]);
    expect(moved.body.impact.gains.map((u: { userId: string }) => u.userId)).toEqual([eId]);

    // G mất quyền hoàn toàn; E có EDITOR kế thừa từ C; S không đổi
    expectError(await g.get(`${API}/notes/${note.id}`), 404, 'NOT_FOUND');
    expectError(await g.get(`${API}/folders/${B.id}`), 404, 'NOT_FOUND');
    const eView = await e.get(`${API}/notes/${note.id}`);
    expect(eView.status).toBe(200);
    expect(eView.body.role).toBe('EDITOR');
    expect(eView.body.via).toBe('folder_inherited');
    expect((await s.get(`${API}/notes/${note.id}`)).body.role).toBe('VIEWER');
  });

  it('move note: cần quyền sửa ở cả nguồn & đích; cảnh báo người mất quyền khi chuyển ra khỏi folder chia sẻ', async () => {
    const { client: owner, userId: ownerId } = await registerUser(ctx, 'nmover');
    const { client: h, userId: hId } = await registerUser(ctx, 'reader');
    const { client: e, userId: eId } = await registerUser(ctx, 'nreader');
    const A = (await owner.post(`${API}/folders`, { name: 'A' })).body;
    const C = (await owner.post(`${API}/folders`, { name: 'C' })).body;
    const D = (await owner.post(`${API}/folders`, { name: 'D' })).body;
    const note = (await owner.post(`${API}/notes`, { title: 'Note di chuyển', folderId: A.id, contentJson: doc('x') })).body;
    await ctx.prisma.resourceMember.createMany({
      data: [
        { folder_id: A.id, user_id: hId, role: 'VIEWER', granted_by: ownerId },
        { folder_id: C.id, user_id: eId, role: 'EDITOR', granted_by: ownerId },
      ],
    });
    expect((await h.get(`${API}/notes/${note.id}`)).status).toBe(200);
    // E chỉ có quyền đích C, không có quyền nguồn A → 404 khi xem/impact
    expectError(await e.get(`${API}/notes/${note.id}`), 404, 'NOT_FOUND');

    const impact = await owner.get(`${API}/notes/${note.id}/move-impact?to=root`);
    expect(impact.status).toBe(200);
    expect(impact.body.loses.map((u: { userId: string }) => u.userId)).toEqual([hId]);

    const moved = await owner.post(`${API}/notes/${note.id}/move`, { targetParentId: null });
    expect(moved.status).toBe(200);
    expect(moved.body.note.folderId).toBeNull();
    expect(moved.body.impact.loses.map((u: { userId: string }) => u.userId)).toEqual([hId]);
    expectError(await h.get(`${API}/notes/${note.id}`), 404, 'NOT_FOUND');
    // OWNER vẫn truy cập được (owner_field)
    expect((await owner.get(`${API}/notes/${note.id}`)).body.role).toBe('OWNER');

    // Cho E EDITOR trực tiếp trên note + EDITOR trên C; E không có quyền trên D → move vào D bị 404
    await ctx.prisma.resourceMember.create({ data: { note_id: note.id, user_id: eId, role: 'EDITOR', granted_by: ownerId } });
    expectError(await e.post(`${API}/notes/${note.id}/move`, { targetParentId: D.id }), 404, 'NOT_FOUND');
    // chuyển vào C (có quyền đích) thành công; H vẫn không thấy
    const toC = await e.post(`${API}/notes/${note.id}/move`, { targetParentId: C.id });
    expect(toC.status).toBe(200);
    expect((await e.get(`${API}/notes/${note.id}`)).body.folderId).toBe(C.id);
  });
});

describe('Note: XSS sanitization, optimistic lock, tag, state, list, thùng rác', () => {
  it('làm sạch payload XSS trong TipTap JSON và sinh plain text', async () => {
    const { client } = await registerUser(ctx, 'xss');
    const payload = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Xin chào ', marks: [{ type: 'bold' }] },
            { type: 'text', text: 'link xấu', marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }] },
            { type: 'text', text: ' màu lạ', marks: [{ type: 'textStyle', attrs: { color: 'expression(alert(1))' } }] },
            { type: 'text', text: ' màu tốt', marks: [{ type: 'textStyle', attrs: { color: '#ff0000' } }] },
          ],
        },
        { type: 'script', content: [{ type: 'text', text: 'alert(1)' }] },
        { type: 'image', attrs: { src: 'javascript:alert(1)', alt: 'x' } },
        { type: 'image', attrs: { src: 'https://cdn.example.com/ok.png', alt: 'ok', onerror: 'alert(1)' } },
        { type: 'iframe', attrs: { src: 'https://evil.example' } },
        { type: 'link', attrs: { href: 'javascript:alert(1)' } },
        { type: 'paragraph', content: [{ type: 'text', text: '<img src=x onerror=alert(1)>' }] },
      ],
    };
    const res = await client.post(`${API}/notes`, { title: 'XSS <script>alert(1)</script>', contentJson: payload });
    expect(res.status).toBe(201);
    const json = JSON.stringify(res.body.contentJson);
    expect(json).not.toContain('script');
    expect(json).not.toContain('javascript:');
    expect(json).not.toContain('expression(');
    expect(json).not.toContain('iframe');
    const images = res.body.contentJson.content.filter((n: { type: string }) => n.type === 'image');
    expect(images).toHaveLength(1);
    expect(images[0].attrs).toEqual({ src: 'https://cdn.example.com/ok.png', alt: 'ok' });
    expect(res.body.contentJson.content.some((n: { type: string }) => n.type === 'script' || n.type === 'iframe')).toBe(false);
    expect(json).toContain('https://cdn.example.com/ok.png');
    expect(json).toContain('#ff0000');
    const firstPara = res.body.contentJson.content[0];
    expect(firstPara.content[0].marks).toEqual([{ type: 'bold' }]);
    expect(firstPara.content[1].marks).toBeUndefined(); // link javascript bị bỏ mark
    expect(firstPara.content[2].marks).toBeUndefined(); // màu không hợp lệ bị bỏ
    expect(firstPara.content[3].marks[0].attrs.color).toBe('#ff0000');
    // text được giữ nguyên dạng thuần (không thực thi), plain text có nội dung
    expect(res.body.contentText).toContain('Xin chào link xấu');
    expect(res.body.contentText).toContain('<img src=x onerror=alert(1)>');
    // title giữ nguyên văn (FE render như text, không dùng dangerouslySetInnerHTML)
    expect(res.body.title).toBe('XSS <script>alert(1)</script>');
    // nội dung không phải TipTap doc → 400
    expectError(await client.post(`${API}/notes`, { title: 'bad', contentJson: { type: 'paragraph', content: 'x' } }), 400, 'INVALID_CONTENT');
    expectError(await client.post(`${API}/notes`, { title: 'bad', contentJson: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 123 }] }] } }), 400, 'INVALID_CONTENT');
  });

  it('optimistic locking: ghi đè bản cũ → 409 VERSION_CONFLICT kèm currentVersion', async () => {
    const { client } = await registerUser(ctx, 'lock');
    const created = (await client.post(`${API}/notes`, { title: 'Bản gốc', contentJson: doc('v1') })).body;
    expect(created.version).toBe(1);
    const v2 = await client.patch(`${API}/notes/${created.id}`, { version: 1, contentJson: doc('v2') });
    expect(v2.status).toBe(200);
    expect(v2.body.version).toBe(2);
    expect(v2.body.contentText).toBe('v2');
    const stale = await client.patch(`${API}/notes/${created.id}`, { version: 1, title: 'Ghi đè' });
    expectError(stale, 409, 'VERSION_CONFLICT');
    expect(stale.body.error.details).toEqual({ currentVersion: 2 });
    // nội dung không bị thay đổi
    expect((await client.get(`${API}/notes/${created.id}`)).body.title).toBe('Bản gốc');
    const v3 = await client.patch(`${API}/notes/${created.id}`, { version: 2, viewerDownloadEnabled: true });
    expect(v3.status).toBe(200);
    expect(v3.body.version).toBe(3);
    expect(v3.body.viewerDownloadEnabled).toBe(true);
  });

  it('tag: tạo, trùng tên 409, gắn/gỡ trên note, không gắn được tag của người khác', async () => {
    const { client: a } = await registerUser(ctx, 'taga');
    const { client: b } = await registerUser(ctx, 'tagb');
    const t1 = await a.post(`${API}/tags`, { name: 'Quan trọng', color: '#ef4444' });
    expect(t1.status).toBe(201);
    expectError(await a.post(`${API}/tags`, { name: 'quan trọng' }), 409, 'DUPLICATE_TAG');
    const t2 = (await a.post(`${API}/tags`, { name: 'Học tập' })).body;
    const note = (await a.post(`${API}/notes`, { title: 'Có tag' })).body;
    const put = await a.put(`${API}/notes/${note.id}/tags`, { tagIds: [t1.body.id, t2.id] });
    expect(put.status).toBe(200);
    expect(put.body.tags).toHaveLength(2);
    const put2 = await a.put(`${API}/notes/${note.id}/tags`, { tagIds: [t2.id] });
    expect(put2.body.tags.map((t: { id: string }) => t.id)).toEqual([t2.id]);
    expect((await a.get(`${API}/tags`)).body.items).toHaveLength(2);

    const tagB = (await b.post(`${API}/tags`, { name: 'Của B' })).body;
    const noteB = (await b.post(`${API}/notes`, { title: 'Note B' })).body;
    // B không gắn được tag của A vào note của B
    expectError(await b.put(`${API}/notes/${noteB.id}/tags`, { tagIds: [t2.id] }), 400, 'VALIDATION_ERROR');
    // B không gắn được tag của mình vào note của A (không có quyền) → 404
    expectError(await b.put(`${API}/notes/${note.id}/tags`, { tagIds: [tagB.id] }), 404, 'NOT_FOUND');
    // B không sửa/xóa tag của A
    expectError(await b.patch(`${API}/tags/${t2.id}`, { name: 'hack' }), 404, 'NOT_FOUND');
    expectError(await b.delete(`${API}/tags/${t2.id}`), 404, 'NOT_FOUND');
    // xóa tag → gỡ khỏi note
    expect((await a.delete(`${API}/tags/${t2.id}`)).status).toBe(200);
    expect((await a.get(`${API}/notes/${note.id}`)).body.tags).toHaveLength(0);
  });

  it('danh sách note: lọc theo scope pin/favorite/archive/trash, folder, tag; phân trang cursor không trùng', async () => {
    const { client } = await registerUser(ctx, 'list');
    const folder = (await client.post(`${API}/folders`, { name: 'Bộ lọc' })).body;
    const tag = (await client.post(`${API}/tags`, { name: 'Lọc' })).body;
    const n1 = (await client.post(`${API}/notes`, { title: 'Một', contentJson: doc('nội dung một') })).body;
    const n2 = (await client.post(`${API}/notes`, { title: 'Hai', folderId: folder.id })).body;
    const n3 = (await client.post(`${API}/notes`, { title: 'Ba', contentJson: doc('ba') })).body;
    await client.put(`${API}/notes/${n2.id}/tags`, { tagIds: [tag.id] });
    await client.put(`${API}/notes/${n1.id}/state`, { isPinned: true, isFavorite: true });
    await client.put(`${API}/notes/${n3.id}/state`, { isArchived: true });

    const all = await client.get(`${API}/notes?limit=50`);
    expect(all.body.items.map((n: { id: string }) => n.id).sort()).toEqual([n1.id, n2.id].sort());
    const pinned = await client.get(`${API}/notes?scope=pinned`);
    expect(pinned.body.items.map((n: { id: string }) => n.id)).toEqual([n1.id]);
    const fav = await client.get(`${API}/notes?scope=favorite`);
    expect(fav.body.items.map((n: { id: string }) => n.id)).toEqual([n1.id]);
    const archived = await client.get(`${API}/notes?scope=archived`);
    expect(archived.body.items.map((n: { id: string }) => n.id)).toEqual([n3.id]);
    expect(archived.body.items[0].title).toBe('Ba');
    const inFolder = await client.get(`${API}/notes?folderId=${folder.id}`);
    expect(inFolder.body.items.map((n: { id: string }) => n.id)).toEqual([n2.id]);
    const byTag = await client.get(`${API}/notes?tagId=${tag.id}`);
    expect(byTag.body.items.map((n: { id: string }) => n.id)).toEqual([n2.id]);
    // list không trả contentJson đầy đủ, chỉ excerpt
    expect(all.body.items[0]).not.toHaveProperty('contentJson');
    expect(all.body.items.find((n: { id: string }) => n.id === n1.id).excerpt).toBe('nội dung một');

    // phân trang cursor: còn 2 note active (n3 đã archive), limit 1
    const p1 = await client.get(`${API}/notes?limit=1`);
    expect(p1.body.items).toHaveLength(1);
    expect(p1.body.nextCursor).toBeTruthy();
    const p2 = await client.get(`${API}/notes?limit=1&cursor=${encodeURIComponent(p1.body.nextCursor)}`);
    expect(p2.body.items).toHaveLength(1);
    expect(p2.body.items[0].id).not.toBe(p1.body.items[0].id);
    expect(p2.body.nextCursor).toBeNull();
    expect(new Set([p1.body.items[0].id, p2.body.items[0].id]).size).toBe(2);

    // cursor rác → 400
    expectError(await client.get(`${API}/notes?cursor=%%%invalid`), 400, 'VALIDATION_ERROR');
  });

  it('thùng rác note: xóa mềm → trash → khôi phục → xóa vĩnh viễn; note trong folder bị xóa không hiện ở list', async () => {
    const { client } = await registerUser(ctx, 'trash');
    const folder = (await client.post(`${API}/folders`, { name: 'Thùng' })).body;
    const child = (await client.post(`${API}/folders`, { name: 'Con', parentId: folder.id })).body;
    const n1 = (await client.post(`${API}/notes`, { title: 'Note thường', folderId: folder.id })).body;
    const n2 = (await client.post(`${API}/notes`, { title: 'Note trong con', folderId: child.id })).body;

    // chưa ở thùng rác thì không xóa vĩnh viễn được
    expectError(await client.delete(`${API}/notes/${n1.id}/permanent`), 409, 'INVALID_STATE');
    // xóa mềm folder gốc → cascade xuống child + 2 note
    const delFolder = await client.delete(`${API}/folders/${folder.id}`);
    expect(delFolder.status).toBe(200);
    expect((await client.get(`${API}/notes?scope=all`)).body.items).toHaveLength(0);
    expect((await client.get(`${API}/notes?scope=trash&limit=50`)).body.items.map((n: { id: string }) => n.id).sort()).toEqual([n1.id, n2.id].sort());
    expect((await client.get(`${API}/folders`)).body.items).toHaveLength(0);
    expect((await client.get(`${API}/folders?trashed=true`)).body.items.map((f: { id: string }) => f.id).sort()).toEqual([folder.id, child.id].sort());

    // khôi phục folder gốc → khôi phục cả batch (cùng purge_at)
    expect((await client.post(`${API}/folders/${folder.id}/restore`)).status).toBe(200);
    expect((await client.get(`${API}/notes?scope=all&limit=50`)).body.items.map((n: { id: string }) => n.id).sort()).toEqual([n1.id, n2.id].sort());
    const foldersAfter = (await client.get(`${API}/folders`)).body.items;
    expect(foldersAfter.find((f: { id: string }) => f.id === child.id).depth).toBe(2);

    // xóa mềm riêng 1 note rồi xóa vĩnh viễn
    expect((await client.delete(`${API}/notes/${n1.id}`)).status).toBe(200);
    const trashNote = await client.get(`${API}/notes/${n1.id}`);
    expect(trashNote.status).toBe(200);
    expect(trashNote.body.isDeleted).toBe(true);
    expect(trashNote.body.purgeAt).toBeTruthy();
    expect((await client.delete(`${API}/notes/${n1.id}/permanent`)).status).toBe(200);
    expectError(await client.get(`${API}/notes/${n1.id}`), 404, 'NOT_FOUND');
    expect(await ctx.prisma.note.findUnique({ where: { id: n1.id } })).toBeNull();

    // xóa vĩnh viễn folder đã ở thùng rác (lần 2)
    expect((await client.delete(`${API}/folders/${folder.id}`)).status).toBe(200);
    expect((await client.delete(`${API}/folders/${folder.id}/permanent`)).status).toBe(200);
    expect(await ctx.prisma.folder.findUnique({ where: { id: folder.id } })).toBeNull();
    expect(await ctx.prisma.folder.findUnique({ where: { id: child.id } })).toBeNull();
    expect(await ctx.prisma.note.findUnique({ where: { id: n2.id } })).toBeNull();
  });
});