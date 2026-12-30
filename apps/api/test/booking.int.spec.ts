import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'crypto';
import { DateTime } from 'luxon';
import {
  API,
  ORIGIN,
  clearRateLimits,
  createTestApp,
  expectError,
  makeClient,
  readOutbox,
  registerUser,
  type TestClient,
  type TestContext,
} from './helpers';
import { expirePendingBookings } from '../src/modules/booking/expiry';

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

const HCM = 'Asia/Ho_Chi_Minh';

/** Ngày local (theo HCM) sau `daysAhead` ngày; nếu weekdayOnly thì dịch tới Thứ 2–6 gần nhất. */
function hcmDay(daysAhead = 14, weekdayOnly = false): DateTime {
  let dt = DateTime.now().setZone(HCM).plus({ days: daysAhead }).startOf('day');
  if (weekdayOnly) {
    while (dt.weekday >= 6) dt = dt.plus({ days: 1 });
  }
  return dt;
}
const isoDate = (dt: DateTime) => dt.toFormat('yyyy-MM-dd');
const localIso = (dateStr: string, hhmm: string, tz = HCM) =>
  DateTime.fromFormat(`${dateStr} ${hhmm}`, 'yyyy-MM-dd HH:mm', { zone: tz }).toUTC().toISO({ suppressMilliseconds: false })!;
const jsDow = (dt: DateTime) => dt.weekday % 7; // 0=CN..6=T7

function uniqueSlug(prefix: string): string {
  return `${prefix}-${randomUUID().slice(0, 8)}`;
}

async function setupHost(prefix: string) {
  const reg = await registerUser(ctx, prefix);
  const cals = await reg.client.get(`${API}/calendars`);
  const cal = cals.body.items[0];
  return { client: reg.client, userId: reg.userId, email: reg.email, password: reg.password, calId: cal.id as string };
}

async function setRules(client: TestClient, rules: Array<{ dayOfWeek: number; startTime: string; endTime: string; timezone?: string; isEnabled?: boolean }>) {
  const res = await client.put(`${API}/availability/rules`, {
    rules: rules.map((r) => ({ timezone: r.timezone ?? HCM, ...r })),
  });
  if (res.status !== 200) throw new Error(`putRules failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
}

async function createType(client: TestClient, overrides: Record<string, unknown> = {}) {
  const res = await client.post(`${API}/booking-types`, {
    name: `Loại hẹn ${uniqueSlug('bt')}`,
    slug: uniqueSlug('bt'),
    durationMinutes: 30,
    ...overrides,
  });
  if (res.status !== 201) throw new Error(`createType failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body as Record<string, any>;
}

const guestBody = (startAt: string, extra: Record<string, unknown> = {}) => ({
  startAt,
  guestName: 'Nguyễn Văn Khách',
  guestEmail: `guest-${randomUUID().slice(0, 8)}@test.local`,
  guestPhone: '0901234567',
  guestTimezone: HCM,
  guestMessage: 'Xin chào host',
  ...extra,
});

const pub = () => makeClient(ctx);
const idem = (key: string) => ({ 'Idempotency-Key': key });

async function publicSlots(slug: string, from: string, to: string, tz = HCM) {
  const c = pub();
  const res = await c.get(`${API}/public/booking/${slug}/slots?from=${from}&to=${to}&tz=${encodeURIComponent(tz)}`);
  if (res.status !== 200) throw new Error(`slots failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body as { timezone: string; slots: Array<{ startAt: string; endAt: string; date: string; startLocal: string; endLocal: string }>; truncated: boolean };
}

function mailsTo(outbox: Array<{ to: string; subject: string; text: string; html: string }>, to: string) {
  return outbox.filter((m) => m.to === to);
}

async function hostNotifications(client: TestClient) {
  const res = await client.get(`${API}/notifications?limit=50`);
  expect(res.status).toBe(200);
  return res.body.items as Array<{ type: string; title: string; body: string; data: { bookingId?: string; url?: string } }>;
}

// ============================================================================================
// 1) Availability rules & overrides
// ============================================================================================
describe('1) Availability: rules replace/overlap/CRUD ownership, overrides CRUD + validation', () => {
  it('rules: PUT replace, 422 OVERLAPPING_RULES, POST/PATCH/DELETE, ownership 404, default timezone', async () => {
    const a = await setupHost('aval-a');
    const b = await setupHost('aval-b');

    // PUT rules chồng lấn cùng ngày → 422 OVERLAPPING_RULES
    const overlap = await a.client.put(`${API}/availability/rules`, {
      rules: [
        { dayOfWeek: 1, startTime: '09:00', endTime: '12:00', timezone: HCM },
        { dayOfWeek: 1, startTime: '11:00', endTime: '14:00', timezone: HCM },
      ],
    });
    expectError(overlap, 422, 'OVERLAPPING_RULES');
    // end <= start → 400 (schema)
    expectError(
      await a.client.put(`${API}/availability/rules`, { rules: [{ dayOfWeek: 1, startTime: '10:00', endTime: '09:00', timezone: HCM }] }),
      400,
      'VALIDATION_ERROR',
    );

    // PUT hợp lệ (cùng ngày nhưng không chồng: 09-12 & 13-15)
    const put1 = await a.client.put(`${API}/availability/rules`, {
      rules: [
        { dayOfWeek: 1, startTime: '09:00', endTime: '12:00', timezone: HCM },
        { dayOfWeek: 1, startTime: '13:00', endTime: '15:00', timezone: HCM, isEnabled: false },
        { dayOfWeek: 3, startTime: '08:00', endTime: '10:00', timezone: HCM },
      ],
    });
    expect(put1.status).toBe(200);
    expect(put1.body.rules).toHaveLength(3);
    expect(put1.body.rules[0]).toMatchObject({ dayOfWeek: 1, startTime: '09:00', endTime: '12:00', timezone: HCM, isEnabled: true });
    expect(put1.body.rules[1]).toMatchObject({ dayOfWeek: 1, startTime: '13:00', endTime: '15:00', isEnabled: false });
    expect(Object.keys(put1.body.rules[0]).sort()).toEqual(['dayOfWeek', 'endTime', 'id', 'isEnabled', 'startTime', 'timezone']);

    let avail = (await a.client.get(`${API}/availability`)).body;
    expect(avail.timezone).toBe(HCM);
    expect(avail.rules).toHaveLength(3);
    expect(avail.rules.map((r: { dayOfWeek: number }) => r.dayOfWeek)).toEqual([1, 1, 3]);

    // PUT thay thế toàn bộ
    const put2 = await a.client.put(`${API}/availability/rules`, {
      rules: [{ dayOfWeek: 2, startTime: '09:00', endTime: '11:00', timezone: HCM }],
    });
    expect(put2.status).toBe(200);
    avail = (await a.client.get(`${API}/availability`)).body;
    expect(avail.rules).toHaveLength(1);
    expect(avail.rules[0]).toMatchObject({ dayOfWeek: 2, startTime: '09:00', endTime: '11:00' });

    // POST trùng giờ → 422; POST không trùng → 201
    expectError(
      await a.client.post(`${API}/availability/rules`, { dayOfWeek: 2, startTime: '10:00', endTime: '12:00', timezone: HCM }),
      422,
      'OVERLAPPING_RULES',
    );
    const created = await a.client.post(`${API}/availability/rules`, { dayOfWeek: 4, startTime: '09:00', endTime: '12:00', timezone: HCM });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ dayOfWeek: 4, startTime: '09:00', endTime: '12:00', isEnabled: true });

    // PATCH: kết thúc trước bắt đầu → 422 END_BEFORE_START; chồng lấn → 422; hợp lệ → 200
    expectError(await a.client.patch(`${API}/availability/rules/${created.body.id}`, { endTime: '08:00' }), 422, 'END_BEFORE_START');
    const ruleTue = avail.rules.find((r: { dayOfWeek: number }) => r.dayOfWeek === 2);
    // Đổi rule thứ 4 thành thứ 3 (chưa có rule) để không chồng; rồi thử overlap với thứ 2
    expectError(await a.client.patch(`${API}/availability/rules/${created.body.id}`, { dayOfWeek: 2, endTime: '12:00' }), 422, 'OVERLAPPING_RULES');
    expectError(await a.client.patch(`${API}/availability/rules/${created.body.id}`, { dayOfWeek: 2, startTime: '10:30', endTime: '12:00' }), 422, 'OVERLAPPING_RULES');
    const patched = await a.client.patch(`${API}/availability/rules/${created.body.id}`, { dayOfWeek: 2, startTime: '11:00', endTime: '13:00' });
    expect(patched.status).toBe(200);
    expect(patched.body).toMatchObject({ dayOfWeek: 2, startTime: '11:00', endTime: '13:00' });
    const patched2 = await a.client.patch(`${API}/availability/rules/${created.body.id}`, { isEnabled: false });
    expect(patched2.status).toBe(200);
    expect(patched2.body.isEnabled).toBe(false);

    // Ownership: B không sửa/xóa được rule của A → 404
    expectError(await b.client.patch(`${API}/availability/rules/${created.body.id}`, { isEnabled: true }), 404, 'NOT_FOUND');
    expectError(await b.client.delete(`${API}/availability/rules/${created.body.id}`), 404, 'NOT_FOUND');
    // B không thấy rules của A
    expect((await b.client.get(`${API}/availability`)).body.rules).toEqual([]);

    // DELETE của A
    const del = await a.client.delete(`${API}/availability/rules/${created.body.id}`);
    expect(del.status).toBe(200);
    expect(del.body).toEqual({ ok: true });
    expectError(await a.client.delete(`${API}/availability/rules/${created.body.id}`), 404, 'NOT_FOUND');
    expect((await a.client.get(`${API}/availability`)).body.rules).toHaveLength(1);
    expect(ruleTue).toBeTruthy();
  });

  it('overrides: CRUD, invalid shapes 400, duplicate 409, EXTRA_AVAILABLE, range filter & cursor', async () => {
    const a = await setupHost('ovr-a');
    const b = await setupHost('ovr-b');
    const d1 = isoDate(hcmDay(20));
    const d2 = isoDate(hcmDay(21));
    const d3 = isoDate(hcmDay(22));

    // Shape sai → 400
    expectError(
      await a.client.post(`${API}/availability/overrides`, { date: d1, kind: 'UNAVAILABLE', startTime: '09:00', timezone: HCM }),
      400,
      'VALIDATION_ERROR',
    );
    expectError(
      await a.client.post(`${API}/availability/overrides`, { date: d1, kind: 'UNAVAILABLE', startTime: '09:00', endTime: '08:00', timezone: HCM }),
      400,
      'VALIDATION_ERROR',
    );
    expectError(
      await a.client.post(`${API}/availability/overrides`, { date: d1, kind: 'EXTRA_AVAILABLE', timezone: HCM }),
      400,
      'VALIDATION_ERROR',
    );
    expectError(await a.client.post(`${API}/availability/overrides`, { date: '2027-02-30', kind: 'UNAVAILABLE', timezone: HCM }), 400, 'VALIDATION_ERROR');

    // UNAVAILABLE cả ngày (startTime/endTime null/absent)
    const whole = await a.client.post(`${API}/availability/overrides`, { date: d1, kind: 'UNAVAILABLE', startTime: null, endTime: null, timezone: HCM, reason: 'Nghỉ phép' });
    expect(whole.status).toBe(201);
    expect(whole.body).toMatchObject({ date: d1, kind: 'UNAVAILABLE', startTime: null, endTime: null, timezone: HCM, reason: 'Nghỉ phép' });

    // Trùng (cùng user, date, start_time null) → 409 CONFLICT
    expectError(await a.client.post(`${API}/availability/overrides`, { date: d1, kind: 'UNAVAILABLE', timezone: HCM }), 409, 'CONFLICT');

    // EXTRA_AVAILABLE có giờ
    const extra = await a.client.post(`${API}/availability/overrides`, { date: d2, kind: 'EXTRA_AVAILABLE', startTime: '14:00', endTime: '16:00', timezone: HCM, reason: 'Mở thêm' });
    expect(extra.status).toBe(201);
    expect(extra.body).toMatchObject({ date: d2, kind: 'EXTRA_AVAILABLE', startTime: '14:00', endTime: '16:00', reason: 'Mở thêm' });
    // Cùng ngày khác start_time (UNAVAILABLE 10:00-11:00) → hợp lệ (unique theo start_time)
    const partial = await a.client.post(`${API}/availability/overrides`, { date: d2, kind: 'UNAVAILABLE', startTime: '10:00', endTime: '11:00', timezone: HCM });
    expect(partial.status).toBe(201);
    // Trùng đúng start_time → 409
    expectError(
      await a.client.post(`${API}/availability/overrides`, { date: d2, kind: 'UNAVAILABLE', startTime: '10:00', endTime: '11:30', timezone: HCM }),
      409,
      'CONFLICT',
    );
    const third = await a.client.post(`${API}/availability/overrides`, { date: d3, kind: 'UNAVAILABLE', timezone: HCM });
    expect(third.status).toBe(201);

    // GET /availability/overrides?from&to&limit&cursor
    const listAll = await a.client.get(`${API}/availability/overrides`);
    expect(listAll.status).toBe(200);
    expect(listAll.body.items.map((o: { date: string }) => o.date)).toEqual([d1, d2, d2, d3]);
    const ranged = await a.client.get(`${API}/availability/overrides?from=${d2}&to=${d2}`);
    expect(ranged.body.items).toHaveLength(2);
    expect(ranged.body.items.every((o: { date: string }) => o.date === d2)).toBe(true);
    const page1 = await a.client.get(`${API}/availability/overrides?limit=2`);
    expect(page1.body.items).toHaveLength(2);
    expect(page1.body.nextCursor).toBeTruthy();
    const page2 = await a.client.get(`${API}/availability/overrides?limit=2&cursor=${encodeURIComponent(page1.body.nextCursor)}`);
    expect(page2.body.items).toHaveLength(2);
    expect(page2.body.nextCursor).toBeNull();
    const allIds = [...page1.body.items, ...page2.body.items].map((o: { id: string }) => o.id);
    expect(new Set(allIds).size).toBe(4);

    // GET /availability?from&to lọc overrides; rules rỗng
    const avail = await a.client.get(`${API}/availability?from=${d1}&to=${d1}`);
    expect(avail.body.overrides).toHaveLength(1);
    expect(avail.body.overrides[0].date).toBe(d1);

    // PATCH full replace; đổi sang trùng (d2, 10:00) → 409 CONFLICT
    const patchConflict = await a.client.patch(`${API}/availability/overrides/${extra.body.id}`, {
      date: d2, kind: 'UNAVAILABLE', startTime: '10:00', endTime: '11:00', timezone: HCM,
    });
    expectError(patchConflict, 409, 'CONFLICT');
    const patched = await a.client.patch(`${API}/availability/overrides/${extra.body.id}`, {
      date: d2, kind: 'EXTRA_AVAILABLE', startTime: '15:00', endTime: '17:00', timezone: HCM, reason: null,
    });
    expect(patched.status).toBe(200);
    expect(patched.body).toMatchObject({ date: d2, kind: 'EXTRA_AVAILABLE', startTime: '15:00', endTime: '17:00', reason: null });

    // Ownership: B → 404 với mọi thao tác
    expectError(await b.client.patch(`${API}/availability/overrides/${extra.body.id}`, { date: d3, kind: 'UNAVAILABLE', timezone: HCM }), 404, 'NOT_FOUND');
    expectError(await b.client.delete(`${API}/availability/overrides/${extra.body.id}`), 404, 'NOT_FOUND');
    expect((await b.client.get(`${API}/availability/overrides`)).body.items).toEqual([]);
    expectError(await a.client.patch(`${API}/availability/overrides/${randomUUID()}`, { date: d3, kind: 'UNAVAILABLE', timezone: HCM }), 404, 'NOT_FOUND');

    // DELETE
    const del = await a.client.delete(`${API}/availability/overrides/${extra.body.id}`);
    expect(del.status).toBe(200);
    expect(del.body).toEqual({ ok: true });
    expectError(await a.client.delete(`${API}/availability/overrides/${extra.body.id}`), 404, 'NOT_FOUND');
    expect((await a.client.get(`${API}/availability/overrides`)).body.items).toHaveLength(3);
  });
});

// ============================================================================================
// 2) Booking types CRUD
// ============================================================================================
describe('2) Booking types: CRUD, slug duy nhất (case-insensitive), chặn xóa khi còn booking, ownership', () => {
  it('tạo với mặc định, slug trùng 409 SLUG_TAKEN, list/get/patch/delete, 404 cho host khác, 401 khi chưa đăng nhập', async () => {
    const a = await setupHost('bt-a');
    const b = await setupHost('bt-b');
    const anon = makeClient(ctx);

    const slug = uniqueSlug('demo');
    const created = await a.client.post(`${API}/booking-types`, {
      name: 'Tư vấn 30 phút',
      slug,
      durationMinutes: 30,
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      name: 'Tư vấn 30 phút',
      slug,
      description: null,
      durationMinutes: 30,
      bufferBeforeMinutes: 0,
      bufferAfterMinutes: 0,
      minNoticeMinutes: 120,
      maxDaysAhead: 30,
      approvalMode: 'AUTO',
      timezone: HCM,
      locationText: null,
      meetingUrl: null,
      color: null,
      isActive: true,
    });
    const id = created.body.id as string;
    expect(created.body.createdAt).toBeTruthy();
    expect(created.body.updatedAt).toBeTruthy();

    // Slug trùng (khác hoa/thường) → 409 SLUG_TAKEN
    expectError(
      await a.client.post(`${API}/booking-types`, { name: 'Khác', slug: slug.toUpperCase(), durationMinutes: 60 }),
      409,
      'SLUG_TAKEN',
    );
    // Host khác dùng cùng slug → OK (unique theo owner? unique toàn cục trong bảng — slug là public nên unique toàn cục)
    // Ở migration: UNIQUE (lower(slug)) WHERE deleted_at IS NULL → toàn cục, nên B cũng bị 409.
    expectError(
      await b.client.post(`${API}/booking-types`, { name: 'Của B', slug, durationMinutes: 60 }),
      409,
      'SLUG_TAKEN',
    );

    // Tạo thêm 1 type cho A để test list/sort/cursor
    const second = await createType(a.client, { name: 'Họp 60 phút', durationMinutes: 60, slug: uniqueSlug('second') });
    const list = await a.client.get(`${API}/booking-types`);
    expect(list.status).toBe(200);
    expect(list.body.items.map((t: { id: string }) => t.id)).toEqual([second.id, id]); // created_at DESC
    expect(list.body.nextCursor).toBeNull();
    const page1 = await a.client.get(`${API}/booking-types?limit=1`);
    expect(page1.body.items).toHaveLength(1);
    expect(page1.body.nextCursor).toBeTruthy();
    const page2 = await a.client.get(`${API}/booking-types?limit=1&cursor=${encodeURIComponent(page1.body.nextCursor)}`);
    expect(page2.body.items[0].id).toBe(id);
    expect(page2.body.nextCursor).toBeNull();
    // B không thấy type của A
    expect((await b.client.get(`${API}/booking-types`)).body.items).toEqual([]);

    // GET :id
    const got = await a.client.get(`${API}/booking-types/${id}`);
    expect(got.status).toBe(200);
    expect(got.body.id).toBe(id);
    expectError(await b.client.get(`${API}/booking-types/${id}`), 404, 'NOT_FOUND');
    expectError(await anon.get(`${API}/booking-types/${id}`), 401, 'UNAUTHENTICATED');
    expectError(await anon.get(`${API}/booking-types`), 401, 'UNAUTHENTICATED');
    // POST khi chưa đăng nhập bị guard CSRF toàn cục chặn trước (không có csrf_token cookie) → 403
    expectError(await anon.post(`${API}/booking-types`, { name: 'x', slug: 'xslug', durationMinutes: 15 }), 403, 'CSRF_TOKEN_INVALID');
    expectError(await anon.put(`${API}/availability/rules`, { rules: [] }), 403, 'CSRF_TOKEN_INVALID');

    // PATCH
    const patched = await a.client.patch(`${API}/booking-types/${id}`, {
      name: 'Tư vấn 30p (sửa)',
      bufferBeforeMinutes: 5,
      bufferAfterMinutes: 10,
      minNoticeMinutes: 30,
      maxDaysAhead: 60,
      approvalMode: 'MANUAL',
      timezone: 'America/New_York',
      description: 'Mô tả',
      locationText: 'Phòng 1',
      meetingUrl: 'https://meet.example.com/x',
      color: '#ff8800',
      isActive: false,
      slug: uniqueSlug('demo-new'),
    });
    expect(patched.status).toBe(200);
    expect(patched.body).toMatchObject({
      name: 'Tư vấn 30p (sửa)',
      bufferBeforeMinutes: 5,
      bufferAfterMinutes: 10,
      minNoticeMinutes: 30,
      maxDaysAhead: 60,
      approvalMode: 'MANUAL',
      timezone: 'America/New_York',
      locationText: 'Phòng 1',
      meetingUrl: 'https://meet.example.com/x',
      color: '#ff8800',
      isActive: false,
    });
    // PATCH sang slug trùng second → 409 SLUG_TAKEN
    expectError(await a.client.patch(`${API}/booking-types/${id}`, { slug: second.slug.toUpperCase() }), 409, 'SLUG_TAKEN');
    // PATCH bởi B → 404; DELETE bởi B → 404
    expectError(await b.client.patch(`${API}/booking-types/${id}`, { name: 'Hack' }), 404, 'NOT_FOUND');
    expectError(await b.client.delete(`${API}/booking-types/${id}`), 404, 'NOT_FOUND');
    // PATCH validation (duration không hợp lệ) → 400
    expectError(await a.client.patch(`${API}/booking-types/${id}`, { durationMinutes: 45 }), 400, 'VALIDATION_ERROR');

    // Khôi phục active + timezone HCM để test delete với booking đang hoạt động
    const restored = await a.client.patch(`${API}/booking-types/${id}`, { isActive: true, timezone: HCM, approvalMode: 'AUTO', minNoticeMinutes: 30, maxDaysAhead: 60 });
    expect(restored.status).toBe(200);

    // Đặt availability + booking tương lai để chặn xóa
    const target = hcmDay(14, true);
    await setRules(a.client, [{ dayOfWeek: jsDow(target), startTime: '09:00', endTime: '12:00', timezone: HCM }]);
    const dto = restored.body;
    const book = await pub().post(
      `${API}/public/booking/${dto.slug}/book`,
      guestBody(localIso(isoDate(target), '09:00')),
      idem(`idem-${randomUUID()}`),
    );
    expect(book.status).toBe(201);
    expectError(await a.client.delete(`${API}/booking-types/${id}`), 409, 'ACTIVE_BOOKINGS_EXIST');

    // Hủy booking → xóa được (soft delete)
    const cancel = await a.client.post(`${API}/bookings/${book.body.booking.id}/cancel`, { reason: 'Hủy để xóa loại' });
    expect(cancel.status).toBe(200);
    const del = await a.client.delete(`${API}/booking-types/${id}`);
    expect(del.status).toBe(200);
    expect(del.body).toEqual({ ok: true });
    expectError(await a.client.get(`${API}/booking-types/${id}`), 404, 'NOT_FOUND');
    expectError(await a.client.patch(`${API}/booking-types/${id}`, { name: 'x' }), 404, 'NOT_FOUND');
    expectError(await a.client.delete(`${API}/booking-types/${id}`), 404, 'NOT_FOUND');
    expectError(await pub().get(`${API}/public/booking/${dto.slug}`), 404, 'NOT_FOUND');
    // Type thứ 2 của A vẫn còn
    expect((await a.client.get(`${API}/booking-types`)).body.items.map((t: { id: string }) => t.id)).toEqual([second.id]);
    // Có thể dùng lại slug đã xóa
    const reused = await a.client.post(`${API}/booking-types`, { name: 'Tái dùng slug', slug: dto.slug, durationMinutes: 30 });
    expect(reused.status).toBe(201);
  });
});

// ============================================================================================
// 3) Slots
// ============================================================================================
describe('3) Slots: lưới slot, buffer, event bận, override, EXTRA_AVAILABLE, recurring + exception, booking states', () => {
  it('tính slot đúng theo TZ host/khách, bận event, override cả ngày, EXTRA_AVAILABLE, recurring + CANCELLED exception, PENDING/ACCEPTED vs DECLINED/CANCELLED/EXPIRED', async () => {
    const host = await setupHost('slot-host');
    const target = hcmDay(14, true); // today + 14 ngày, dịch vào ngày trong tuần
    const targetDate = isoDate(target);
    const otherDate = isoDate(target.plus({ days: 1 })); // ngày kế tiếp (không có rule)

    const type = await createType(host.client, {
      slug: uniqueSlug('slot'),
      durationMinutes: 30,
      bufferBeforeMinutes: 5,
      bufferAfterMinutes: 10,
      minNoticeMinutes: 30,
      maxDaysAhead: 60,
      approvalMode: 'AUTO',
      timezone: HCM,
    });
    const slug = type.slug as string;
    await setRules(host.client, [{ dayOfWeek: jsDow(target), startTime: '09:00', endTime: '12:00', timezone: HCM }]);

    // 6 slot: 09:00, 09:30, ..., 11:30 giờ HCM → 02:00Z .. 04:30Z
    const initial = await publicSlots(slug, targetDate, targetDate);
    expect(initial.timezone).toBe(HCM);
    expect(initial.slots.map((s) => s.startLocal)).toEqual(['09:00', '09:30', '10:00', '10:30', '11:00', '11:30']);
    expect(initial.slots.map((s) => s.startAt)).toEqual([
      '02:00:00.000Z', '02:30:00.000Z', '03:00:00.000Z', '03:30:00.000Z', '04:00:00.000Z', '04:30:00.000Z',
    ].map((t) => `${targetDate}T${t}`));
    expect(initial.slots[0]).toMatchObject({ date: targetDate, startLocal: '09:00', endLocal: '09:30', endAt: `${targetDate}T02:30:00.000Z` });
    expect(initial.truncated).toBe(false);

    // Khách ở America/New_York: cùng startAt UTC nhưng startLocal khác (giờ NY)
    const ny = await publicSlots(slug, targetDate, targetDate, 'America/New_York');
    expect(ny.timezone).toBe('America/New_York');
    expect(ny.slots.map((s) => s.startAt)).toEqual(initial.slots.map((s) => s.startAt));
    const expectedNyLocal = DateTime.fromISO(initial.slots[0].startAt, { zone: 'America/New_York' }).toFormat('HH:mm');
    expect(ny.slots[0].startLocal).toBe(expectedNyLocal);
    expect(ny.slots[0].startLocal).not.toBe('09:00');

    // Event bận 10:00–10:30 giờ HCM → chặn các slot có khoảng [t-5p, t+30p+10p) giao event:
    // 09:30 ([09:25,10:10)), 10:00 ([09:55,10:40)), 10:30 ([10:25,11:10)); 09:00 & 11:00 & 11:30 vẫn trống
    const ev = await host.client.post(`${API}/events`, {
      calendarId: host.calId,
      title: 'Bận họp',
      isAllDay: false,
      startAt: localIso(targetDate, '10:00'),
      endAt: localIso(targetDate, '10:30'),
      timezone: HCM,
    });
    expect(ev.status).toBe(201);
    const withEvent = await publicSlots(slug, targetDate, targetDate);
    expect(withEvent.slots.map((s) => s.startLocal)).toEqual(['09:00', '11:00', '11:30']);

    // Event all-day (00:00–24:00 ngày target) cũng chặn toàn bộ slot trong ngày
    const allDay = await host.client.post(`${API}/events`, {
      calendarId: host.calId, title: 'Nghỉ cả ngày', isAllDay: true, startDate: targetDate, endDate: isoDate(target.plus({ days: 1 })), timezone: HCM,
    });
    expect(allDay.status).toBe(201);
    expect((await publicSlots(slug, targetDate, targetDate)).slots).toEqual([]);
    expect((await host.client.delete(`${API}/events/${allDay.body.id}`)).status).toBe(200);
    // Event PRIVATE (BUSY_ONLY/PRIVATE vẫn tính bận): tạo calendar private? visibility_override=PRIVATE trên default calendar
    const priv = await host.client.post(`${API}/events`, {
      calendarId: host.calId, title: 'Bí mật', isAllDay: false, startAt: localIso(targetDate, '05:00'), endAt: localIso(targetDate, '06:00'), timezone: HCM, visibilityOverride: 'PRIVATE',
    });
    expect(priv.status).toBe(201);
    expect((await publicSlots(slug, targetDate, targetDate)).slots.map((s) => s.startLocal)).toEqual(['09:00', '11:00', '11:30']);
    expect((await host.client.delete(`${API}/events/${priv.body.id}`)).status).toBe(200);

    // Xóa event bận → trở lại 6 slot
    expect((await host.client.delete(`${API}/events/${ev.body.id}`)).status).toBe(200);
    expect((await publicSlots(slug, targetDate, targetDate)).slots).toHaveLength(6);

    // Recurring event weekly (10:00–10:30 giờ HCM, dtstart = targetDate) chặn slot trên target
    const recIns = await ctx.prisma.$queryRaw<Array<{ id: string }>>`
      INSERT INTO events (calendar_id, created_by, title, is_all_day, start_at, end_at, timezone, rrule, recurrence_dtstart_local, recurrence_tz)
      VALUES (${host.calId}::uuid, ${host.userId}::uuid, 'Họp định kỳ', false,
              ${new Date(localIso(targetDate, '10:00'))}, ${new Date(localIso(targetDate, '10:30'))},
              ${HCM}, 'FREQ=WEEKLY;COUNT=8', ${`${targetDate} 10:00:00`}::timestamp, ${HCM})
      RETURNING id`;
    const recId = recIns[0].id;
    expect((await publicSlots(slug, targetDate, targetDate)).slots.map((s) => s.startLocal)).toEqual(['09:00', '11:00', '11:30']);

    // Exception CANCELLED cho occurrence target → mở lại slot
    const occKey = new Date(localIso(targetDate, '10:00')).toISOString();
    await ctx.prisma.$executeRaw`
      INSERT INTO event_exceptions (event_id, occurrence_key, occurrence_start_at, action, created_by)
      VALUES (${recId}::uuid, ${occKey}, ${new Date(occKey)}, 'CANCELLED'::exception_action, ${host.userId}::uuid)`;
    expect((await publicSlots(slug, targetDate, targetDate)).slots.map((s) => s.startLocal)).toEqual(['09:00', '09:30', '10:00', '10:30', '11:00', '11:30']);
    // Exception MODIFIED sang 11:00–11:30 → chặn 10:30,11:00,11:30
    await ctx.prisma.$executeRaw`
      UPDATE event_exceptions SET action = 'MODIFIED'::exception_action,
        start_at = ${new Date(localIso(targetDate, '11:00'))}, end_at = ${new Date(localIso(targetDate, '11:30'))}
      WHERE event_id = ${recId}::uuid AND occurrence_key = ${occKey}`;
    expect((await publicSlots(slug, targetDate, targetDate)).slots.map((s) => s.startLocal)).toEqual(['09:00', '09:30', '10:00']);
    // Dọn recurring + exception để các bước sau sạch
    await ctx.prisma.$executeRaw`DELETE FROM events WHERE id = ${recId}::uuid`;
    expect((await publicSlots(slug, targetDate, targetDate)).slots).toHaveLength(6);

    // Date override UNAVAILABLE cả ngày → 0 slot
    const unavail = await host.client.post(`${API}/availability/overrides`, { date: targetDate, kind: 'UNAVAILABLE', timezone: HCM, reason: 'Ốm' });
    expect(unavail.status).toBe(201);
    expect((await publicSlots(slug, targetDate, targetDate)).slots).toEqual([]);
    expect((await host.client.delete(`${API}/availability/overrides/${unavail.body.id}`)).status).toBe(200);
    expect((await publicSlots(slug, targetDate, targetDate)).slots).toHaveLength(6);

    // UNAVAILABLE có giờ 09:00–10:00 trừ khoảng rảnh → còn 10:00..11:30
    const cut = await host.client.post(`${API}/availability/overrides`, { date: targetDate, kind: 'UNAVAILABLE', startTime: '09:00', endTime: '10:00', timezone: HCM });
    expect((await publicSlots(slug, targetDate, targetDate)).slots.map((s) => s.startLocal)).toEqual(['10:00', '10:30', '11:00', '11:30']);
    expect((await host.client.delete(`${API}/availability/overrides/${cut.body.id}`)).status).toBe(200);

    // EXTRA_AVAILABLE ngày kế tiếp (không có rule) 14:00–15:00 → 14:00, 14:30
    const extra = await host.client.post(`${API}/availability/overrides`, { date: otherDate, kind: 'EXTRA_AVAILABLE', startTime: '14:00', endTime: '15:00', timezone: HCM });
    expect(extra.status).toBe(201);
    const both = await publicSlots(slug, targetDate, otherDate);
    expect(both.slots.map((s) => s.startLocal)).toEqual(['09:00', '09:30', '10:00', '10:30', '11:00', '11:30', '14:00', '14:30']);
    expect(both.slots.slice(6).every((s) => s.date === otherDate)).toBe(true);
    expect((await host.client.delete(`${API}/availability/overrides/${extra.body.id}`)).status).toBe(200);
    expect((await publicSlots(slug, targetDate, otherDate)).slots).toHaveLength(6);

    // Bookings: ACCEPTED (AUTO) ở 09:00 giữ [08:55, 09:40) → chặn 09:00 & 09:30
    const g1 = guestBody(localIso(targetDate, '09:00'));
    const b1 = await pub().post(`${API}/public/booking/${slug}/book`, g1, idem(`slot-${randomUUID()}`));
    expect(b1.status).toBe(201);
    expect(b1.body.booking.status).toBe('ACCEPTED');
    expect((await publicSlots(slug, targetDate, targetDate)).slots.map((s) => s.startLocal)).toEqual(['10:00', '10:30', '11:00', '11:30']);

    // MANUAL (PENDING) ở 10:00 giữ [09:55, 10:40) → chặn 10:00 & 10:30 → còn 11:00, 11:30
    const manualType = await createType(host.client, {
      slug: uniqueSlug('slot-m'), durationMinutes: 30, bufferBeforeMinutes: 5, bufferAfterMinutes: 10,
      minNoticeMinutes: 30, maxDaysAhead: 60, approvalMode: 'MANUAL', timezone: HCM,
    });
    const b2 = await pub().post(`${API}/public/booking/${manualType.slug}/book`, guestBody(localIso(targetDate, '10:00')), idem(`slot-${randomUUID()}`));
    expect(b2.status).toBe(201);
    expect(b2.body.booking.status).toBe('PENDING');
    expect((await publicSlots(slug, targetDate, targetDate)).slots.map((s) => s.startLocal)).toEqual(['11:00', '11:30']);

    // DECLINED → nhả slot (10:00, 10:30 quay lại)
    const declined = await host.client.post(`${API}/bookings/${b2.body.booking.id}/decline`, { reason: 'Không rảnh' });
    expect(declined.status).toBe(200);
    expect(declined.body.status).toBe('DECLINED');
    expect((await publicSlots(slug, targetDate, targetDate)).slots.map((s) => s.startLocal)).toEqual(['10:00', '10:30', '11:00', '11:30']);

    // CANCELLED (hủy booking ACCEPTED) → nhả slot 09:00, 09:30
    expect((await host.client.post(`${API}/bookings/${b1.body.booking.id}/cancel`, { reason: 'Hủy' })).status).toBe(200);
    expect((await publicSlots(slug, targetDate, targetDate)).slots.map((s) => s.startLocal)).toEqual(['09:00', '09:30', '10:00', '10:30', '11:00', '11:30']);

    // EXPIRED (đặt MANUAL ở 09:00, force hết hạn rồi set status EXPIRED qua helper) → không chặn slot
    const b3 = await pub().post(`${API}/public/booking/${manualType.slug}/book`, guestBody(localIso(targetDate, '09:00')), idem(`slot-${randomUUID()}`));
    expect(b3.status).toBe(201);
    expect((await publicSlots(slug, targetDate, targetDate)).slots.map((s) => s.startLocal)).toEqual(['10:00', '10:30', '11:00', '11:30']);
    await ctx.prisma.$executeRaw`UPDATE bookings SET expires_at = now() - interval '1 minute' WHERE id = ${b3.body.booking.id}::uuid`;
    await expirePendingBookings(ctx.prisma);
    expect((await publicSlots(slug, targetDate, targetDate)).slots.map((s) => s.startLocal)).toEqual(['09:00', '09:30', '10:00', '10:30', '11:00', '11:30']);
  });
});

// ============================================================================================
// 4) Public booking creation
// ============================================================================================
describe('4) Tạo booking công khai: AUTO/MANUAL, email, thông báo host, idempotency, lỗi slot', () => {
  it('AUTO → ACCEPTED + manageToken; MANUAL → PENDING + expiresAt; email outbox + manage link; notification host; idempotency replay/conflict; thiếu header 400; slot lỗi 422', async () => {
    const host = await setupHost('book-host');
    const target = hcmDay(14, true);
    const targetDate = isoDate(target);
    const tz = 'Asia/Ho_Chi_Minh';
    await setRules(host.client, [{ dayOfWeek: jsDow(target), startTime: '09:00', endTime: '12:00', timezone: tz }]);

    const autoType = await createType(host.client, {
      slug: uniqueSlug('auto'), name: 'Tư vấn nhanh', durationMinutes: 30, minNoticeMinutes: 30, maxDaysAhead: 60,
      approvalMode: 'AUTO', timezone: tz, locationText: 'Online', meetingUrl: 'https://meet.example.com/abc',
    });
    const manualType = await createType(host.client, {
      slug: uniqueSlug('manual'), name: 'Tư vấn duyệt tay', durationMinutes: 30, minNoticeMinutes: 30, maxDaysAhead: 60,
      approvalMode: 'MANUAL', timezone: tz,
    });

    // ---- AUTO
    const startAuto = localIso(targetDate, '09:00');
    const gEmail = `guest-${randomUUID().slice(0, 8)}@test.local`;
    const key = `auto-${randomUUID()}`;
    const bodyAuto = guestBody(startAuto, { guestEmail: gEmail });
    const created = await pub().post(`${API}/public/booking/${autoType.slug}/book`, bodyAuto, idem(key));
    expect(created.status).toBe(201);
    expect(created.body.idempotentReplay).toBe(false);
    const dto = created.body.booking;
    expect(dto).toMatchObject({
      bookingTypeId: autoType.id,
      bookingTypeName: 'Tư vấn nhanh',
      hostId: host.userId,
      guestName: bodyAuto.guestName,
      guestEmail: gEmail,
      guestPhone: '0901234567',
      guestTimezone: tz,
      startAt: startAuto,
      endAt: new Date(new Date(startAuto).getTime() + 30 * 60_000).toISOString(),
      status: 'ACCEPTED',
      proposedStartAt: null,
      proposedEndAt: null,
      proposedBy: null,
      statusReason: null,
      expiresAt: null,
      guestMessage: 'Xin chào host',
      cancelledAt: null,
      cancelledBy: null,
    });
    expect(dto.guestTokenHash).toBeUndefined();
    const rawToken = created.body.manageToken as string;
    expect(typeof rawToken).toBe('string');
    expect(rawToken.length).toBeGreaterThanOrEqual(40);
    expect(created.body.manageUrl).toBe(`http://localhost:3000/booking/manage/${rawToken}`);

    // DB lưu hash SHA-256 của token gốc, không lưu token gốc
    const dbRow = await ctx.prisma.$queryRaw<Array<{ guest_token_hash: string; idempotency_key: string }>>`
      SELECT guest_token_hash, idempotency_key FROM bookings WHERE id = ${dto.id}::uuid`;
    expect(dbRow[0].guest_token_hash).not.toBe(rawToken);
    expect(dbRow[0].guest_token_hash).toHaveLength(64);
    expect(dbRow[0].idempotency_key).toBe(key);

    // Email outbox cho guest có link quản lý với token gốc
    const outbox = await readOutbox(ctx);
    const guestMails = mailsTo(outbox, gEmail);
    expect(guestMails.length).toBeGreaterThanOrEqual(1);
    const mail = guestMails[0];
    expect(mail.subject).toContain('Đã xác nhận lịch hẹn');
    expect(mail.text).toContain(`http://localhost:3000/booking/manage/${rawToken}`);
    expect(mail.html).toContain(`/booking/manage/${rawToken}`);

    // Thông báo in-app cho host: BOOKING_ACCEPTED, data.bookingId
    const notifs = await hostNotifications(host.client);
    const nAcc = notifs.find((n) => n.type === 'BOOKING_ACCEPTED' && n.data.bookingId === dto.id);
    expect(nAcc).toBeTruthy();
    expect(nAcc!.body).toContain(bodyAuto.guestName);
    expect(nAcc!.data.url).toBe('/bookings');

    // ---- Idempotency: cùng key + cùng payload → 200 replay, manageToken null, chỉ 1 row
    const replay = await pub().post(`${API}/public/booking/${autoType.slug}/book`, bodyAuto, idem(key));
    expect(replay.status).toBe(200);
    expect(replay.body).toMatchObject({ idempotentReplay: true, manageToken: null, manageUrl: null });
    expect(replay.body.booking.id).toBe(dto.id);
    const countRows = await ctx.prisma.$queryRaw<Array<{ c: bigint }>>`
      SELECT count(*)::int AS c FROM bookings WHERE booking_type_id = ${autoType.id}::uuid AND idempotency_key = ${key}`;
    expect(Number(countRows[0].c)).toBe(1);

    // Cùng key + payload khác (startAt khác) → 409 IDEMPOTENCY_CONFLICT
    expectError(
      await pub().post(`${API}/public/booking/${autoType.slug}/book`, { ...bodyAuto, startAt: localIso(targetDate, '09:30') }, idem(key)),
      409,
      'IDEMPOTENCY_CONFLICT',
    );
    // Cùng key + email khác → 409
    expectError(
      await pub().post(`${API}/public/booking/${autoType.slug}/book`, { ...bodyAuto, guestEmail: `x-${randomUUID().slice(0, 8)}@test.local` }, idem(key)),
      409,
      'IDEMPOTENCY_CONFLICT',
    );

    // ---- Thiếu / sai Idempotency-Key → 400 với issues path 'Idempotency-Key'
    const missing = await pub().post(`${API}/public/booking/${autoType.slug}/book`, guestBody(localIso(targetDate, '09:30')));
    expectError(missing, 400, 'VALIDATION_ERROR');
    expect(missing.body.error.details.issues[0].path).toBe('Idempotency-Key');
    const shortKey = await pub().post(`${API}/public/booking/${autoType.slug}/book`, guestBody(localIso(targetDate, '09:30')), idem('short'));
    expectError(shortKey, 400, 'VALIDATION_ERROR');
    expect(shortKey.body.error.details.issues[0].path).toBe('Idempotency-Key');

    // ---- MANUAL → PENDING + expiresAt = min(startAt, now+24h) = now+24h (vì start 14 ngày sau)
    const mEmail = `guest-${randomUUID().slice(0, 8)}@test.local`;
    const before = Date.now();
    const createdManual = await pub().post(`${API}/public/booking/${manualType.slug}/book`, guestBody(localIso(targetDate, '10:00'), { guestEmail: mEmail }), idem(`man-${randomUUID()}`));
    const after = Date.now();
    expect(createdManual.status).toBe(201);
    const mDto = createdManual.body.booking;
    expect(mDto.status).toBe('PENDING');
    expect(mDto.expiresAt).toBeTruthy();
    const expMs = new Date(mDto.expiresAt).getTime();
    expect(expMs).toBeGreaterThanOrEqual(before + 24 * 3600_000 - 2000);
    expect(expMs).toBeLessThanOrEqual(after + 24 * 3600_000 + 2000);
    expect(createdManual.body.manageToken).toBeTruthy();
    const mOutbox = mailsTo(await readOutbox(ctx), mEmail);
    expect(mOutbox[0].subject).toContain('Đã nhận yêu cầu đặt lịch');
    expect(mOutbox[0].text).toContain(`/booking/manage/${createdManual.body.manageToken}`);
    const notifs2 = await hostNotifications(host.client);
    const nPend = notifs2.find((n) => n.type === 'BOOKING_PENDING' && n.data.bookingId === mDto.id);
    expect(nPend).toBeTruthy();
    expect(nPend!.body).toContain('Nguyễn Văn Khách');

    // ---- Lỗi slot (AUTO):
    // Không nằm trên lưới (09:15) → 422 SLOT_OUTSIDE_AVAILABILITY
    const offGrid = await pub().post(`${API}/public/booking/${autoType.slug}/book`, guestBody(localIso(targetDate, '09:15')), idem(`err-${randomUUID()}`));
    expectError(offGrid, 422, 'SLOT_OUTSIDE_AVAILABILITY');
    // Ngoài giờ rảnh (13:00) → 422 SLOT_OUTSIDE_AVAILABILITY
    const outAvail = await pub().post(`${API}/public/booking/${autoType.slug}/book`, guestBody(localIso(targetDate, '13:00')), idem(`err-${randomUUID()}`));
    expectError(outAvail, 422, 'SLOT_OUTSIDE_AVAILABILITY');
    // Sai ngày (không có rule) → 422 SLOT_OUTSIDE_AVAILABILITY
    const otherDay = await pub().post(`${API}/public/booking/${autoType.slug}/book`, guestBody(localIso(isoDate(target.plus({ days: 1 })), '09:00')), idem(`err-${randomUUID()}`));
    expectError(otherDay, 422, 'SLOT_OUTSIDE_AVAILABILITY');
    // Slot đã bị chiếm (09:00 ACCEPTED, 10:00 PENDING) → 409 SLOT_TAKEN
    expectError(
      await pub().post(`${API}/public/booking/${autoType.slug}/book`, guestBody(localIso(targetDate, '09:00')), idem(`err-${randomUUID()}`)),
      409,
      'SLOT_TAKEN',
    );

    // TOO_SOON: minNotice 100000 phút, rule cho ngày mai 09:00–12:00
    const soonType = await createType(host.client, {
      slug: uniqueSlug('soon'), durationMinutes: 30, minNoticeMinutes: 100000, maxDaysAhead: 365, approvalMode: 'AUTO', timezone: tz,
    });
    const tomorrow = hcmDay(1);
    await setRules(host.client, [
      { dayOfWeek: jsDow(target), startTime: '09:00', endTime: '12:00', timezone: tz },
      { dayOfWeek: jsDow(tomorrow), startTime: '09:00', endTime: '12:00', timezone: tz },
    ]);
    const tooSoon = await pub().post(`${API}/public/booking/${soonType.slug}/book`, guestBody(localIso(isoDate(tomorrow), '09:00')), idem(`err-${randomUUID()}`));
    expectError(tooSoon, 422, 'TOO_SOON');

    // TOO_FAR: maxDaysAhead 1, đặt ở ngày target (14 ngày tới)
    const farType = await createType(host.client, {
      slug: uniqueSlug('far'), durationMinutes: 30, minNoticeMinutes: 0, maxDaysAhead: 1, approvalMode: 'AUTO', timezone: tz,
    });
    const tooFar = await pub().post(`${API}/public/booking/${farType.slug}/book`, guestBody(localIso(targetDate, '11:30')), idem(`err-${randomUUID()}`));
    expectError(tooFar, 422, 'TOO_FAR');

    // Past: minNotice 0, rule mọi ngày 09:00–12:00 → hôm qua 09:00 → 422
    const pastType = await createType(host.client, {
      slug: uniqueSlug('past'), durationMinutes: 30, minNoticeMinutes: 0, maxDaysAhead: 60, approvalMode: 'AUTO', timezone: tz,
    });
    await setRules(host.client, Array.from({ length: 7 }, (_, d) => ({ dayOfWeek: d, startTime: '09:00', endTime: '12:00', timezone: tz })));
    const yesterday = hcmDay(-1);
    const past = await pub().post(`${API}/public/booking/${pastType.slug}/book`, guestBody(localIso(isoDate(yesterday), '09:00')), idem(`err-${randomUUID()}`));
    expect(past.status).toBe(422);
    expect(['TOO_SOON', 'SLOT_OUTSIDE_AVAILABILITY']).toContain(past.body.error.code);

    // Public type info + slug lạ 404 + type inactive 404
    const info = await pub().get(`${API}/public/booking/${autoType.slug.toUpperCase()}`);
    expect(info.status).toBe(200);
    expect(info.body).toMatchObject({
      slug: autoType.slug, name: 'Tư vấn nhanh', durationMinutes: 30, bufferBeforeMinutes: 0, bufferAfterMinutes: 0,
      minNoticeMinutes: 30, maxDaysAhead: 60, approvalMode: 'AUTO', timezone: tz, locationText: 'Online',
      meetingUrl: 'https://meet.example.com/abc', color: null, hostDisplayName: 'Test book-host',
    });
    expectError(await pub().get(`${API}/public/booking/${uniqueSlug('nope')}`), 404, 'NOT_FOUND');
    expectError(await pub().get(`${API}/public/booking/${autoType.slug}/slots?from=${isoDate(target)}&to=${isoDate(yesterday)}&tz=${tz}`), 400, 'VALIDATION_ERROR');
    expectError(await pub().get(`${API}/public/booking/${autoType.slug}/slots?from=${isoDate(target)}&to=${isoDate(target)}&tz=Not/AZone`), 400, 'VALIDATION_ERROR');

    // Inactive → public 404
    await host.client.patch(`${API}/booking-types/${autoType.id}`, { isActive: false });
    expectError(await pub().get(`${API}/public/booking/${autoType.slug}`), 404, 'NOT_FOUND');
    expectError(await pub().post(`${API}/public/booking/${autoType.slug}/book`, guestBody(localIso(targetDate, '11:00')), idem(`err-${randomUUID()}`)), 404, 'NOT_FOUND');
  });
});

// ============================================================================================
// 5) Concurrency
// ============================================================================================
describe('5) Đồng thời: 20 request song song cùng slot → đúng 1 thành công, 19 SLOT_TAKEN', () => {
  it('20 POST /public/booking/:slug/book song song (Idempotency-Key khác nhau, cùng startAt)', async () => {
    const host = await setupHost('race-host');
    const target = hcmDay(15, true);
    const targetDate = isoDate(target);
    await setRules(host.client, [{ dayOfWeek: jsDow(target), startTime: '09:00', endTime: '12:00', timezone: HCM }]);
    const type = await createType(host.client, {
      slug: uniqueSlug('race'), durationMinutes: 30, minNoticeMinutes: 30, maxDaysAhead: 60, approvalMode: 'AUTO', timezone: HCM,
      bufferBeforeMinutes: 0, bufferAfterMinutes: 0,
    });
    const startAt = localIso(targetDate, '09:00');
    const client = pub();
    const requests = Array.from({ length: 20 }, (_, i) =>
      client.post(
        `${API}/public/booking/${type.slug}/book`,
        guestBody(startAt, { guestEmail: `racer-${i}-${randomUUID().slice(0, 6)}@test.local` }),
        { 'Idempotency-Key': `race-key-${randomUUID()}` },
      ),
    );
    const results = await Promise.all(requests);
    const created = results.filter((r) => r.status === 201);
    const conflicts = results.filter((r) => r.status === 409);
    expect(created).toHaveLength(1);
    expect(conflicts).toHaveLength(19);
    for (const r of conflicts) {
      expect(r.body.error.code).toBe('SLOT_TAKEN');
    }
    const rows = await ctx.prisma.$queryRaw<Array<{ c: number }>>`
      SELECT count(*)::int AS c FROM bookings
      WHERE host_id = ${host.userId}::uuid AND start_at = ${new Date(startAt)} AND status IN ('PENDING', 'ACCEPTED')`;
    expect(Number(rows[0].c)).toBe(1);
    // Chỉ 1 booking tổng cộng cho slot đó
    const all = await ctx.prisma.$queryRaw<Array<{ c: number }>>`
      SELECT count(*)::int AS c FROM bookings WHERE host_id = ${host.userId}::uuid AND start_at = ${new Date(startAt)}`;
    expect(Number(all[0].c)).toBe(1);
  }, 60000);
});

// ============================================================================================
// 6) Workflow
// ============================================================================================
describe('6) Workflow host/guest: list/detail, decline, propose, accept/decline proposal, cancel, reschedule, lỗi trạng thái & token', () => {
  it('luồng đầy đủ', async () => {
    const host = await setupHost('wf-host');
    const stranger = await setupHost('wf-stranger');
    const target = hcmDay(14, true);
    const targetDate = isoDate(target);
    const nextDate = isoDate(target.plus({ days: 1 }));
    await setRules(host.client, Array.from({ length: 7 }, (_, d) => ({ dayOfWeek: d, startTime: '09:00', endTime: '12:00', timezone: HCM })));

    const manualType = await createType(host.client, {
      slug: uniqueSlug('wf-m'), name: 'Họp duyệt', durationMinutes: 30, minNoticeMinutes: 30, maxDaysAhead: 60,
      approvalMode: 'MANUAL', timezone: HCM, bufferBeforeMinutes: 0, bufferAfterMinutes: 0,
    });
    const autoType = await createType(host.client, {
      slug: uniqueSlug('wf-a'), name: 'Họp tự động', durationMinutes: 30, minNoticeMinutes: 30, maxDaysAhead: 60,
      approvalMode: 'AUTO', timezone: HCM, bufferBeforeMinutes: 0, bufferAfterMinutes: 0,
    });

    const book = async (type: any, dateStr: string, hhmm: string, extra: Record<string, unknown> = {}) => {
      const res = await pub().post(`${API}/public/booking/${type.slug}/book`, guestBody(localIso(dateStr, hhmm), extra), idem(`wf-${randomUUID()}`));
      if (res.status !== 201) throw new Error(`book failed: ${res.status} ${JSON.stringify(res.body)}`);
      return res.body as { booking: Record<string, any>; manageToken: string; manageUrl: string };
    };

    // ---- Book1 MANUAL 09:00 → host list/detail; stranger 404
    const b1 = await book(manualType, targetDate, '09:00');
    expect(b1.booking.status).toBe('PENDING');

    const list = await host.client.get(`${API}/bookings?status=PENDING&bookingTypeId=${manualType.id}&from=${encodeURIComponent(localIso(targetDate, '00:00'))}&to=${encodeURIComponent(localIso(nextDate, '00:00'))}`);
    expect(list.status).toBe(200);
    expect(list.body.items.map((i: { id: string }) => i.id)).toEqual([b1.booking.id]);
    expect(list.body.items[0].bookingTypeName).toBe('Họp duyệt');
    expect(list.body.nextCursor).toBeNull();
    const detail = await host.client.get(`${API}/bookings/${b1.booking.id}`);
    expect(detail.status).toBe(200);
    expect(detail.body).toMatchObject({ id: b1.booking.id, status: 'PENDING' });
    expect(detail.body).not.toHaveProperty('guestTokenHash');
    expect(detail.body).not.toHaveProperty('guest_token_hash');
    expect(detail.body).not.toHaveProperty('idempotencyKey');
    // Lọc status khác → rỗng; lọc from/to loại trừ
    expect((await host.client.get(`${API}/bookings?status=ACCEPTED`)).body.items.some((i: { id: string }) => i.id === b1.booking.id)).toBe(false);
    expect((await host.client.get(`${API}/bookings?from=${encodeURIComponent(localIso(nextDate, '00:00'))}`)).body.items.some((i: { id: string }) => i.id === b1.booking.id)).toBe(false);

    // Stranger không thấy/sửa booking của host → 404
    expectError(await stranger.client.get(`${API}/bookings/${b1.booking.id}`), 404, 'NOT_FOUND');
    expectError(await stranger.client.post(`${API}/bookings/${b1.booking.id}/accept`), 404, 'NOT_FOUND');
    expectError(await stranger.client.post(`${API}/bookings/${b1.booking.id}/decline`, {}), 404, 'NOT_FOUND');
    expectError(await stranger.client.post(`${API}/bookings/${b1.booking.id}/cancel`, {}), 404, 'NOT_FOUND');
    expectError(await stranger.client.post(`${API}/bookings/${b1.booking.id}/propose-time`, { startAt: localIso(targetDate, '10:00'), reason: 'x' }), 404, 'NOT_FOUND');
    expect((await stranger.client.get(`${API}/bookings`)).body.items).toEqual([]);
    // Chưa đăng nhập → 401
    expectError(await makeClient(ctx).get(`${API}/bookings`), 401, 'UNAUTHENTICATED');

    // ---- Host decline booking1 → DECLINED + email; accept từ DECLINED → 422 INVALID_STATE
    const declined = await host.client.post(`${API}/bookings/${b1.booking.id}/decline`, { reason: 'Trùng lịch' });
    expect(declined.status).toBe(200);
    expect(declined.body).toMatchObject({ status: 'DECLINED', statusReason: 'Trùng lịch', expiresAt: null, proposedStartAt: null });
    expect(declined.body.respondedAt).toBeTruthy();
    const g1Mails = mailsTo(await readOutbox(ctx), b1.booking.guestEmail);
    expect(g1Mails[0].subject).toContain('bị từ chối');
    expect(g1Mails[0].text).toContain('Trùng lịch');
    expectError(await host.client.post(`${API}/bookings/${b1.booking.id}/accept`), 422, 'INVALID_STATE');
    expectError(await host.client.post(`${API}/bookings/${b1.booking.id}/decline`, {}), 422, 'INVALID_STATE');
    expectError(await host.client.post(`${API}/bookings/${b1.booking.id}/cancel`, {}), 422, 'INVALID_STATE');
    expectError(await host.client.post(`${API}/bookings/${b1.booking.id}/propose-time`, { startAt: localIso(targetDate, '10:00'), reason: 'x' }), 422, 'INVALID_STATE');

    // ---- Book2 MANUAL 10:00 → host propose 11:00 → guest accept proposal → ACCEPTED
    const b2 = await book(manualType, targetDate, '10:00');
    const propose1 = await host.client.post(`${API}/bookings/${b2.booking.id}/propose-time`, {
      startAt: localIso(targetDate, '11:00'), reason: 'Dời sang 11h',
    });
    expect(propose1.status).toBe(200);
    expect(propose1.body).toMatchObject({
      status: 'PROPOSE_NEW_TIME',
      proposedStartAt: localIso(targetDate, '11:00'),
      proposedEndAt: localIso(targetDate, '11:30'),
      proposedBy: 'HOST',
      statusReason: 'Dời sang 11h',
      expiresAt: null,
      startAt: localIso(targetDate, '10:00'),
    });
    expect(propose1.body.respondedAt).toBeTruthy();
    // Email guest có link quản lý (JWT đã ký) + giờ đề xuất
    const g2Mails = mailsTo(await readOutbox(ctx), b2.booking.guestEmail);
    const propMail = g2Mails.find((m) => m.subject.includes('đề xuất giờ mới'));
    expect(propMail).toBeTruthy();
    const linkMatch = /\/booking\/manage\/([A-Za-z0-9_.-]+)/.exec(propMail!.text);
    expect(linkMatch).toBeTruthy();
    const signedToken = linkMatch![1];
    expect(signedToken.split('.').length).toBe(3);
    expect(signedToken.length).toBeLessThanOrEqual(256);

    // Token JWT đã ký dùng được cho các endpoint guest (xem booking + booking type)
    const guestViewJwt = await pub().get(`${API}/public/booking/${signedToken}`);
    expect(guestViewJwt.status).toBe(200);
    expect(guestViewJwt.body.booking.id).toBe(b2.booking.id);
    expect(guestViewJwt.body.bookingType).toMatchObject({
      name: 'Họp duyệt', durationMinutes: 30, timezone: HCM, locationText: null, meetingUrl: null, hostDisplayName: 'Test wf-host',
    });
    // Token gốc cũng xem được
    const guestViewRaw = await pub().get(`${API}/public/booking/${b2.manageToken}`);
    expect(guestViewRaw.status).toBe(200);
    expect(guestViewRaw.body.booking.id).toBe(b2.booking.id);

    // Token sai → 404; token quá ngắn ở endpoint có schema → 400
    expectError(await pub().get(`${API}/public/booking/${'x'.repeat(40)}`), 404, 'NOT_FOUND');
    expectError(await pub().get(`${API}/public/booking/abc`), 404, 'NOT_FOUND');
    expectError(await pub().post(`${API}/public/booking/abc/cancel`, {}), 400, 'VALIDATION_ERROR');

    // Guest accept proposal (dùng JWT token) → ACCEPTED
    const acceptProp = await pub().post(`${API}/public/booking/${signedToken}/proposal/accept`);
    expect(acceptProp.status).toBe(200);
    expect(acceptProp.body.booking).toMatchObject({
      status: 'ACCEPTED',
      startAt: localIso(targetDate, '11:00'),
      endAt: localIso(targetDate, '11:30'),
      proposedStartAt: null, proposedEndAt: null, proposedBy: null,
      statusReason: null, expiresAt: null,
    });
    expect(acceptProp.body.booking.respondedAt).toBeTruthy();
    const g2After = mailsTo(await readOutbox(ctx), b2.booking.guestEmail);
    expect(g2After.some((m) => m.subject.includes('Đã xác nhận lịch hẹn'))).toBe(true);
    const n2 = await hostNotifications(host.client);
    expect(n2.some((n) => n.type === 'BOOKING_ACCEPTED' && n.data.bookingId === b2.booking.id && n.title === 'Khách đã chấp nhận giờ đề xuất')).toBe(true);
    // Slot 11:00 đã bị chiếm → public slots không còn 11:00
    expect((await publicSlots(autoType.slug, targetDate, targetDate)).slots.map((s) => s.startLocal)).not.toContain('11:00');
    expect((await publicSlots(manualType.slug, targetDate, targetDate)).slots.map((s) => s.startLocal)).toEqual(['09:00', '09:30', '10:00', '10:30', '11:30']);

    // ---- Book3 MANUAL 10:30 → propose 09:30 → guest decline proposal → CANCELLED
    const b3 = await book(manualType, targetDate, '10:30');
    const propose2 = await host.client.post(`${API}/bookings/${b3.booking.id}/propose-time`, { startAt: localIso(targetDate, '09:30'), reason: 'Sang 9h30' });
    expect(propose2.status).toBe(200);
    expect(propose2.body.status).toBe('PROPOSE_NEW_TIME');
    const declineProp = await pub().post(`${API}/public/booking/${b3.manageToken}/proposal/decline`, { reason: 'Không kịp' });
    expect(declineProp.status).toBe(200);
    expect(declineProp.body.booking).toMatchObject({
      status: 'CANCELLED', cancelledBy: 'GUEST', statusReason: 'Không kịp',
      proposedStartAt: null, proposedEndAt: null, proposedBy: null, expiresAt: null,
    });
    expect(declineProp.body.booking.cancelledAt).toBeTruthy();
    const n3 = await hostNotifications(host.client);
    expect(n3.some((n) => n.type === 'BOOKING_CANCELLED' && n.data.bookingId === b3.booking.id)).toBe(true);
    const g3Mails = mailsTo(await readOutbox(ctx), b3.booking.guestEmail);
    expect(g3Mails.some((m) => m.text.includes('từ chối giờ đề xuất'))).toBe(true);
    expectError(await pub().post(`${API}/public/booking/${b3.manageToken}/proposal/accept`), 422, 'INVALID_STATE');
    expectError(await pub().post(`${API}/public/booking/${b3.manageToken}/proposal/decline`, {}), 422, 'INVALID_STATE');
    expectError(await pub().post(`${API}/public/booking/${b3.manageToken}/cancel`, {}), 422, 'INVALID_STATE');
    expectError(await pub().post(`${API}/public/booking/${b3.manageToken}/reschedule`, { startAt: localIso(targetDate, '09:00') }), 422, 'INVALID_STATE');

    // ---- Book4 AUTO 10:00 → guest cancel → CANCELLED (host notified)
    const b4 = await book(autoType, targetDate, '10:00');
    expect(b4.booking.status).toBe('ACCEPTED');
    const gCancel = await pub().post(`${API}/public/booking/${b4.manageToken}/cancel`, { reason: 'Có việc đột xuất' });
    expect(gCancel.status).toBe(200);
    expect(gCancel.body.booking).toMatchObject({ status: 'CANCELLED', cancelledBy: 'GUEST', statusReason: 'Có việc đột xuất', expiresAt: null });
    const n4 = await hostNotifications(host.client);
    expect(n4.some((n) => n.type === 'BOOKING_CANCELLED' && n.data.bookingId === b4.booking.id && n.title === 'Khách đã hủy lịch hẹn')).toBe(true);
    expectError(await pub().post(`${API}/public/booking/${b4.manageToken}/cancel`, {}), 422, 'INVALID_STATE');
    // Cancel booking đã hủy từ host → 422
    expectError(await host.client.post(`${API}/bookings/${b4.booking.id}/cancel`, {}), 422, 'INVALID_STATE');
    // Cancel booking ACCEPTED từ host → 200
    const b4b = await book(autoType, targetDate, '10:00');
    const hCancel = await host.client.post(`${API}/bookings/${b4b.booking.id}/cancel`, { reason: 'Host bận' });
    expect(hCancel.status).toBe(200);
    expect(hCancel.body).toMatchObject({ status: 'CANCELLED', cancelledBy: 'HOST', statusReason: 'Host bận' });
    expect(mailsTo(await readOutbox(ctx), b4b.booking.guestEmail).some((m) => m.subject.includes('đã bị hủy'))).toBe(true);

    // ---- Reschedule: Book5 AUTO 09:00 → đổi sang 10:00 → slot cũ 09:00 mở lại, slot mới 10:00 mất
    const b5 = await book(autoType, targetDate, '09:00');
    expect((await publicSlots(autoType.slug, targetDate, targetDate)).slots.map((s) => s.startLocal)).toEqual(['09:30', '10:00', '10:30', '11:30']);
    const resched = await pub().post(`${API}/public/booking/${b5.manageToken}/reschedule`, { startAt: localIso(targetDate, '10:00') });
    expect(resched.status).toBe(200);
    expect(resched.body.booking).toMatchObject({
      status: 'ACCEPTED',
      startAt: localIso(targetDate, '10:00'),
      endAt: localIso(targetDate, '10:30'),
    });
    const afterResched = await publicSlots(autoType.slug, targetDate, targetDate);
    expect(afterResched.slots.map((s) => s.startLocal)).toEqual(['09:00', '09:30', '10:30', '11:30']);
    const b5Mails = mailsTo(await readOutbox(ctx), b5.booking.guestEmail);
    expect(b5Mails.some((m) => m.subject.includes('Đã đổi giờ hẹn') && m.text.includes(`/booking/manage/${b5.manageToken}`))).toBe(true);
    const n5 = await hostNotifications(host.client);
    expect(n5.some((n) => n.type === 'BOOKING_ACCEPTED' && n.data.bookingId === b5.booking.id && n.title === 'Khách đổi giờ hẹn')).toBe(true);

    // Reschedule tới slot đã chiếm (11:00 của b2, 11:30? chọn 11:00) → 409 SLOT_TAKEN
    expectError(
      await pub().post(`${API}/public/booking/${b5.manageToken}/reschedule`, { startAt: localIso(targetDate, '11:00') }),
      409,
      'SLOT_TAKEN',
    );
    // Reschedule tới slot ngoài lưới → 422
    expectError(
      await pub().post(`${API}/public/booking/${b5.manageToken}/reschedule`, { startAt: localIso(targetDate, '09:15') }),
      422,
      'SLOT_OUTSIDE_AVAILABILITY',
    );
    // Reschedule booking PENDING (MANUAL) sang ngày khác → vẫn PENDING, expiresAt tính lại
    const b6 = await book(manualType, targetDate, '09:00');
    const reschedP = await pub().post(`${API}/public/booking/${b6.manageToken}/reschedule`, { startAt: localIso(nextDate, '09:00') });
    expect(reschedP.status).toBe(200);
    expect(reschedP.body.booking).toMatchObject({ status: 'PENDING', startAt: localIso(nextDate, '09:00') });
    expect(reschedP.body.booking.expiresAt).toBeTruthy();
    // Host propose-time lỗi slot: ra ngoài lưới → 422; too far? dùng giờ hợp lệ khác
    expectError(await host.client.post(`${API}/bookings/${b6.booking.id}/propose-time`, { startAt: localIso(nextDate, '09:15'), reason: 'x' }), 422, 'SLOT_OUTSIDE_AVAILABILITY');
    expectError(await host.client.post(`${API}/bookings/${b6.booking.id}/propose-time`, { startAt: localIso(nextDate, '13:00'), reason: 'x' }), 422, 'SLOT_OUTSIDE_AVAILABILITY');

    // ---- Host accept PENDING nhưng slot bị event chiếm → 409 SLOT_TAKEN
    const b7 = await book(manualType, nextDate, '10:00');
    const hostEv = await host.client.post(`${API}/events`, {
      calendarId: host.calId, title: 'Đột xuất', isAllDay: false,
      startAt: localIso(nextDate, '10:00'), endAt: localIso(nextDate, '10:30'), timezone: HCM,
    });
    expect(hostEv.status).toBe(201);
    expectError(await host.client.post(`${API}/bookings/${b7.booking.id}/accept`), 409, 'SLOT_TAKEN');
    // Booking vẫn PENDING sau khi accept thất bại
    expect((await host.client.get(`${API}/bookings/${b7.booking.id}`)).body.status).toBe('PENDING');
    // Xóa event → accept thành công
    expect((await host.client.delete(`${API}/events/${hostEv.body.id}`)).status).toBe(200);
    const accepted7 = await host.client.post(`${API}/bookings/${b7.booking.id}/accept`);
    expect(accepted7.status).toBe(200);
    expect(accepted7.body).toMatchObject({ status: 'ACCEPTED', expiresAt: null, statusReason: null });
    expect(accepted7.body.respondedAt).toBeTruthy();
    expect(mailsTo(await readOutbox(ctx), b7.booking.guestEmail).some((m) => m.subject.includes('Đã xác nhận lịch hẹn'))).toBe(true);
    // Accept lại booking đã ACCEPTED → 422; propose/decline trên ACCEPTED → 422
    expectError(await host.client.post(`${API}/bookings/${b7.booking.id}/accept`), 422, 'INVALID_STATE');
    expectError(await host.client.post(`${API}/bookings/${b7.booking.id}/propose-time`, { startAt: localIso(nextDate, '10:30'), reason: 'x' }), 422, 'INVALID_STATE');
    // Guest proposal accept/decline trên booking PENDING → 422
    const b8 = await book(manualType, nextDate, '11:00');
    expectError(await pub().post(`${API}/public/booking/${b8.manageToken}/proposal/accept`), 422, 'INVALID_STATE');
    expectError(await pub().post(`${API}/public/booking/${b8.manageToken}/proposal/decline`, {}), 422, 'INVALID_STATE');
    // Guest reschedule PENDING → 200 (vẫn PENDING)
    const resched8 = await pub().post(`${API}/public/booking/${b8.manageToken}/reschedule`, { startAt: localIso(nextDate, '11:30') });
    expect(resched8.status).toBe(200);
    expect(resched8.body.booking.status).toBe('PENDING');
    expect(resched8.body.booking.startAt).toBe(localIso(nextDate, '11:30'));

    // Host propose vào slot đã bị booking ACCEPTED khác chiếm → 409 SLOT_TAKEN
    const proposeBusy = await host.client.post(`${API}/bookings/${b8.booking.id}/propose-time`, { startAt: localIso(targetDate, '11:00'), reason: 'x' });
    expectError(proposeBusy, 409, 'SLOT_TAKEN');

    // Phân trang list bookings limit=1
    const allList = await host.client.get(`${API}/bookings?limit=100`);
    expect(allList.body.items.length).toBeGreaterThanOrEqual(8);
    const p1 = await host.client.get(`${API}/bookings?limit=2`);
    expect(p1.body.items).toHaveLength(2);
    expect(p1.body.nextCursor).toBeTruthy();
    const p2 = await host.client.get(`${API}/bookings?limit=2&cursor=${encodeURIComponent(p1.body.nextCursor)}`);
    expect(p2.body.items).toHaveLength(2);
    expect(new Set([...p1.body.items, ...p2.body.items].map((i: { id: string }) => i.id)).size).toBe(4);
  }, 60000);
});

// ============================================================================================
// 7) Expiry helper
// ============================================================================================
describe('7) expirePendingBookings: PENDING hết hạn → EXPIRED và nhả slot', () => {
  it('force expires_at quá khứ, chạy helper → EXPIRED, expiresAt null, slot trống lại', async () => {
    const host = await setupHost('exp-host');
    const target = hcmDay(16, true);
    const targetDate = isoDate(target);
    await setRules(host.client, [{ dayOfWeek: jsDow(target), startTime: '09:00', endTime: '12:00', timezone: HCM }]);
    const type = await createType(host.client, {
      slug: uniqueSlug('exp'), durationMinutes: 30, minNoticeMinutes: 30, maxDaysAhead: 60, approvalMode: 'MANUAL', timezone: HCM,
      bufferBeforeMinutes: 0, bufferAfterMinutes: 0,
    });
    const b = await pub().post(`${API}/public/booking/${type.slug}/book`, guestBody(localIso(targetDate, '09:00')), idem(`exp-${randomUUID()}`));
    expect(b.status).toBe(201);
    expect(b.body.booking.status).toBe('PENDING');
    const id = b.body.booking.id as string;
    expect((await publicSlots(type.slug, targetDate, targetDate)).slots.map((s) => s.startLocal)).not.toContain('09:00');

    // Chưa hết hạn → helper không đổi gì
    await expirePendingBookings(ctx.prisma);
    expect((await host.client.get(`${API}/bookings/${id}`)).body.status).toBe('PENDING');

    // Force expires_at về quá khứ
    await ctx.prisma.$executeRaw`UPDATE bookings SET expires_at = now() - interval '1 minute' WHERE id = ${id}::uuid`;
    const updated = await expirePendingBookings(ctx.prisma);
    expect(updated).toBeGreaterThanOrEqual(1);
    const after = (await host.client.get(`${API}/bookings/${id}`)).body;
    expect(after).toMatchObject({ status: 'EXPIRED', expiresAt: null, statusReason: 'expired' });
    // Slot được nhả
    expect((await publicSlots(type.slug, targetDate, targetDate)).slots.map((s) => s.startLocal)).toContain('09:00');
    // Có thể đặt lại slot đó
    const rebook = await pub().post(`${API}/public/booking/${type.slug}/book`, guestBody(localIso(targetDate, '09:00')), idem(`exp-${randomUUID()}`));
    expect(rebook.status).toBe(201);
    // Booking EXPIRED không nhận thao tác
    expectError(await host.client.post(`${API}/bookings/${id}/accept`), 422, 'INVALID_STATE');
    expectError(await pub().post(`${API}/public/booking/${b.body.manageToken}/cancel`, {}), 422, 'INVALID_STATE');
  });
});

// ============================================================================================
// 8) Timezone / DST (America/New_York)
// ============================================================================================
describe('8) Timezone/DST: America/New_York 09:00–10:00 — startAt UTC lệch 1 giờ giữa EST & EDT, startLocal vẫn 09:00', () => {
  it('slot trước và sau mốc đổi giờ DST của America/New_York', async () => {
    const NY = 'America/New_York';
    const host = await setupHost('dst-host');
    // Tìm mốc DST kế tiếp đủ xa (transition day >= today_local + 2) để ngày trước đó chắc chắn ở tương lai.
    const today = DateTime.now().setZone(NY).startOf('day');
    let transition: DateTime | null = null;
    for (let i = 2; i <= 400; i++) {
      // So sánh offset lúc 12:00 trưa giữa 2 ngày liên tiếp (mốc DST của Mỹ đổi lúc 02:00 sáng)
      const d = today.plus({ days: i }).set({ hour: 12, minute: 0 });
      const prev = d.minus({ days: 1 }).set({ hour: 12, minute: 0 });
      if (d.offset !== prev.offset) {
        transition = d.startOf('day');
        break;
      }
    }
    expect(transition).toBeTruthy();
    const beforeDay = transition!.minus({ days: 1 });
    const afterDay = transition!.plus({ days: 1 });
    // beforeDay & afterDay nằm trong maxDaysAhead 365 và cách nhau bởi mốc DST
    expect(beforeDay.offset).not.toBe(afterDay.offset);
    const beforeDate = isoDate(beforeDay);
    const afterDate = isoDate(afterDay);
    expect(Math.abs(afterDay.diff(beforeDay, 'hours').hours)).toBeGreaterThan(46);
    expect(Math.abs(afterDay.diff(beforeDay, 'hours').hours)).toBeLessThan(49.5);

    // Booking type TZ America/New_York, 60 phút, minNotice 0, maxDaysAhead 365, available 09:00–10:00 mọi ngày
    const type = await createType(host.client, {
      slug: uniqueSlug('dst'), durationMinutes: 60, bufferBeforeMinutes: 0, bufferAfterMinutes: 0,
      minNoticeMinutes: 0, maxDaysAhead: 365, approvalMode: 'AUTO', timezone: NY,
    });
    await setRules(host.client, Array.from({ length: 7 }, (_, d) => ({ dayOfWeek: d, startTime: '09:00', endTime: '10:00', timezone: NY })));

    const slotsBefore = await publicSlots(type.slug, beforeDate, beforeDate, NY);
    const slotsAfter = await publicSlots(type.slug, afterDate, afterDate, NY);
    expect(slotsBefore.slots).toHaveLength(1);
    expect(slotsAfter.slots).toHaveLength(1);
    const sBefore = slotsBefore.slots[0];
    const sAfter = slotsAfter.slots[0];
    // startLocal luôn 09:00 theo giờ New York ở cả hai phía mốc DST
    expect(sBefore).toMatchObject({ date: beforeDate, startLocal: '09:00', endLocal: '10:00' });
    expect(sAfter).toMatchObject({ date: afterDate, startLocal: '09:00', endLocal: '10:00' });
    // startAt UTC lệch đúng 1 giờ: EST = UTC-5 (14:00Z) vs EDT = UTC-4 (13:00Z)
    const utcBefore = DateTime.fromISO(sBefore.startAt, { zone: 'utc' });
    const utcAfter = DateTime.fromISO(sAfter.startAt, { zone: 'utc' });
    // Thời điểm 09:00 giờ New York ở ngày EST là 14:00Z, ở ngày EDT là 13:00Z → giờ UTC lệch 1 giờ.
    expect(utcBefore.toFormat('HH:mm')).not.toBe(utcAfter.toFormat('HH:mm'));
    expect([utcBefore.toFormat('HH:mm'), utcAfter.toFormat('HH:mm')].sort()).toEqual(['13:00', '14:00']);
    const one = beforeDay.offset < afterDay.offset ? beforeDay : afterDay; // ngày EST (offset -300)
    const other = one === beforeDay ? afterDay : beforeDay; // ngày EDT (offset -240)
    // EST (-300) → 09:00 local = 14:00Z; EDT (-240) → 09:00 local = 13:00Z
    expect(one.offset).toBe(-300);
    expect(other.offset).toBe(-240);
    const estSlot = one === beforeDay ? sBefore : sAfter;
    const edtSlot = one === beforeDay ? sAfter : sBefore;
    expect(DateTime.fromISO(estSlot.startAt, { zone: 'utc' }).toFormat('HH:mm')).toBe('14:00');
    expect(DateTime.fromISO(edtSlot.startAt, { zone: 'utc' }).toFormat('HH:mm')).toBe('13:00');
    // endAt tương ứng +1h
    expect(DateTime.fromISO(estSlot.endAt, { zone: 'utc' }).toFormat('HH:mm')).toBe('15:00');
    expect(DateTime.fromISO(edtSlot.endAt, { zone: 'utc' }).toFormat('HH:mm')).toBe('14:00');
  });
});