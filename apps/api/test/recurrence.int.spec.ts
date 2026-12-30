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

// ------------------------------------------------------------------ helpers

async function defaultCalendar(client: TestClient): Promise<{ id: string }> {
  const res = await client.get(`${API}/calendars`);
  expect(res.status).toBe(200);
  return res.body.items[0];
}

const NY_KEYS = [
  '2027-03-01T14:00:00.000Z',
  '2027-03-08T14:00:00.000Z',
  '2027-03-15T13:00:00.000Z',
  '2027-03-22T13:00:00.000Z',
  '2027-03-29T13:00:00.000Z',
  '2027-04-05T13:00:00.000Z',
];

const nySeries = (calendarId: string, extra: Record<string, unknown> = {}) => ({
  calendarId,
  title: 'Họp NY',
  isAllDay: false,
  startAt: '2027-03-01T14:00:00.000Z',
  endAt: '2027-03-01T15:00:00.000Z',
  timezone: 'America/New_York',
  rrule: 'FREQ=WEEKLY;BYDAY=MO;COUNT=6',
  recurrenceDtstartLocal: '2027-03-01 09:00:00',
  recurrenceTz: 'America/New_York',
  ...extra,
});

const RANGE_NY = 'from=2027-02-28T00:00:00.000Z&to=2027-04-10T00:00:00.000Z';

function listUrl(from: string, to: string, extra = ''): string {
  return `${API}/events?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}${extra ? `&${extra}` : ''}`;
}

function hourInTz(iso: string, tz: string): string {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(iso));
  return parts.find((p) => p.type === 'hour')!.value;
}

type OccurrenceDto = {
  id: string;
  title: string;
  startAt: string;
  endAt: string;
  occurrenceKey: string;
  occurrenceStartAt: string;
  originalStartAt: string | null;
  isRecurringOccurrence: boolean;
  isRecurring: boolean;
  rrule: string | null;
  recurrenceTz: string | null;
  seriesId: string;
  startDate?: string | null;
  endDate?: string | null;
  isAllDay?: boolean;
};

async function createNySeries(client: TestClient, extra: Record<string, unknown> = {}): Promise<{ id: string; seriesId: string; calendarId: string }> {
  const cal = await defaultCalendar(client);
  const res = await client.post(`${API}/events`, nySeries(cal.id, extra));
  expect(res.status).toBe(201);
  return { id: res.body.id, seriesId: res.body.seriesId, calendarId: cal.id };
}

// ------------------------------------------------------------------ 1. DST + recurrence creation/list

describe('RRULE: DST America/New_York, mở rộng occurrence và validate', () => {
  it('chuỗi weekly 09:00 America/New_York giữ giờ tường qua DST (UTC 14:00Z → 13:00Z)', async () => {
    const { client } = await registerUser(ctx, 'dst');
    const cal = await defaultCalendar(client);
    const created = await client.post(`${API}/events`, nySeries(cal.id));
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      calendarId: cal.id,
      title: 'Họp NY',
      timezone: 'America/New_York',
      isRecurring: true,
      rrule: 'FREQ=WEEKLY;BYDAY=MO;COUNT=6',
      recurrenceTz: 'America/New_York',
      isRecurringOccurrence: false,
      occurrenceKey: null,
      occurrenceStartAt: null,
      originalStartAt: null,
      startAt: '2027-03-01T14:00:00.000Z',
      endAt: '2027-03-01T15:00:00.000Z',
    });
    expect(typeof created.body.seriesId).toBe('string');
    expect(created.body.seriesId.length).toBeGreaterThan(0);
    const masterId = created.body.id;

    const list = await client.get(listUrl('2027-02-28T00:00:00.000Z', '2027-04-10T00:00:00.000Z'));
    expect(list.status).toBe(200);
    expect(list.body.items).toHaveLength(6);
    const items = list.body.items as OccurrenceDto[];
    expect(items.map((e) => e.startAt)).toEqual(NY_KEYS);
    expect(items.map((e) => e.occurrenceKey)).toEqual(NY_KEYS);
    for (const item of items) {
      expect(item.id).toBe(masterId);
      expect(item.occurrenceKey).toBe(item.startAt);
      expect(item.occurrenceStartAt).toBe(item.startAt);
      expect(item.originalStartAt).toBe(item.occurrenceKey);
      expect(item.isRecurringOccurrence).toBe(true);
      expect(item.isRecurring).toBe(true);
      expect(item.rrule).toBe('FREQ=WEEKLY;BYDAY=MO;COUNT=6');
      expect(item.recurrenceTz).toBe('America/New_York');
      expect(item.seriesId).toBe(created.body.seriesId);
      expect(item.title).toBe('Họp NY');
      expect(hourInTz(item.startAt, 'America/New_York')).toBe('09');
      // thời lượng 1 giờ giữ nguyên
      expect(new Date(item.endAt).getTime() - new Date(item.startAt).getTime()).toBe(60 * 60 * 1000);
    }
    // sau DST (14/03/2027) UTC là 13:00Z
    expect(items[0].startAt).toBe('2027-03-01T14:00:00.000Z');
    expect(items[1].startAt).toBe('2027-03-08T14:00:00.000Z');
    expect(items[2].startAt).toBe('2027-03-15T13:00:00.000Z');

    // thu hẹp khoảng: chỉ lần 3 & 4 (15/03, 22/03)
    const narrow = await client.get(listUrl('2027-03-14T00:00:00.000Z', '2027-03-23T00:00:00.000Z'));
    expect(narrow.status).toBe(200);
    expect((narrow.body.items as OccurrenceDto[]).map((e) => e.occurrenceKey)).toEqual([
      '2027-03-15T13:00:00.000Z',
      '2027-03-22T13:00:00.000Z',
    ]);

    // GET master không có occurrence → DTO master (không mở rộng)
    const master = await client.get(`${API}/events/${masterId}`);
    expect(master.status).toBe(200);
    expect(master.body).toMatchObject({ id: masterId, isRecurring: true, occurrenceKey: null, rrule: 'FREQ=WEEKLY;BYDAY=MO;COUNT=6' });

    // GET một occurrence cụ thể
    const one = await client.get(`${API}/events/${masterId}?occurrence=${encodeURIComponent(NY_KEYS[2])}`);
    expect(one.status).toBe(200);
    expect(one.body).toMatchObject({
      id: masterId,
      occurrenceKey: NY_KEYS[2],
      occurrenceStartAt: NY_KEYS[2],
      originalStartAt: NY_KEYS[2],
      startAt: NY_KEYS[2],
      endAt: '2027-03-15T14:00:00.000Z',
      isRecurringOccurrence: true,
      rrule: 'FREQ=WEEKLY;BYDAY=MO;COUNT=6',
    });
    // occurrence không tồn tại → 404
    expectError(await client.get(`${API}/events/${masterId}?occurrence=${encodeURIComponent('2027-03-02T14:00:00.000Z')}`), 404, 'NOT_FOUND');
    // event đơn với occurrence param → 404
    const single = (await client.post(`${API}/events`, nySeries(cal.id, { rrule: undefined, recurrenceDtstartLocal: undefined, recurrenceTz: undefined }))).body;
    expectError(await client.get(`${API}/events/${single.id}?occurrence=${encodeURIComponent(NY_KEYS[0])}`), 404, 'NOT_FOUND');
  });

  it('validate RRULE: FREQ không hỗ trợ, có DTSTART, lệch dtstart local → 422 INVALID_RECURRENCE', async () => {
    const { client } = await registerUser(ctx, 'rrval');
    const cal = await defaultCalendar(client);
    expectError(await client.post(`${API}/events`, nySeries(cal.id, { rrule: 'FREQ=HOURLY' })), 422, 'INVALID_RECURRENCE');
    expectError(
      await client.post(`${API}/events`, nySeries(cal.id, { rrule: 'DTSTART:20270301T140000Z;FREQ=WEEKLY' })),
      422,
      'INVALID_RECURRENCE',
    );
    expectError(
      await client.post(`${API}/events`, nySeries(cal.id, { rrule: 'FREQ=WEEKLY;BYDAY=MO;COUNT=6;EXDATE=20270308T140000Z' })),
      422,
      'INVALID_RECURRENCE',
    );
    // dtstart local lệch giờ startAt (10:00 NY = 15:00Z ≠ 14:00Z)
    expectError(
      await client.post(`${API}/events`, nySeries(cal.id, { recurrenceDtstartLocal: '2027-03-01 10:00:00' })),
      422,
      'INVALID_RECURRENCE',
    );
    // all-day: phần ngày của dtstart phải khớp startDate
    expectError(
      await client.post(`${API}/events`, {
        calendarId: cal.id,
        title: 'Cả ngày sai',
        isAllDay: true,
        startDate: '2027-04-05',
        endDate: '2027-04-06',
        timezone: 'Asia/Ho_Chi_Minh',
        rrule: 'FREQ=WEEKLY;BYDAY=MO;COUNT=3',
        recurrenceDtstartLocal: '2027-04-06 00:00:00',
      }),
      422,
      'INVALID_RECURRENCE',
    );
    // rrule không hợp lệ không tạo ra event nào
    const list = await client.get(listUrl('2027-02-28T00:00:00.000Z', '2027-04-10T00:00:00.000Z'));
    expect(list.status).toBe(200);
    expect(list.body.items).toHaveLength(0);
  });
});

// ------------------------------------------------------------------ 2. single-scope edit/delete

describe('Ngoại lệ scope=single: sửa/xóa một lần lặp', () => {
  it('PATCH single đổi tiêu đề + giờ chỉ cho lần 3; DELETE single ẩn lần 2; exception lưu DB; phân quyền 403/404', async () => {
    const { client: owner, userId: ownerId } = await registerUser(ctx, 'sgl');
    const { id: masterId, seriesId, calendarId } = await createNySeries(owner);
    const k2 = NY_KEYS[1];
    const k3 = NY_KEYS[2];

    const patched = await owner.patch(`${API}/events/${masterId}?scope=single&occurrence=${encodeURIComponent(k3)}`, {
      title: 'Đổi lần 3',
      startAt: '2027-03-15T14:00:00.000Z',
      endAt: '2027-03-15T15:00:00.000Z',
    });
    expect(patched.status).toBe(200);
    expect(patched.body).toMatchObject({
      id: masterId,
      title: 'Đổi lần 3',
      startAt: '2027-03-15T14:00:00.000Z',
      endAt: '2027-03-15T15:00:00.000Z',
      occurrenceKey: k3,
      occurrenceStartAt: k3,
      originalStartAt: k3,
      isRecurringOccurrence: true,
      isRecurring: true,
      seriesId,
      rrule: 'FREQ=WEEKLY;BYDAY=MO;COUNT=6',
    });

    // Danh sách: chỉ lần 3 đổi; các lần khác giữ nguyên (startAt gốc + 1h)
    const afterEdit = await owner.get(`${API}/events?${RANGE_NY}`);
    expect(afterEdit.status).toBe(200);
    const list1 = afterEdit.body.items as OccurrenceDto[];
    expect(list1).toHaveLength(6);
    expect(list1.map((e) => e.occurrenceKey)).toEqual(NY_KEYS);
    const changed = list1.find((e) => e.occurrenceKey === k3)!;
    expect(changed).toMatchObject({
      title: 'Đổi lần 3',
      startAt: '2027-03-15T14:00:00.000Z',
      endAt: '2027-03-15T15:00:00.000Z',
      occurrenceKey: k3,
      originalStartAt: k3,
      occurrenceStartAt: k3,
    });
    for (const key of [NY_KEYS[0], NY_KEYS[1], NY_KEYS[3], NY_KEYS[4], NY_KEYS[5]]) {
      const item = list1.find((e) => e.occurrenceKey === key)!;
      expect(item.title).toBe('Họp NY');
      expect(item.startAt).toBe(key);
    }
    // GET occurrence đã sửa trả về thời gian hiệu lực, key gốc giữ nguyên
    const getEdited = await owner.get(`${API}/events/${masterId}?occurrence=${encodeURIComponent(k3)}`);
    expect(getEdited.status).toBe(200);
    expect(getEdited.body).toMatchObject({ title: 'Đổi lần 3', startAt: '2027-03-15T14:00:00.000Z', occurrenceKey: k3, originalStartAt: k3 });

    // DELETE single lần 2 → 200, danh sách còn 5 và không có lần 2
    const del = await owner.delete(`${API}/events/${masterId}?scope=single&occurrence=${encodeURIComponent(k2)}`);
    expect(del.status).toBe(200);
    expect(del.body).toEqual({ ok: true });
    const afterDelete = await owner.get(`${API}/events?${RANGE_NY}`);
    const list2 = afterDelete.body.items as OccurrenceDto[];
    expect(list2).toHaveLength(5);
    expect(list2.map((e) => e.occurrenceKey)).toEqual(NY_KEYS.filter((k) => k !== k2));
    // GET occurrence đã hủy → 404
    expectError(await owner.get(`${API}/events/${masterId}?occurrence=${encodeURIComponent(k2)}`), 404, 'NOT_FOUND');
    // DELETE lần lặp không tồn tại → 404
    expectError(
      await owner.delete(`${API}/events/${masterId}?scope=single&occurrence=${encodeURIComponent('2027-03-02T14:00:00.000Z')}`),
      404,
      'NOT_FOUND',
    );

    // DB: đúng 2 exception (CANCELLED cho lần 2, MODIFIED cho lần 3)
    const rows = await ctx.prisma.$queryRaw<Array<{ occurrence_key: string; action: string; title: string | null; created_by: string }>>`
      SELECT occurrence_key, action::text AS action, title, created_by FROM event_exceptions WHERE event_id = ${masterId}::uuid ORDER BY occurrence_key`;
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.occurrence_key === k2)).toMatchObject({ action: 'CANCELLED', title: null });
    expect(rows.find((r) => r.occurrence_key === k3)).toMatchObject({ action: 'MODIFIED', title: 'Đổi lần 3', created_by: ownerId });

    // VIEWER trên calendar: sửa/xóa exception → 403
    const { client: viewer, userId: viewerId } = await registerUser(ctx, 'sglview');
    await ctx.prisma.resourceMember.create({ data: { calendar_id: calendarId, user_id: viewerId, role: 'VIEWER', granted_by: ownerId } });
    expectError(
      await viewer.patch(`${API}/events/${masterId}?scope=single&occurrence=${encodeURIComponent(NY_KEYS[0])}`, { title: 'hack' }),
      403,
      'FORBIDDEN',
    );
    expectError(await viewer.delete(`${API}/events/${masterId}?scope=single&occurrence=${encodeURIComponent(NY_KEYS[0])}`), 403, 'FORBIDDEN');
    // người lạ không có quyền calendar → 404
    const { client: stranger } = await registerUser(ctx, 'sglstr');
    expectError(
      await stranger.patch(`${API}/events/${masterId}?scope=single&occurrence=${encodeURIComponent(NY_KEYS[0])}`, { title: 'hack' }),
      404,
      'NOT_FOUND',
    );
    expectError(await stranger.delete(`${API}/events/${masterId}?scope=single&occurrence=${encodeURIComponent(NY_KEYS[0])}`), 404, 'NOT_FOUND');
    // viewer không thấy được exception PRIVATE (nếu có) — kiểm tra riêng ở mục privacy bên dưới
  });

  it('exception visibilityOverride áp dụng cho non-owner (PRIVATE ẩn lần đó, BUSY_ONLY chỉ khung bận)', async () => {
    const { client: owner, userId: ownerId } = await registerUser(ctx, 'exvis');
    const { client: viewer, userId: viewerId } = await registerUser(ctx, 'exvisv');
    const { id: masterId, calendarId } = await createNySeries(owner);
    await ctx.prisma.resourceMember.create({ data: { calendar_id: calendarId, user_id: viewerId, role: 'VIEWER', granted_by: ownerId } });

    // Lần 2 → PRIVATE (owner vẫn thấy đầy đủ); lần 4 → BUSY_ONLY
    expect(
      (
        await owner.patch(`${API}/events/${masterId}?scope=single&occurrence=${encodeURIComponent(NY_KEYS[1])}`, {
          visibilityOverride: 'PRIVATE',
          title: 'Riêng tư lần 2',
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await owner.patch(`${API}/events/${masterId}?scope=single&occurrence=${encodeURIComponent(NY_KEYS[3])}`, {
          visibilityOverride: 'BUSY_ONLY',
          title: 'Chỉ bận lần 4',
        })
      ).status,
    ).toBe(200);

    const vList = await viewer.get(`${API}/events?${RANGE_NY}`);
    expect(vList.status).toBe(200);
    expect(vList.body.items).toHaveLength(5); // 6 - lần 2 private
    const raw = JSON.stringify(vList.body);
    expect(raw).not.toContain('Riêng tư lần 2');
    expect(raw).not.toContain('Chỉ bận lần 4');
    const busyItem = vList.body.items.find((e: { busy?: boolean }) => e.busy === true);
    expect(Object.keys(busyItem).sort()).toEqual(['busy', 'endAt', 'isAllDay', 'startAt']);
    expect(busyItem).toEqual({
      busy: true,
      isAllDay: false,
      startAt: '2027-03-22T13:00:00.000Z',
      endAt: '2027-03-22T14:00:00.000Z',
    });
    // GET occurrence private với viewer → 404; busy → busy DTO
    expectError(await viewer.get(`${API}/events/${masterId}?occurrence=${encodeURIComponent(NY_KEYS[1])}`), 404, 'NOT_FOUND');
    const vBusy = await viewer.get(`${API}/events/${masterId}?occurrence=${encodeURIComponent(NY_KEYS[3])}`);
    expect(vBusy.status).toBe(200);
    expect(vBusy.body).toEqual({ busy: true, isAllDay: false, startAt: '2027-03-22T13:00:00.000Z', endAt: '2027-03-22T14:00:00.000Z' });

    // owner vẫn thấy đủ cả 6
    const oList = await owner.get(`${API}/events?${RANGE_NY}`);
    expect(oList.body.items).toHaveLength(6);
    const oPriv = (oList.body.items as OccurrenceDto[]).find((e) => e.occurrenceKey === NY_KEYS[1])!;
    expect(oPriv.title).toBe('Riêng tư lần 2');
  });
});

// ------------------------------------------------------------------ 3. following-scope edit/delete + split

describe('Tách chuỗi scope=following: sửa/xóa phần sau', () => {
  it('PATCH following tại lần 4: 3 lần đầu giữ nguyên, 3 lần sau thành chuỗi mới (cùng series_id)', async () => {
    const { client: owner } = await registerUser(ctx, 'fol');
    const { id: masterId, seriesId, calendarId } = await createNySeries(owner);
    const k4 = NY_KEYS[3];

    const res = await owner.patch(`${API}/events/${masterId}?scope=following&occurrence=${encodeURIComponent(k4)}`, { title: 'Phần sau' });
    expect(res.status).toBe(200);
    expect(res.body.previous).toMatchObject({
      id: masterId,
      title: 'Họp NY',
      rrule: 'FREQ=WEEKLY;BYDAY=MO;COUNT=3',
      isRecurring: true,
      seriesId,
    });
    expect(res.body.event).toMatchObject({
      title: 'Phần sau',
      rrule: 'FREQ=WEEKLY;BYDAY=MO;COUNT=3',
      isRecurring: true,
      isRecurringOccurrence: false,
      occurrenceKey: null,
      seriesId,
      startAt: k4,
      endAt: '2027-03-22T14:00:00.000Z',
      timezone: 'America/New_York',
      recurrenceTz: 'America/New_York',
    });
    const newId = res.body.event.id as string;
    expect(newId).not.toBe(masterId);

    // DB: master cũ COUNT=3; master mới COUNT=3 cùng series_id
    const dbRows = await ctx.prisma.$queryRaw<Array<{ id: string; rrule: string | null; series_id: string; calendar_id: string; created_by: string }>>`
      SELECT id, rrule, series_id, calendar_id, created_by FROM events WHERE id = ANY(${[masterId, newId]}::uuid[])`;
    expect(dbRows).toHaveLength(2);
    const oldRow = dbRows.find((r) => r.id === masterId)!;
    const newRow = dbRows.find((r) => r.id === newId)!;
    expect(oldRow.rrule).toContain('COUNT=3');
    expect(newRow.rrule).toBe('FREQ=WEEKLY;BYDAY=MO;COUNT=3');
    expect(newRow.series_id).toBe(seriesId);
    expect(oldRow.series_id).toBe(seriesId);
    expect(newRow.calendar_id).toBe(calendarId);

    // Danh sách: 3 lần đầu title cũ (id cũ), 3 lần sau title mới (id mới), key giữ nguyên theo DST
    const list = await owner.get(`${API}/events?${RANGE_NY}`);
    expect(list.status).toBe(200);
    const items = list.body.items as OccurrenceDto[];
    expect(items).toHaveLength(6);
    expect(items.map((e) => e.startAt)).toEqual(NY_KEYS);
    expect(items.map((e) => e.occurrenceKey)).toEqual(NY_KEYS);
    expect(items.slice(0, 3).map((e) => e.title)).toEqual(['Họp NY', 'Họp NY', 'Họp NY']);
    expect(items.slice(3).map((e) => e.title)).toEqual(['Phần sau', 'Phần sau', 'Phần sau']);
    expect(items.slice(0, 3).map((e) => e.id)).toEqual([masterId, masterId, masterId]);
    expect(items.slice(3).map((e) => e.id)).toEqual([newId, newId, newId]);

    // DELETE following tại lần cuối của master mới (05/04) → còn 5 lần, master mới COUNT=2
    const del = await owner.delete(`${API}/events/${newId}?scope=following&occurrence=${encodeURIComponent(NY_KEYS[5])}`);
    expect(del.status).toBe(200);
    expect(del.body).toEqual({ ok: true });
    const afterDel = await owner.get(`${API}/events?${RANGE_NY}`);
    expect(afterDel.body.items).toHaveLength(5);
    expect((afterDel.body.items as OccurrenceDto[]).map((e) => e.occurrenceKey)).toEqual(NY_KEYS.slice(0, 5));
    const newRow2 = await ctx.prisma.$queryRaw<Array<{ rrule: string | null }>>`SELECT rrule FROM events WHERE id = ${newId}::uuid`;
    expect(newRow2[0].rrule).toContain('COUNT=2');
  });

  it('tách/xóa following với chuỗi dùng UNTIL (không COUNT)', async () => {
    const { client: owner } = await registerUser(ctx, 'until');
    const cal = await defaultCalendar(owner);
    const daily = (extra: Record<string, unknown> = {}) => ({
      calendarId: cal.id,
      title: 'Daily UTC',
      isAllDay: false,
      startAt: '2027-05-01T09:00:00.000Z',
      endAt: '2027-05-01T10:00:00.000Z',
      timezone: 'UTC',
      rrule: 'FREQ=DAILY;UNTIL=20270506T090000Z',
      recurrenceDtstartLocal: '2027-05-01 09:00:00',
      recurrenceTz: 'UTC',
      ...extra,
    });
    const created = await owner.post(`${API}/events`, daily());
    expect(created.status).toBe(201);
    const masterId = created.body.id;

    const keys = ['01', '02', '03', '04', '05', '06'].map((d) => `2027-05-${d}T09:00:00.000Z`);
    const range = listUrl('2027-05-01T00:00:00.000Z', '2027-05-08T00:00:00.000Z');
    expect((await owner.get(range)).body.items).toHaveLength(6);

    // PATCH following tại 04/05 → chuỗi cũ UNTIL = hết 03/05 (pseudo-local 09:00Z)
    const split = await owner.patch(`${API}/events/${masterId}?scope=following&occurrence=${encodeURIComponent(keys[3])}`, { title: 'Sau 04/05' });
    expect(split.status).toBe(200);
    expect(split.body.previous.rrule).toBe('FREQ=DAILY;UNTIL=20270503T090000Z');
    expect(split.body.event.rrule).toBe('FREQ=DAILY;UNTIL=20270506T090000Z');
    expect(split.body.event.startAt).toBe(keys[3]);
    const newId = split.body.event.id as string;

    const list2 = await owner.get(range);
    const items2 = list2.body.items as OccurrenceDto[];
    expect(items2).toHaveLength(6);
    expect(items2.map((e) => e.startAt)).toEqual(keys);
    expect(items2.slice(0, 3).map((e) => e.title)).toEqual(['Daily UTC', 'Daily UTC', 'Daily UTC']);
    expect(items2.slice(3).map((e) => e.title)).toEqual(['Sau 04/05', 'Sau 04/05', 'Sau 04/05']);
    expect(items2.slice(0, 3).map((e) => e.id)).toEqual([masterId, masterId, masterId]);
    expect(items2.slice(3).map((e) => e.id)).toEqual([newId, newId, newId]);

    // DELETE following chuỗi mới tại 05/05 → giữ 04/05, UNTIL = 04/05 09:00Z → còn 4 lần
    const del = await owner.delete(`${API}/events/${newId}?scope=following&occurrence=${encodeURIComponent(keys[4])}`);
    expect(del.status).toBe(200);
    const list3 = await owner.get(range);
    expect(list3.body.items).toHaveLength(4);
    const newRow = await ctx.prisma.$queryRaw<Array<{ rrule: string | null }>>`SELECT rrule FROM events WHERE id = ${newId}::uuid`;
    expect(newRow[0].rrule).toBe('FREQ=DAILY;UNTIL=20270504T090000Z');
  });

  it('following tại lần đầu tiên = sửa/xóa toàn chuỗi; exception được chuyển sang master mới', async () => {
    const { client: owner } = await registerUser(ctx, 'folfirst');
    const { id: masterId, seriesId } = await createNySeries(owner);

    // Tạo exception (sửa lần 5, hủy lần 6) trước khi tách
    expect((await owner.patch(`${API}/events/${masterId}?scope=single&occurrence=${encodeURIComponent(NY_KEYS[4])}`, { title: 'Lần 5 sửa' })).status).toBe(200);
    expect((await owner.delete(`${API}/events/${masterId}?scope=single&occurrence=${encodeURIComponent(NY_KEYS[5])}`)).status).toBe(200);

    const split = await owner.patch(`${API}/events/${masterId}?scope=following&occurrence=${encodeURIComponent(NY_KEYS[3])}`, { title: 'Phần sau' });
    expect(split.status).toBe(200);
    const newId = split.body.event.id as string;

    // Exception lần 5 chuyển sang master mới; exception lần 6 (CANCELLED) cũng chuyển sang
    const ex = await ctx.prisma.$queryRaw<Array<{ event_id: string; occurrence_key: string; action: string; title: string | null }>>`
      SELECT event_id, occurrence_key, action::text AS action, title FROM event_exceptions WHERE occurrence_key = ANY(${[NY_KEYS[4], NY_KEYS[5]]}::text[]) ORDER BY occurrence_key`;
    expect(ex).toHaveLength(2);
    expect(ex.find((e) => e.occurrence_key === NY_KEYS[4])).toMatchObject({ event_id: newId, action: 'MODIFIED', title: 'Lần 5 sửa' });
    expect(ex.find((e) => e.occurrence_key === NY_KEYS[5])).toMatchObject({ event_id: newId, action: 'CANCELLED' });

    // Lần 5 trong master mới vẫn là 'Lần 5 sửa', lần 6 vẫn bị hủy → tổng 5 lần
    const list = await owner.get(`${API}/events?${RANGE_NY}`);
    const items = list.body.items as OccurrenceDto[];
    expect(items).toHaveLength(5);
    expect(items.map((e) => e.occurrenceKey)).toEqual([NY_KEYS[0], NY_KEYS[1], NY_KEYS[2], NY_KEYS[3], NY_KEYS[4]]);
    expect(items.find((e) => e.occurrenceKey === NY_KEYS[4])!.title).toBe('Lần 5 sửa');
    expect(items.filter((e) => e.id === newId)).toHaveLength(2);

    // following tại lần đầu (k1) trên master cũ = scope all (đổi title cả chuỗi cũ, giữ nguyên COUNT=3)
    const allLike = await owner.patch(`${API}/events/${masterId}?scope=following&occurrence=${encodeURIComponent(NY_KEYS[0])}`, { title: 'Cả chuỗi cũ' });
    expect(allLike.status).toBe(200);
    expect(allLike.body).toMatchObject({ id: masterId, title: 'Cả chuỗi cũ', rrule: 'FREQ=WEEKLY;BYDAY=MO;COUNT=3', seriesId });

    // xóa following tại lần đầu trên master mới = xóa mềm toàn bộ master mới
    const delFirst = await owner.delete(`${API}/events/${newId}?scope=following&occurrence=${encodeURIComponent(NY_KEYS[3])}`);
    expect(delFirst.status).toBe(200);
    const listAfter = await owner.get(`${API}/events?${RANGE_NY}`);
    expect((listAfter.body.items as OccurrenceDto[]).map((e) => e.occurrenceKey)).toEqual([NY_KEYS[0], NY_KEYS[1], NY_KEYS[2]]);
    const deletedRow = await ctx.prisma.$queryRaw<Array<{ deleted_at: Date | null }>>`SELECT deleted_at FROM events WHERE id = ${newId}::uuid`;
    expect(deletedRow[0].deleted_at).not.toBeNull();
  });
});

// ------------------------------------------------------------------ 4. all-scope delete + all-day recurring

describe('scope=all và sự kiện cả ngày lặp', () => {
  it('DELETE scope=all xóa mềm master, danh sách rỗng; GET 404', async () => {
    const { client: owner } = await registerUser(ctx, 'delall');
    const { id: masterId } = await createNySeries(owner);
    expect((await owner.get(`${API}/events?${RANGE_NY}`)).body.items).toHaveLength(6);
    const del = await owner.delete(`${API}/events/${masterId}?scope=all`);
    expect(del.status).toBe(200);
    expect(del.body).toEqual({ ok: true });
    const list = await owner.get(`${API}/events?${RANGE_NY}`);
    expect(list.status).toBe(200);
    expect(list.body.items).toHaveLength(0);
    const row = await ctx.prisma.$queryRaw<Array<{ deleted_at: Date | null }>>`SELECT deleted_at FROM events WHERE id = ${masterId}::uuid`;
    expect(row[0].deleted_at).not.toBeNull();
    expectError(await owner.get(`${API}/events/${masterId}`), 404, 'NOT_FOUND');
    // PATCH/DELETE lại master đã xóa → 404
    expectError(await owner.patch(`${API}/events/${masterId}?scope=all`, { title: 'x' }), 404, 'NOT_FOUND');
    expectError(await owner.delete(`${API}/events/${masterId}?scope=all`), 404, 'NOT_FOUND');
  });

  it('sự kiện cả ngày lặp weekly: key YYYY-MM-DD, endDate độc quyền, hủy 1 lần', async () => {
    const { client: owner } = await registerUser(ctx, 'alldr');
    const cal = await defaultCalendar(owner);
    const created = await owner.post(`${API}/events`, {
      calendarId: cal.id,
      title: 'Họp cả ngày',
      isAllDay: true,
      startDate: '2027-04-05',
      endDate: '2027-04-06',
      timezone: 'Asia/Ho_Chi_Minh',
      rrule: 'FREQ=WEEKLY;BYDAY=MO;COUNT=3',
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      isAllDay: true,
      startDate: '2027-04-05',
      endDate: '2027-04-06',
      startAt: null,
      endAt: null,
      isRecurring: true,
      rrule: 'FREQ=WEEKLY;BYDAY=MO;COUNT=3',
      recurrenceTz: 'Asia/Ho_Chi_Minh',
      isRecurringOccurrence: false,
      occurrenceKey: null,
    });
    const masterId = created.body.id;

    const list = await owner.get(listUrl('2027-04-01T00:00:00.000Z', '2027-04-30T00:00:00.000Z'));
    expect(list.status).toBe(200);
    const items = list.body.items as OccurrenceDto[];
    expect(items).toHaveLength(3);
    expect(items.map((e) => e.startDate)).toEqual(['2027-04-05', '2027-04-12', '2027-04-19']);
    expect(items.map((e) => e.endDate)).toEqual(['2027-04-06', '2027-04-13', '2027-04-20']);
    expect(items.map((e) => e.occurrenceKey)).toEqual(['2027-04-05', '2027-04-12', '2027-04-19']);
    expect(items.map((e) => e.occurrenceStartAt)).toEqual(['2027-04-05', '2027-04-12', '2027-04-19'].map((d) => new Date(`${d}T00:00:00+07:00`).toISOString()));
    for (const item of items) {
      expect(item.id).toBe(masterId);
      expect(item.isAllDay).toBe(true);
      expect(item.isRecurringOccurrence).toBe(true);
      expect(item.startAt).toBeNull();
      expect(item.endAt).toBeNull();
      expect(item.originalStartAt).toBe(item.occurrenceKey);
    }

    // sửa 1 lần cả ngày: đổi sang 2 ngày bắt đầu 12/04
    const edit = await owner.patch(`${API}/events/${masterId}?scope=single&occurrence=2027-04-12`, {
      title: 'Đổi cả ngày',
      startDate: '2027-04-13',
      endDate: '2027-04-15',
    });
    expect(edit.status).toBe(200);
    expect(edit.body).toMatchObject({
      title: 'Đổi cả ngày',
      isAllDay: true,
      startDate: '2027-04-13',
      endDate: '2027-04-15',
      occurrenceKey: '2027-04-12',
      originalStartAt: '2027-04-12',
      occurrenceStartAt: new Date('2027-04-12T00:00:00+07:00').toISOString(),
    });
    const list2 = await owner.get(listUrl('2027-04-01T00:00:00.000Z', '2027-04-30T00:00:00.000Z'));
    const items2 = list2.body.items as OccurrenceDto[];
    expect(items2).toHaveLength(3);
    expect(items2.map((e) => e.startDate)).toEqual(['2027-04-05', '2027-04-13', '2027-04-19']);
    expect(items2.map((e) => e.endDate)).toEqual(['2027-04-06', '2027-04-15', '2027-04-20']);
    expect(items2.map((e) => e.occurrenceKey)).toEqual(['2027-04-05', '2027-04-12', '2027-04-19']);

    // hủy lần 19/04 → còn 2
    expect((await owner.delete(`${API}/events/${masterId}?scope=single&occurrence=2027-04-19`)).status).toBe(200);
    const list3 = await owner.get(listUrl('2027-04-01T00:00:00.000Z', '2027-04-30T00:00:00.000Z'));
    expect((list3.body.items as OccurrenceDto[]).map((e) => e.occurrenceKey)).toEqual(['2027-04-05', '2027-04-12']);
  });
});

// ------------------------------------------------------------------ 5. attendees / RSVP

describe('Người tham dự & RSVP', () => {
  it('tạo event với attendees (user + email ngoài), thông báo/email mời, RSVP, quyền & privacy, thay attendees', async () => {
    const { client: owner, userId: ownerId } = await registerUser(ctx, 'attowner', { displayName: 'Chủ lịch' });
    const { client: u1, userId: u1Id, email: u1Email } = await registerUser(ctx, 'attu1', { displayName: 'User Một' });
    const { client: u2, userId: u2Id } = await registerUser(ctx, 'attu2', { displayName: 'User Hai' });
    const cal = await defaultCalendar(owner);

    // userId không tồn tại → 422 VALIDATION_ERROR path attendees
    const badAtt = await owner.post(`${API}/events`, {
      calendarId: cal.id,
      title: 'Sai attendee',
      isAllDay: false,
      startAt: '2027-06-01T02:00:00.000Z',
      endAt: '2027-06-01T03:00:00.000Z',
      timezone: 'Asia/Ho_Chi_Minh',
      attendees: [{ userId: '00000000-0000-4000-8000-000000009999' }],
    });
    expectError(badAtt, 422, 'VALIDATION_ERROR');
    expect(badAtt.body.error.details.issues[0].path).toBe('attendees');

    const created = await owner.post(`${API}/events`, {
      calendarId: cal.id,
      title: 'Họp mời khách',
      isAllDay: false,
      startAt: '2027-06-01T02:00:00.000Z',
      endAt: '2027-06-01T03:00:00.000Z',
      timezone: 'Asia/Ho_Chi_Minh',
      attendees: [
        { userId: u1Id, displayName: 'U1' },
        { email: 'ext@example.com', displayName: 'Khách ngoài' },
      ],
    });
    expect(created.status).toBe(201);
    const eventId = created.body.id as string;

    // DS attendees (owner): organizer trước, ACCEPTED; u1 NEEDS_ACTION; email ngoài
    const att1 = await owner.get(`${API}/events/${eventId}/attendees`);
    expect(att1.status).toBe(200);
    expect(att1.body.items).toHaveLength(3);
    expect(att1.body.items[0]).toMatchObject({
      userId: ownerId,
      isOrganizer: true,
      responseStatus: 'ACCEPTED',
      displayName: 'Chủ lịch',
    });
    expect(typeof att1.body.items[0].id).toBe('string');
    const rowU1 = att1.body.items.find((a: { userId: string | null }) => a.userId === u1Id);
    expect(rowU1).toMatchObject({ email: u1Email, displayName: 'U1', isOrganizer: false, responseStatus: 'NEEDS_ACTION', respondedAt: null });
    const rowExt = att1.body.items.find((a: { email: string | null }) => a.email === 'ext@example.com');
    expect(rowExt).toMatchObject({ userId: null, displayName: 'Khách ngoài', isOrganizer: false, responseStatus: 'NEEDS_ACTION' });

    // u1 nhận thông báo INVITED_TO_EVENT chưa đọc
    const notifs = await u1.get(`${API}/notifications`);
    expect(notifs.status).toBe(200);
    const invite = notifs.body.items.find((n: { type: string }) => n.type === 'INVITED_TO_EVENT');
    expect(invite).toBeTruthy();
    expect(invite.isRead).toBe(false);
    expect(invite.title).toContain('Chủ lịch');
    expect(invite.data.eventId).toBe(eventId);
    expect(invite.data.calendarId).toBe(cal.id);

    // outbox có email mời khách ngoài ext@example.com
    const outbox = await readOutbox(ctx);
    const extMail = outbox.find((m) => m.to === 'ext@example.com');
    expect(extMail).toBeTruthy();
    expect(extMail!.subject).toContain('Họp mời khách');

    // u1 RSVP ACCEPTED → 200; attendees cập nhật
    const rsvp = await u1.post(`${API}/events/${eventId}/rsvp`, { response: 'ACCEPTED' });
    expect(rsvp.status).toBe(200);
    expect(rsvp.body).toEqual({ ok: true, responseStatus: 'ACCEPTED' });
    const att2 = await owner.get(`${API}/events/${eventId}/attendees`);
    const rowU1After = att2.body.items.find((a: { userId: string | null }) => a.userId === u1Id);
    expect(rowU1After.responseStatus).toBe('ACCEPTED');
    expect(rowU1After.respondedAt).not.toBeNull();
    // rsvp body sai → 400
    expectError(await u1.post(`${API}/events/${eventId}/rsvp`, { response: 'MAYBE' }), 400, 'VALIDATION_ERROR');

    // stranger u2 (chưa có quyền calendar) RSVP → 404
    expectError(await u2.post(`${API}/events/${eventId}/rsvp`, { response: 'ACCEPTED' }), 404, 'NOT_FOUND');
    // cấp u2 VIEWER trên calendar → RSVP 403 (không phải attendee), GET attendees 200 (FULL mặc định)
    const member2 = await ctx.prisma.resourceMember.create({
      data: { calendar_id: cal.id, user_id: u2Id, role: 'VIEWER', granted_by: ownerId },
    });
    expectError(await u2.post(`${API}/events/${eventId}/rsvp`, { response: 'ACCEPTED' }), 403, 'FORBIDDEN');
    const u2Att = await u2.get(`${API}/events/${eventId}/attendees`);
    expect(u2Att.status).toBe(200);
    expect(u2Att.body.items).toHaveLength(3);

    // calendar BUSY_ONLY → u2 GET attendees 404; owner vẫn 200
    expect((await owner.patch(`${API}/calendars/${cal.id}`, { defaultVisibility: 'BUSY_ONLY' })).status).toBe(200);
    expectError(await u2.get(`${API}/events/${eventId}/attendees`), 404, 'NOT_FOUND');
    expect((await owner.get(`${API}/events/${eventId}/attendees`)).status).toBe(200);
    // đưa calendar về FULL_DETAILS
    expect((await owner.patch(`${API}/calendars/${cal.id}`, { defaultVisibility: 'FULL_DETAILS' })).status).toBe(200);
    expect(member2.id).toBeTruthy();

    // PATCH event thay attendees: bỏ khách ngoài, giữ u1 → còn 2 (organizer + u1)
    const patched = await owner.patch(`${API}/events/${eventId}`, {
      attendees: [{ userId: u1Id, displayName: 'U1' }],
    });
    expect(patched.status).toBe(200);
    const att3 = await owner.get(`${API}/events/${eventId}/attendees`);
    expect(att3.body.items).toHaveLength(2);
    expect(att3.body.items.map((a: { userId: string | null }) => a.userId).sort()).toEqual([ownerId, u1Id].sort());
    expect(att3.body.items[0].isOrganizer).toBe(true);
    expect(att3.body.items[0].responseStatus).toBe('ACCEPTED');

    // thêm u2 vào attendees → u2 nhận thông báo INVITED_TO_EVENT
    expect((await owner.patch(`${API}/events/${eventId}`, { attendees: [{ userId: u1Id }, { userId: u2Id }] })).status).toBe(200);
    expect((await owner.get(`${API}/events/${eventId}/attendees`)).body.items).toHaveLength(3);
    const u2Notifs = await u2.get(`${API}/notifications`);
    expect(u2Notifs.body.items.some((n: { type: string; data: { eventId?: string } }) => n.type === 'INVITED_TO_EVENT' && n.data.eventId === eventId)).toBe(true);
    // u1 không bị thông báo trùng (dedupe theo event-invite)
    const u1Notifs = await u1.get(`${API}/notifications`);
    expect(u1Notifs.body.items.filter((n: { type: string; data: { eventId?: string } }) => n.type === 'INVITED_TO_EVENT' && n.data.eventId === eventId)).toHaveLength(1);
  });

  it('event lặp: tách following sao chép reminders & attendees sang master mới', async () => {
    const { client: owner, userId: ownerId } = await registerUser(ctx, 'folrem', { displayName: 'Chủ chuỗi' });
    const { client: u1, userId: u1Id } = await registerUser(ctx, 'folremu1', { displayName: 'U1' });
    const cal = await defaultCalendar(owner);
    const created = await owner.post(`${API}/events`, {
      calendarId: cal.id,
      title: 'Chuỗi có nhắc',
      isAllDay: false,
      startAt: '2027-07-05T02:00:00.000Z',
      endAt: '2027-07-05T03:00:00.000Z',
      timezone: 'Asia/Ho_Chi_Minh',
      rrule: 'FREQ=WEEKLY;COUNT=4',
      attendees: [{ userId: u1Id }],
      reminders: [60, 15],
    });
    expect(created.status).toBe(201);
    const oldId = created.body.id as string;
    const keys = ['05', '12', '19', '26'].map((d) => `2027-07-${d}T02:00:00.000Z`);
    const split = await owner.patch(`${API}/events/${oldId}?scope=following&occurrence=${encodeURIComponent(keys[2])}`, { title: 'Phần sau có nhắc' });
    expect(split.status).toBe(200);
    const newId = split.body.event.id as string;

    // Reminders được sao chép sang event mới
    const remOld = await ctx.prisma.$queryRaw<Array<{ user_id: string; offset_minutes: number }>>`
      SELECT user_id, offset_minutes FROM reminders WHERE event_id = ${oldId}::uuid ORDER BY offset_minutes`;
    const remNew = await ctx.prisma.$queryRaw<Array<{ user_id: string; offset_minutes: number }>>`
      SELECT user_id, offset_minutes FROM reminders WHERE event_id = ${newId}::uuid ORDER BY offset_minutes`;
    expect(remOld.map((r) => r.offset_minutes)).toEqual([15, 60]);
    expect(remNew.map((r) => r.offset_minutes)).toEqual([15, 60]);
    expect(remNew[0].user_id).toBe(ownerId);

    // Attendees: organizer = actor, u1 giữ NEEDS_ACTION
    const newAtt = await owner.get(`${API}/events/${newId}/attendees`);
    expect(newAtt.status).toBe(200);
    expect(newAtt.body.items).toHaveLength(2);
    expect(newAtt.body.items[0]).toMatchObject({ userId: ownerId, isOrganizer: true, responseStatus: 'ACCEPTED' });
    expect(newAtt.body.items.find((a: { userId: string | null }) => a.userId === u1Id)).toMatchObject({ isOrganizer: false, responseStatus: 'NEEDS_ACTION' });
    // master cũ vẫn giữ reminders/attendees
    expect((await owner.get(`${API}/events/${oldId}/reminders`)).body.offsets).toEqual([15, 60]);
    // GET reminders của u1 trên master mới: [] (u1 chưa đặt)
    expect((await u1.get(`${API}/events/${newId}/reminders`)).status).toBe(404); // u1 chưa có quyền calendar
  });
});

// ------------------------------------------------------------------ 6. reminders

describe('Nhắc hẹn theo từng người dùng', () => {
  it('PUT/GET reminders: thứ tự tăng dần, tách biệt theo user, rỗng hóa, privacy BUSY_ONLY → 404, validate offsets', async () => {
    const { client: owner, userId: ownerId } = await registerUser(ctx, 'remowner');
    const { client: u1, userId: u1Id } = await registerUser(ctx, 'remu1');
    const { client: u2, userId: u2Id } = await registerUser(ctx, 'remu2');
    const cal = await defaultCalendar(owner);
    const created = await owner.post(`${API}/events`, {
      calendarId: cal.id,
      title: 'Họp có nhắc',
      isAllDay: false,
      startAt: '2027-08-10T02:00:00.000Z',
      endAt: '2027-08-10T03:00:00.000Z',
      timezone: 'Asia/Ho_Chi_Minh',
    });
    expect(created.status).toBe(201);
    const eventId = created.body.id as string;

    // owner PUT {1440, 15} → trả [15, 1440]; GET giống
    const put1 = await owner.put(`${API}/events/${eventId}/reminders`, { offsets: [1440, 15] });
    expect(put1.status).toBe(200);
    expect(put1.body).toEqual({ offsets: [15, 1440] });
    expect((await owner.get(`${API}/events/${eventId}/reminders`)).body).toEqual({ offsets: [15, 1440] });
    // trùng offset được dedupe
    expect((await owner.put(`${API}/events/${eventId}/reminders`, { offsets: [1440, 15, 15] })).body).toEqual({ offsets: [15, 1440] });

    // cấp u1, u2 VIEWER trên calendar (FULL_DETAILS mặc định)
    await ctx.prisma.resourceMember.create({ data: { calendar_id: cal.id, user_id: u1Id, role: 'VIEWER', granted_by: ownerId } });
    await ctx.prisma.resourceMember.create({ data: { calendar_id: cal.id, user_id: u2Id, role: 'VIEWER', granted_by: ownerId } });

    // u1 PUT {60} → riêng u1 [60]; owner vẫn [15, 1440]
    const putU1 = await u1.put(`${API}/events/${eventId}/reminders`, { offsets: [60] });
    expect(putU1.status).toBe(200);
    expect(putU1.body).toEqual({ offsets: [60] });
    expect((await u1.get(`${API}/events/${eventId}/reminders`)).body).toEqual({ offsets: [60] });
    expect((await owner.get(`${API}/events/${eventId}/reminders`)).body).toEqual({ offsets: [15, 1440] });
    // u1 PUT rỗng → []
    expect((await u1.put(`${API}/events/${eventId}/reminders`, { offsets: [] })).status).toBe(200);
    expect((await u1.get(`${API}/events/${eventId}/reminders`)).body).toEqual({ offsets: [] });
    expect((await owner.get(`${API}/events/${eventId}/reminders`)).body).toEqual({ offsets: [15, 1440] });

    // DB: chỉ còn reminders của owner
    const rows = await ctx.prisma.$queryRaw<Array<{ user_id: string; offset_minutes: number }>>`
      SELECT user_id, offset_minutes FROM reminders WHERE event_id = ${eventId}::uuid ORDER BY offset_minutes`;
    expect(rows).toEqual([
      { user_id: ownerId, offset_minutes: 15 },
      { user_id: ownerId, offset_minutes: 1440 },
    ]);

    // calendar BUSY_ONLY → u2 PUT reminders 404; u2 GET reminders cũng 404; owner vẫn 200
    expect((await owner.patch(`${API}/calendars/${cal.id}`, { defaultVisibility: 'BUSY_ONLY' })).status).toBe(200);
    expectError(await u2.put(`${API}/events/${eventId}/reminders`, { offsets: [5] }), 404, 'NOT_FOUND');
    expectError(await u2.get(`${API}/events/${eventId}/reminders`), 404, 'NOT_FOUND');
    expect((await owner.get(`${API}/events/${eventId}/reminders`)).status).toBe(200);
    // người lạ → 404
    const { client: stranger } = await registerUser(ctx, 'remstr');
    expectError(await stranger.put(`${API}/events/${eventId}/reminders`, { offsets: [5] }), 404, 'NOT_FOUND');

    // validate offsets: âm / > 10080 / > 10 phần tử → 400 VALIDATION_ERROR
    expectError(await owner.put(`${API}/events/${eventId}/reminders`, { offsets: [-1] }), 400, 'VALIDATION_ERROR');
    expectError(await owner.put(`${API}/events/${eventId}/reminders`, { offsets: [10081] }), 400, 'VALIDATION_ERROR');
    expectError(
      await owner.put(`${API}/events/${eventId}/reminders`, { offsets: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10] }),
      400,
      'VALIDATION_ERROR',
    );
    // trường lạ → 400 (strict)
    expectError(await owner.put(`${API}/events/${eventId}/reminders`, { offsets: [5], extra: true }), 400, 'VALIDATION_ERROR');

    // dọn reminder_deliveries tương lai: chèn 1 delivery SCHEDULED tương lai rồi PUT → bị xóa
    const rem = await ctx.prisma.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM reminders WHERE event_id = ${eventId}::uuid AND user_id = ${ownerId}::uuid AND offset_minutes = 15`;
    const nowMs = Date.now();
    await ctx.prisma.$executeRaw`
      INSERT INTO reminder_deliveries (reminder_id, occurrence_key, fire_at, dedupe_key, status)
      VALUES (${rem[0].id}::uuid, ${'2027-08-10T01:45:00.000Z'}, ${new Date(nowMs + 3600_000)}, ${`test-future-${eventId}`}, 'SCHEDULED'::delivery_status)`;
    await ctx.prisma.$executeRaw`
      INSERT INTO reminder_deliveries (reminder_id, occurrence_key, fire_at, dedupe_key, status)
      VALUES (${rem[0].id}::uuid, ${'2027-08-10T01:45:00.000Z'}, ${new Date(nowMs - 3600_000)}, ${`test-past-${eventId}`}, 'SCHEDULED'::delivery_status)`;
    expect((await owner.put(`${API}/events/${eventId}/reminders`, { offsets: [30] })).status).toBe(200);
    const remaining = await ctx.prisma.$queryRaw<Array<{ dedupe_key: string }>>`
      SELECT dedupe_key FROM reminder_deliveries WHERE reminder_id = ${rem[0].id}::uuid ORDER BY dedupe_key`;
    // reminder cũ bị xóa → cascade toàn bộ deliveries của nó
    expect(remaining).toHaveLength(0);
  });
});

// ------------------------------------------------------------------ 7. note–event links

describe('Liên kết ghi chú – sự kiện (không auto-grant)', () => {
  it('liên kết, lọc theo quyền note, không lộ tiêu đề note khóa/không có quyền, gỡ liên kết, privacy', async () => {
    const { client: owner, userId: ownerId } = await registerUser(ctx, 'lnkowner');
    const { client: u1, userId: u1Id } = await registerUser(ctx, 'lnku1');
    const { client: stranger } = await registerUser(ctx, 'lnkstr');
    const cal = await defaultCalendar(owner);

    const ev = (
      await owner.post(`${API}/events`, {
        calendarId: cal.id,
        title: 'Họp có ghi chú',
        isAllDay: false,
        startAt: '2027-09-01T02:00:00.000Z',
        endAt: '2027-09-01T03:00:00.000Z',
        timezone: 'Asia/Ho_Chi_Minh',
      })
    ).body;
    const eventId = ev.id as string;

    const n1Res = await owner.post(`${API}/notes`, { title: 'Ghi chú N1 bí mật', contentJson: doc('nội dung N1') });
    expect(n1Res.status).toBe(201);
    const n1Id = n1Res.body.id as string;
    const n2Res = await owner.post(`${API}/notes`, { title: 'Ghi chú N2 công khai', contentJson: doc('nội dung N2') });
    expect(n2Res.status).toBe(201);
    const n2Id = n2Res.body.id as string;

    // owner liên kết N1
    const link1 = await owner.post(`${API}/events/${eventId}/notes`, { noteId: n1Id });
    expect(link1.status).toBe(201);
    expect(link1.body).toEqual({ ok: true });
    // liên kết trùng → idempotent 201
    expect((await owner.post(`${API}/events/${eventId}/notes`, { noteId: n1Id })).status).toBe(201);

    const ownerNotes = await owner.get(`${API}/events/${eventId}/notes`);
    expect(ownerNotes.status).toBe(200);
    expect(ownerNotes.body.items).toHaveLength(1);
    expect(ownerNotes.body.items[0]).toMatchObject({ id: n1Id, title: 'Ghi chú N1 bí mật', folderId: null, role: 'OWNER' });
    expect(typeof ownerNotes.body.items[0].via).toBe('string');

    // cấp u1 VIEWER trên calendar (chỉ calendar, KHÔNG grant note)
    const calMember = await ctx.prisma.resourceMember.create({
      data: { calendar_id: cal.id, user_id: u1Id, role: 'VIEWER', granted_by: ownerId },
    });
    // u1 GET notes: không có quyền note → items rỗng, không lộ tiêu đề
    const u1Notes1 = await u1.get(`${API}/events/${eventId}/notes`);
    expect(u1Notes1.status).toBe(200);
    expect(u1Notes1.body.items).toEqual([]);
    expect(JSON.stringify(u1Notes1.body)).not.toContain('Ghi chú N1');

    // grant u1 VIEWER trực tiếp trên N1 → thấy N1 role VIEWER
    await ctx.prisma.resourceMember.create({ data: { note_id: n1Id, user_id: u1Id, role: 'VIEWER', granted_by: ownerId } });
    const u1Notes2 = await u1.get(`${API}/events/${eventId}/notes`);
    expect(u1Notes2.status).toBe(200);
    expect(u1Notes2.body.items).toHaveLength(1);
    expect(u1Notes2.body.items[0]).toMatchObject({ id: n1Id, title: 'Ghi chú N1 bí mật', role: 'VIEWER', folderId: null });

    // u1 (VIEWER calendar, không có quyền note N2) POST link N2 → không 2xx (403/404)
    const u1LinkDenied = await u1.post(`${API}/events/${eventId}/notes`, { noteId: n2Id });
    expect([403, 404]).toContain(u1LinkDenied.status);
    expectError(u1LinkDenied, u1LinkDenied.status, u1LinkDenied.status === 403 ? 'FORBIDDEN' : 'NOT_FOUND');

    // nâng u1 lên EDITOR calendar → POST link N2 (vẫn chưa có quyền note) → 404
    await ctx.prisma.resourceMember.update({ where: { id: calMember.id }, data: { role: 'EDITOR' } });
    expectError(await u1.post(`${API}/events/${eventId}/notes`, { noteId: n2Id }), 404, 'NOT_FOUND');
    expectError(await u1.post(`${API}/events/${eventId}/notes`, { noteId: '00000000-0000-4000-8000-000000009999' }), 404, 'NOT_FOUND');

    // grant u1 VIEWER trên N2 → POST link N2 thành công 201
    const n2Grant = await ctx.prisma.resourceMember.create({ data: { note_id: n2Id, user_id: u1Id, role: 'VIEWER', granted_by: ownerId } });
    expect(n2Grant.id).toBeTruthy();
    const link2 = await u1.post(`${API}/events/${eventId}/notes`, { noteId: n2Id });
    expect(link2.status).toBe(201);
    expect(link2.body).toEqual({ ok: true });
    expect((await owner.get(`${API}/events/${eventId}/notes`)).body.items).toHaveLength(2);

    // khóa N1 bằng SQL → owner GET notes: N1 bị bỏ (không lộ tiêu đề), N2 vẫn có
    await ctx.prisma.$executeRaw`UPDATE notes SET is_locked = true, lock_pin_hash = 'x', locked_at = now() WHERE id = ${n1Id}::uuid`;
    const ownerLocked = await owner.get(`${API}/events/${eventId}/notes`);
    expect(ownerLocked.status).toBe(200);
    expect(ownerLocked.body.items).toHaveLength(1);
    expect(ownerLocked.body.items[0]).toMatchObject({ id: n2Id, title: 'Ghi chú N2 công khai', role: 'OWNER' });
    expect(JSON.stringify(ownerLocked.body)).not.toContain('Ghi chú N1');
    // u1 cũng không thấy N1 khi khóa
    const u1Locked = await u1.get(`${API}/events/${eventId}/notes`);
    expect(u1Locked.body.items.map((i: { id: string }) => i.id)).toEqual([n2Id]);

    // owner gỡ liên kết N2 → 200; GET notes không còn N2; gỡ lại → 404
    const unlink = await owner.delete(`${API}/events/${eventId}/notes/${n2Id}`);
    expect(unlink.status).toBe(200);
    expect(unlink.body).toEqual({ ok: true });
    const afterUnlink = await owner.get(`${API}/events/${eventId}/notes`);
    expect(afterUnlink.body.items.some((i: { id: string }) => i.id === n2Id)).toBe(false);
    expectError(await owner.delete(`${API}/events/${eventId}/notes/${n2Id}`), 404, 'NOT_FOUND');

    // người lạ: GET notes → 404; POST link → 404; DELETE link → 404
    expectError(await stranger.get(`${API}/events/${eventId}/notes`), 404, 'NOT_FOUND');
    expectError(await stranger.post(`${API}/events/${eventId}/notes`, { noteId: n2Id }), 404, 'NOT_FOUND');
    expectError(await stranger.delete(`${API}/events/${eventId}/notes/${n2Id}`), 404, 'NOT_FOUND');

    // u1 (EDITOR calendar, VIEWER note N2) gỡ liên kết N2 trên event khác → được phép nhờ edit_event
    // Privacy override: PRIVATE → u1 không thấy notes; BUSY_ONLY → cũng 404; owner vẫn thấy
    const privEv = (
      await owner.post(`${API}/events`, {
        calendarId: cal.id,
        title: 'Riêng tư có note',
        isAllDay: false,
        startAt: '2027-09-02T02:00:00.000Z',
        endAt: '2027-09-02T03:00:00.000Z',
        timezone: 'Asia/Ho_Chi_Minh',
        visibilityOverride: 'PRIVATE',
      })
    ).body;
    expect((await owner.post(`${API}/events/${privEv.id}/notes`, { noteId: n2Id })).status).toBe(201);
    expectError(await u1.get(`${API}/events/${privEv.id}/notes`), 404, 'NOT_FOUND');
    expect((await owner.get(`${API}/events/${privEv.id}/notes`)).body.items).toHaveLength(1);

    const busyEv = (
      await owner.post(`${API}/events`, {
        calendarId: cal.id,
        title: 'Chỉ bận có note',
        isAllDay: false,
        startAt: '2027-09-03T02:00:00.000Z',
        endAt: '2027-09-03T03:00:00.000Z',
        timezone: 'Asia/Ho_Chi_Minh',
        visibilityOverride: 'BUSY_ONLY',
      })
    ).body;
    expect((await owner.post(`${API}/events/${busyEv.id}/notes`, { noteId: n2Id })).status).toBe(201);
    expectError(await u1.get(`${API}/events/${busyEv.id}/notes`), 404, 'NOT_FOUND');
    expect((await owner.get(`${API}/events/${busyEv.id}/notes`)).body.items).toHaveLength(1);

    // event đã xóa mềm → GET notes 404
    expect((await owner.delete(`${API}/events/${eventId}`)).status).toBe(200);
    expectError(await owner.get(`${API}/events/${eventId}/notes`), 404, 'NOT_FOUND');

    // note đã xóa mềm không trả về trong danh sách liên kết
    const n3 = (await owner.post(`${API}/notes`, { title: 'Ghi chú N3 xóa', contentJson: doc('x') })).body;
    const ev2 = (
      await owner.post(`${API}/events`, {
        calendarId: cal.id,
        title: 'Họp note xóa',
        isAllDay: false,
        startAt: '2027-09-04T02:00:00.000Z',
        endAt: '2027-09-04T03:00:00.000Z',
        timezone: 'Asia/Ho_Chi_Minh',
      })
    ).body;
    expect((await owner.post(`${API}/events/${ev2.id}/notes`, { noteId: n3.id })).status).toBe(201);
    await ctx.prisma.$executeRaw`UPDATE notes SET deleted_at = now() WHERE id = ${n3.id}::uuid`;
    const ev2Notes = await owner.get(`${API}/events/${ev2.id}/notes`);
    expect(ev2Notes.status).toBe(200);
    expect(ev2Notes.body.items).toHaveLength(0);
  });
});