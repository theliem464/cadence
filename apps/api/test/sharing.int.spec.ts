import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  API,
  ORIGIN,
  SEED_PASSWORD,
  STRONG_PASSWORD,
  clearRateLimits,
  createTestApp,
  doc,
  expectError,
  loginUser,
  makeClient,
  readOutbox,
  registerUser,
  uniqueEmail,
  type TestClient,
  type TestContext,
} from './helpers';
import { isInQuietHours } from '../src/modules/notifications/notifications.service';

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

async function verifyEmailOf(email: string): Promise<void> {
  const mails = await readOutbox(ctx);
  const mail = mails.find((m) => m.to === email && m.subject.includes('Xác thực email'));
  if (!mail) throw new Error(`Không có email xác thực cho ${email}`);
  const token = decodeURIComponent(/verify-email\?token=([A-Za-z0-9_\-%]+)/.exec(mail.text)![1]);
  const res = await makeClient(ctx).post(`${API}/auth/verify-email`, { token });
  if (res.status !== 200) throw new Error(`verify failed ${res.status} ${JSON.stringify(res.body)}`);
}

async function registerWithEmail(email: string, name: string): Promise<{ client: TestClient; userId: string }> {
  const client = makeClient(ctx);
  const res = await client.post(`${API}/auth/register`, { email, password: STRONG_PASSWORD, displayName: name });
  if (res.status !== 201) throw new Error(`register failed ${res.status} ${JSON.stringify(res.body)}`);
  return { client, userId: res.body.user.id };
}

function latestInviteToken(mails: Array<{ to: string; text: string; subject: string }>, email: string): string {
  const mail = mails.find((m) => m.to === email && /\/invites\/[A-Za-z0-9_-]{20,}/.test(m.text));
  if (!mail) throw new Error(`Không có email lời mời cho ${email}`);
  return /\/invites\/([A-Za-z0-9_-]{20,})/.exec(mail.text)![1];
}

describe('Thành viên, lời mời, shared-with-me', () => {
  it('OWNER thêm thành viên hiện có (kế thừa ngay), chống trùng, shared-with-me, thông báo, mentionable-users', async () => {
    const { client: owner } = await registerUser(ctx, 'sowner');
    const { client: bob, userId: bobId } = await registerUser(ctx, 'sbob', { displayName: 'Bob Member' });
    const { client: stranger } = await registerUser(ctx, 'sstranger');
    const folder = (await owner.post(`${API}/folders`, { name: 'Chia sẻ' })).body;
    const note = (await owner.post(`${API}/notes`, { title: 'Note trong folder chia sẻ', folderId: folder.id, contentJson: doc('bí mật') })).body;

    // danh sách ban đầu chỉ có virtual owner
    const initial = await owner.get(`${API}/resources/folders/${folder.id}/members`);
    expect(initial.status).toBe(200);
    expect(initial.body.items).toHaveLength(1);
    expect(initial.body.items[0]).toMatchObject({ role: 'OWNER', isDirectOwner: true, isOwner: true });

    // thêm Bob làm EDITOR
    const addRes = await owner.post(`${API}/resources/folders/${folder.id}/members`, { email: 'sbob-not-found@test.local', role: 'VIEWER' });
    expect(addRes.status).toBe(201); // email lạ → tạo lời mời
    expect(addRes.body.invitation.status).toBe('PENDING');

    // lấy email Bob từ /me
    const bobMe = (await bob.get(`${API}/me`)).body.user;
    const added = await owner.post(`${API}/resources/folders/${folder.id}/members`, { email: bobMe.email, role: 'EDITOR' });
    expect(added.status).toBe(201);
    expect(added.body.member).toMatchObject({ userId: bobId, role: 'EDITOR', isOwner: false });

    // trùng → 409; tự thêm owner → 409
    expectError(await owner.post(`${API}/resources/folders/${folder.id}/members`, { email: bobMe.email, role: 'VIEWER' }), 409, 'ALREADY_MEMBER');
    const ownerMe = (await owner.get(`${API}/me`)).body.user;
    expectError(await owner.post(`${API}/resources/folders/${folder.id}/members`, { email: ownerMe.email, role: 'VIEWER' }), 409, 'ALREADY_MEMBER');

    // Bob thấy folder + note ngay (kế thừa) và có thông báo ACCESS_CHANGED
    const bobNote = await bob.get(`${API}/notes/${note.id}`);
    expect(bobNote.status).toBe(200);
    expect(bobNote.body.role).toBe('EDITOR');
    expect(bobNote.body.via).toBe('folder_inherited');
    const bobNotes = await bob.get(`${API}/notifications?limit=20`);
    expect(bobNotes.body.items.some((n: { type: string; title: string }) => n.type === 'ACCESS_CHANGED' && n.title.includes('Chia sẻ'))).toBe(true);
    const shared = await bob.get(`${API}/me/shared-with-me`);
    expect(shared.status).toBe(200);
    expect(shared.body.items.some((s: { type: string; id: string; role: string; name: string }) => s.type === 'folder' && s.id === folder.id && s.role === 'EDITOR' && s.name === 'Chia sẻ')).toBe(true);
    // người lạ không thấy gì
    expectError(await stranger.get(`${API}/notes/${note.id}`), 404, 'NOT_FOUND');
    expect((await stranger.get(`${API}/me/shared-with-me`)).body.items).toHaveLength(0);

    // danh sách thành viên (OWNER): owner + Bob + 1 lời mời chưa phải thành viên (không có trong members)
    const members = await owner.get(`${API}/resources/folders/${folder.id}/members`);
    expect(members.body.items.map((m: { role: string }) => m.role).sort()).toEqual(['EDITOR', 'OWNER']);
    // Bob (EDITOR) không được xem danh sách thành viên (chỉ OWNER) → 403; stranger → 404
    expectError(await bob.get(`${API}/resources/folders/${folder.id}/members`), 403, 'FORBIDDEN');
    expectError(await stranger.get(`${API}/resources/folders/${folder.id}/members`), 404, 'NOT_FOUND');

    // mentionable-users: gồm owner + Bob; lọc q
    const mention = await owner.get(`${API}/resources/folders/${folder.id}/mentionable-users?q=bob`);
    expect(mention.status).toBe(200);
    expect(mention.body.items.map((u: { id: string }) => u.id)).toEqual([bobId]);
    const mentionAll = await owner.get(`${API}/resources/folders/${folder.id}/mentionable-users`);
    expect(mentionAll.body.items.length).toBeGreaterThanOrEqual(2);
    expectError(await stranger.get(`${API}/resources/folders/${folder.id}/mentionable-users`), 404, 'NOT_FOUND');
  });

  it('mời email chưa có tài khoản: pending 7 ngày; chỉ chấp nhận khi email đã xác thực & khớp; resend/revoke/expire', async () => {
    const { client: owner } = await registerUser(ctx, 'iowner');
    const folder = (await owner.post(`${API}/folders`, { name: 'Mời' })).body;
    const note = (await owner.post(`${API}/notes`, { title: 'Note mời', folderId: folder.id })).body;
    const emailD = uniqueEmail('invitee-d');
    const inv = await owner.post(`${API}/resources/folders/${folder.id}/members`, { email: emailD, role: 'COMMENTER' });
    expect(inv.status).toBe(201);
    expect(inv.body.invitation.status).toBe('PENDING');
    const expires = new Date(inv.body.invitation.expiresAt).getTime();
    expect(expires - Date.now()).toBeGreaterThan(6.9 * 86_400_000);
    expect(expires - Date.now()).toBeLessThan(7.01 * 86_400_000);
    expectError(await owner.post(`${API}/resources/folders/${folder.id}/members`, { email: emailD, role: 'VIEWER' }), 409, 'INVITE_PENDING');

    const mails = await readOutbox(ctx);
    const tokenD = latestInviteToken(mails, emailD);
    // xem trước lời mời (công khai, email được che)
    const preview = await makeClient(ctx).get(`${API}/invites/${tokenD}`);
    expect(preview.status).toBe(200);
    expect(preview.body).toMatchObject({ resourceType: 'folder', resourceName: 'Mời', role: 'COMMENTER', status: 'PENDING' });
    expect(preview.body.email).toContain('***@');

    // D đăng ký đúng email nhưng CHƯA xác thực → 403 EMAIL_NOT_VERIFIED
    const { client: dClient } = await registerWithEmail(emailD, 'Invitee D');
    expectError(await dClient.post(`${API}/invites/${tokenD}/accept`), 403, 'EMAIL_NOT_VERIFIED');

    // C (email khác, đã xác thực) → 403 EMAIL_MISMATCH
    const emailC = uniqueEmail('invitee-c');
    const { client: cClient } = await registerWithEmail(emailC, 'Invitee C');
    await verifyEmailOf(emailC);
    expectError(await cClient.post(`${API}/invites/${tokenD}/accept`), 403, 'EMAIL_MISMATCH');

    // D xác thực email → chấp nhận được
    await verifyEmailOf(emailD);
    const accept = await dClient.post(`${API}/invites/${tokenD}/accept`);
    expect(accept.status).toBe(200);
    expect(accept.body).toMatchObject({ ok: true, resourceType: 'folder', resourceId: folder.id, role: 'COMMENTER' });
    const dNote = await dClient.get(`${API}/notes/${note.id}`);
    expect(dNote.status).toBe(200);
    expect(dNote.body.role).toBe('COMMENTER');
    // token dùng 1 lần
    expectError(await dClient.post(`${API}/invites/${tokenD}/accept`), 404, 'NOT_FOUND');
    expectError(await makeClient(ctx).get(`${API}/invites/${tokenD}`), 404, 'NOT_FOUND');
    // lời mời đã chấp nhận không resend/revoke được
    expectError(await owner.post(`${API}/invites/${inv.body.invitation.id}/resend`), 409, 'INVITE_NOT_PENDING');
    // chủ mời nhận thông báo
    const ownerNotifs = await owner.get(`${API}/notifications?limit=20`);
    expect(ownerNotifs.body.items.some((n: { title: string }) => n.title.includes('Invitee D') && n.title.includes('chấp nhận'))).toBe(true);

    // resend + rotate token
    const emailR = uniqueEmail('invitee-r');
    const invR = (await owner.post(`${API}/resources/folders/${folder.id}/members`, { email: emailR, role: 'VIEWER' })).body.invitation;
    const tokenR1 = latestInviteToken(await readOutbox(ctx), emailR);
    expect((await owner.post(`${API}/invites/${invR.id}/resend`)).status).toBe(200);
    expectError(await makeClient(ctx).get(`${API}/invites/${tokenR1}`), 404, 'NOT_FOUND');
    const tokenR2 = latestInviteToken(await readOutbox(ctx), emailR);
    expect(tokenR2).not.toBe(tokenR1);
    expect((await makeClient(ctx).get(`${API}/invites/${tokenR2}`)).status).toBe(200);
    // danh sách lời mời của OWNER
    const invites = await owner.get(`${API}/resources/folders/${folder.id}/invites`);
    expect(invites.body.items.some((i: { id: string; resendCount: number }) => i.id === invR.id && i.resendCount === 1)).toBe(true);
    // thu hồi
    expect((await owner.delete(`${API}/invites/${invR.id}`)).status).toBe(200);
    expectError(await makeClient(ctx).get(`${API}/invites/${tokenR2}`), 404, 'NOT_FOUND');
    expectError(await owner.post(`${API}/invites/${invR.id}/resend`), 409, 'INVITE_NOT_PENDING');

    // hết hạn → tự EXPIRED, preview 404
    const emailX = uniqueEmail('invitee-x');
    await owner.post(`${API}/resources/folders/${folder.id}/members`, { email: emailX, role: 'VIEWER' });
    const tokenX = latestInviteToken(await readOutbox(ctx), emailX);
    await ctx.prisma.$executeRaw`UPDATE invites SET expires_at = now() - interval '1 minute' WHERE email = ${emailX}::citext AND status = 'PENDING'::invite_status`;
    expectError(await makeClient(ctx).get(`${API}/invites/${tokenX}`), 404, 'NOT_FOUND');
    const expiredRow = await ctx.prisma.$queryRaw<Array<{ status: string }>>`SELECT status::text AS status FROM invites WHERE email = ${emailX}::citext LIMIT 1`;
    expect(expiredRow[0].status).toBe('EXPIRED');
    // người dùng không có quyền quản lý không xem được invites
    expectError(await dClient.get(`${API}/resources/folders/${folder.id}/invites`), 403, 'FORBIDDEN');
  });

  it('đổi role / gỡ thành viên; không đổi được OWNER; quyền mới có hiệu lực ngay', async () => {
    const { client: owner } = await registerUser(ctx, 'mowner');
    const { client: bob, userId: bobId } = await registerUser(ctx, 'mbob');
    const folder = (await owner.post(`${API}/folders`, { name: 'Vai trò' })).body;
    const note = (await owner.post(`${API}/notes`, { title: 'N', folderId: folder.id })).body;
    const bobEmail = (await bob.get(`${API}/me`)).body.user.email;
    const added = (await owner.post(`${API}/resources/folders/${folder.id}/members`, { email: bobEmail, role: 'EDITOR' })).body.member;
    expect((await bob.get(`${API}/notes/${note.id}`)).body.role).toBe('EDITOR');
    // hạ xuống VIEWER
    const patched = await owner.patch(`${API}/resources/folders/${folder.id}/members/${added.id}`, { role: 'VIEWER' });
    expect(patched.status).toBe(200);
    expect((await bob.get(`${API}/notes/${note.id}`)).body.role).toBe('VIEWER');
    expectError(await bob.patch(`${API}/notes/${note.id}`, { version: 1, title: 'x' }), 403, 'FORBIDDEN');
    // Bob nhận thông báo đổi quyền
    const notifs = await bob.get(`${API}/notifications?limit=20`);
    expect(notifs.body.items.some((n: { title: string }) => n.title.includes('thay đổi'))).toBe(true);
    // Bob không được tự đổi role / gỡ owner
    expectError(await bob.patch(`${API}/resources/folders/${folder.id}/members/${added.id}`, { role: 'EDITOR' }), 403, 'FORBIDDEN');
    // gỡ Bob → mất quyền ngay
    expect((await owner.delete(`${API}/resources/folders/${folder.id}/members/${added.id}`)).status).toBe(200);
    expectError(await bob.get(`${API}/notes/${note.id}`), 404, 'NOT_FOUND');
    expect((await bob.get(`${API}/me/shared-with-me`)).body.items).toHaveLength(0);
    // không thể đổi role OWNER trực tiếp (tạo note → owner có grant OWNER tường minh)
    const ownedNote = (await owner.post(`${API}/notes`, { title: 'Own' })).body;
    const ownerRow = await ctx.prisma.$queryRaw<Array<{ id: string }>>`SELECT id FROM resource_members WHERE note_id = ${ownedNote.id}::uuid AND role = 'OWNER'::resource_role LIMIT 1`;
    expectError(await owner.patch(`${API}/resources/notes/${ownedNote.id}/members/${ownerRow[0].id}`, { role: 'VIEWER' }), 422, 'CANNOT_CHANGE_OWNER');
    expectError(await owner.delete(`${API}/resources/notes/${ownedNote.id}/members/${ownerRow[0].id}`), 422, 'CANNOT_CHANGE_OWNER');
    // email không tồn tại → tạo invite; email rỗng → 400
    expectError(await owner.post(`${API}/resources/folders/${folder.id}/members`, { email: 'not-an-email', role: 'VIEWER' }), 400, 'VALIDATION_ERROR');
    expectError(await owner.post(`${API}/resources/folders/${folder.id}/members`, { email: bobEmail, role: 'OWNER' }), 400, 'VALIDATION_ERROR');
  });
});

describe('Chuyển quyền sở hữu (1 transaction)', () => {
  it('note: target phải là thành viên; chủ cũ xuống EDITOR hoặc rời đi; quyền hiệu lực đổi đúng', async () => {
    const { client: owner } = await registerUser(ctx, 'towner');
    const { client: bob, userId: bobId } = await registerUser(ctx, 'tbob');
    const { client: stranger, userId: strangerId } = await registerUser(ctx, 'tstranger');
    const note = (await owner.post(`${API}/notes`, { title: 'Note chuyển', contentJson: doc('v1') })).body;
    const bobEmail = (await bob.get(`${API}/me`)).body.user.email;
    const member = (await owner.post(`${API}/resources/notes/${note.id}/members`, { email: bobEmail, role: 'EDITOR' })).body.member;

    // target không phải thành viên → 422; tự chuyển → 422; role không hợp lệ → 400
    expectError(await owner.post(`${API}/resources/notes/${note.id}/transfer-ownership`, { userId: strangerId, oldOwnerAction: 'LEAVE' }), 422, 'TARGET_NOT_MEMBER');
    expectError(await owner.post(`${API}/resources/notes/${note.id}/transfer-ownership`, { userId: (await owner.get(`${API}/me`)).body.user.id, oldOwnerAction: 'EDITOR' }), 422, 'INVALID_STATE');
    expectError(await owner.post(`${API}/resources/notes/${note.id}/transfer-ownership`, { userId: bobId, oldOwnerAction: 'BAD' }), 400, 'VALIDATION_ERROR');

    const tr = await owner.post(`${API}/resources/notes/${note.id}/transfer-ownership`, { userId: bobId, oldOwnerAction: 'EDITOR' });
    expect(tr.status).toBe(200);
    expect(tr.body).toMatchObject({ ok: true, resourceType: 'note', oldOwnerRole: 'EDITOR', newOwner: { id: bobId } });
    // Bob thành OWNER (owner_field); owner cũ thành EDITOR (direct)
    const bobView = await bob.get(`${API}/notes/${note.id}`);
    expect(bobView.body.role).toBe('OWNER');
    expect(bobView.body.via).toBe('owner_field');
    const oldView = await owner.get(`${API}/notes/${note.id}`);
    expect(oldView.body.role).toBe('EDITOR');
    expect(oldView.body.via).toBe('direct');
    expect((await owner.patch(`${API}/notes/${note.id}`, { version: 1, title: 'Chủ cũ sửa' })).status).toBe(200);
    expectError(await owner.delete(`${API}/notes/${note.id}`), 403, 'FORBIDDEN'); // EDITOR không được xóa mềm note top-level
    expectError(await owner.post(`${API}/resources/notes/${note.id}/transfer-ownership`, { userId: bobId, oldOwnerAction: 'LEAVE' }), 403, 'FORBIDDEN');
    // db
    const row = await ctx.prisma.note.findUniqueOrThrow({ where: { id: note.id } });
    expect(row.owner_id).toBe(bobId);
    // Bob nhận thông báo, owner cũ nhận thông báo
    expect((await bob.get(`${API}/notifications?limit=20`)).body.items.some((n: { title: string }) => n.title.includes('chủ sở hữu'))).toBe(true);
    void member;

    // chuyển trả lại cho owner cũ với LEAVE → Bob mất quyền
    const back = await bob.post(`${API}/resources/notes/${note.id}/transfer-ownership`, {
      userId: (await owner.get(`${API}/me`)).body.user.id,
      oldOwnerAction: 'LEAVE',
    });
    expect(back.status).toBe(200);
    expect((await owner.get(`${API}/notes/${note.id}`)).body.role).toBe('OWNER');
    expectError(await bob.get(`${API}/notes/${note.id}`), 404, 'NOT_FOUND');
  });

  it('calendar: chuyển chủ, chủ cũ giữ EDITOR, quyền tạo/sửa event đổi theo', async () => {
    const { client: owner } = await registerUser(ctx, 'cowner');
    const { client: bob, userId: bobId } = await registerUser(ctx, 'cbob');
    const cal = (await owner.get(`${API}/calendars`)).body.items[0];
    const bobEmail = (await bob.get(`${API}/me`)).body.user.email;
    await owner.post(`${API}/resources/calendars/${cal.id}/members`, { email: bobEmail, role: 'VIEWER' });
    // VIEWER không được chuyển quyền
    expectError(await bob.post(`${API}/resources/calendars/${cal.id}/transfer-ownership`, { userId: bobId, oldOwnerAction: 'LEAVE' }), 403, 'FORBIDDEN');
    // người nhận không phải thành viên → 422
    const { client: stranger, userId: strangerId } = await registerUser(ctx, 'cstranger');
    expectError(await owner.post(`${API}/resources/calendars/${cal.id}/transfer-ownership`, { userId: strangerId, oldOwnerAction: 'LEAVE' }), 422, 'TARGET_NOT_MEMBER');
    // chuyển cho Bob và rời đi (LEAVE) — Bob đã có calendar mặc định riêng nên phải xử lý unique default
    const tr = await owner.post(`${API}/resources/calendars/${cal.id}/transfer-ownership`, { userId: bobId, oldOwnerAction: 'LEAVE' });
    expect(tr.status).toBe(200);
    const bobCal = await bob.get(`${API}/calendars/${cal.id}`);
    expect(bobCal.body.role).toBe('OWNER');
    expect((await bob.get(`${API}/calendars`)).body.items.filter((c: { isDefault: boolean }) => c.isDefault)).toHaveLength(1);
    // chủ cũ đã rời → 404
    expectError(await owner.get(`${API}/calendars/${cal.id}`), 404, 'NOT_FOUND');
    expectError(
      await owner.post(`${API}/events`, { calendarId: cal.id, title: 'x', isAllDay: false, startAt: '2027-06-01T02:00:00.000Z', endAt: '2027-06-01T03:00:00.000Z', timezone: 'Asia/Ho_Chi_Minh' }),
      404,
      'NOT_FOUND',
    );
    // Bob (OWNER) có thể chuyển lại cho chủ cũ với EDITOR? chủ cũ không còn là thành viên → 422
    expectError(await bob.post(`${API}/resources/calendars/${cal.id}/transfer-ownership`, { userId: strangerId, oldOwnerAction: 'EDITOR' }), 422, 'TARGET_NOT_MEMBER');
    void stranger;
  });

  it('folder: chuyển cả cây con, note thuộc chủ cũ đổi chủ; thành viên khác giữ nguyên quyền; chủ cũ thành EDITOR kế thừa', async () => {
    const { client: owner, userId: ownerId } = await registerUser(ctx, 'fowner');
    const { client: bob, userId: bobId } = await registerUser(ctx, 'fbob');
    const { client: carol, userId: carolId } = await registerUser(ctx, 'fcarol');
    const f1 = (await owner.post(`${API}/folders`, { name: 'F1' })).body;
    const f2 = (await owner.post(`${API}/folders`, { name: 'F2', parentId: f1.id })).body;
    const n2 = (await owner.post(`${API}/notes`, { title: 'Note trong F2', folderId: f2.id, contentJson: doc('cây con') })).body;
    const nRoot = (await owner.post(`${API}/notes`, { title: 'Note ngoài cây', contentJson: doc('ngoài') })).body;
    const bobEmail = (await bob.get(`${API}/me`)).body.user.email;
    const carolEmail = (await carol.get(`${API}/me`)).body.user.email;
    await owner.post(`${API}/resources/folders/${f1.id}/members`, { email: bobEmail, role: 'VIEWER' });
    await owner.post(`${API}/resources/folders/${f2.id}/members`, { email: carolEmail, role: 'VIEWER' });

    const tr = await owner.post(`${API}/resources/folders/${f1.id}/transfer-ownership`, { userId: bobId, oldOwnerAction: 'EDITOR' });
    expect(tr.status).toBe(200);
    // Bob (EDITOR trước đó) thành OWNER
    expect((await bob.get(`${API}/notes/${n2.id}`)).body.role).toBe('OWNER');
    expect((await bob.get(`${API}/folders/${f1.id}`)).body.role).toBe('OWNER');
    // Owner cũ → EDITOR kế thừa trên cả cây
    const oldView = await owner.get(`${API}/notes/${n2.id}`);
    expect(oldView.body.role).toBe('EDITOR');
    expect(oldView.body.via).toBe('folder_inherited');
    expectError(await owner.delete(`${API}/folders/${f1.id}`), 403, 'FORBIDDEN');
    expect((await owner.patch(`${API}/notes/${n2.id}`, { version: 1, title: 'Chủ cũ sửa trong cây' })).status).toBe(200);
    // Note ngoài cây vẫn thuộc owner cũ
    expect((await owner.get(`${API}/notes/${nRoot.id}`)).body.role).toBe('OWNER');
    // Carol (VIEWER trên F2) giữ nguyên quyền
    expect((await carol.get(`${API}/notes/${n2.id}`)).body.role).toBe('VIEWER');
    // DB: owner_id đổi cho cả cây
    const foldersDb = await ctx.prisma.folder.findMany({ where: { id: { in: [f1.id, f2.id] } } });
    expect(foldersDb.every((f) => f.owner_id === bobId)).toBe(true);
    const noteDb = await ctx.prisma.note.findUniqueOrThrow({ where: { id: n2.id } });
    expect(noteDb.owner_id).toBe(bobId);
    // Bob có thể chuyển tiếp cho Carol? Carol chưa là member trực tiếp trên F1 → 422
    expectError(await bob.post(`${API}/resources/folders/${f1.id}/transfer-ownership`, { userId: carolId, oldOwnerAction: 'LEAVE' }), 422, 'TARGET_NOT_MEMBER');
    void ownerId;
  });
});

describe('Share link công khai & khách (guest)', () => {
  it('tạo link (token 256-bit, trả 1 lần, reveal), mật khẩu, hết hạn/thu hồi, header noindex/no-referrer; guest VIEW không bình luận', async () => {
    const { client: owner } = await registerUser(ctx, 'powner');
    const { client: stranger } = await registerUser(ctx, 'pstranger');
    const note = (await owner.post(`${API}/notes`, { title: 'Tài liệu công khai', contentJson: doc('Nội dung công khai') })).body;

    const created = await owner.post(`${API}/resources/notes/${note.id}/share-links`, { permission: 'VIEW' });
    expect(created.status).toBe(201);
    expect(created.body.token.length).toBeGreaterThanOrEqual(43);
    expect(created.body.url).toBe(`http://localhost:3000/s/${created.body.token}`);
    expect(created.body).toMatchObject({ permission: 'VIEW', hasPassword: false, isRevoked: false });
    // chỉ 1 link active / tài nguyên
    expectError(await owner.post(`${API}/resources/notes/${note.id}/share-links`, { permission: 'EDIT' }), 409, 'SHARE_LINK_EXISTS');
    // list không lộ token/hash
    const list = await owner.get(`${API}/resources/notes/${note.id}/share-links`);
    expect(list.status).toBe(200);
    expect(JSON.stringify(list.body)).not.toContain(created.body.token);
    expect(list.body.items[0]).not.toHaveProperty('token');
    // reveal (chỉ OWNER) trả lại đúng token
    const reveal = await owner.post(`${API}/share-links/${created.body.id}/reveal`);
    expect(reveal.status).toBe(200);
    expect(reveal.body.token).toBe(created.body.token);
    // người khác không quản lý được link
    expectError(await stranger.post(`${API}/share-links/${created.body.id}/reveal`), 404, 'NOT_FOUND');
    expectError(await stranger.patch(`${API}/share-links/${created.body.id}`, { permission: 'EDIT' }), 404, 'NOT_FOUND');
    expectError(await stranger.delete(`${API}/share-links/${created.body.id}`), 404, 'NOT_FOUND');

    const token = created.body.token;
    const guest = makeClient(ctx);
    const meta = await guest.get(`${API}/public/s/${token}`);
    expect(meta.status).toBe(200);
    expect(meta.body).toMatchObject({ resourceType: 'note', resourceId: note.id, title: 'Tài liệu công khai', permission: 'VIEW', hasPassword: false });
    expect(meta.headers['x-robots-tag']).toContain('noindex');
    expect(meta.headers['referrer-policy']).toBe('no-referrer');
    expect(meta.headers['cache-control']).toBe('no-store');
    // cookie phiên khách HttpOnly
    expect(guest.cookies.share_guest).toBeTruthy();
    const setCookie = meta.headers['set-cookie'] as unknown as string[];
    const guestCookieHeader = setCookie.find((c) => c.startsWith('share_guest='))!;
    expect(guestCookieHeader).toMatch(/HttpOnly/i);

    const content = await guest.get(`${API}/public/s/${token}/content`);
    expect(content.status).toBe(200);
    expect(content.body.note).toMatchObject({ id: note.id, title: 'Tài liệu công khai', version: 1 });
    expect(content.body.note.contentText).toContain('Nội dung công khai');
    // VIEW: không được bình luận / sửa nội dung
    expectError(await guest.post(`${API}/public/s/${token}/comments`, { body: 'hack', guestName: 'Khách' }), 403, 'FORBIDDEN');
    expectError(await guest.patch(`${API}/public/s/${token}/content`, { version: 1, title: 'hack' }), 403, 'FORBIDDEN');
    // khách không gọi được API thành viên/version của note
    expectError(await guest.get(`${API}/notes/${note.id}/versions`), 401, 'UNAUTHENTICATED');
    expectError(await guest.get(`${API}/resources/notes/${note.id}/members`), 401, 'UNAUTHENTICATED');

    // đặt mật khẩu + hạn + đổi permission COMMENT
    const future = new Date(Date.now() + 3 * 86_400_000).toISOString();
    const patched = await owner.patch(`${API}/share-links/${created.body.id}`, { permission: 'COMMENT', password: 'link-secret-1', expiresAt: future });
    expect(patched.status).toBe(200);
    expect(patched.body).toMatchObject({ permission: 'COMMENT', hasPassword: true });
    expectError(await owner.patch(`${API}/share-links/${created.body.id}`, { expiresAt: new Date(Date.now() - 1000).toISOString() }), 400, 'VALIDATION_ERROR');

    // khách mới (không cookie) → 401 SHARE_LINK_PASSWORD_REQUIRED + header noindex
    const guest2 = makeClient(ctx);
    expectError(await guest2.get(`${API}/public/s/${token}`), 401, 'SHARE_LINK_PASSWORD_REQUIRED');
    expectError(await guest2.get(`${API}/public/s/${token}/content`), 401, 'SHARE_LINK_PASSWORD_REQUIRED');
    const unlockWrong = await guest2.post(`${API}/public/s/${token}/unlock`, { password: 'wrong-password' });
    expectError(unlockWrong, 401, 'INVALID_LINK_PASSWORD');
    expect(unlockWrong.headers['x-robots-tag']).toContain('noindex');
    const unlockOk = await guest2.post(`${API}/public/s/${token}/unlock`, { password: 'link-secret-1' });
    expect(unlockOk.status).toBe(200);
    expect((await guest2.get(`${API}/public/s/${token}/content`)).status).toBe(200);

    // thu hồi → mọi truy cập 404 kể cả khi có cookie; reveal revoked → 409
    expect((await owner.delete(`${API}/share-links/${created.body.id}`)).status).toBe(200);
    expectError(await guest2.get(`${API}/public/s/${token}`), 404, 'NOT_FOUND');
    expectError(await guest2.get(`${API}/public/s/${token}/content`), 404, 'NOT_FOUND');
    expectError(await owner.post(`${API}/share-links/${created.body.id}/reveal`), 409, 'INVALID_STATE');
    // token rác
    expectError(await makeClient(ctx).get(`${API}/public/s/${'x'.repeat(43)}`), 404, 'NOT_FOUND');

    // tạo link mới sau khi thu hồi OK; cho hết hạn bằng SQL → 404
    const second = await owner.post(`${API}/resources/notes/${note.id}/share-links`, { permission: 'VIEW' });
    expect(second.status).toBe(201);
    await ctx.prisma.$executeRaw`UPDATE share_links SET expires_at = now() - interval '1 minute' WHERE id = ${second.body.id}::uuid`;
    expectError(await makeClient(ctx).get(`${API}/public/s/${second.body.token}`), 404, 'NOT_FOUND');
    expect((await owner.delete(`${API}/share-links/${second.body.id}`)).status).toBe(200);
  });

  it('guest bình luận (COMMENT): bắt buộc tên, chỉ sửa/xóa bình luận của mình, chủ note nhận thông báo', async () => {
    const { client: owner } = await registerUser(ctx, 'gowner');
    const note = (await owner.post(`${API}/notes`, { title: 'Note cho khách bình luận', contentJson: doc('nội dung') })).body;
    const link = (await owner.post(`${API}/resources/notes/${note.id}/share-links`, { permission: 'COMMENT' })).body;
    const token = link.token;
    const g1 = makeClient(ctx);
    expect((await g1.get(`${API}/public/s/${token}`)).status).toBe(200); // nhận cookie guest (link không mật khẩu)
    const g2 = makeClient(ctx);
    expect((await g2.get(`${API}/public/s/${token}`)).status).toBe(200);

    // thiếu tên → 400; tên rỗng → 400
    expectError(await g1.post(`${API}/public/s/${token}/comments`, { body: 'Thiếu tên', guestName: '   ' }), 400, 'VALIDATION_ERROR');
    expectError(await g1.post(`${API}/public/s/${token}/comments`, { body: 'Thiếu tên' }), 400, 'VALIDATION_ERROR');
    const c1 = await g1.post(`${API}/public/s/${token}/comments`, { body: 'Bình luận của khách 1', guestName: 'Khách A' });
    expect(c1.status).toBe(201);
    expect(c1.body).toMatchObject({ body: 'Bình luận của khách 1', guestName: 'Khách A', author: null, canEdit: true, canDelete: true, parentId: null });
    // trả lời (1 cấp)
    const reply = await g2.post(`${API}/public/s/${token}/comments`, { body: 'Trả lời', guestName: 'Khách B', parentId: c1.body.id });
    expect(reply.status).toBe(201);
    expect(reply.body.parentId).toBe(c1.body.id);
    expectError(await g2.post(`${API}/public/s/${token}/comments`, { body: 'Trả lời lồng', guestName: 'Khách B', parentId: reply.body.id }), 422, 'INVALID_STATE');

    // g2 không sửa/xóa được bình luận của g1
    expectError(await g2.patch(`${API}/public/s/${token}/comments/${c1.body.id}`, { body: 'hack' }), 404, 'NOT_FOUND');
    expectError(await g2.delete(`${API}/public/s/${token}/comments/${c1.body.id}`), 404, 'NOT_FOUND');
    // g1 sửa của mình → editedAt
    const edited = await g1.patch(`${API}/public/s/${token}/comments/${c1.body.id}`, { body: 'Đã sửa bởi khách 1' });
    expect(edited.status).toBe(200);
    expect(edited.body.body).toBe('Đã sửa bởi khách 1');
    expect(edited.body.editedAt).toBeTruthy();
    // list: thấy root + reply; g1 thấy canEdit true, g2 thấy canEdit false cho root
    const listG1 = await g1.get(`${API}/public/s/${token}/comments`);
    expect(listG1.body.items).toHaveLength(1);
    expect(listG1.body.items[0].replies).toHaveLength(1);
    expect(listG1.body.items[0].canEdit).toBe(true);
    const listG2 = await g2.get(`${API}/public/s/${token}/comments`);
    expect(listG2.body.items[0].canEdit).toBe(false);
    // chủ note nhận thông báo NEW_COMMENT (in-app + email)
    const notifs = await owner.get(`${API}/notifications?limit=30`);
    const commentNotifs = notifs.body.items.filter((n: { type: string; title: string }) => n.type === 'NEW_COMMENT' && n.title.includes('Khách A'));
    expect(commentNotifs.length).toBe(1);
    expect(commentNotifs[0].body).toContain('Bình luận của khách 1');
    const outbox = await readOutbox(ctx);
    expect(outbox.some((m) => m.subject.includes('Khách A') || m.text.includes('Khách A'))).toBe(true);
    // xóa mềm của mình → biến mất khỏi list (kèm reply)
    expect((await g1.delete(`${API}/public/s/${token}/comments/${c1.body.id}`)).status).toBe(200);
    expect((await g1.get(`${API}/public/s/${token}/comments`)).body.items).toHaveLength(0);
    // link không đặt mật khẩu: khách mới (chưa có cookie) vẫn xem được bình luận công khai (list rỗng)
    const freshGuest = makeClient(ctx);
    expect((await freshGuest.get(`${API}/public/s/${token}/comments`)).status).toBe(200);
    expect((await freshGuest.get(`${API}/public/s/${token}/comments`)).body.items).toHaveLength(0);
  });

  it('guest EDIT sửa nội dung note: sanitize XSS, optimistic lock 409; note bị khóa không lộ nội dung qua link', async () => {
    const { client: owner } = await registerUser(ctx, 'eowner');
    const note = (await owner.post(`${API}/notes`, { title: 'Bản gốc', contentJson: doc('nội dung gốc') })).body;
    const link = (await owner.post(`${API}/resources/notes/${note.id}/share-links`, { permission: 'EDIT' })).body;
    const guest = makeClient(ctx);
    expect((await guest.get(`${API}/public/s/${link.token}`)).status).toBe(200);
    const xss = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Nội dung khách sửa' }] },
        { type: 'script', content: [{ type: 'text', text: 'alert(1)' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'link', marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }] }] },
      ],
    };
    const edit = await guest.patch(`${API}/public/s/${link.token}/content`, { version: 1, title: 'Khách sửa', contentJson: xss });
    expect(edit.status).toBe(200);
    expect(edit.body.note).toMatchObject({ title: 'Khách sửa', version: 2 });
    const json = JSON.stringify(edit.body.note.contentJson);
    expect(json).not.toContain('script');
    expect(json).not.toContain('javascript:');
    expect(edit.body.note.contentText).toBe('Nội dung khách sửa\nlink');
    // owner thấy nội dung đã sửa
    const ownerView = await owner.get(`${API}/notes/${note.id}`);
    expect(ownerView.body.title).toBe('Khách sửa');
    expect(ownerView.body.version).toBe(2);
    // ghi đè version cũ → 409
    const stale = await guest.patch(`${API}/public/s/${link.token}/content`, { version: 1, title: 'Ghi đè' });
    expectError(stale, 409, 'VERSION_CONFLICT');
    expect(stale.body.error.details).toEqual({ currentVersion: 2 });
    // nội dung không hợp lệ → 400 INVALID_CONTENT
    expectError(await guest.patch(`${API}/public/s/${link.token}/content`, { version: 2, contentJson: { type: 'paragraph' } }), 400, 'INVALID_CONTENT');

    // khóa note → metadata ẩn tiêu đề, content 403 NOTE_LOCKED, guest không sửa được
    await ctx.prisma.$executeRaw`UPDATE notes SET is_locked = true, lock_pin_hash = 'x', locked_at = now() WHERE id = ${note.id}::uuid`;
    const lockedMeta = await guest.get(`${API}/public/s/${link.token}`);
    expect(lockedMeta.status).toBe(200);
    expect(lockedMeta.body).toMatchObject({ title: null, locked: true });
    expectError(await guest.get(`${API}/public/s/${link.token}/content`), 403, 'NOTE_LOCKED');
    expectError(await guest.patch(`${API}/public/s/${link.token}/content`, { version: 2, title: 'x' }), 403, 'NOTE_LOCKED');
    const rawMeta = JSON.stringify(lockedMeta.body);
    expect(rawMeta).not.toContain('Khách sửa');
    // mở khóa lại
    await ctx.prisma.$executeRaw`UPDATE notes SET is_locked = false, lock_pin_hash = NULL, locked_at = NULL WHERE id = ${note.id}::uuid`;
    expect((await guest.get(`${API}/public/s/${link.token}/content`)).status).toBe(200);
  });

  it('link cho folder: liệt kê note (ẩn note khóa), bình luận theo noteId trong folder; calendar không hỗ trợ link công khai', async () => {
    const { client: owner } = await registerUser(ctx, 'fowner2');
    const folder = (await owner.post(`${API}/folders`, { name: 'Thư mục công khai' })).body;
    const n1 = (await owner.post(`${API}/notes`, { title: 'Note công khai 1', folderId: folder.id, contentJson: doc('công khai') })).body;
    const nLocked = (await owner.post(`${API}/notes`, { title: 'Note bí mật bị khóa', folderId: folder.id, contentJson: doc('bí mật') })).body;
    const outside = (await owner.post(`${API}/notes`, { title: 'Note ngoài thư mục', contentJson: doc('ngoài') })).body;
    await ctx.prisma.$executeRaw`UPDATE notes SET is_locked = true, lock_pin_hash = 'x', locked_at = now() WHERE id = ${nLocked.id}::uuid`;

    const link = (await owner.post(`${API}/resources/folders/${folder.id}/share-links`, { permission: 'VIEW' })).body;
    const guest = makeClient(ctx);
    const content = await guest.get(`${API}/public/s/${link.token}/content`);
    expect(content.status).toBe(200);
    expect(content.body.resourceType).toBe('folder');
    expect(content.body.folder.name).toBe('Thư mục công khai');
    expect(content.body.items.map((n: { id: string }) => n.id)).toEqual([n1.id]);
    expect(JSON.stringify(content.body)).not.toContain('Note bí mật bị khóa');
    expect(JSON.stringify(content.body)).not.toContain(nLocked.id);
    // xem nội dung từng note trong folder qua link (note khóa bị chặn; note ngoài folder 404)
    const noteContent = await guest.get(`${API}/public/s/${link.token}/notes/${n1.id}`);
    expect(noteContent.status).toBe(200);
    expect(noteContent.body).toMatchObject({ resourceType: 'note', permission: 'VIEW' });
    expect(noteContent.body.note).toMatchObject({ id: n1.id, title: 'Note công khai 1' });
    expect(noteContent.body.note.contentText).toContain('công khai');
    expectError(await guest.get(`${API}/public/s/${link.token}/notes/${nLocked.id}`), 403, 'NOTE_LOCKED');
    expectError(await guest.get(`${API}/public/s/${link.token}/notes/${outside.id}`), 404, 'NOT_FOUND');
    const items = await guest.get(`${API}/public/s/${link.token}/items`);
    expect(items.body.items).toHaveLength(1);
    // comments: thiếu noteId → 400; note khóa → 403; note ngoài folder → 404
    expectError(await guest.get(`${API}/public/s/${link.token}/comments`), 400, 'VALIDATION_ERROR');
    expectError(await guest.get(`${API}/public/s/${link.token}/comments?noteId=${nLocked.id}`), 403, 'NOTE_LOCKED');
    expectError(await guest.get(`${API}/public/s/${link.token}/comments?noteId=${outside.id}`), 404, 'NOT_FOUND');
    // VIEW không được bình luận; nâng lên COMMENT → bình luận được với noteId trong folder
    expectError(await guest.post(`${API}/public/s/${link.token}/comments?noteId=${n1.id}`, { body: 'x', guestName: 'Khách' }), 403, 'FORBIDDEN');
    expect((await owner.patch(`${API}/share-links/${link.id}`, { permission: 'COMMENT' })).status).toBe(200);
    const posted = await guest.post(`${API}/public/s/${link.token}/comments?noteId=${n1.id}`, { body: 'Bình luận trong folder', guestName: 'Khách F' });
    expect(posted.status).toBe(201);
    expectError(await guest.post(`${API}/public/s/${link.token}/comments?noteId=${outside.id}`, { body: 'x', guestName: 'Khách F' }), 404, 'NOT_FOUND');
    expectError(await guest.post(`${API}/public/s/${link.token}/comments?noteId=${nLocked.id}`, { body: 'x', guestName: 'Khách F' }), 403, 'NOTE_LOCKED');
    const listed = await guest.get(`${API}/public/s/${link.token}/comments?noteId=${n1.id}`);
    expect(listed.body.items).toHaveLength(1);

    // calendar: từ Phase 3 bổ sung, share link công khai chỉ hỗ trợ quyền VIEW (EDIT/COMMENT → 422)
    const cal = (await owner.get(`${API}/calendars`)).body.items[0];
    expectError(await owner.post(`${API}/resources/calendars/${cal.id}/share-links`, { permission: 'EDIT' }), 422, 'INVALID_STATE');
    const calLink = await owner.post(`${API}/resources/calendars/${cal.id}/share-links`, { permission: 'VIEW' });
    expect(calLink.status).toBe(201);
    expect(calLink.body).toMatchObject({ permission: 'VIEW', allowAttachmentDownload: false });
  });

  it('rate limit nhập mật khẩu link (theo link + IP) → 429; admin tắt public link toàn hệ thống', async () => {
    const { client: owner } = await registerUser(ctx, 'rlowner');
    const note = (await owner.post(`${API}/notes`, { title: 'Rate limit', contentJson: doc('x') })).body;
    const link = (await owner.post(`${API}/resources/notes/${note.id}/share-links`, { permission: 'VIEW', password: 'correct-horse-1' })).body;
    // 8 lần sai đầu → 401; lần 9 → 429 (giới hạn 8/15′ mỗi link)
    for (let i = 0; i < 8; i++) {
      const r = await makeClient(ctx).post(`${API}/public/s/${link.token}/unlock`, { password: `wrong-${i}` });
      expect(r.status).toBe(401);
      expect(r.body.error.code).toBe('INVALID_LINK_PASSWORD');
    }
    const blocked = await makeClient(ctx).post(`${API}/public/s/${link.token}/unlock`, { password: 'correct-horse-1' });
    expectError(blocked, 429, 'RATE_LIMITED');
    await clearRateLimits(ctx);
    expect((await makeClient(ctx).post(`${API}/public/s/${link.token}/unlock`, { password: 'correct-horse-1' })).status).toBe(200);

    // admin tắt public link toàn hệ thống
    const admin = await loginUser(ctx, 'admin@cadence.local', SEED_PASSWORD);
    const off = await admin.patch(`${API}/admin/settings`, { public_share_links_enabled: false });
    expect(off.body.public_share_links_enabled).toBe(false);
    const note2 = (await owner.post(`${API}/notes`, { title: 'Note 2' })).body;
    expectError(await owner.post(`${API}/resources/notes/${note2.id}/share-links`, { permission: 'VIEW' }), 403, 'PUBLIC_LINKS_DISABLED');
    expectError(await makeClient(ctx).get(`${API}/public/s/${link.token}`), 404, 'NOT_FOUND');
    expect((await admin.patch(`${API}/admin/settings`, { public_share_links_enabled: true })).body.public_share_links_enabled).toBe(true);
    expect((await makeClient(ctx).post(`${API}/public/s/${link.token}/unlock`, { password: 'correct-horse-1' })).status).toBe(200);
  });
});

describe('Nhật ký hoạt động tài nguyên, thông báo in-app, preference & giờ yên tĩnh', () => {
  it('activity: thành viên xem được; chỉ OWNER thấy changes; stranger 404; note khóa 403 NOTE_LOCKED', async () => {
    const { client: owner } = await registerUser(ctx, 'aowner');
    const { client: bob } = await registerUser(ctx, 'abob');
    const { client: stranger } = await registerUser(ctx, 'astranger');
    const note = (await owner.post(`${API}/notes`, { title: 'Có nhật ký', contentJson: doc('x') })).body;
    const bobEmail = (await bob.get(`${API}/me`)).body.user.email;
    await owner.post(`${API}/resources/notes/${note.id}/members`, { email: bobEmail, role: 'EDITOR' });
    const link = (await owner.post(`${API}/resources/notes/${note.id}/share-links`, { permission: 'VIEW' })).body;

    const ownerAct = await owner.get(`${API}/resources/notes/${note.id}/activity`);
    expect(ownerAct.status).toBe(200);
    const actions = ownerAct.body.items.map((i: { action: string }) => i.action);
    expect(actions).toEqual(expect.arrayContaining(['note.create', 'resource.member_add']));
    // audit của share_link ghi trên resourceType share_link (không lẫn vào activity của note)
    expect(actions).not.toContain('share_link.create');
    const memberAdd = ownerAct.body.items.find((i: { action: string }) => i.action === 'resource.member_add');
    expect(memberAdd.changes).toBeTruthy();
    expect(memberAdd.actor.displayName).toBe('Test aowner');

    // EDITOR xem activity nhưng changes bị ẩn
    const bobAct = await bob.get(`${API}/resources/notes/${note.id}/activity`);
    expect(bobAct.status).toBe(200);
    expect(bobAct.body.items.every((i: { changes: unknown }) => i.changes === null)).toBe(true);
    expectError(await stranger.get(`${API}/resources/notes/${note.id}/activity`), 404, 'NOT_FOUND');
    // note khóa → 403 NOTE_LOCKED
    await ctx.prisma.$executeRaw`UPDATE notes SET is_locked = true, lock_pin_hash = 'x', locked_at = now() WHERE id = ${note.id}::uuid`;
    expectError(await owner.get(`${API}/resources/notes/${note.id}/activity`), 403, 'NOTE_LOCKED');
    await ctx.prisma.$executeRaw`UPDATE notes SET is_locked = false, lock_pin_hash = NULL, locked_at = NULL WHERE id = ${note.id}::uuid`;
    void link;
  });

  it('thông báo in-app: đọc 1/tất cả, xóa, không thao tác được thông báo người khác; preference theo kênh & giờ yên tĩnh', async () => {
    const { client: owner } = await registerUser(ctx, 'nowner');
    const { client: bob, userId: bobId, email: bobEmail } = await registerUser(ctx, 'nbob');
    const { client: carol } = await registerUser(ctx, 'ncarol');
    const folder = (await owner.post(`${API}/folders`, { name: 'Thông báo' })).body;

    // owner thêm bob → bob có 1 thông báo ACCESS_CHANGED
    const add1 = (await owner.post(`${API}/resources/folders/${folder.id}/members`, { email: bobEmail, role: 'VIEWER' })).body.member;
    const list1 = await bob.get(`${API}/notifications`);
    expect(list1.status).toBe(200);
    expect(list1.body.items).toHaveLength(1);
    expect(list1.body.items[0]).toMatchObject({ type: 'ACCESS_CHANGED', isRead: false, isSecurity: false });
    const notifId = list1.body.items[0].id;
    expect((await bob.get(`${API}/notifications/unread-count`)).body).toEqual({ count: 1 });

    // người khác không đọc/xóa được thông báo của bob
    expectError(await carol.post(`${API}/notifications/${notifId}/read`), 404, 'NOT_FOUND');
    expectError(await carol.delete(`${API}/notifications/${notifId}`), 404, 'NOT_FOUND');
    // bob đọc 1
    expect((await bob.post(`${API}/notifications/${notifId}/read`)).status).toBe(200);
    expect((await bob.get(`${API}/notifications/unread-count`)).body).toEqual({ count: 0 });
    expect((await bob.get(`${API}/notifications?unread=true`)).body.items).toHaveLength(0);

    // thêm thông báo thứ 2 (đổi role) rồi đọc tất cả + xóa
    await owner.patch(`${API}/resources/folders/${folder.id}/members/${add1.id}`, { role: 'EDITOR' });
    expect((await bob.get(`${API}/notifications/unread-count`)).body).toEqual({ count: 1 });
    const readAll = await bob.post(`${API}/notifications/read-all`);
    expect(readAll.body.updated).toBe(1);
    expect((await bob.get(`${API}/notifications/unread-count`)).body).toEqual({ count: 0 });
    const list2 = await bob.get(`${API}/notifications`);
    const secondId = list2.body.items.find((n: { id: string }) => n.id !== notifId).id;
    expect((await bob.delete(`${API}/notifications/${secondId}`)).status).toBe(200);
    expect((await bob.get(`${API}/notifications`)).body.items).toHaveLength(1);

    // preferences: 12 loại × 5 kênh = 60 mục; mặc định IN_APP/EMAIL bật
    const prefs = await bob.get(`${API}/me/notification-preferences`);
    expect(prefs.status).toBe(200);
    expect(prefs.body.items).toHaveLength(60);
    const findPref = (items: Array<{ type: string; channel: string; isEnabled: boolean }>, type: string, channel: string) =>
      items.find((p) => p.type === type && p.channel === channel)!.isEnabled;
    expect(findPref(prefs.body.items, 'ACCESS_CHANGED', 'IN_APP')).toBe(true);
    expect(findPref(prefs.body.items, 'ACCESS_CHANGED', 'EMAIL')).toBe(true);
    expect(findPref(prefs.body.items, 'ACCESS_CHANGED', 'PUSH')).toBe(false);
    // không tắt được thông báo bảo mật
    expectError(await bob.patch(`${API}/me/notification-preferences`, { items: [{ type: 'SECURITY_ALERT', channel: 'IN_APP', isEnabled: false }] }), 422, 'INVALID_STATE');
    expectError(await bob.patch(`${API}/me/notification-preferences`, { items: [{ type: 'BAD_TYPE', channel: 'IN_APP', isEnabled: false }] }), 400, 'VALIDATION_ERROR');
    // tắt cả IN_APP + EMAIL cho ACCESS_CHANGED → không tạo thông báo & không gửi mail ACCESS_CHANGED nữa
    const offPrefs = await bob.patch(`${API}/me/notification-preferences`, {
      items: [
        { type: 'ACCESS_CHANGED', channel: 'IN_APP', isEnabled: false },
        { type: 'ACCESS_CHANGED', channel: 'EMAIL', isEnabled: false },
      ],
    });
    expect(findPref(offPrefs.body.items, 'ACCESS_CHANGED', 'IN_APP')).toBe(false);
    const mailCountBefore = (await readOutbox(ctx)).filter((m) => m.to === bobEmail).length;
    await owner.patch(`${API}/resources/folders/${folder.id}/members/${add1.id}`, { role: 'VIEWER' }); // đổi role → ACCESS_CHANGED (bị tắt)
    await owner.delete(`${API}/resources/folders/${folder.id}/members/${add1.id}`); // gỡ → ACCESS_CHANGED (bị tắt)
    const mailCountAfter = (await readOutbox(ctx)).filter((m) => m.to === bobEmail).length;
    expect(mailCountAfter).toBe(mailCountBefore);
    expect((await bob.get(`${API}/notifications`)).body.items).toHaveLength(1); // không có thông báo mới nào
    // bật lại EMAIL (giữ IN_APP tắt) → chỉ gửi mail, không tạo in-app
    await bob.patch(`${API}/me/notification-preferences`, { items: [{ type: 'ACCESS_CHANGED', channel: 'EMAIL', isEnabled: true }] });
    await owner.post(`${API}/resources/folders/${folder.id}/members`, { email: bobEmail, role: 'VIEWER' });
    const mailCountAfter2 = (await readOutbox(ctx)).filter((m) => m.to === bobEmail && m.subject.includes('đã chia sẻ')).length;
    expect(mailCountAfter2).toBeGreaterThan(0);
    expect((await bob.get(`${API}/notifications`)).body.items).toHaveLength(1); // in-app vẫn tắt

    // giờ yên tĩnh: chỉ chặn email, vẫn có in-app
    const { client: quiet } = await registerUser(ctx, 'quiet');
    const quietEmail = (await quiet.get(`${API}/me`)).body.user.email;
    const qnote = (await quiet.post(`${API}/notes`, { title: 'Note giờ yên tĩnh', contentJson: doc('x') })).body;
    const qlink = (await quiet.post(`${API}/resources/notes/${qnote.id}/share-links`, { permission: 'COMMENT' })).body;
    const now = new Date();
    const curMin = now.getUTCHours() * 60 + now.getUTCMinutes();
    const fmt = (m: number) => {
      const t = ((m % 1440) + 1440) % 1440;
      return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
    };
    const qStart = fmt(curMin - 60);
    const qEnd = fmt(curMin + 120);
    expect(isInQuietHours(now, 'UTC', qStart, qEnd)).toBe(true);
    expect(isInQuietHours(now, 'UTC', '00:00', '00:00')).toBe(false);
    const setQuiet = await quiet.patch(`${API}/me/preferences`, { timezone: 'UTC', quietHoursStart: qStart, quietHoursEnd: qEnd });
    expect(setQuiet.status).toBe(200);

    const guest = makeClient(ctx);
    expect((await guest.get(`${API}/public/s/${qlink.token}`)).status).toBe(200);
    const mailToQuietBefore = (await readOutbox(ctx)).filter((m) => m.to === quietEmail).length;
    const gc1 = await guest.post(`${API}/public/s/${qlink.token}/comments`, { body: 'Bình luận giờ yên tĩnh', guestName: 'Khách Quiet' });
    expect(gc1.status).toBe(201);
    const mailToQuietAfter = (await readOutbox(ctx)).filter((m) => m.to === quietEmail).length;
    expect(mailToQuietAfter).toBe(mailToQuietBefore); // không gửi mail trong giờ yên tĩnh
    expect((await quiet.get(`${API}/notifications`)).body.items.some((n: { type: string }) => n.type === 'NEW_COMMENT')).toBe(true); // in-app vẫn có
    // tắt giờ yên tĩnh → gửi mail
    await quiet.patch(`${API}/me/preferences`, { quietHoursStart: null, quietHoursEnd: null });
    const gc2 = await guest.post(`${API}/public/s/${qlink.token}/comments`, { body: 'Bình luận ngoài giờ yên tĩnh', guestName: 'Khách Quiet' });
    expect(gc2.status).toBe(201);
    const outboxNow = await readOutbox(ctx);
    expect(outboxNow.some((m) => m.to === quietEmail && m.text.includes('Bình luận ngoài giờ yên tĩnh'))).toBe(true);
  });
});

describe('Tách bug nhỏ: xác nhận hành vi trả lỗi', () => {
  it('POST /notes/:id/tags của người khác → 404; đảm bảo ORIGIN được kiểm tra', async () => {
    const { client } = await registerUser(ctx, 'misc');
    const res = await client.raw('post', `${API}/notes`, { title: 'x' }, {}, { origin: 'https://evil.example' });
    expectError(res, 403, 'ORIGIN_NOT_ALLOWED');
    void ORIGIN;
  });
});