import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DateTime } from 'luxon';
import {
  API,
  clearRateLimits,
  createTestApp,
  expectError,
  registerUser,
  type TestContext,
} from './helpers';
import { dispatchReminders, type ReminderEmail } from '../../worker/src/reminders';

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

async function createTimedEvent(client: Awaited<ReturnType<typeof registerUser>>['client'], calendarId: string, title: string, startAt: Date, durationMin = 60) {
  const endAt = new Date(startAt.getTime() + durationMin * 60_000);
  const res = await client.post(`${API}/events`, {
    calendarId, title, isAllDay: false, startAt: startAt.toISOString(), endAt: endAt.toISOString(), timezone: 'Asia/Ho_Chi_Minh',
  });
  if (res.status !== 201) throw new Error(`create event failed ${res.status} ${JSON.stringify(res.body)}`);
  return res.body as { id: string; calendarId: string };
}

async function addReminder(eventId: string, userId: string, offsetMinutes: number): Promise<void> {
  await ctx.prisma.$executeRaw`
    INSERT INTO reminders (event_id, user_id, offset_minutes) VALUES (${eventId}::uuid, ${userId}::uuid, ${offsetMinutes})
    ON CONFLICT (event_id, user_id, offset_minutes) DO NOTHING`;
}

describe('Nhắc nhở: worker dispatch idempotent, kiểm tra lại quyền & thời điểm gửi, DST, quiet hours', () => {
  it('gửi nhắc sự kiện đơn đúng giờ; chạy lại không gửi trùng; đổi giờ event → delivery cũ bị SKIPPED', async () => {
    const { client, userId, email } = await registerUser(ctx, 'rem1');
    const cal = (await client.get(`${API}/calendars`)).body.items[0];
    const start = new Date(Date.now() + 3 * 3600_000);
    const ev = await createTimedEvent(client, cal.id, 'Họp nhắc nhở', start);
    await addReminder(ev.id, userId, 60);
    const fireAt = new Date(start.getTime() - 60 * 60_000);

    const sent: ReminderEmail[] = [];
    const deps = { sendEmail: async (m: ReminderEmail) => { sent.push(m); } };

    // Trước cửa sổ gửi 2 phút → chưa materialize
    const early = await dispatchReminders(ctx.prisma, { now: new Date(fireAt.getTime() - 120_000), windowSeconds: 60, deps });
    expect(early.materialized).toBe(0);
    expect(early.sent).toBe(0);

    // Trong cửa sổ (fireAt - 30s, window 60s) → materialize + gửi
    const r1 = await dispatchReminders(ctx.prisma, { now: new Date(fireAt.getTime() + 2_000), windowSeconds: 30, deps });
    expect(r1).toMatchObject({ materialized: 1, sent: 1, skipped: 0, failed: 0 });
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe(email);
    expect(sent[0].subject).toBe('Nhắc lịch: Họp nhắc nhở');
    expect(sent[0].text).toContain('Họp nhắc nhở');
    expect(sent[0].dedupeKey).toMatch(/^reminder:/);
    const notifs = (await client.get(`${API}/notifications`)).body.items.filter((n: { type: string }) => n.type === 'EVENT_REMINDER');
    expect(notifs).toHaveLength(1);
    expect(notifs[0].title).toBe('Nhắc lịch: Họp nhắc nhở');

    // Chạy lại cùng thời điểm (idempotent) → không nhân đôi
    const r2 = await dispatchReminders(ctx.prisma, { now: new Date(fireAt.getTime() + 2_000), windowSeconds: 30, deps });
    expect(r2).toMatchObject({ materialized: 0, sent: 0 });
    expect(sent).toHaveLength(1);
    expect((await client.get(`${API}/notifications`)).body.items.filter((n: { type: string }) => n.type === 'EVENT_REMINDER')).toHaveLength(1);

    // Event bị dời giờ SAU khi delivery đã materialize (materialize sớm, chưa tới giờ gửi) → tới giờ cũ bị SKIPPED
    const start2 = new Date(Date.now() + 5 * 3600_000);
    const ev2 = await createTimedEvent(client, cal.id, 'Họp bị dời', start2);
    await addReminder(ev2.id, userId, 60);
    const fire2 = new Date(start2.getTime() - 60 * 60_000);
    const mat = await dispatchReminders(ctx.prisma, { now: new Date(fire2.getTime() - 30_000), windowSeconds: 60, deps });
    expect(mat.materialized).toBe(1);
    expect(mat.sent).toBe(0); // chưa tới giờ
    const moved = await client.patch(`${API}/events/${ev2.id}`, {
      startAt: new Date(start2.getTime() + 2 * 3600_000).toISOString(),
      endAt: new Date(start2.getTime() + 3 * 3600_000).toISOString(),
    });
    expect(moved.status).toBe(200);
    const sentBefore = sent.length;
    const due = await dispatchReminders(ctx.prisma, { now: new Date(fire2.getTime() + 2_000), windowSeconds: 30, deps });
    expect(due.sent).toBe(0);
    expect(due.skipped).toBe(1);
    expect(sent.length).toBe(sentBefore);
    const skippedRow = await ctx.prisma.$queryRaw<Array<{ status: string }>>`
      SELECT status::text AS status FROM reminder_deliveries WHERE dedupe_key LIKE ${`%:${ev2.id}%`} OR reminder_id IN (SELECT id FROM reminders WHERE event_id = ${ev2.id}::uuid) LIMIT 1`;
    expect(skippedRow[0].status).toBe('SKIPPED');
  });

  it('kiểm tra lại quyền tại thời điểm gửi: người bị gỡ khỏi calendar hoặc event PRIVATE → SKIPPED, không có thông báo/email', async () => {
    const { client: owner, userId: ownerId } = await registerUser(ctx, 'rem-owner');
    const { client: member, userId: memberId } = await registerUser(ctx, 'rem-member');
    const cal = (await owner.get(`${API}/calendars`)).body.items[0];
    // member là VIEWER trên calendar owner
    const mem = await ctx.prisma.resourceMember.create({ data: { calendar_id: cal.id, user_id: memberId, role: 'VIEWER', granted_by: ownerId } });

    // Case 1: member hợp lệ → nhận nhắc
    const start1 = new Date(Date.now() + 4 * 3600_000);
    const ev1 = await createTimedEvent(owner, cal.id, 'Họp thành viên', start1);
    await addReminder(ev1.id, memberId, 60);
    const fire1 = new Date(start1.getTime() - 60 * 60_000);
    const sent1: ReminderEmail[] = [];
    const r1 = await dispatchReminders(ctx.prisma, { now: new Date(fire1.getTime() + 2_000), windowSeconds: 30, deps: { sendEmail: async (m) => { sent1.push(m); } } });
    expect(r1).toMatchObject({ materialized: 1, sent: 1, skipped: 0 });
    expect(sent1[0].to).toBe((await member.get(`${API}/me`)).body.user.email);

    // Case 2: member bị gỡ khỏi calendar trước giờ gửi → SKIPPED
    const start2 = new Date(Date.now() + 6 * 3600_000);
    const ev2 = await createTimedEvent(owner, cal.id, 'Họp bị thu hồi quyền', start2);
    await addReminder(ev2.id, memberId, 60);
    const fire2 = new Date(start2.getTime() - 60 * 60_000);
    const sent2: ReminderEmail[] = [];
    // materialize trước (chưa tới giờ gửi)
    const mat2 = await dispatchReminders(ctx.prisma, { now: new Date(fire2.getTime() - 30_000), windowSeconds: 60, deps: { sendEmail: async (m) => { sent2.push(m); } } });
    expect(mat2.materialized).toBe(1);
    expect(mat2.sent).toBe(0);
    await ctx.prisma.resourceMember.delete({ where: { id: mem.id } });
    const r2 = await dispatchReminders(ctx.prisma, { now: new Date(fire2.getTime() + 2_000), windowSeconds: 30, deps: { sendEmail: async (m) => { sent2.push(m); } } });
    expect(r2.sent).toBe(0);
    expect(r2.skipped).toBe(1);
    expect(sent2).toHaveLength(0);
    expect((await member.get(`${API}/notifications`)).body.items.some((n: { data: { eventId?: string } }) => n.data?.eventId === ev2.id)).toBe(false);

    // Case 3: event PRIVATE (override) → member (VIEWER) không được nhắc dù còn là thành viên
    await ctx.prisma.resourceMember.create({ data: { calendar_id: cal.id, user_id: memberId, role: 'VIEWER', granted_by: ownerId } });
    const start3 = new Date(Date.now() + 8 * 3600_000);
    const ev3 = await createTimedEvent(owner, cal.id, 'Họp riêng tư', start3);
    const priv = await owner.patch(`${API}/events/${ev3.id}`, { visibilityOverride: 'PRIVATE' });
    expect(priv.status).toBe(200);
    await addReminder(ev3.id, memberId, 60);
    const fire3 = new Date(start3.getTime() - 60 * 60_000);
    const r3 = await dispatchReminders(ctx.prisma, { now: new Date(fire3.getTime() + 2_000), windowSeconds: 30, deps: { sendEmail: async () => undefined } });
    expect(r3.sent).toBe(0);
    expect(r3.skipped).toBe(1);
  });

  it('preference theo kênh & giờ yên tĩnh; lỗi gửi email được thử lại rồi mới SENT', async () => {
    const { client, userId } = await registerUser(ctx, 'rem-pref');
    const cal = (await client.get(`${API}/calendars`)).body.items[0];

    // 1) Tắt EMAIL cho EVENT_REMINDER → chỉ in-app, không gọi sendEmail
    await client.patch(`${API}/me/notification-preferences`, { items: [{ type: 'EVENT_REMINDER', channel: 'EMAIL', isEnabled: false }] });
    const start1 = new Date(Date.now() + 3 * 3600_000);
    const ev1 = await createTimedEvent(client, cal.id, 'Chỉ in-app', start1);
    await addReminder(ev1.id, userId, 30);
    const fire1 = new Date(start1.getTime() - 30 * 60_000);
    const mails: ReminderEmail[] = [];
    const r1 = await dispatchReminders(ctx.prisma, { now: new Date(fire1.getTime() + 2_000), windowSeconds: 30, deps: { sendEmail: async (m) => { mails.push(m); } } });
    expect(r1).toMatchObject({ materialized: 1, sent: 1 });
    expect(mails).toHaveLength(0);
    expect((await client.get(`${API}/notifications`)).body.items.some((n: { type: string; title: string }) => n.type === 'EVENT_REMINDER' && n.title.includes('Chỉ in-app'))).toBe(true);

    // 2) Bật lại EMAIL, tắt IN_APP → chỉ email
    await client.patch(`${API}/me/notification-preferences`, {
      items: [
        { type: 'EVENT_REMINDER', channel: 'EMAIL', isEnabled: true },
        { type: 'EVENT_REMINDER', channel: 'IN_APP', isEnabled: false },
      ],
    });
    const start2 = new Date(Date.now() + 5 * 3600_000);
    const ev2 = await createTimedEvent(client, cal.id, 'Chỉ email', start2);
    await addReminder(ev2.id, userId, 30);
    const fire2 = new Date(start2.getTime() - 30 * 60_000);
    const r2 = await dispatchReminders(ctx.prisma, { now: new Date(fire2.getTime() + 2_000), windowSeconds: 30, deps: { sendEmail: async (m) => { mails.push(m); } } });
    expect(r2).toMatchObject({ materialized: 1, sent: 1 });
    expect(mails).toHaveLength(1);
    expect((await client.get(`${API}/notifications`)).body.items.some((n: { title: string }) => n.title.includes('Chỉ email'))).toBe(false);

    // 3) Bật lại IN_APP, bật giờ yên tĩnh bao quanh hiện tại → có in-app, KHÔNG email
    // Giờ yên tĩnh tính theo đồng hồ thực lúc worker chạy → đặt cửa sổ bao quanh thời điểm dispatch giả lập (fire3 + 2s)
    const dueNow = new Date(Date.now() + 7 * 3600_000 - 30 * 60_000 + 2_000);
    const curMin = dueNow.getUTCHours() * 60 + dueNow.getUTCMinutes();
    const fmt = (m: number) => {
      const t = ((m % 1440) + 1440) % 1440;
      return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
    };
    const prefs = await client.patch(`${API}/me/preferences`, { timezone: 'UTC', quietHoursStart: fmt(curMin - 60), quietHoursEnd: fmt(curMin + 180) });
    expect(prefs.status).toBe(200);
    await client.patch(`${API}/me/notification-preferences`, { items: [{ type: 'EVENT_REMINDER', channel: 'IN_APP', isEnabled: true }] });
    const start3 = new Date(Date.now() + 7 * 3600_000);
    const ev3 = await createTimedEvent(client, cal.id, 'Giờ yên tĩnh', start3);
    await addReminder(ev3.id, userId, 30);
    const fire3 = new Date(start3.getTime() - 30 * 60_000);
    const mailsBefore = mails.length;
    const r3 = await dispatchReminders(ctx.prisma, { now: new Date(fire3.getTime() + 2_000), windowSeconds: 30, deps: { sendEmail: async (m) => { mails.push(m); } } });
    expect(r3).toMatchObject({ materialized: 1, sent: 1 });
    expect(mails.length).toBe(mailsBefore);
    expect((await client.get(`${API}/notifications`)).body.items.some((n: { title: string }) => n.title.includes('Giờ yên tĩnh'))).toBe(true);
    await client.patch(`${API}/me/preferences`, { quietHoursStart: null, quietHoursEnd: null });

    // 4) Lỗi gửi email lần đầu → FAILED tạm (SCHEDULED, attempts=1) → lần sau gửi lại OK, không nhân đôi in-app
    const start4 = new Date(Date.now() + 9 * 3600_000);
    const ev4 = await createTimedEvent(client, cal.id, 'Lỗi tạm thời', start4);
    await addReminder(ev4.id, userId, 30);
    const fire4 = new Date(start4.getTime() - 30 * 60_000);
    const r4fail = await dispatchReminders(ctx.prisma, {
      now: new Date(fire4.getTime() + 2_000), windowSeconds: 30,
      deps: { sendEmail: async () => { throw new Error('SMTP down'); } },
    });
    expect(r4fail).toMatchObject({ materialized: 1, sent: 0, failed: 1 });
    const row1 = await ctx.prisma.$queryRaw<Array<{ status: string; attempts: number }>>`
      SELECT d.status::text AS status, d.attempts FROM reminder_deliveries d JOIN reminders r ON r.id = d.reminder_id WHERE r.event_id = ${ev4.id}::uuid LIMIT 1`;
    expect(row1[0]).toEqual({ status: 'SCHEDULED', attempts: 1 });
    const mails2: ReminderEmail[] = [];
    const r4ok = await dispatchReminders(ctx.prisma, {
      now: new Date(fire4.getTime() + 5_000), windowSeconds: 30,
      deps: { sendEmail: async (m) => { mails2.push(m); } },
    });
    expect(r4ok).toMatchObject({ materialized: 0, sent: 1, failed: 0 });
    expect(mails2).toHaveLength(1);
    const row2 = await ctx.prisma.$queryRaw<Array<{ status: string; attempts: number }>>`
      SELECT d.status::text AS status, d.attempts FROM reminder_deliveries d JOIN reminders r ON r.id = d.reminder_id WHERE r.event_id = ${ev4.id}::uuid LIMIT 1`;
    expect(row2[0]).toEqual({ status: 'SENT', attempts: 2 });
    const notifCount = (await client.get(`${API}/notifications`)).body.items.filter((n: { title: string }) => n.title.includes('Lỗi tạm thời')).length;
    expect(notifCount).toBe(1);
  });

  it('sự kiện cả ngày (nhắc lúc 09:00 giờ địa phương) & chuỗi lặp qua DST America/New_York vẫn đúng 09:00', async () => {
    const { client, userId, email } = await registerUser(ctx, 'rem-dst');
    await client.patch(`${API}/me/preferences`, { timezone: 'America/New_York' });
    const cal = (await client.get(`${API}/calendars`)).body.items[0];

    // Sự kiện cả ngày: nhắc trước 1 ngày (1440′) → 09:00 ngày hôm trước theo giờ event
    const day = DateTime.now().setZone('Asia/Ho_Chi_Minh').plus({ days: 5 }).startOf('day');
    const startDate = day.toFormat('yyyy-MM-dd');
    const endDate = day.plus({ days: 1 }).toFormat('yyyy-MM-dd');
    const allDay = await client.post(`${API}/events`, {
      calendarId: cal.id, title: 'Ngày hội', isAllDay: true, startDate, endDate, timezone: 'Asia/Ho_Chi_Minh',
    });
    expect(allDay.status).toBe(201);
    await addReminder(allDay.body.id, userId, 1440);
    const expectedAllDayFire = DateTime.fromISO(startDate, { zone: 'Asia/Ho_Chi_Minh' }).set({ hour: 9 }).minus({ days: 1 });
    const sentAllDay: ReminderEmail[] = [];
    const rAll = await dispatchReminders(ctx.prisma, {
      now: expectedAllDayFire.plus({ seconds: 2 }).toJSDate(), windowSeconds: 30,
      deps: { sendEmail: async (m) => { sentAllDay.push(m); } },
    });
    expect(rAll).toMatchObject({ materialized: 1, sent: 1 });
    expect(sentAllDay[0].subject).toBe('Nhắc lịch: Ngày hội');
    expect(sentAllDay[0].text).toContain('cả ngày');
    expect(sentAllDay[0].text).toContain(DateTime.fromISO(startDate).toFormat('dd/MM/yyyy'));

    // Chuỗi lặp America/New_York: thứ Hai 09:00, COUNT=6 từ 2027-03-01 (vắt qua DST 2027-03-14)
    const calId = cal.id;
    const evRows = await ctx.prisma.$queryRaw<Array<{ id: string }>>`
      INSERT INTO events (calendar_id, created_by, title, is_all_day, start_at, end_at, timezone, rrule, recurrence_dtstart_local, recurrence_tz)
      VALUES (${calId}::uuid, ${userId}::uuid, 'Standup DST', false, '2027-03-01T14:00:00Z', '2027-03-01T14:30:00Z', 'America/New_York',
              'FREQ=WEEKLY;BYDAY=MO;COUNT=6', '2027-03-01 09:00:00', 'America/New_York')
      RETURNING id`;
    const dstEventId = evRows[0].id;
    await addReminder(dstEventId, userId, 60);

    // Lần 2: 2027-03-08 09:00 EST = 14:00Z → nhắc lúc 13:00Z
    const sentDst: ReminderEmail[] = [];
    const rBefore = await dispatchReminders(ctx.prisma, {
      now: new Date('2027-03-08T13:00:02Z'), windowSeconds: 30,
      deps: { sendEmail: async (m) => { sentDst.push(m); } },
    });
    expect(rBefore).toMatchObject({ materialized: 1, sent: 1 });
    expect(sentDst[0].to).toBe(email);
    expect(sentDst[0].text).toContain('09:00 08/03/2027');

    // Lần 4 (sau DST): 2027-03-22 09:00 EDT = 13:00Z → nhắc lúc 12:00Z (không phải 13:00Z)
    const rAfter = await dispatchReminders(ctx.prisma, {
      now: new Date('2027-03-22T12:00:02Z'), windowSeconds: 30,
      deps: { sendEmail: async (m) => { sentDst.push(m); } },
    });
    expect(rAfter).toMatchObject({ materialized: 1, sent: 1 });
    expect(sentDst).toHaveLength(2);
    expect(sentDst[1].text).toContain('09:00 22/03/2027');
    // nhắc lúc 12:00Z ngày 22/03 (sai giờ cũ) không tạo thêm gì
    const rWrong = await dispatchReminders(ctx.prisma, {
      now: new Date('2027-03-22T13:00:02Z'), windowSeconds: 30,
      deps: { sendEmail: async (m) => { sentDst.push(m); } },
    });
    expect(rWrong.materialized).toBe(0);
    expect(rWrong.sent).toBe(0);
    // và occurrence 3 (2027-03-15 09:00 EDT = 13:00Z) nhắc lúc 12:00Z
    const sentOcc3: ReminderEmail[] = [];
    const rOcc3 = await dispatchReminders(ctx.prisma, {
      now: new Date('2027-03-15T12:00:02Z'), windowSeconds: 30,
      deps: { sendEmail: async (m) => { sentOcc3.push(m); } },
    });
    expect(rOcc3).toMatchObject({ materialized: 1, sent: 1 });
    expect(sentOcc3[0].text).toContain('09:00 15/03/2027');
    // nhắc cho quá khứ xa không bị materialize lại (dedupe)
    const again = await dispatchReminders(ctx.prisma, {
      now: new Date('2027-03-22T12:00:02Z'), windowSeconds: 30,
      deps: { sendEmail: async () => undefined },
    });
    expect(again.materialized).toBe(0);
    expect(again.sent).toBe(0);
  });

  it('delivery của sự kiện đã xoá mềm không được gửi', async () => {
    const { client, userId } = await registerUser(ctx, 'rem-del');
    const cal = (await client.get(`${API}/calendars`)).body.items[0];
    const start = new Date(Date.now() + 4 * 3600_000);
    const ev = await createTimedEvent(client, cal.id, 'Sắp bị xoá', start);
    await addReminder(ev.id, userId, 60);
    const fire = new Date(start.getTime() - 60 * 60_000);
    // materialize sớm (chưa tới giờ)
    const matDel = await dispatchReminders(ctx.prisma, { now: new Date(fire.getTime() - 30_000), windowSeconds: 60, deps: { sendEmail: async () => undefined } });
    expect(matDel.materialized).toBe(1);
    expect((await client.delete(`${API}/events/${ev.id}`)).status).toBe(200);
    const sent: ReminderEmail[] = [];
    const due = await dispatchReminders(ctx.prisma, { now: new Date(fire.getTime() + 2_000), windowSeconds: 30, deps: { sendEmail: async (m) => { sent.push(m); } } });
    expect(due.sent).toBe(0);
    expect(sent).toHaveLength(0);
    expectError(await client.get(`${API}/events/${ev.id}`), 404, 'NOT_FOUND');
  });
});