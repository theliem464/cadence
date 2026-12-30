import { PrismaClient } from '@cadence/db';
import { expandRecurrence, type Occurrence, type RecurringEventShape } from '@cadence/shared';
import { DateTime } from 'luxon';

export interface ReminderEmail {
  to: string;
  subject: string;
  text: string;
  html: string;
  dedupeKey: string;
}

export interface ReminderDeps {
  sendEmail: (msg: ReminderEmail) => Promise<void>;
}

export interface DispatchOptions {
  now?: Date;
  /** Cửa sổ materialize phía trước (giây), mặc định 60 */
  windowSeconds?: number;
  /** Nhìn lại quá khứ (ms) để bắt kịp khi worker trễ, mặc định 5 phút */
  lookbackMs?: number;
  maxDeliveries?: number;
  deps: ReminderDeps;
}

export interface DispatchResult {
  materialized: number;
  sent: number;
  skipped: number;
  failed: number;
}

interface EventFields {
  is_all_day: boolean;
  start_at: Date | null;
  end_at: Date | null;
  start_date: Date | null;
  end_date: Date | null;
  start_date_str: string | null;
  end_date_str: string | null;
  timezone: string;
  rrule: string | null;
  dtstart_local: string | null;
  recurrence_tz: string | null;
}

function toRecurringShape(ev: EventFields): RecurringEventShape {
  return {
    rrule: ev.rrule,
    recurrence_dtstart_local: ev.dtstart_local,
    recurrence_tz: ev.recurrence_tz,
    is_all_day: ev.is_all_day,
  };
}

function singleOccurrence(ev: EventFields): Occurrence | null {
  if (ev.is_all_day) {
    if (!ev.start_date_str) return null;
    const dt = DateTime.fromISO(ev.start_date_str, { zone: ev.timezone }).startOf('day');
    if (!dt.isValid) return null;
    return { key: ev.start_date_str, startUtc: dt.toUTC().toJSDate(), localStart: `${ev.start_date_str} 00:00:00`, isAllDay: true };
  }
  if (!ev.start_at) return null;
  return { key: ev.start_at.toISOString(), startUtc: ev.start_at, localStart: '', isAllDay: false };
}

/** Giờ gửi nhắc: timed = start - offset; all-day = 09:00 giờ địa phương của event - offset. */
function fireTimeFor(ev: EventFields, occ: Occurrence, offsetMinutes: number): Date {
  if (occ.isAllDay) {
    const nine = DateTime.fromISO(occ.key, { zone: ev.timezone }).set({ hour: 9, minute: 0, second: 0, millisecond: 0 });
    return new Date(nine.toUTC().toMillis() - offsetMinutes * 60_000);
  }
  return new Date(occ.startUtc.getTime() - offsetMinutes * 60_000);
}

function toHHmm(date: Date | null): string | null {
  return date ? date.toISOString().slice(11, 16) : null;
}

function inQuietHours(now: Date, tz: string, startHHmm: string | null, endHHmm: string | null): boolean {
  if (!startHHmm || !endHHmm) return false;
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now);
  const cur = Number(parts.find((p) => p.type === 'hour')?.value ?? '0') * 60 + Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
  const toMin = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
  const s = toMin(startHHmm);
  const e = toMin(endHHmm);
  if (s === e) return false;
  return s < e ? cur >= s && cur < e : cur >= s || cur < e;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] ?? c));
}

/**
 * Tác vụ nhắc nhở định kỳ (chạy mỗi phút bởi worker):
 *  1) Materialize reminder_deliveries cho các lần lặp có giờ gửi rơi vào [now - lookback, now + window)
 *     (dedupe_key UNIQUE → idempotent, không gửi trùng dù chạy lặp hay chạy song song).
 *  2) Xử lý các delivery đến hạn: kiểm tra lại quyền xem sự kiện & tính hợp lệ của occurrence
 *     (sự kiện bị xoá/đổi giờ/quyền bị thu hồi → SKIPPED), tạo thông báo in-app + gửi email theo
 *     preference/giờ yên tĩnh; lỗi gửi sẽ thử lại tối đa 3 lần rồi FAILED.
 */
export async function dispatchReminders(prisma: PrismaClient, opts: DispatchOptions): Promise<DispatchResult> {
  const now = opts.now ?? new Date();
  const windowMs = (opts.windowSeconds ?? 60) * 1000;
  const lookbackMs = opts.lookbackMs ?? 5 * 60 * 1000;
  const rangeStart = new Date(now.getTime() - lookbackMs);
  const rangeEnd = new Date(now.getTime() + windowMs);
  const maxDeliveries = opts.maxDeliveries ?? 200;

  const result: DispatchResult = { materialized: 0, sent: 0, skipped: 0, failed: 0 };

  // ---------- 1) Materialize ----------
  const reminders = await prisma.$queryRaw<
    Array<
      EventFields & {
        reminder_id: string; user_id: string; offset_minutes: number; event_id: string; title: string;
        event_deleted_at: Date | null; event_status: string; calendar_deleted_at: Date | null;
      }
    >
  >`
    SELECT r.id AS reminder_id, r.user_id, r.offset_minutes, r.is_enabled AS reminder_enabled,
           e.id AS event_id, e.title, e.is_all_day, e.start_at, e.end_at,
           to_char(e.start_date, 'YYYY-MM-DD') AS start_date_str, to_char(e.end_date, 'YYYY-MM-DD') AS end_date_str,
           e.timezone, e.rrule, to_char(e.recurrence_dtstart_local, 'YYYY-MM-DD HH24:MI:SS') AS dtstart_local, e.recurrence_tz,
           e.deleted_at AS event_deleted_at, e.status::text AS event_status, c.deleted_at AS calendar_deleted_at
    FROM reminders r
    JOIN events e ON e.id = r.event_id
    JOIN calendars c ON c.id = e.calendar_id
    WHERE r.is_enabled = true AND e.deleted_at IS NULL AND c.deleted_at IS NULL AND e.status <> 'CANCELLED'`;

  for (const rem of reminders as Array<typeof reminders[number] & { reminder_enabled: boolean }>) {
    const ev: EventFields = {
      is_all_day: rem.is_all_day,
      start_at: rem.start_at,
      end_at: rem.end_at,
      start_date: null,
      end_date: null,
      start_date_str: rem.start_date_str,
      end_date_str: rem.end_date_str,
      timezone: rem.timezone,
      rrule: rem.rrule,
      dtstart_local: rem.dtstart_local,
      recurrence_tz: rem.recurrence_tz,
    };
    const occurrences: Occurrence[] = [];
    if (rem.rrule) {
      // Nới rộng khoảng tra cứu ±1 ngày (offset múi giờ/all-day) rồi lọc chính xác theo giờ gửi
      const from = new Date(rangeStart.getTime() + rem.offset_minutes * 60_000 - 86_400_000);
      const to = new Date(rangeEnd.getTime() + rem.offset_minutes * 60_000 + 86_400_000);
      for (const occ of expandRecurrence(toRecurringShape(ev), from, to, { max: 200 })) occurrences.push(occ);
    } else {
      const occ = singleOccurrence(ev);
      if (occ) occurrences.push(occ);
    }
    for (const occ of occurrences) {
      const fireAt = fireTimeFor(ev, occ, rem.offset_minutes);
      if (fireAt.getTime() < rangeStart.getTime() || fireAt.getTime() >= rangeEnd.getTime()) continue;
      const dedupeKey = `${rem.reminder_id}:${occ.key}:${rem.offset_minutes}`;
      const inserted = await prisma.$queryRaw<Array<{ id: string }>>`
        INSERT INTO reminder_deliveries (reminder_id, occurrence_key, fire_at, dedupe_key, status)
        VALUES (${rem.reminder_id}::uuid, ${occ.key}, ${fireAt}, ${dedupeKey}, 'SCHEDULED'::delivery_status)
        ON CONFLICT (dedupe_key) DO NOTHING
        RETURNING id`;
      result.materialized += inserted.length;
    }
  }

  // ---------- 2) Process due deliveries ----------
  const due = await prisma.$queryRaw<
    Array<
      EventFields & {
        delivery_id: string; occurrence_key: string; fire_at: Date; attempts: number; reminder_id: string;
        user_id: string; offset_minutes: number; reminder_enabled: boolean; event_id: string; title: string;
        visibility_override: 'FULL_DETAILS' | 'BUSY_ONLY' | 'PRIVATE' | null; event_deleted_at: Date | null;
        event_status: string; calendar_owner_id: string; default_visibility: 'FULL_DETAILS' | 'BUSY_ONLY' | 'PRIVATE';
        calendar_deleted_at: Date | null; user_email: string | null; user_status: string; user_deleted_at: Date | null;
        pref_timezone: string | null; quiet_start: string | null; quiet_end: string | null;
        pref_in_app: boolean | null; pref_email: boolean | null; is_calendar_member: boolean;
      }
    >
  >`
    SELECT d.id AS delivery_id, d.occurrence_key, d.fire_at, d.attempts, d.reminder_id,
           r.user_id, r.offset_minutes, r.is_enabled AS reminder_enabled,
           e.id AS event_id, e.title, e.is_all_day, e.start_at, e.end_at,
           to_char(e.start_date, 'YYYY-MM-DD') AS start_date_str, to_char(e.end_date, 'YYYY-MM-DD') AS end_date_str,
           e.timezone, e.rrule, to_char(e.recurrence_dtstart_local, 'YYYY-MM-DD HH24:MI:SS') AS dtstart_local, e.recurrence_tz,
           e.visibility_override::text AS visibility_override, e.deleted_at AS event_deleted_at, e.status::text AS event_status,
           c.owner_id AS calendar_owner_id, c.default_visibility::text AS default_visibility, c.deleted_at AS calendar_deleted_at,
           u.email AS user_email, u.status::text AS user_status, u.deleted_at AS user_deleted_at,
           p.timezone AS pref_timezone,
           to_char(p.quiet_hours_start, 'HH24:MI') AS quiet_start,
           to_char(p.quiet_hours_end, 'HH24:MI') AS quiet_end,
           (SELECT np.is_enabled FROM notification_preferences np WHERE np.user_id = r.user_id AND np.type = 'EVENT_REMINDER'::notification_type AND np.channel = 'IN_APP'::notification_channel LIMIT 1) AS pref_in_app,
           (SELECT np.is_enabled FROM notification_preferences np WHERE np.user_id = r.user_id AND np.type = 'EVENT_REMINDER'::notification_type AND np.channel = 'EMAIL'::notification_channel LIMIT 1) AS pref_email,
           EXISTS (SELECT 1 FROM resource_members m WHERE m.calendar_id = e.calendar_id AND m.user_id = r.user_id) AS is_calendar_member
    FROM reminder_deliveries d
    JOIN reminders r ON r.id = d.reminder_id
    JOIN events e ON e.id = r.event_id
    JOIN calendars c ON c.id = e.calendar_id
    JOIN users u ON u.id = r.user_id
    LEFT JOIN user_preferences p ON p.user_id = r.user_id
    WHERE d.status = 'SCHEDULED'::delivery_status AND d.fire_at <= ${now}
      AND e.deleted_at IS NULL AND c.deleted_at IS NULL AND e.status <> 'CANCELLED'
    ORDER BY d.fire_at ASC
    LIMIT ${maxDeliveries}`;

  for (const row of due) {
    const markSkipped = async () => {
      await prisma.$executeRaw`
        UPDATE reminder_deliveries SET status = 'SKIPPED'::delivery_status, updated_at = now() WHERE id = ${row.delivery_id}::uuid AND status = 'SCHEDULED'::delivery_status`;
      result.skipped += 1;
    };

    // Quyền bị thu hồi / user bị khóa / nhắc bị tắt → bỏ qua
    if (!row.reminder_enabled || !row.user_email || row.user_deleted_at || row.user_status !== 'ACTIVE') {
      await markSkipped();
      continue;
    }
    const isOwner = row.calendar_owner_id === row.user_id;
    const effectiveVisibility = row.visibility_override ?? row.default_visibility;
    const canView = isOwner || (row.is_calendar_member && effectiveVisibility !== 'PRIVATE');
    if (!canView) {
      await markSkipped();
      continue;
    }

    // Kiểm tra occurrence còn đúng giờ cũ hay không (sự kiện có thể đã bị dời/đổi chuỗi)
    const ev: EventFields = {
      is_all_day: row.is_all_day, start_at: row.start_at, end_at: row.end_at, start_date: null, end_date: null,
      start_date_str: row.start_date_str, end_date_str: row.end_date_str, timezone: row.timezone,
      rrule: row.rrule, dtstart_local: row.dtstart_local, recurrence_tz: row.recurrence_tz,
    };
    let matched: Occurrence | null = null;
    if (row.rrule) {
      const keyStart =
        row.occurrence_key.length === 10
          ? DateTime.fromISO(row.occurrence_key, { zone: row.timezone }).startOf('day').toUTC().toJSDate()
          : new Date(row.occurrence_key);
      const occs = expandRecurrence(toRecurringShape(ev), new Date(keyStart.getTime() - 2 * 86_400_000), new Date(keyStart.getTime() + 2 * 86_400_000), { max: 50 });
      matched = occs.find((o) => o.key === row.occurrence_key) ?? null;
    } else {
      const occ = singleOccurrence(ev);
      matched = occ && occ.key === row.occurrence_key ? occ : null;
    }
    if (!matched) {
      await markSkipped();
      continue;
    }
    const expectedFire = fireTimeFor(ev, matched, row.offset_minutes);
    if (Math.abs(expectedFire.getTime() - row.fire_at.getTime()) > 1500) {
      await markSkipped();
      continue;
    }

    // Nội dung thông báo
    const tz = row.pref_timezone ?? row.timezone;
    let whenText: string;
    if (row.is_all_day) {
      const d = DateTime.fromISO(row.occurrence_key, { zone: tz });
      whenText = `cả ngày ${d.toFormat('dd/MM/yyyy')}`;
    } else {
      whenText = DateTime.fromJSDate(matched.startUtc, { zone: tz }).toFormat('HH:mm dd/MM/yyyy');
    }
    const title = `Nhắc lịch: ${row.title}`;
    const body = `Sự kiện "${row.title}" bắt đầu ${whenText}.`;
    const data = { eventId: row.event_id, reminderId: row.reminder_id, deliveryId: row.delivery_id, occurrenceKey: row.occurrence_key, url: '/calendar' };

    const inAppEnabled = row.pref_in_app ?? true;
    if (inAppEnabled) {
      await prisma.$executeRaw`
        INSERT INTO notifications (user_id, type, title, body, data, dedupe_key)
        VALUES (${row.user_id}::uuid, 'EVENT_REMINDER'::notification_type, ${title}, ${body}, ${JSON.stringify(data)}::jsonb, ${`reminder:${row.delivery_id}`})
        ON CONFLICT (dedupe_key) DO NOTHING`;
    }

    const emailEnabled =
      (row.pref_email ?? true) && !inQuietHours(now, tz, row.quiet_start, row.quiet_end);
    if (emailEnabled) {
      try {
        const url = `${(process.env.PUBLIC_WEB_URL ?? 'http://localhost:3000').replace(/\/+$/, '')}/calendar`;
        await opts.deps.sendEmail({
          to: row.user_email,
          subject: title,
          text: `${body}\n\n${url}`,
          html: `<p>${escapeHtml(body)}</p><p><a href="${url}">Mở lịch</a></p>`,
          dedupeKey: `reminder:${row.delivery_id}`,
        });
      } catch (err) {
        const attempts = row.attempts + 1;
        const status = attempts >= 3 ? 'FAILED' : 'SCHEDULED';
        await prisma.$executeRaw`
          UPDATE reminder_deliveries SET attempts = ${attempts}, status = ${status}::delivery_status,
            last_error = ${(err as Error).message.slice(0, 500)}, updated_at = now()
          WHERE id = ${row.delivery_id}::uuid`;
        result.failed += 1;
        continue;
      }
    }
    await prisma.$executeRaw`
      UPDATE reminder_deliveries SET status = 'SENT'::delivery_status, sent_at = now(), attempts = attempts + 1, last_error = NULL, updated_at = now()
      WHERE id = ${row.delivery_id}::uuid AND status = 'SCHEDULED'::delivery_status`;
    result.sent += 1;
  }

  return result;
}