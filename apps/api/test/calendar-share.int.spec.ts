import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'crypto';
import {
  API,
  clearRateLimits,
  createTestApp,
  expectError,
  makeClient,
  registerUser,
  type TestClient,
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

async function createCalendar(client: TestClient, name: string, defaultVisibility: 'FULL_DETAILS' | 'BUSY_ONLY' | 'PRIVATE' = 'FULL_DETAILS') {
  const res = await client.post(`${API}/calendars`, { name, color: '#0ea5e9', timezone: 'Asia/Ho_Chi_Minh', defaultVisibility });
  if (res.status !== 201) throw new Error(`create calendar failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body as { id: string; name: string };
}

async function createEvent(client: TestClient, calendarId: string, body: Record<string, unknown>) {
  const res = await client.post(`${API}/events`, {
    calendarId,
    timezone: 'Asia/Ho_Chi_Minh',
    isAllDay: false,
    ...body,
  });
  if (res.status !== 201) throw new Error(`create event failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
}

describe('Share link công khai cho calendar', () => {
  it('chỉ OWNER tạo link VIEW; guest xem metadata/content/events theo privacy; lặp mở rộng; mật khẩu; thu hồi/hết hạn/tắt toàn hệ thống', async () => {
    const owner = await registerUser(ctx, 'calowner');
    const bob = await registerUser(ctx, 'calbob');
    const cal = await createCalendar(owner.client, `Lịch công khai ${randomUUID().slice(0, 6)}`);

    const evPublic = await createEvent(owner.client, cal.id, {
      title: 'Họp công khai',
      description: 'Mô tả công khai',
      locationText: 'Phòng A',
      startAt: '2027-06-10T02:00:00.000Z',
      endAt: '2027-06-10T03:00:00.000Z',
    });
    const evBusy = await createEvent(owner.client, cal.id, {
      title: 'Việc riêng bí mật',
      description: 'Mô tả bí mật',
      locationText: 'Địa điểm bí mật',
      visibilityOverride: 'BUSY_ONLY',
      startAt: '2027-06-11T02:00:00.000Z',
      endAt: '2027-06-11T03:00:00.000Z',
    });
    await createEvent(owner.client, cal.id, {
      title: 'Tuyệt mật',
      description: 'Không được lộ',
      visibilityOverride: 'PRIVATE',
      startAt: '2027-06-12T02:00:00.000Z',
      endAt: '2027-06-12T03:00:00.000Z',
    });
    // Sự kiện lặp hằng ngày 2 lần (10–11/06) — lần 10 trùng ngày với evPublic
    const evRecurring = await createEvent(owner.client, cal.id, {
      title: 'Chuỗi lặp công khai',
      startAt: '2027-06-13T04:00:00.000Z',
      endAt: '2027-06-13T05:00:00.000Z',
      rrule: 'FREQ=DAILY;COUNT=2',
    });
    expect(evRecurring.rrule).toBe('FREQ=DAILY;COUNT=2');

    // Quyền tạo link: người ngoài không thấy calendar (404); thành viên VIEWER không phải OWNER → 403
    expectError(await bob.client.post(`${API}/resources/calendars/${cal.id}/share-links`, { permission: 'VIEW' }), 404);
    expectError(await bob.client.post(`${API}/resources/calendars/${randomUUID()}/share-links`, { permission: 'VIEW' }), 404);
    await ctx.prisma.resourceMember.create({ data: { calendar_id: cal.id, user_id: bob.userId, role: 'VIEWER', granted_by: owner.userId } });
    expectError(await bob.client.post(`${API}/resources/calendars/${cal.id}/share-links`, { permission: 'VIEW' }), 403);
    // Calendar chỉ hỗ trợ quyền VIEW qua link công khai
    expectError(await owner.client.post(`${API}/resources/calendars/${cal.id}/share-links`, { permission: 'EDIT' }), 422, 'INVALID_STATE');
    expectError(await owner.client.post(`${API}/resources/calendars/${cal.id}/share-links`, { permission: 'COMMENT' }), 422, 'INVALID_STATE');

    const link = await owner.client.post(`${API}/resources/calendars/${cal.id}/share-links`, { permission: 'VIEW', allowAttachmentDownload: true });
    expect(link.status).toBe(201);
    expect(link.body).toMatchObject({ permission: 'VIEW', allowAttachmentDownload: false, isRevoked: false });
    expect(link.body.token).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    expect(link.body.url).toContain(`/s/${link.body.token}`);
    const token = link.body.token as string;
    // mỗi tài nguyên tối đa 1 link active
    expectError(await owner.client.post(`${API}/resources/calendars/${cal.id}/share-links`, { permission: 'VIEW' }), 409, 'SHARE_LINK_EXISTS');
    // PATCH không cho đổi sang COMMENT/EDIT
    expectError(await owner.client.patch(`${API}/share-links/${link.body.id}`, { permission: 'COMMENT' }), 422, 'INVALID_STATE');
    const list = await owner.client.get(`${API}/resources/calendars/${cal.id}/share-links`);
    expect(list.status).toBe(200);
    expect(list.body.items).toHaveLength(1);
    expect(JSON.stringify(list.body)).not.toContain(token);
    // reveal trả token gốc
    const reveal = await owner.client.post(`${API}/share-links/${link.body.id}/reveal`);
    expect(reveal.status).toBe(200);
    expect(reveal.body.token).toBe(token);

    // --- guest xem metadata + content
    const guest = makeClient(ctx);
    const meta = await guest.get(`${API}/public/s/${token}`);
    expect(meta.status).toBe(200);
    expect(meta.body).toMatchObject({
      resourceType: 'calendar',
      resourceId: cal.id,
      title: cal.name,
      locked: false,
      permission: 'VIEW',
      hasPassword: false,
      allowAttachmentDownload: false,
    });
    const content = await guest.get(`${API}/public/s/${token}/content`);
    expect(content.status).toBe(200);
    expect(content.body).toMatchObject({
      resourceType: 'calendar',
      permission: 'VIEW',
      calendar: { id: cal.id, name: cal.name, timezone: 'Asia/Ho_Chi_Minh' },
    });
    // endpoint không áp dụng cho calendar
    expectError(await guest.get(`${API}/public/s/${token}/items`), 404);
    expectError(await guest.get(`${API}/public/s/${token}/notes/${randomUUID()}`), 404);

    // --- guest xem sự kiện trong khoảng
    const from = '2027-06-01T00:00:00.000Z';
    const to = '2027-06-30T00:00:00.000Z';
    const eventsRes = await guest.get(`${API}/public/s/${token}/calendar?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
    expect(eventsRes.status).toBe(200);
    expect(eventsRes.body.calendar).toMatchObject({ id: cal.id, name: cal.name });
    const events = eventsRes.body.events as Array<Record<string, unknown>>;
    // 1 công khai + 1 busy + 2 lần lặp = 4 (private bị loại)
    expect(events).toHaveLength(4);
    const full = events.find((e) => e.id === evPublic.id) as Record<string, unknown>;
    expect(full).toMatchObject({ title: 'Họp công khai', description: 'Mô tả công khai', locationText: 'Phòng A' });
    // Khung bận tuyệt đối không chứa id/tiêu đề/mô tả/địa điểm (chỉ khớp theo giờ)
    const busy = events.filter((e) => e.busy === true);
    expect(busy).toEqual([{ busy: true, isAllDay: false, startAt: '2027-06-11T02:00:00.000Z', endAt: '2027-06-11T03:00:00.000Z' }]);
    expect(JSON.stringify(busy)).not.toContain(evBusy.id);
    const serialized = JSON.stringify(events);
    expect(serialized).not.toContain('Việc riêng bí mật');
    expect(serialized).not.toContain('Mô tả bí mật');
    expect(serialized).not.toContain('Địa điểm bí mật');
    expect(serialized).not.toContain('Tuyệt mật');
    expect(serialized).not.toContain('Không được lộ');
    const recurringItems = events.filter((e) => e.isRecurring === true);
    expect(recurringItems).toHaveLength(2);
    expect(recurringItems.map((e) => e.occurrenceKey).sort()).toEqual(['2027-06-13T04:00:00.000Z', '2027-06-14T04:00:00.000Z']);
    // ngoài khoảng → không có sự kiện
    const empty = await guest.get(`${API}/public/s/${token}/calendar?from=${encodeURIComponent('2028-01-01T00:00:00.000Z')}&to=${encodeURIComponent('2028-01-31T00:00:00.000Z')}`);
    expect(empty.status).toBe(200);
    expect(empty.body.events).toHaveLength(0);
    // khoảng ngược / quá dài → 422
    expectError(await guest.get(`${API}/public/s/${token}/calendar?from=${encodeURIComponent(to)}&to=${encodeURIComponent(from)}`), 422, 'INVALID_RANGE');
    expectError(
      await guest.get(`${API}/public/s/${token}/calendar?from=${encodeURIComponent('2026-01-01T00:00:00.000Z')}&to=${encodeURIComponent('2029-01-01T00:00:00.000Z')}`),
      422,
      'INVALID_RANGE',
    );

    // --- thu hồi → 404
    expect((await owner.client.delete(`${API}/share-links/${link.body.id}`)).status).toBe(200);
    expectError(await guest.get(`${API}/public/s/${token}`), 404);
    expectError(await guest.get(`${API}/public/s/${token}/calendar?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`), 404);

    // --- link mới có mật khẩu + hết hạn
    const link2 = await owner.client.post(`${API}/resources/calendars/${cal.id}/share-links`, {
      permission: 'VIEW',
      password: 'secret123',
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    expect(link2.status).toBe(201);
    const token2 = link2.body.token as string;
    const guest2 = makeClient(ctx);
    expectError(await guest2.get(`${API}/public/s/${token2}`), 401, 'SHARE_LINK_PASSWORD_REQUIRED');
    expectError(await guest2.get(`${API}/public/s/${token2}/calendar?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`), 401, 'SHARE_LINK_PASSWORD_REQUIRED');
    expectError(await guest2.post(`${API}/public/s/${token2}/unlock`, { password: 'sai-mat-khau' }), 401, 'INVALID_LINK_PASSWORD');
    expect((await guest2.post(`${API}/public/s/${token2}/unlock`, { password: 'secret123' })).status).toBe(200);
    expect((await guest2.get(`${API}/public/s/${token2}`)).status).toBe(200);
    const ev2 = await guest2.get(`${API}/public/s/${token2}/calendar?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
    expect(ev2.status).toBe(200);
    expect(ev2.body.events).toHaveLength(4);

    // hết hạn → 404
    await ctx.prisma.$executeRaw`UPDATE share_links SET expires_at = now() - interval '1 minute' WHERE id = ${link2.body.id}::uuid`;
    expectError(await guest2.get(`${API}/public/s/${token2}`), 404);
    expectError(await guest2.get(`${API}/public/s/${token2}/calendar?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`), 404);

    // --- tắt toàn hệ thống → 404
    const link3 = await owner.client.post(`${API}/resources/calendars/${cal.id}/share-links`, { permission: 'VIEW' });
    expect(link3.status).toBe(201);
    const token3 = link3.body.token as string;
    await ctx.prisma.$executeRaw`UPDATE system_settings SET value = 'false'::jsonb WHERE key = 'public_share_links_enabled'`;
    try {
      expectError(await makeClient(ctx).get(`${API}/public/s/${token3}`), 404);
      expectError(
        await makeClient(ctx).get(`${API}/public/s/${token3}/calendar?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`),
        404,
      );
    } finally {
      await ctx.prisma.$executeRaw`UPDATE system_settings SET value = 'true'::jsonb WHERE key = 'public_share_links_enabled'`;
    }

    // --- calendar default BUSY_ONLY: sự kiện không override bị ẩn chi tiết
    const busyCal = await createCalendar(owner.client, `Lịch bận ${randomUUID().slice(0, 6)}`, 'BUSY_ONLY');
    await createEvent(owner.client, busyCal.id, {
      title: 'Tiêu đề không được lộ',
      startAt: '2027-06-15T02:00:00.000Z',
      endAt: '2027-06-15T03:00:00.000Z',
    });
    const link4 = await owner.client.post(`${API}/resources/calendars/${busyCal.id}/share-links`, { permission: 'VIEW' });
    expect(link4.status).toBe(201);
    const busyGuest = await makeClient(ctx).get(`${API}/public/s/${link4.body.token}/calendar?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
    expect(busyGuest.status).toBe(200);
    expect(busyGuest.body.events).toEqual([{ busy: true, isAllDay: false, startAt: '2027-06-15T02:00:00.000Z', endAt: '2027-06-15T03:00:00.000Z' }]);
    expect(JSON.stringify(busyGuest.body)).not.toContain('Tiêu đề không được lộ');
  });
});

describe('Sửa RRULE chuỗi lặp đã tạo (PATCH scope=all)', () => {
  it('đổi quy tắc lặp, giữ giờ địa phương; đổi thành sự kiện đơn (rrule=null); rrule lỗi → 422', async () => {
    const owner = await registerUser(ctx, 'rruleedit');
    const cal = await createCalendar(owner.client, `Lịch RRULE ${randomUUID().slice(0, 6)}`);
    // 09:00 giờ VN (UTC+7) = 02:00Z, thứ Hai 05/07/2027, lặp hằng tuần thứ 2 & thứ 4, 4 lần
    const ev = await createEvent(owner.client, cal.id, {
      title: 'Chuỗi cần sửa',
      startAt: '2027-07-05T02:00:00.000Z',
      endAt: '2027-07-05T03:00:00.000Z',
      rrule: 'FREQ=WEEKLY;BYDAY=MO,WE;COUNT=4',
    });
    expect(ev).toMatchObject({ rrule: 'FREQ=WEEKLY;BYDAY=MO,WE;COUNT=4', isRecurring: true });

    const listRange = async () => {
      const qs = `from=${encodeURIComponent('2027-07-01T00:00:00.000Z')}&to=${encodeURIComponent('2027-08-01T00:00:00.000Z')}&calendarIds=${cal.id}`;
      const res = await owner.client.get(`${API}/events?${qs}`);
      expect(res.status).toBe(200);
      return res.body.items as Array<Record<string, unknown>>;
    };
    let items = await listRange();
    expect(items).toHaveLength(4);
    expect(items.map((i) => i.occurrenceKey)).toEqual([
      '2027-07-05T02:00:00.000Z',
      '2027-07-07T02:00:00.000Z',
      '2027-07-12T02:00:00.000Z',
      '2027-07-14T02:00:00.000Z',
    ]);

    // Đổi thành hằng ngày 3 lần (giữ nguyên giờ bắt đầu 02:00Z)
    const changed = await owner.client.patch(`${API}/events/${ev.id}?scope=all`, { rrule: 'FREQ=DAILY;COUNT=3' });
    expect(changed.status).toBe(200);
    expect(changed.body).toMatchObject({ id: ev.id, rrule: 'FREQ=DAILY;COUNT=3', isRecurring: true });
    items = await listRange();
    expect(items).toHaveLength(3);
    expect(items.map((i) => i.occurrenceKey)).toEqual([
      '2027-07-05T02:00:00.000Z',
      '2027-07-06T02:00:00.000Z',
      '2027-07-07T02:00:00.000Z',
    ]);

    // Đổi tần suất + khoảng cách + kết thúc bằng UNTIL
    const changed2 = await owner.client.patch(`${API}/events/${ev.id}?scope=all`, {
      rrule: 'FREQ=WEEKLY;INTERVAL=2;UNTIL=20270720T235959Z',
    });
    expect(changed2.status).toBe(200);
    expect(changed2.body.rrule).toBe('FREQ=WEEKLY;INTERVAL=2;UNTIL=20270720T235959Z');
    items = await listRange();
    expect(items.map((i) => i.occurrenceKey)).toEqual(['2027-07-05T02:00:00.000Z', '2027-07-19T02:00:00.000Z']);

    // RRULE không hợp lệ → 422 INVALID_RECURRENCE, giữ nguyên quy tắc cũ
    expectError(await owner.client.patch(`${API}/events/${ev.id}?scope=all`, { rrule: 'FREQ=SECONDLY' }), 422, 'INVALID_RECURRENCE');
    expectError(await owner.client.patch(`${API}/events/${ev.id}?scope=all`, { rrule: 'BYDAY=MO' }), 422, 'INVALID_RECURRENCE');
    // scope=single không cho đổi rrule (chỉ override 1 lần) → quy tắc giữ nguyên
    const single = await owner.client.patch(`${API}/events/${ev.id}?scope=single&occurrence=${encodeURIComponent('2027-07-05T02:00:00.000Z')}`, {
      title: 'Chỉ lần đầu',
    });
    expect(single.status).toBe(200);
    items = await listRange();
    expect(items.map((i) => i.occurrenceKey)).toEqual(['2027-07-05T02:00:00.000Z', '2027-07-19T02:00:00.000Z']);
    expect(items[0].title).toBe('Chỉ lần đầu');

    // Bỏ lặp hoàn toàn (rrule=null) → thành sự kiện đơn, exception cũ bị xóa
    const single2 = await owner.client.patch(`${API}/events/${ev.id}?scope=all`, { rrule: null });
    expect(single2.status).toBe(200);
    expect(single2.body).toMatchObject({ id: ev.id, rrule: null, isRecurring: false });
    items = await listRange();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ id: ev.id, title: 'Chuỗi cần sửa', startAt: '2027-07-05T02:00:00.000Z', endAt: '2027-07-05T03:00:00.000Z' });

    // Sự kiện đơn không thể thêm lại rrule qua PATCH (giữ hành vi Phase 2)
    expectError(await owner.client.patch(`${API}/events/${ev.id}`, { rrule: 'FREQ=DAILY;COUNT=2' }), 422, 'INVALID_RECURRENCE');
  });
});
