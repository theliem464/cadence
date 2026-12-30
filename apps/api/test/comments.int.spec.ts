import { randomUUID } from 'crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  API,
  clearRateLimits,
  createTestApp,
  doc,
  expectError,
  readOutbox,
  registerUser,
  type TestClient,
  type TestContext,
} from './helpers';
import { CommentsService } from '../src/modules/comments/comments.service';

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

// ---------------------------------------------------------------- helpers

async function createNote(owner: TestClient, title: string, text = 'Nội dung ghi chú cho bình luận', folderId?: string) {
  const res = await owner.post(`${API}/notes`, { title, contentJson: doc(text), ...(folderId ? { folderId } : {}) });
  expect(res.status).toBe(201);
  return res.body as { id: string; title: string; contentText: string };
}

async function listComments(client: TestClient, resourceType: 'NOTE' | 'EVENT', resourceId: string, extra = '') {
  return client.get(`${API}/comments?resourceType=${resourceType}&resourceId=${resourceId}${extra}`);
}

type NotificationItem = { id: string; type: string; title: string; body: string; data: Record<string, unknown>; isRead: boolean };

async function notificationsOf(client: TestClient): Promise<NotificationItem[]> {
  const res = await client.get(`${API}/notifications?limit=50`);
  expect(res.status).toBe(200);
  return res.body.items as NotificationItem[];
}

async function expectRejects(promise: Promise<unknown>, status: number, code?: string): Promise<void> {
  let caught: unknown;
  try {
    await promise;
  } catch (err) {
    caught = err;
  }
  if (!caught) throw new Error('Expected promise to reject');
  const err = caught as { status?: number; code?: string };
  expect(err.status).toBe(status);
  if (code) expect(err.code).toBe(code);
}

const timedEvent = (calendarId: string, title: string) => ({
  calendarId,
  title,
  isAllDay: false,
  startAt: '2027-05-10T02:00:00.000Z',
  endAt: '2027-05-10T03:00:00.000Z',
  timezone: 'Asia/Ho_Chi_Minh',
});

// ================================================================ 1. Note comments: permission matrix

describe('Bình luận note: ma trận quyền, sửa/xóa, ẩn/hiện, resolve/reopen, reply 1 cấp, cursor', () => {
  it('owner/editor/commenter/viewer/stranger + sửa/xóa/ẩn/resolve/reply/pagination', async () => {
    const owner = await registerUser(ctx, 'cowner');
    const editor = await registerUser(ctx, 'ceditor');
    const commenter = await registerUser(ctx, 'ccommenter');
    const viewer = await registerUser(ctx, 'cviewer');
    const stranger = await registerUser(ctx, 'cstranger');

    const folderRes = await owner.client.post(`${API}/folders`, { name: `Folder-${randomUUID().slice(0, 8)}` });
    expect(folderRes.status).toBe(201);
    const folderId = folderRes.body.id as string;
    await ctx.prisma.resourceMember.create({ data: { folder_id: folderId, user_id: editor.userId, role: 'EDITOR', granted_by: owner.userId } });
    await ctx.prisma.resourceMember.create({ data: { folder_id: folderId, user_id: commenter.userId, role: 'COMMENTER', granted_by: owner.userId } });
    await ctx.prisma.resourceMember.create({ data: { folder_id: folderId, user_id: viewer.userId, role: 'VIEWER', granted_by: owner.userId } });

    const note = await createNote(owner.client, 'Ghi chú chia sẻ', 'Nội dung ghi chú cho bình luận', folderId);
    const target = { resourceType: 'NOTE', resourceId: note.id };

    // POST comment matrix
    const ownerComment = await owner.client.post(`${API}/comments`, { ...target, body: 'Bình luận của owner' });
    expect(ownerComment.status).toBe(201);
    expect(ownerComment.body).toMatchObject({
      resourceType: 'NOTE',
      resourceId: note.id,
      parentId: null,
      body: 'Bình luận của owner',
      author: { id: owner.userId, displayName: 'Test cowner' },
      guestName: null,
      anchor: null,
      isResolved: false,
      isHidden: false,
      canEdit: true,
      canDelete: true,
      canResolve: true,
      canHide: true,
      replies: [],
    });
    expect(ownerComment.body.id).toBeTruthy();
    expect(ownerComment.body.createdAt).toBeTruthy();
    expect(ownerComment.body.updatedAt).toBeTruthy();

    const editorComment = await editor.client.post(`${API}/comments`, { ...target, body: 'Bình luận của editor' });
    expect(editorComment.status).toBe(201);
    expect(editorComment.body.canHide).toBe(false);
    expect(editorComment.body.canResolve).toBe(true);

    const commenterComment = await commenter.client.post(`${API}/comments`, { ...target, body: 'Bình luận của commenter' });
    expect(commenterComment.status).toBe(201);
    expect(commenterComment.body).toMatchObject({ canEdit: true, canDelete: true, canResolve: true, canHide: false });

    expectError(await viewer.client.post(`${API}/comments`, { ...target, body: 'Viewer cố bình luận' }), 403, 'FORBIDDEN');
    expectError(await stranger.client.post(`${API}/comments`, { ...target, body: 'Người lạ cố bình luận' }), 404, 'NOT_FOUND');

    // GET list matrix
    for (const [name, client] of [
      ['owner', owner],
      ['editor', editor],
      ['commenter', commenter],
      ['viewer', viewer],
    ] as const) {
      const res = await listComments(client.client, 'NOTE', note.id);
      expect(res.status, `${name} should list`).toBe(200);
      expect(res.body.items.map((c: { id: string }) => c.id)).toContain(ownerComment.body.id);
      expect(JSON.stringify(res.body)).not.toContain('@test.local');
    }
    expectError(await listComments(stranger.client, 'NOTE', note.id), 404, 'NOT_FOUND');

    // Viewer flags: không sửa/xóa/resolve/ẩn
    const viewerList = await listComments(viewer.client, 'NOTE', note.id);
    for (const item of viewerList.body.items) {
      expect(item.canEdit).toBe(false);
      expect(item.canDelete).toBe(false);
      expect(item.canResolve).toBe(false);
      expect(item.canHide).toBe(false);
    }
    // Commenter flags: canEdit chỉ với bình luận của chính mình; owner canHide
    const commenterView = (await listComments(commenter.client, 'NOTE', note.id)).body.items as Array<{ id: string; canEdit: boolean; canDelete: boolean; canResolve: boolean; canHide: boolean }>;
    expect(commenterView.find((c) => c.id === commenterComment.body.id)).toMatchObject({ canEdit: true, canDelete: true, canResolve: true, canHide: false });
    expect(commenterView.find((c) => c.id === ownerComment.body.id)).toMatchObject({ canEdit: false, canDelete: false, canResolve: true, canHide: false });

    // PATCH: tự sửa → 200 + editedAt; sửa của người khác → 403
    const patched = await commenter.client.patch(`${API}/comments/${commenterComment.body.id}`, { body: 'Commenter đã sửa' });
    expect(patched.status).toBe(200);
    expect(patched.body.body).toBe('Commenter đã sửa');
    expect(patched.body.editedAt).toBeTruthy();
    expect(patched.body.author.id).toBe(commenter.userId);
    expect(patched.body.canEdit).toBe(true);
    expect(patched.body.replies).toEqual([]);

    expectError(await commenter.client.patch(`${API}/comments/${ownerComment.body.id}`, { body: 'Hack sửa' }), 403, 'FORBIDDEN');
    expectError(await viewer.client.patch(`${API}/comments/${commenterComment.body.id}`, { body: 'Viewer sửa' }), 403, 'FORBIDDEN');
    expectError(await stranger.client.patch(`${API}/comments/${commenterComment.body.id}`, { body: 'Lạ sửa' }), 404, 'NOT_FOUND');

    // DELETE: xóa của người khác → 403; xóa của chính mình → 200 + biến mất khỏi list
    expectError(await commenter.client.delete(`${API}/comments/${ownerComment.body.id}`), 403, 'FORBIDDEN');
    const del = await commenter.client.delete(`${API}/comments/${commenterComment.body.id}`);
    expect(del.status).toBe(200);
    expect(del.body).toEqual({ ok: true });
    const afterDelete = await listComments(commenter.client, 'NOTE', note.id);
    expect(afterDelete.body.items.map((c: { id: string }) => c.id)).not.toContain(commenterComment.body.id);
    // commenter giờ không còn bình luận nào để sửa
    expectError(await commenter.client.patch(`${API}/comments/${commenterComment.body.id}`, { body: 'x' }), 404, 'NOT_FOUND');

    // Hide/unhide: chỉ owner
    const secondCommenter = await commenter.client.post(`${API}/comments`, { ...target, body: 'Bình luận thứ hai của commenter' });
    expect(secondCommenter.status).toBe(201);
    expectError(await commenter.client.post(`${API}/comments/${secondCommenter.body.id}/hide`), 403, 'FORBIDDEN');
    expectError(await editor.client.post(`${API}/comments/${secondCommenter.body.id}/hide`), 403, 'FORBIDDEN');

    const hide = await owner.client.post(`${API}/comments/${secondCommenter.body.id}/hide`);
    expect(hide.status).toBe(200);
    expect(hide.body).toEqual({ ok: true, isHidden: true });

    const commenterAfterHide = await listComments(commenter.client, 'NOTE', note.id);
    expect(commenterAfterHide.body.items.map((c: { id: string }) => c.id)).not.toContain(secondCommenter.body.id);
    const ownerAfterHide = await listComments(owner.client, 'NOTE', note.id);
    const hiddenItem = ownerAfterHide.body.items.find((c: { id: string }) => c.id === secondCommenter.body.id);
    expect(hiddenItem).toBeTruthy();
    expect(hiddenItem.isHidden).toBe(true);

    const unhide = await owner.client.post(`${API}/comments/${secondCommenter.body.id}/unhide`);
    expect(unhide.status).toBe(200);
    expect(unhide.body).toEqual({ ok: true, isHidden: false });
    const commenterAfterUnhide = await listComments(commenter.client, 'NOTE', note.id);
    expect(commenterAfterUnhide.body.items.map((c: { id: string }) => c.id)).toContain(secondCommenter.body.id);

    // Resolve/reopen: COMMENTER+; VIEWER → 403
    const rootId = ownerComment.body.id as string;
    expectError(await viewer.client.post(`${API}/comments/${rootId}/resolve`), 403, 'FORBIDDEN');
    const resolved = await commenter.client.post(`${API}/comments/${rootId}/resolve`);
    expect(resolved.status).toBe(200);
    expect(resolved.body).toEqual({ ok: true, isResolved: true });
    // idempotent
    const resolvedAgain = await commenter.client.post(`${API}/comments/${rootId}/resolve`);
    expect(resolvedAgain.status).toBe(200);
    expect(resolvedAgain.body).toEqual({ ok: true, isResolved: true });

    const ownerResolved = await listComments(owner.client, 'NOTE', note.id, '&includeResolved=true');
    const resolvedItem = ownerResolved.body.items.find((c: { id: string }) => c.id === rootId);
    expect(resolvedItem.isResolved).toBe(true);
    expect(resolvedItem.resolvedBy).toBe(commenter.userId);
    expect(resolvedItem.resolvedAt).toBeTruthy();
    // mặc định ẩn bình luận đã resolve
    const defaultList = await listComments(owner.client, 'NOTE', note.id);
    expect(defaultList.body.items.map((c: { id: string }) => c.id)).not.toContain(rootId);
    expectError(await viewer.client.post(`${API}/comments/${rootId}/reopen`), 403, 'FORBIDDEN');

    const reopened = await commenter.client.post(`${API}/comments/${rootId}/reopen`);
    expect(reopened.status).toBe(200);
    expect(reopened.body).toEqual({ ok: true, isResolved: false });
    const afterReopen = await listComments(owner.client, 'NOTE', note.id);
    const reItem = afterReopen.body.items.find((c: { id: string }) => c.id === rootId);
    expect(reItem.isResolved).toBe(false);
    expect(reItem.resolvedBy).toBeNull();
    expect(reItem.resolvedAt).toBeNull();

    // Replies: 1 cấp; reply to root OK, reply to reply → 422, parent sai resource → 404, parent không tồn tại → 404
    const reply = await commenter.client.post(`${API}/comments`, { ...target, body: 'Trả lời root', parentId: rootId });
    expect(reply.status).toBe(201);
    expect(reply.body.parentId).toBe(rootId);
    expect(reply.body.canEdit).toBe(true);
    expect(reply.body).not.toHaveProperty('replies');

    const listWithReply = await owner.client.get(`${API}/comments?resourceType=NOTE&resourceId=${note.id}&limit=50`);
    const rootWithReply = listWithReply.body.items.find((c: { id: string }) => c.id === rootId);
    expect(rootWithReply.replies).toHaveLength(1);
    expect(rootWithReply.replies[0]).toMatchObject({ id: reply.body.id, parentId: rootId, body: 'Trả lời root' });
    expect(rootWithReply.replies[0].author.id).toBe(commenter.userId);

    // resolve reply → 422
    expectError(await commenter.client.post(`${API}/comments/${reply.body.id}/resolve`), 422, 'INVALID_STATE');
    // reply to reply → 422
    expectError(
      await editor.client.post(`${API}/comments`, { ...target, body: 'Reply lồng nhau', parentId: reply.body.id }),
      422,
      'INVALID_STATE',
    );
    // parent không tồn tại
    expectError(
      await editor.client.post(`${API}/comments`, { ...target, body: 'Reply mồ côi', parentId: randomUUID() }),
      404,
      'NOT_FOUND',
    );
    // parent thuộc resource khác
    const otherNote = await createNote(owner.client, 'Ghi chú khác');
    const otherComment = await owner.client.post(`${API}/comments`, { resourceType: 'NOTE', resourceId: otherNote.id, body: 'Bình luận note khác' });
    expect(otherComment.status).toBe(201);
    expectError(
      await editor.client.post(`${API}/comments`, { ...target, body: 'Reply sai resource', parentId: otherComment.body.id }),
      404,
      'NOT_FOUND',
    );

    // Cursor phân trang root comments (replies không tính vào limit)
    for (let i = 0; i < 4; i += 1) {
      const r = await owner.client.post(`${API}/comments`, { ...target, body: `Root bổ sung ${i}` });
      expect(r.status).toBe(201);
    }
    const totalRoots = (await listComments(owner.client, 'NOTE', note.id, '&limit=100')).body.items.length;
    expect(totalRoots).toBeGreaterThanOrEqual(6);

    const collected: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 20; page += 1) {
      const res = await listComments(owner.client, 'NOTE', note.id, `&limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
      expect(res.status).toBe(200);
      expect(res.body.items.length).toBeLessThanOrEqual(2);
      for (const item of res.body.items) collected.push(item.id);
      cursor = res.body.nextCursor;
      if (!cursor) break;
    }
    expect(cursor).toBeNull();
    expect(new Set(collected).size).toBe(collected.length);
    expect(collected.length).toBe(totalRoots);
  });
});

// ================================================================ 2. Anchors

describe('Anchor bình luận', () => {
  it('anchor hợp lệ trên note, vượt độ dài → 422, from==to → 400, anchor trên event → 400', async () => {
    const owner = await registerUser(ctx, 'anchor');
    const text = 'Xin chào thế giới';
    const note = await createNote(owner.client, 'Ghi chú anchor', text);
    const len = note.contentText.length;
    expect(len).toBe(text.length);

    const anchor = { from: 0, to: 5, text: text.slice(0, 5), json: { type: 'doc', hint: 'anchored' } };
    const created = await owner.client.post(`${API}/comments`, {
      resourceType: 'NOTE',
      resourceId: note.id,
      body: 'Bình luận có anchor',
      anchor,
    });
    expect(created.status).toBe(201);
    expect(created.body.anchor).toEqual(anchor);
    const list = await listComments(owner.client, 'NOTE', note.id);
    expect(list.body.items[0].anchor).toEqual(anchor);

    // anchor.to vượt quá content_text → 422 INVALID_ANCHOR
    expectError(
      await owner.client.post(`${API}/comments`, {
        resourceType: 'NOTE',
        resourceId: note.id,
        body: 'Anchor vượt quá',
        anchor: { from: 0, to: len + 1, text: 'x' },
      }),
      422,
      'INVALID_ANCHOR',
    );
    // note rỗng: anchor.to > 0 → 422
    const emptyNote = await createNote(owner.client, 'Ghi chú rỗng', '');
    expectError(
      await owner.client.post(`${API}/comments`, {
        resourceType: 'NOTE',
        resourceId: emptyNote.id,
        body: 'Anchor trên note rỗng',
        anchor: { from: 0, to: 1, text: 'x' },
      }),
      422,
      'INVALID_ANCHOR',
    );

    // from == to → 400 VALIDATION_ERROR (schema)
    expectError(
      await owner.client.post(`${API}/comments`, {
        resourceType: 'NOTE',
        resourceId: note.id,
        body: 'Anchor rỗng',
        anchor: { from: 2, to: 2, text: 'x' },
      }),
      400,
      'VALIDATION_ERROR',
    );
    // to < from → 400
    expectError(
      await owner.client.post(`${API}/comments`, {
        resourceType: 'NOTE',
        resourceId: note.id,
        body: 'Anchor ngược',
        anchor: { from: 5, to: 2, text: 'x' },
      }),
      400,
      'VALIDATION_ERROR',
    );

    // anchor trên event → 400 VALIDATION_ERROR (details path anchor)
    const cal = (await owner.client.get(`${API}/calendars`)).body.items[0];
    const ev = await owner.client.post(`${API}/events`, timedEvent(cal.id, 'Event có anchor'));
    expect(ev.status).toBe(201);
    const evAnchor = await owner.client.post(`${API}/comments`, {
      resourceType: 'EVENT',
      resourceId: ev.body.id,
      body: 'Anchor trên event',
      anchor: { from: 0, to: 5, text: 'x' },
    });
    expectError(evAnchor, 400, 'VALIDATION_ERROR');
    expect(JSON.stringify(evAnchor.body.error.details)).toContain('anchor');
  });
});

// ================================================================ 3. Locked & trashed

describe('Ghi chú khóa & thùng rác', () => {
  it('note khóa: GET/POST comment → 403 NOTE_LOCKED; mở khóa → hoạt động lại; xóa mềm → POST 409, GET 404', async () => {
    const owner = await registerUser(ctx, 'locks');
    const note = await createNote(owner.client, 'Ghi chú khóa');
    const existing = await owner.client.post(`${API}/comments`, { resourceType: 'NOTE', resourceId: note.id, body: 'Trước khi khóa' });
    expect(existing.status).toBe(201);

    await ctx.prisma.$executeRaw`
      UPDATE notes SET is_locked = true, lock_pin_hash = 'x', locked_at = now() WHERE id = ${note.id}::uuid`;
    expectError(await listComments(owner.client, 'NOTE', note.id), 403, 'NOTE_LOCKED');
    expectError(
      await owner.client.post(`${API}/comments`, { resourceType: 'NOTE', resourceId: note.id, body: 'Khi đang khóa' }),
      403,
      'NOTE_LOCKED',
    );
    expectError(await owner.client.patch(`${API}/comments/${existing.body.id}`, { body: 'Sửa khi khóa' }), 403, 'NOTE_LOCKED');

    // Mở khóa
    await ctx.prisma.$executeRaw`
      UPDATE notes SET is_locked = false, lock_pin_hash = NULL, locked_at = NULL WHERE id = ${note.id}::uuid`;
    const listAfterUnlock = await listComments(owner.client, 'NOTE', note.id);
    expect(listAfterUnlock.status).toBe(200);
    expect(listAfterUnlock.body.items).toHaveLength(1);
    const afterUnlock = await owner.client.post(`${API}/comments`, { resourceType: 'NOTE', resourceId: note.id, body: 'Sau khi mở khóa' });
    expect(afterUnlock.status).toBe(201);

    // Xóa mềm note → POST 409 INVALID_STATE, GET 404
    const delNote = await owner.client.delete(`${API}/notes/${note.id}`);
    expect(delNote.status).toBe(200);
    expectError(
      await owner.client.post(`${API}/comments`, { resourceType: 'NOTE', resourceId: note.id, body: 'Khi đã xóa' }),
      409,
      'INVALID_STATE',
    );
    const listDeleted = await listComments(owner.client, 'NOTE', note.id);
    expect(listDeleted.status).toBeGreaterThanOrEqual(400);
    expectError(listDeleted, 404, 'NOT_FOUND');
  });
});

// ================================================================ 4. Mentions & notifications

describe('Mentions & thông báo', () => {
  it('mention hợp lệ/lạ, NEW_COMMENT, dedupe reply, MENTION ưu tiên, edit thêm mention, self-mention', async () => {
    const A = await registerUser(ctx, 'm-a');
    const B = await registerUser(ctx, 'm-b');
    const C = await registerUser(ctx, 'm-c');
    const E = await registerUser(ctx, 'm-e');

    const note = await createNote(A.client, 'Ghi chú nhắc đến');
    await ctx.prisma.resourceMember.create({ data: { note_id: note.id, user_id: B.userId, role: 'COMMENTER', granted_by: A.userId } });

    // A mention B (2 lần) và C (không có quyền)
    const mentioned = await A.client.post(`${API}/comments`, {
      resourceType: 'NOTE',
      resourceId: note.id,
      body: `Chào @[B](user:${B.userId}) và @[C](user:${C.userId}) @[B](user:${B.userId})`,
    });
    expect(mentioned.status).toBe(201);
    const mentionRows = await ctx.prisma.$queryRaw<Array<{ mentioned_user_id: string }>>`
      SELECT mentioned_user_id FROM mentions WHERE comment_id = ${mentioned.body.id}::uuid`;
    expect(mentionRows.map((r) => r.mentioned_user_id)).toEqual([B.userId]);

    // B nhận MENTION in-app + unread + email; C không nhận gì
    const bNotifs = await notificationsOf(B.client);
    const bMention = bNotifs.find((n) => n.data.commentId === mentioned.body.id);
    expect(bMention).toBeTruthy();
    expect(bMention!.type).toBe('MENTION');
    expect(bMention!.title).toContain('nhắc đến bạn');
    expect(bMention!.isRead).toBe(false);

    const cNotifs = await notificationsOf(C.client);
    expect(cNotifs.filter((n) => n.type === 'MENTION' || n.type === 'NEW_COMMENT')).toHaveLength(0);

    const outbox = await readOutbox(ctx);
    expect(outbox.some((m) => m.to === B.email && m.subject.includes('nhắc đến bạn'))).toBe(true);
    expect(outbox.some((m) => m.to === C.email && m.subject.includes('nhắc đến bạn'))).toBe(false);

    // C (không quyền) POST comment → 404
    expectError(await C.client.post(`${API}/comments`, { resourceType: 'NOTE', resourceId: note.id, body: 'Lạ bình luận' }), 404, 'NOT_FOUND');

    // B bình luận thường → A nhận NEW_COMMENT
    const bComment = await B.client.post(`${API}/comments`, { resourceType: 'NOTE', resourceId: note.id, body: 'Bình luận thường của B' });
    expect(bComment.status).toBe(201);
    let aNotifs = await notificationsOf(A.client);
    const aNewComment = aNotifs.filter((n) => n.data.commentId === bComment.body.id);
    expect(aNewComment).toHaveLength(1);
    expect(aNewComment[0].type).toBe('NEW_COMMENT');
    expect(aNewComment[0].title).toContain('đã bình luận trong');
    expect(aNewComment[0].title).toContain('Ghi chú nhắc đến');
    expect(aNewComment[0].data).toMatchObject({ commentId: bComment.body.id, resourceType: 'NOTE', resourceId: note.id, url: `/notes/${note.id}` });

    // B reply bình luận gốc của A → A nhận thông báo 1 lần cho comment đó (dedupe owner==parent author)
    const bReply = await B.client.post(`${API}/comments`, {
      resourceType: 'NOTE',
      resourceId: note.id,
      body: 'Trả lời bình luận của A',
      parentId: mentioned.body.id,
    });
    expect(bReply.status).toBe(201);
    aNotifs = await notificationsOf(A.client);
    const replyNotifs = aNotifs.filter((n) => n.data.commentId === bReply.body.id);
    expect(replyNotifs).toHaveLength(1);
    expect(replyNotifs[0].type).toBe('NEW_COMMENT');

    // B mention A → A nhận MENTION (không nhận thêm NEW_COMMENT cho cùng comment)
    const bMentionsA = await B.client.post(`${API}/comments`, {
      resourceType: 'NOTE',
      resourceId: note.id,
      body: `@[A](user:${A.userId}) xem giúp nhé`,
    });
    expect(bMentionsA.status).toBe(201);
    aNotifs = (await notificationsOf(A.client)).filter((n) => n.data.commentId === bMentionsA.body.id);
    expect(aNotifs).toHaveLength(1);
    expect(aNotifs[0].type).toBe('MENTION');
    expect(aNotifs[0].title).toContain('nhắc đến bạn');

    // Edit thêm mention E (cấp quyền COMMENTER cho E trước)
    await ctx.prisma.resourceMember.create({ data: { note_id: note.id, user_id: E.userId, role: 'COMMENTER', granted_by: A.userId } });
    const editable = await B.client.post(`${API}/comments`, { resourceType: 'NOTE', resourceId: note.id, body: 'Ban đầu chưa nhắc ai' });
    expect(editable.status).toBe(201);
    const edit1 = await B.client.patch(`${API}/comments/${editable.body.id}`, { body: `Cập nhật @[E](user:${E.userId})` });
    expect(edit1.status).toBe(200);
    expect(edit1.body.editedAt).toBeTruthy();
    let eNotifs = (await notificationsOf(E.client)).filter((n) => n.data.commentId === editable.body.id);
    expect(eNotifs).toHaveLength(1);
    expect(eNotifs[0].type).toBe('MENTION');
    // đã gửi email cho E
    const outbox2 = await readOutbox(ctx);
    expect(outbox2.some((m) => m.to === E.email && m.subject.includes('nhắc đến bạn'))).toBe(true);

    // Edit lại cùng mention → không thêm thông báo trùng
    const edit2 = await B.client.patch(`${API}/comments/${editable.body.id}`, { body: `Cập nhật lần 2 @[E](user:${E.userId})` });
    expect(edit2.status).toBe(200);
    eNotifs = (await notificationsOf(E.client)).filter((n) => n.data.commentId === editable.body.id);
    expect(eNotifs).toHaveLength(1);
    const eMentionRows1 = await ctx.prisma.$queryRaw<Array<{ mentioned_user_id: string }>>`
      SELECT mentioned_user_id FROM mentions WHERE comment_id = ${editable.body.id}::uuid`;
    expect(eMentionRows1.map((r) => r.mentioned_user_id)).toEqual([E.userId]);

    // Bỏ mention khỏi body → xóa mention row
    const edit3 = await B.client.patch(`${API}/comments/${editable.body.id}`, { body: 'Bỏ nhắc rồi' });
    expect(edit3.status).toBe(200);
    const eMentionRows2 = await ctx.prisma.$queryRaw<Array<{ mentioned_user_id: string }>>`
      SELECT mentioned_user_id FROM mentions WHERE comment_id = ${editable.body.id}::uuid`;
    expect(eMentionRows2).toHaveLength(0);

    // Self-mention → không thông báo cho chính mình, không tạo mention row
    const selfMention = await A.client.post(`${API}/comments`, {
      resourceType: 'NOTE',
      resourceId: note.id,
      body: `Tự nhắc @[A](user:${A.userId})`,
    });
    expect(selfMention.status).toBe(201);
    const aSelf = (await notificationsOf(A.client)).filter((n) => n.data.commentId === selfMention.body.id);
    expect(aSelf).toHaveLength(0);
    const selfMentionRows = await ctx.prisma.$queryRaw<Array<{ mentioned_user_id: string }>>`
      SELECT mentioned_user_id FROM mentions WHERE comment_id = ${selfMention.body.id}::uuid`;
    expect(selfMentionRows).toHaveLength(0);
  });
});

// ================================================================ 5. Event comments

describe('Bình luận trên event: quyền calendar, visibility, event đã xóa', () => {
  it('COMMENTER được bình luận; VIEWER chỉ đọc; BUSY_ONLY/PRIVATE ẩn với non-owner; owner luôn thấy; event xóa → 404', async () => {
    const owner = await registerUser(ctx, 'ev-owner');
    const U = await registerUser(ctx, 'ev-commenter');
    const V = await registerUser(ctx, 'ev-viewer');
    const stranger = await registerUser(ctx, 'ev-stranger');

    const cal = (await owner.client.get(`${API}/calendars`)).body.items[0];
    const ev = await owner.client.post(`${API}/events`, timedEvent(cal.id, 'Họp bàn bình luận'));
    expect(ev.status).toBe(201);
    const eventId = ev.body.id as string;

    await ctx.prisma.resourceMember.create({ data: { calendar_id: cal.id, user_id: U.userId, role: 'COMMENTER', granted_by: owner.userId } });
    await ctx.prisma.resourceMember.create({ data: { calendar_id: cal.id, user_id: V.userId, role: 'VIEWER', granted_by: owner.userId } });

    // U COMMENTER bình luận → 201 (có mention V hợp lệ)
    const uComment = await U.client.post(`${API}/comments`, {
      resourceType: 'EVENT',
      resourceId: eventId,
      body: `Họp nhé @[V](user:${V.userId})`,
    });
    expect(uComment.status).toBe(201);
    expect(uComment.body).toMatchObject({
      resourceType: 'EVENT',
      resourceId: eventId,
      author: { id: U.userId },
      canEdit: true,
      canResolve: true,
      canHide: false,
      replies: [],
    });

    // V VIEWER đọc được (FULL) nhưng không bình luận được
    const vList = await listComments(V.client, 'EVENT', eventId);
    expect(vList.status).toBe(200);
    expect(vList.body.items.map((c: { id: string }) => c.id)).toContain(uComment.body.id);
    expect(vList.body.items[0]).toMatchObject({ canEdit: false, canDelete: false, canResolve: false, canHide: false });
    expectError(await V.client.post(`${API}/comments`, { resourceType: 'EVENT', resourceId: eventId, body: 'Viewer bình luận' }), 403, 'FORBIDDEN');

    // V có mention hợp lệ vì calendar FULL
    const vNotifs = await notificationsOf(V.client);
    expect(vNotifs.some((n) => n.data.commentId === uComment.body.id && n.type === 'MENTION')).toBe(true);
    // stranger không mention, không truy cập
    expectError(await listComments(stranger.client, 'EVENT', eventId), 404, 'NOT_FOUND');
    expectError(await stranger.client.post(`${API}/comments`, { resourceType: 'EVENT', resourceId: eventId, body: 'Lạ' }), 404, 'NOT_FOUND');

    // Resolve/hide/edit/delete trên event
    const vResolve = await V.client.post(`${API}/comments/${uComment.body.id}/resolve`);
    expectError(vResolve, 403, 'FORBIDDEN');
    const uResolve = await U.client.post(`${API}/comments/${uComment.body.id}/resolve`);
    expect(uResolve.status).toBe(200);
    expect(uResolve.body).toEqual({ ok: true, isResolved: true });
    const uReopen = await U.client.post(`${API}/comments/${uComment.body.id}/reopen`);
    expect(uReopen.status).toBe(200);
    expect(uReopen.body).toEqual({ ok: true, isResolved: false });

    const uHide = await U.client.post(`${API}/comments/${uComment.body.id}/hide`);
    expectError(uHide, 403, 'FORBIDDEN');
    const ownerHide = await owner.client.post(`${API}/comments/${uComment.body.id}/hide`);
    expect(ownerHide.status).toBe(200);
    expect(ownerHide.body).toEqual({ ok: true, isHidden: true });
    // U không thấy comment bị ẩn nữa, owner vẫn thấy isHidden=true
    const uAfterHide = await listComments(U.client, 'EVENT', eventId);
    expect(uAfterHide.body.items.map((c: { id: string }) => c.id)).not.toContain(uComment.body.id);
    const ownerAfterHide = await listComments(owner.client, 'EVENT', eventId);
    expect(ownerAfterHide.body.items.find((c: { id: string }) => c.id === uComment.body.id).isHidden).toBe(true);
    expect((await owner.client.post(`${API}/comments/${uComment.body.id}/unhide`)).body).toEqual({ ok: true, isHidden: false });
    const uEdited = await U.client.patch(`${API}/comments/${uComment.body.id}`, { body: 'U sửa bình luận của mình' });
    expect(uEdited.status).toBe(200);
    expect(uEdited.body.body).toBe('U sửa bình luận của mình');

    // Calendar BUSY_ONLY: non-owner (kể cả COMMENTER U) → 404; owner vẫn 200/201
    expect((await owner.client.patch(`${API}/calendars/${cal.id}`, { defaultVisibility: 'BUSY_ONLY' })).status).toBe(200);
    expectError(await listComments(V.client, 'EVENT', eventId), 404, 'NOT_FOUND');
    expectError(await V.client.post(`${API}/comments`, { resourceType: 'EVENT', resourceId: eventId, body: 'x' }), 404, 'NOT_FOUND');
    expectError(await listComments(U.client, 'EVENT', eventId), 404, 'NOT_FOUND');
    expectError(await U.client.post(`${API}/comments`, { resourceType: 'EVENT', resourceId: eventId, body: 'x' }), 404, 'NOT_FOUND');
    expect((await listComments(owner.client, 'EVENT', eventId)).status).toBe(200);
    expect((await owner.client.post(`${API}/comments`, { resourceType: 'EVENT', resourceId: eventId, body: 'Owner bình luận khi BUSY_ONLY' })).status).toBe(201);

    // Khôi phục FULL
    expect((await owner.client.patch(`${API}/calendars/${cal.id}`, { defaultVisibility: 'FULL_DETAILS' })).status).toBe(200);
    expect((await listComments(U.client, 'EVENT', eventId)).status).toBe(200);

    // Event visibilityOverride PRIVATE: U/V → 404; owner 200/201
    expect((await owner.client.patch(`${API}/events/${eventId}`, { visibilityOverride: 'PRIVATE' })).status).toBe(200);
    expectError(await listComments(U.client, 'EVENT', eventId), 404, 'NOT_FOUND');
    expectError(await U.client.post(`${API}/comments`, { resourceType: 'EVENT', resourceId: eventId, body: 'x' }), 404, 'NOT_FOUND');
    expectError(await listComments(V.client, 'EVENT', eventId), 404, 'NOT_FOUND');
    expect((await listComments(owner.client, 'EVENT', eventId)).status).toBe(200);
    expect((await owner.client.post(`${API}/comments`, { resourceType: 'EVENT', resourceId: eventId, body: 'Owner bình luận event PRIVATE' })).status).toBe(201);

    // Override lại FULL → U đọc được
    expect((await owner.client.patch(`${API}/events/${eventId}`, { visibilityOverride: 'FULL_DETAILS' })).status).toBe(200);
    expect((await listComments(U.client, 'EVENT', eventId)).status).toBe(200);

    // Xóa event → GET/POST đều 404
    expect((await owner.client.delete(`${API}/events/${eventId}`)).status).toBe(200);
    expectError(await listComments(owner.client, 'EVENT', eventId), 404, 'NOT_FOUND');
    expectError(await owner.client.post(`${API}/comments`, { resourceType: 'EVENT', resourceId: eventId, body: 'x' }), 404, 'NOT_FOUND');
    expectError(await listComments(U.client, 'EVENT', eventId), 404, 'NOT_FOUND');
  });
});

// ================================================================ 6. Guest-comment service methods

describe('Phương thức dịch vụ cho khách (public share-link)', () => {
  it('create/list/update/delete guest, quyền theo guest session, thông báo owner, reply 1 cấp, ẩn/hiện, không mention', async () => {
    const owner = await registerUser(ctx, 'guest-owner');
    const note = await createNote(owner.client, 'Ghi chú khách');
    const comments = ctx.app.get(CommentsService);

    // Tạo bình luận khách
    const root = await comments.createGuestComment({
      noteId: note.id,
      body: 'Bình luận của khách A',
      guestName: 'Khách A',
      guestId: 'g1',
    });
    expect(root).toMatchObject({
      resourceType: 'NOTE',
      resourceId: note.id,
      parentId: null,
      body: 'Bình luận của khách A',
      guestName: 'Khách A',
      author: null,
      anchor: null,
      canEdit: true,
      canDelete: true,
      canResolve: false,
      canHide: false,
      replies: [],
    });
    expect(root.id).toBeTruthy();

    // Danh sách public: g1 thấy canEdit=true, g2 thấy canEdit=false
    const listG1 = await comments.listForPublicNote(note.id, { guestId: 'g1' });
    expect(listG1.items.map((c) => c.id)).toContain(root.id);
    expect(listG1.items[0].canEdit).toBe(true);
    expect(listG1.items[0].canDelete).toBe(true);
    const listG2 = await comments.listForPublicNote(note.id, { guestId: 'g2' });
    expect(listG2.items[0].canEdit).toBe(false);

    // Sửa: g2 → 404; g1 → cập nhật + editedAt
    await expectRejects(
      comments.updateGuestComment({ noteId: note.id, commentId: root.id, guestId: 'g2', body: 'g2 sửa' }),
      404,
      'NOT_FOUND',
    );
    const edited = await comments.updateGuestComment({ noteId: note.id, commentId: root.id, guestId: 'g1', body: 'Khách A đã sửa' });
    expect(edited.body).toBe('Khách A đã sửa');
    expect(edited.editedAt).toBeTruthy();
    expect(edited.canEdit).toBe(true);

    // Xóa: g2 → 404; g1 → ok & biến mất khỏi list
    await expectRejects(comments.deleteGuestComment({ noteId: note.id, commentId: root.id, guestId: 'g2' }), 404, 'NOT_FOUND');
    const deleted = await comments.deleteGuestComment({ noteId: note.id, commentId: root.id, guestId: 'g1' });
    expect(deleted).toEqual({ ok: true });
    const listAfterDelete = await comments.listForPublicNote(note.id, { guestId: 'g1' });
    expect(listAfterDelete.items.map((c) => c.id)).not.toContain(root.id);

    // Tên khách rỗng → 400 GUEST_NAME_REQUIRED
    await expectRejects(
      comments.createGuestComment({ noteId: note.id, body: 'Thiếu tên', guestName: '   ', guestId: 'g1' }),
      400,
      'GUEST_NAME_REQUIRED',
    );

    // Không xử lý mention cho khách: body có mention owner nhưng không tạo mention row/MENTION
    const guestWithMention = await comments.createGuestComment({
      noteId: note.id,
      body: `Xin chào @[Owner](user:${owner.userId})`,
      guestName: 'Khách A',
      guestId: 'g1',
    });
    const mentionRows = await ctx.prisma.$queryRaw<Array<{ mentioned_user_id: string }>>`
      SELECT mentioned_user_id FROM mentions WHERE comment_id = ${guestWithMention.id}::uuid`;
    expect(mentionRows).toHaveLength(0);

    // Owner nhận NEW_COMMENT chứa 'Khách A'
    const ownerNotifs = await notificationsOf(owner.client);
    const ownerNotif = ownerNotifs.find((n) => n.data.commentId === guestWithMention.id);
    expect(ownerNotif).toBeTruthy();
    expect(ownerNotif!.type).toBe('NEW_COMMENT');
    expect(ownerNotif!.title).toContain('Khách A');
    expect(ownerNotif!.title).toContain('(khách)');
    expect(ownerNotif!.data).toMatchObject({ url: `/notes/${note.id}`, resourceType: 'NOTE', resourceId: note.id });
    expect(ownerNotifs.filter((n) => n.type === 'MENTION')).toHaveLength(0);

    // Reply của khách vào root (author null) được phép; reply vào reply → 422
    const guestRoot = await comments.createGuestComment({ noteId: note.id, body: 'Root của khách', guestName: 'Khách B', guestId: 'g3' });
    const guestReply = await comments.createGuestComment({
      noteId: note.id,
      body: 'Reply của khách',
      guestName: 'Khách B',
      guestId: 'g3',
      parentId: guestRoot.id,
    });
    expect(guestReply.parentId).toBe(guestRoot.id);
    expect(guestReply.author).toBeNull();
    expect(guestReply.canEdit).toBe(true);
    await expectRejects(
      comments.createGuestComment({
        noteId: note.id,
        body: 'Reply lồng nhau',
        guestName: 'Khách B',
        guestId: 'g3',
        parentId: guestReply.id,
      }),
      422,
      'INVALID_STATE',
    );
    const listWithReply = await comments.listForPublicNote(note.id, { guestId: 'g3' });
    const rootItem = listWithReply.items.find((c) => c.id === guestRoot.id);
    expect(rootItem).toBeTruthy();
    expect(rootItem!.replies.map((r) => r.id)).toEqual([guestReply.id]);

    // Khách không sửa được bình luận của user đã đăng nhập
    const ownerAuthComment = await owner.client.post(`${API}/comments`, { resourceType: 'NOTE', resourceId: note.id, body: 'Bình luận owner' });
    expect(ownerAuthComment.status).toBe(201);
    await expectRejects(
      comments.updateGuestComment({ noteId: note.id, commentId: ownerAuthComment.body.id, guestId: 'g3', body: 'x' }),
      404,
      'NOT_FOUND',
    );

    // Ẩn root (owner hide) → list public bỏ cả root lẫn reply; unhide → hiện lại
    const hide = await owner.client.post(`${API}/comments/${guestRoot.id}/hide`);
    expect(hide.status).toBe(200);
    const listHidden = await comments.listForPublicNote(note.id, { guestId: 'g3' });
    expect(listHidden.items.map((c) => c.id)).not.toContain(guestRoot.id);
    expect(JSON.stringify(listHidden)).not.toContain(guestReply.id);
    const unhide = await owner.client.post(`${API}/comments/${guestRoot.id}/unhide`);
    expect(unhide.status).toBe(200);
    const listUnhidden = await comments.listForPublicNote(note.id, { guestId: 'g3' });
    expect(listUnhidden.items.map((c) => c.id)).toContain(guestRoot.id);
    expect(listUnhidden.items.find((c) => c.id === guestRoot.id)!.replies.map((r) => r.id)).toContain(guestReply.id);

    // DTO public không chứa email
    expect(JSON.stringify(listUnhidden)).not.toContain('@test.local');
  });
});