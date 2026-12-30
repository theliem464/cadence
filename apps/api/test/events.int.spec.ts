import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  API,
  SEED_IDS,
  SEED_PASSWORD,
  clearRateLimits,
  createTestApp,
  expectError,
  loginUser,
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

const timed = (calendarId: string, extra: Record<string, unknown> = {}) => ({
  calendarId,
  title: 'Họp nhóm',
  description: 'Mô tả bí mật',
  locationText: 'Phòng 401',
  locationUrl: 'https://maps.google.com/?q=10.77,106.70',
  meetingUrl: 'https://meet.google.com/abc-defg-hij',
  color: '#3b82f6',
  isAllDay: false,
  startAt: '2027-02-10T02:00:00.000Z',
  endAt: '2027-02-10T03:00:00.000Z',
  timezone: 'Asia/Ho_Chi_Minh',
  ...extra,
});

describe('Event: tạo/sửa/xóa, validate thời gian, khoảng truy vấn', () => {
  it('tạo event theo giờ & cả ngày, validate end > start và cấu trúc strict', async () => {
    const { client } = await registerUser(ctx, 'ev');
    const cal = (await client.get(`${API}/calendars`)).body.items[0];

    const created = await client.post(`${API}/events`, timed(cal.id));
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      calendarId: cal.id,
      title: 'Họp nhóm',
      isAllDay: false,
      startAt: '2027-02-10T02:00:00.000Z',
      endAt: '2027-02-10T03:00:00.000Z',
      timezone: 'Asia/Ho_Chi_Minh',
      isRecurring: false,
    });
    expect(created.body.startDate).toBeNull();

    // end <= start → 400 (validation schema)
    const bad1 = await client.post(`${API}/events`, timed(cal.id, { startAt: '2027-02-10T03:00:00.000Z', endAt: '2027-02-10T02:00:00.000Z' }));
    expectError(bad1, 400, 'VALIDATION_ERROR');
    const bad2 = await client.post(`${API}/events`, timed(cal.id, { endAt: '2027-02-10T02:00:00.000Z' }));
    expectError(bad2, 400, 'VALIDATION_ERROR');

    // cả ngày
    const allDay = await client.post(`${API}/events`, {
      calendarId: cal.id,
      title: 'Nghỉ phép',
      isAllDay: true,
      startDate: '2027-02-01',
      endDate: '2027-02-03',
      timezone: 'Asia/Ho_Chi_Minh',
    });
    expect(allDay.status).toBe(201);
    expect(allDay.body).toMatchObject({ isAllDay: true, startDate: '2027-02-01', endDate: '2027-02-03', startAt: null, endAt: null });
    const badAllDay = await client.post(`${API}/events`, {
      calendarId: cal.id, title: 'Sai', isAllDay: true, startDate: '2027-02-03', endDate: '2027-02-03', timezone: 'Asia/Ho_Chi_Minh',
    });
    expectError(badAllDay, 400, 'VALIDATION_ERROR');

    // trộn field theo giờ vào event cả ngày → bị từ chối (strict schema)
    expectError(
      await client.post(`${API}/events`, {
        calendarId: cal.id, title: 'Trộn', isAllDay: true, startDate: '2027-02-01', endDate: '2027-02-02', startAt: '2027-02-01T02:00:00Z', timezone: 'Asia/Ho_Chi_Minh',
      }),
      400,
      'VALIDATION_ERROR',
    );
    // Phase 2: rrule hợp lệ được chấp nhận (sự kiện lặp — xem test/recurrence.int.spec.ts);
    // rrule không hợp lệ → 422 INVALID_RECURRENCE; field lạ vẫn bị strict schema từ chối (400)
    expectError(await client.post(`${API}/events`, { ...timed(cal.id), rrule: 'FREQ=HOURLY' }), 422, 'INVALID_RECURRENCE');
    expectError(await client.post(`${API}/events`, { ...timed(cal.id), rrule: 'FREQ=DAILY;DTSTART:20270101T000000Z' }), 422, 'INVALID_RECURRENCE');
    expectError(await client.post(`${API}/events`, { ...timed(cal.id), unknownField: 1 }), 400, 'VALIDATION_ERROR');
    // timezone rác
    expectError(await client.post(`${API}/events`, timed(cal.id, { timezone: 'Mars/Phobos' })), 400, 'VALIDATION_ERROR');
    // URL không phải http(s)
    expectError(await client.post(`${API}/events`, timed(cal.id, { meetingUrl: 'javascript:alert(1)' })), 400, 'VALIDATION_ERROR');
  });

  it('liệt kê theo khoảng [from, to): gồm cả sự kiện cả ngày; chặn khoảng quá lớn/không hợp lệ', async () => {
    const { client } = await registerUser(ctx, 'evlist');
    const cal = (await client.get(`${API}/calendars`)).body.items[0];
    const inRange = (await client.post(`${API}/events`, timed(cal.id, { title: 'Trong khoảng', startAt: '2027-03-10T02:00:00.000Z', endAt: '2027-03-10T03:00:00.000Z' }))).body;
    const outside = (await client.post(`${API}/events`, timed(cal.id, { title: 'Ngoài khoảng', startAt: '2027-04-10T02:00:00.000Z', endAt: '2027-04-10T03:00:00.000Z' }))).body;
    const allDay = (await client.post(`${API}/events`, { calendarId: cal.id, title: 'Cả ngày', isAllDay: true, startDate: '2027-03-12', endDate: '2027-03-14', timezone: 'Asia/Ho_Chi_Minh' })).body;
    // sự kiện bắt đầu trước from nhưng kết thúc trong khoảng (overlap)
    const overlap = (await client.post(`${API}/events`, timed(cal.id, { title: 'Giao khoảng', startAt: '2027-03-04T23:00:00.000Z', endAt: '2027-03-05T01:00:00.000Z' }))).body;

    const list = await client.get(`${API}/events?from=2027-03-05T00:00:00.000Z&to=2027-03-15T00:00:00.000Z`);
    expect(list.status).toBe(200);
    const ids = list.body.items.map((e: { id: string }) => e.id);
    expect(ids).toContain(inRange.id);
    expect(ids).toContain(allDay.id);
    expect(ids).toContain(overlap.id);
    expect(ids).not.toContain(outside.id);

    expectError(await client.get(`${API}/events?from=2027-03-15T00:00:00.000Z&to=2027-03-05T00:00:00.000Z`), 422, 'INVALID_RANGE');
    expectError(await client.get(`${API}/events?from=2027-01-01T00:00:00.000Z&to=2029-06-01T00:00:00.000Z`), 422, 'INVALID_RANGE');
    expectError(await client.get(`${API}/events?from=bad&to=2027-03-05T00:00:00.000Z`), 400, 'VALIDATION_ERROR');
  });

  it('sửa event (đổi dạng giờ/cả ngày, validate end > start) và xóa mềm', async () => {
    const { client } = await registerUser(ctx, 'evupd');
    const cal = (await client.get(`${API}/calendars`)).body.items[0];
    const ev = (await client.post(`${API}/events`, timed(cal.id))).body;

    expectError(await client.patch(`${API}/events/${ev.id}`, { endAt: '2027-02-10T01:00:00.000Z' }), 422, 'END_BEFORE_START');
    const titleOnly = await client.patch(`${API}/events/${ev.id}`, { title: 'Họp nhóm (đổi tên)' });
    expect(titleOnly.status).toBe(200);
    expect(titleOnly.body.title).toBe('Họp nhóm (đổi tên)');

    // chuyển sang cả ngày
    const toAllDay = await client.patch(`${API}/events/${ev.id}`, { isAllDay: true, startDate: '2027-02-10', endDate: '2027-02-11' });
    expect(toAllDay.status).toBe(200);
    expect(toAllDay.body).toMatchObject({ isAllDay: true, startDate: '2027-02-10', endDate: '2027-02-11', startAt: null, endAt: null });
    // chuyển lại theo giờ mà thiếu startAt/endAt → 422 INVALID_RANGE
    expectError(await client.patch(`${API}/events/${ev.id}`, { isAllDay: false }), 422, 'INVALID_RANGE');
    const backTimed = await client.patch(`${API}/events/${ev.id}`, {
      isAllDay: false,
      startAt: '2027-02-10T04:00:00.000Z',
      endAt: '2027-02-10T05:30:00.000Z',
    });
    expect(backTimed.status).toBe(200);
    expect(backTimed.body.isAllDay).toBe(false);

    expect((await client.delete(`${API}/events/${ev.id}`)).status).toBe(200);
    expectError(await client.get(`${API}/events/${ev.id}`), 404, 'NOT_FOUND');
    expectError(await client.delete(`${API}/events/${ev.id}`), 404, 'NOT_FOUND');
    const list = await client.get(`${API}/events?from=2027-02-01T00:00:00.000Z&to=2027-02-20T00:00:00.000Z`);
    expect(list.body.items).toHaveLength(0);
  });
});

describe('Quyền riêng tư lịch: FULL_DETAILS / BUSY_ONLY / PRIVATE và ghi đè theo event', () => {
  it('BUSY_ONLY chỉ trả khung giờ bận (không id/tiêu đề/mô tả/địa điểm); PRIVATE ẩn hoàn toàn; OWNER luôn thấy đủ', async () => {
    const { client: owner, userId: ownerId } = await registerUser(ctx, 'calowner');
    const { client: viewer, userId: viewerId } = await registerUser(ctx, 'calviewer');
    const { client: stranger } = await registerUser(ctx, 'calstranger');
    const cal = (await owner.get(`${API}/calendars`)).body.items[0];
    const evFull = (await owner.post(`${API}/events`, timed(cal.id, { title: 'Tiêu đề công khai', description: 'Mô tả bí mật', locationText: 'Địa điểm bí mật' }))).body;
    const evPrivate = (
      await owner.post(`${API}/events`, timed(cal.id, { title: 'Việc riêng tư', startAt: '2027-02-10T04:00:00.000Z', endAt: '2027-02-10T05:00:00.000Z', visibilityOverride: 'PRIVATE' }))
    ).body;
    const evBusyOverride = (
      await owner.post(`${API}/events`, timed(cal.id, { title: 'Chỉ bận', startAt: '2027-02-10T06:00:00.000Z', endAt: '2027-02-10T07:00:00.000Z', visibilityOverride: 'BUSY_ONLY' }))
    ).body;
    await ctx.prisma.resourceMember.create({ data: { calendar_id: cal.id, user_id: viewerId, role: 'VIEWER', granted_by: ownerId } });

    const range = 'from=2027-02-09T00:00:00.000Z&to=2027-02-11T00:00:00.000Z';

    // Mặc định calendar FULL_DETAILS: viewer thấy evFull & evBusyOverride (busy), không thấy evPrivate
    const vList1 = await viewer.get(`${API}/events?${range}`);
    expect(vList1.status).toBe(200);
    const vIds1 = vList1.body.items.map((e: { id?: string }) => e.id);
    expect(vList1.body.items).toHaveLength(2); // evFull (đầy đủ) + evBusyOverride (busy, không id); evPrivate bị loại
    expect(vIds1).toContain(evFull.id);
    expect(vList1.body.items.filter((e: { busy?: boolean }) => e.busy === true)).toHaveLength(1);
    const busyItem1 = vList1.body.items.find((e: { busy?: boolean }) => e.busy === true);
    expect(busyItem1).toMatchObject({ busy: true, isAllDay: false, startAt: '2027-02-10T06:00:00.000Z', endAt: '2027-02-10T07:00:00.000Z' });
    expect(busyItem1).not.toHaveProperty('id');
    expect(busyItem1).not.toHaveProperty('title');
    expect(vList1.body.items.some((e: { id?: string }) => e.id === evPrivate.id)).toBe(false);
    expectError(await viewer.get(`${API}/events/${evPrivate.id}`), 404, 'NOT_FOUND');
    expect((await viewer.get(`${API}/events/${evBusyOverride.id}`)).body.busy).toBe(true);

    // Chuyển calendar sang BUSY_ONLY
    const setBusy = await owner.patch(`${API}/calendars/${cal.id}`, { defaultVisibility: 'BUSY_ONLY' });
    expect(setBusy.status).toBe(200);
    const vList2 = await viewer.get(`${API}/events?${range}`);
    for (const item of vList2.body.items) {
      expect(item.busy).toBe(true);
      expect(item).not.toHaveProperty('id');
      expect(item).not.toHaveProperty('title');
      expect(item).not.toHaveProperty('description');
      expect(item).not.toHaveProperty('locationText');
      expect(item).not.toHaveProperty('calendarId');
      expect(item).not.toHaveProperty('createdBy');
    }
    const raw = JSON.stringify(vList2.body);
    expect(raw).not.toContain('Tiêu đề công khai');
    expect(raw).not.toContain('Mô tả bí mật');
    expect(raw).not.toContain('Địa điểm bí mật');
    expect(raw).not.toContain(evFull.id);
    expect(raw).not.toContain('Việc riêng tư');
    expect(vList2.body.items).toHaveLength(2); // evFull + evBusyOverride; evPrivate bị loại

    // GET chi tiết cũng chỉ trả busy
    const vGet = await viewer.get(`${API}/events/${evFull.id}`);
    expect(vGet.status).toBe(200);
    expect(vGet.body).toMatchObject({ busy: true, isAllDay: false, startAt: '2027-02-10T02:00:00.000Z', endAt: '2027-02-10T03:00:00.000Z' });
    expect(Object.keys(vGet.body).sort()).toEqual(['busy', 'endAt', 'isAllDay', 'startAt']);
    expectError(await viewer.get(`${API}/events/${evPrivate.id}`), 404, 'NOT_FOUND');
    // VIEWER không được tạo/sửa/xóa
    expectError(await viewer.post(`${API}/events`, timed(cal.id, { title: 'x' })), 403, 'FORBIDDEN');
    expectError(await viewer.patch(`${API}/events/${evFull.id}`, { title: 'x' }), 403, 'FORBIDDEN');
    expectError(await viewer.delete(`${API}/events/${evFull.id}`), 403, 'FORBIDDEN');

    // Owner vẫn thấy đầy đủ dù calendar BUSY_ONLY
    const oList = await owner.get(`${API}/events?${range}`);
    const oFull = oList.body.items.find((e: { id?: string }) => e.id === evFull.id);
    expect(oFull).toMatchObject({ title: 'Tiêu đề công khai', description: 'Mô tả bí mật', locationText: 'Địa điểm bí mật' });
    expect(oList.body.items.map((e: { id?: string }) => e.id)).toContain(evPrivate.id);
    expect((await owner.get(`${API}/events/${evPrivate.id}`)).body.title).toBe('Việc riêng tư');

    // Ghi đè event: evFull → FULL_DETAILS (viewer thấy đầy đủ trở lại)
    expect((await owner.patch(`${API}/events/${evFull.id}`, { visibilityOverride: 'FULL_DETAILS' })).status).toBe(200);
    const vAfterOverride = await viewer.get(`${API}/events/${evFull.id}`);
    expect(vAfterOverride.body.title).toBe('Tiêu đề công khai');
    // Event khác vẫn busy
    expect((await viewer.get(`${API}/events/${evBusyOverride.id}`)).body.busy).toBe(true);

    // Calendar PRIVATE: event KHÔNG có override bị ẩn hoàn toàn; event có override vẫn theo override của nó
    const evDefault = (
      await owner.post(`${API}/events`, timed(cal.id, { title: 'Mặc định theo calendar', startAt: '2027-02-10T08:00:00.000Z', endAt: '2027-02-10T09:00:00.000Z' }))
    ).body;
    expect((await owner.patch(`${API}/calendars/${cal.id}`, { defaultVisibility: 'PRIVATE' })).status).toBe(200);
    const vListPrivate = await viewer.get(`${API}/events?${range}`);
    expect(vListPrivate.body.items).toHaveLength(2); // evFull (override FULL) + evBusyOverride (override BUSY); evPrivate & evDefault bị ẩn
    expect(vListPrivate.body.items.some((e: { id?: string }) => e.id === evDefault.id || e.id === evPrivate.id)).toBe(false);
    expectError(await viewer.get(`${API}/events/${evDefault.id}`), 404, 'NOT_FOUND');
    // Owner vẫn thấy tất cả 4 event
    expect((await owner.get(`${API}/events?${range}`)).body.items.length).toBe(4);

    // Người lạ không có grant: không thấy gì, kể cả khi calendar FULL_DETAILS
    expect((await owner.patch(`${API}/calendars/${cal.id}`, { defaultVisibility: 'FULL_DETAILS' })).status).toBe(200);
    expectError(await stranger.get(`${API}/events/${evFull.id}`), 404, 'NOT_FOUND');
    expect((await stranger.get(`${API}/events?${range}`)).body.items).toHaveLength(0);
    expectError(await stranger.patch(`${API}/events/${evFull.id}`, { title: 'hack' }), 404, 'NOT_FOUND');
    expectError(await stranger.delete(`${API}/events/${evFull.id}`), 404, 'NOT_FOUND');
  });

  it('EDITOR calendar tạo/sửa event (trừ event PRIVATE); chỉ OWNER đổi thiết lập calendar', async () => {
    const { client: owner, userId: ownerId } = await registerUser(ctx, 'calowner2');
    const { client: editor, userId: editorId } = await registerUser(ctx, 'caleditor2');
    const cal = (await owner.get(`${API}/calendars`)).body.items[0];
    const member = await ctx.prisma.resourceMember.create({ data: { calendar_id: cal.id, user_id: editorId, role: 'EDITOR', granted_by: ownerId } });

    const created = await editor.post(`${API}/events`, timed(cal.id, { title: 'Editor tạo' }));
    expect(created.status).toBe(201);
    expect((await editor.patch(`${API}/events/${created.body.id}`, { title: 'Editor sửa' })).status).toBe(200);
    // EDITOR không được đổi thiết lập calendar / xóa calendar
    expectError(await editor.patch(`${API}/calendars/${cal.id}`, { name: 'Đổi tên' }), 403, 'FORBIDDEN');
    expectError(await editor.delete(`${API}/calendars/${cal.id}`), 403, 'FORBIDDEN');

    // event PRIVATE: chỉ OWNER thấy/sửa/xóa
    const privateEv = (await owner.post(`${API}/events`, timed(cal.id, { title: 'Riêng của owner', visibilityOverride: 'PRIVATE' }))).body;
    expectError(await editor.get(`${API}/events/${privateEv.id}`), 404, 'NOT_FOUND');
    expectError(await editor.patch(`${API}/events/${privateEv.id}`, { title: 'x' }), 404, 'NOT_FOUND');
    expectError(await editor.delete(`${API}/events/${privateEv.id}`), 404, 'NOT_FOUND');

    // OWNER đổi EDITOR → COMMENTER: không tạo event được nữa (403)
    await ctx.prisma.resourceMember.update({ where: { id: member.id }, data: { role: 'COMMENTER' } });
    expectError(await editor.post(`${API}/events`, timed(cal.id, { title: 'x' })), 403, 'FORBIDDEN');
    expectError(await editor.patch(`${API}/events/${created.body.id}`, { title: 'x' }), 403, 'FORBIDDEN');

    // Xóa calendar: event bị ẩn theo; owner không truy cập được calendar đã xóa
    expect((await owner.delete(`${API}/calendars/${cal.id}`)).status).toBe(200);
    expectError(await owner.get(`${API}/events/${created.body.id}`), 404, 'NOT_FOUND');
    expectError(await owner.post(`${API}/events`, timed(cal.id, { title: 'sau khi xóa' })), 404, 'NOT_FOUND');
  });

  it('IDOR seed: editor không có quyền trên calendar của owner → 404 với mọi event ID', async () => {
    const editor = await loginUser(ctx, 'editor@cadence.local', SEED_PASSWORD);
    expectError(await editor.get(`${API}/events/${SEED_IDS.eventKickoff}`), 404, 'NOT_FOUND');
    expectError(await editor.patch(`${API}/events/${SEED_IDS.eventKickoff}`, { title: 'hack' }), 404, 'NOT_FOUND');
    expectError(await editor.delete(`${API}/events/${SEED_IDS.eventKickoff}`), 404, 'NOT_FOUND');
    const list = await editor.get(`${API}/events?from=2027-01-01T00:00:00.000Z&to=2027-02-01T00:00:00.000Z`);
    expect(list.status).toBe(200);
    expect(list.body.items).toHaveLength(0);
  });
});