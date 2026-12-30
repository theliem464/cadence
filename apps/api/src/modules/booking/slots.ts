import { DateTime } from 'luxon';
import { Prisma } from '@cadence/db';
import { eventDurationMs, expandRecurrence } from '@cadence/shared';
import type { AvailabilityRuleRow, BookingTypeRow, DateOverrideRow, Db } from './booking.types';

/**
 * Slot & availability engine.
 *
 * Quy ước múi giờ (đã ghi rõ trong tài liệu Phase 2):
 *  - Thời gian của availability rule & date override được hiểu là giờ tường (wall-clock) theo
 *    `booking_types.timezone` (TZ của host). Trường `timezone` trên rule/override vẫn được lưu và
 *    validate nhưng KHÔNG tham gia tính slot (một booking type có 1 TZ duy nhất).
 *  - `from`/`to` của truy vấn slot là các ngày theo TZ của host (booking type); slot trả về kèm
 *    `date`/`startLocal`/`endLocal` theo TZ của khách (tz query).
 *  - Buffer trước/sau chỉ dùng để chống trùng với lịch bận/booking khác (khoảng [t-B1, t+D+B2)),
 *    không làm co lịch rảnh: các slot nằm trên lưới bắt đầu từ đầu mỗi khoảng rảnh, bước D.
 *  - Tối đa 500 slot mỗi lần gọi; vượt quá sẽ cắt bớt (truncated) và giữ thứ tự startAt tăng dần.
 */

export const MAX_SLOTS = 500;
const DAY_MS = 86_400_000;

export interface Interval {
  start: number;
  end: number;
}

export interface BusyEventRow {
  id: string;
  is_all_day: boolean;
  start_at: Date | null;
  end_at: Date | null;
  /** 'YYYY-MM-DD' | null */
  start_date: string | null;
  end_date: string | null;
  timezone: string;
  rrule: string | null;
  /** 'YYYY-MM-DD HH:mm:ss' | null */
  recurrence_dtstart_local: string | null;
  recurrence_tz: string | null;
}

export interface EventExceptionRow {
  event_id: string;
  occurrence_key: string;
  action: 'CANCELLED' | 'MODIFIED';
  is_all_day: boolean | null;
  start_at: Date | null;
  end_at: Date | null;
  start_date: string | null;
  end_date: string | null;
}

export interface SlotDto {
  startAt: string;
  endAt: string;
  date: string;
  startLocal: string;
  endLocal: string;
}

// ------------------------------------------------------------------ time helpers (luxon)
export function validZone(tz: string): boolean {
  return DateTime.now().setZone(tz).isValid;
}

export function dayStartMs(dateStr: string, tz: string): number | null {
  const dt = DateTime.fromISO(dateStr, { zone: tz });
  if (!dt.isValid) return null;
  return dt.startOf('day').toMillis();
}

export function addDays(dateStr: string, days: number): string {
  return DateTime.fromISO(dateStr, { zone: 'utc' }).plus({ days }).toFormat('yyyy-MM-dd');
}

export function enumerateDateStrings(from: string, to: string): string[] {
  const out: string[] = [];
  let d = DateTime.fromISO(from, { zone: 'utc' });
  const end = DateTime.fromISO(to, { zone: 'utc' });
  if (!d.isValid || !end.isValid) return out;
  while (d.toMillis() <= end.toMillis() && out.length < 400) {
    out.push(d.toFormat('yyyy-MM-dd'));
    d = d.plus({ days: 1 });
  }
  return out;
}

/** 'HH:mm' trên ngày local `dateStr` theo TZ → ms UTC (null nếu không hợp lệ). */
export function timeOnDate(dateStr: string, hhmm: string, tz: string): number | null {
  const dt = DateTime.fromFormat(`${dateStr} ${hhmm}`, 'yyyy-MM-dd HH:mm', { zone: tz });
  if (!dt.isValid) return null;
  return dt.toMillis();
}

function subtractInterval(iv: Interval, cut: Interval): Interval[] {
  if (cut.end <= iv.start || cut.start >= iv.end) return [iv];
  const out: Interval[] = [];
  if (cut.start > iv.start) out.push({ start: iv.start, end: cut.start });
  if (cut.end < iv.end) out.push({ start: cut.end, end: iv.end });
  return out;
}

export function mergeIntervals(list: Interval[]): Interval[] {
  const sorted = list.filter((i) => i.end > i.start).sort((a, b) => a.start - b.start || a.end - b.end);
  const out: Interval[] = [];
  for (const iv of sorted) {
    const last = out[out.length - 1];
    if (last && iv.start <= last.end) last.end = Math.max(last.end, iv.end);
    else out.push({ ...iv });
  }
  return out;
}

export function overlaps(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart < bEnd && bStart < aEnd;
}

export function hasBusyConflict(busy: Interval[], startMs: number, endMs: number, bufferBeforeMin: number, bufferAfterMin: number): boolean {
  const rs = startMs - bufferBeforeMin * 60_000;
  const re = endMs + bufferAfterMin * 60_000;
  for (const b of busy) {
    if (overlaps(rs, re, b.start, b.end)) return true;
  }
  return false;
}

/** Khoảng rảnh (ms UTC) của một ngày local `dateStr` theo TZ: rules (theo dayOfWeek) ± date overrides. */
export function getDayIntervals(
  dateStr: string,
  tz: string,
  rules: AvailabilityRuleRow[],
  overrides: DateOverrideRow[],
): Interval[] {
  const dayDt = DateTime.fromISO(dateStr, { zone: tz });
  if (!dayDt.isValid) return [];
  // JS dayOfWeek: 0=CN..6=T7. Luxon weekday: 1=T2..7=CN → weekday % 7.
  const dow = dayDt.weekday % 7;
  let intervals: Interval[] = [];
  for (const r of rules) {
    if (!r.is_enabled) continue;
    if (Number(r.day_of_week) !== dow) continue;
    const s = timeOnDate(dateStr, r.start_time, tz);
    const e = timeOnDate(dateStr, r.end_time, tz);
    if (s !== null && e !== null && e > s) intervals.push({ start: s, end: e });
  }
  const dayOverrides = overrides.filter((o) => o.date === dateStr);
  // UNAVAILABLE cả ngày (start/end null) → mất toàn bộ ngày, kể cả EXTRA_AVAILABLE cùng ngày.
  if (dayOverrides.some((o) => o.kind === 'UNAVAILABLE' && (o.start_time === null || o.end_time === null))) return [];
  for (const o of dayOverrides) {
    if (o.kind !== 'UNAVAILABLE' || !o.start_time || !o.end_time) continue;
    const s = timeOnDate(dateStr, o.start_time, tz);
    const e = timeOnDate(dateStr, o.end_time, tz);
    if (s === null || e === null || e <= s) continue;
    intervals = intervals.flatMap((iv) => subtractInterval(iv, { start: s, end: e }));
  }
  for (const o of dayOverrides) {
    if (o.kind !== 'EXTRA_AVAILABLE' || !o.start_time || !o.end_time) continue;
    const s = timeOnDate(dateStr, o.start_time, tz);
    const e = timeOnDate(dateStr, o.end_time, tz);
    if (s !== null && e !== null && e > s) intervals.push({ start: s, end: e });
  }
  return mergeIntervals(intervals);
}

// ------------------------------------------------------------------ busy intervals
function exceptionInterval(
  ex: EventExceptionRow,
  eventTz: string,
  fallbackStartMs: number,
  fallbackEndMs: number,
): Interval | null {
  if (ex.is_all_day === true) {
    if (ex.start_date && ex.end_date) {
      const s = dayStartMs(ex.start_date, eventTz);
      const e = dayStartMs(ex.end_date, eventTz);
      if (s !== null && e !== null && e > s) return { start: s, end: e };
    }
    if (ex.start_at && ex.end_at) return { start: new Date(ex.start_at).getTime(), end: new Date(ex.end_at).getTime() };
  }
  if (ex.start_at && ex.end_at) {
    const s = new Date(ex.start_at).getTime();
    const e = new Date(ex.end_at).getTime();
    if (e > s) return { start: s, end: e };
  }
  if (ex.start_date && ex.end_date) {
    const s = dayStartMs(ex.start_date, eventTz);
    const e = dayStartMs(ex.end_date, eventTz);
    if (s !== null && e !== null && e > s) return { start: s, end: e };
  }
  if (ex.start_at) {
    const s = new Date(ex.start_at).getTime();
    if (fallbackEndMs > s) return { start: s, end: s + Math.max(0, fallbackEndMs - fallbackStartMs) };
  }
  return null;
}

/**
 * Chuyển events (kể cả lặp + exceptions) thành các khoảng bận [start,end) ms UTC.
 * - Timed: [occStart, occStart + duration]
 * - All-day: [00:00 startDate, 00:00 endDate) theo timezone của event (end_date exclusive)
 * - Recurring: mở rộng bằng expandRecurrence theo giờ tường; exception CANCELLED bỏ lần lặp,
 *   MODIFIED dùng start_at/end_at hoặc start_date/end_date/is_all_day của exception.
 */
export function busyFromEvents(
  events: BusyEventRow[],
  exceptions: EventExceptionRow[],
  windowStartMs: number,
  windowEndMs: number,
): Interval[] {
  const exByEvent = new Map<string, Map<string, EventExceptionRow>>();
  for (const ex of exceptions) {
    let m = exByEvent.get(ex.event_id);
    if (!m) {
      m = new Map();
      exByEvent.set(ex.event_id, m);
    }
    m.set(ex.occurrence_key, ex);
  }

  const out: Interval[] = [];
  for (const ev of events) {
    const tz = ev.timezone;
    const durMs = eventDurationMs({
      is_all_day: ev.is_all_day,
      start_at: ev.start_at ? new Date(ev.start_at) : null,
      end_at: ev.end_at ? new Date(ev.end_at) : null,
      start_date: ev.start_date ? new Date(`${ev.start_date}T00:00:00.000Z`) : null,
      end_date: ev.end_date ? new Date(`${ev.end_date}T00:00:00.000Z`) : null,
    });
    const exMap = exByEvent.get(ev.id);

    if (ev.rrule && ev.recurrence_dtstart_local && ev.recurrence_tz) {
      const occurrences = expandRecurrence(
        {
          rrule: ev.rrule,
          recurrence_dtstart_local: ev.recurrence_dtstart_local.slice(0, 19),
          recurrence_tz: ev.recurrence_tz,
          is_all_day: ev.is_all_day,
        },
        new Date(windowStartMs),
        new Date(windowEndMs),
        { max: 2000 },
      );
      for (const occ of occurrences) {
        const occStart = occ.startUtc.getTime();
        let occEnd: number;
        if (occ.isAllDay || ev.is_all_day) {
          // end_date exclusive; số ngày = durMs / 1 ngày (tối thiểu 1)
          const days = Math.max(1, Math.round(durMs / DAY_MS));
          const endDay = dayStartMs(addDays(occ.key, days), tz);
          occEnd = endDay ?? occStart + days * DAY_MS;
        } else {
          occEnd = occStart + durMs;
        }
        if (occEnd <= occStart) continue;
        const ex = exMap?.get(occ.key);
        if (ex?.action === 'CANCELLED') continue;
        if (ex?.action === 'MODIFIED') {
          const mod = exceptionInterval(ex, tz, occStart, occEnd);
          if (mod) out.push(mod);
          continue;
        }
        out.push({ start: occStart, end: occEnd });
      }
      continue;
    }

    if (ev.is_all_day) {
      if (!ev.start_date || !ev.end_date) continue;
      const s = dayStartMs(ev.start_date, tz);
      const e = dayStartMs(ev.end_date, tz);
      if (s !== null && e !== null && e > s) out.push({ start: s, end: e });
    } else if (ev.start_at && ev.end_at) {
      const s = new Date(ev.start_at).getTime();
      const e = new Date(ev.end_at).getTime();
      if (e > s) out.push({ start: s, end: e });
    }
  }
  return out;
}

/**
 * Thu thập TOÀN BỘ khoảng bận của host trong cửa sổ [windowStartMs, windowEndMs):
 *  (a) events trong các calendar host sở hữu (kể cả PRIVATE/BUSY_ONLY), không deleted, status <> CANCELLED,
 *      đã mở rộng recurring + exceptions;
 *  (b) bookings của host ở trạng thái PENDING/ACCEPTED (reserved_range = [start-B1, end+B2)).
 */
export async function collectBusyIntervals(
  db: Db,
  hostId: string,
  windowStartMs: number,
  windowEndMs: number,
  ignoreBookingId?: string | null,
): Promise<Interval[]> {
  if (windowEndMs <= windowStartMs) return [];
  const ws = new Date(windowStartMs);
  const we = new Date(windowEndMs);
  // Nới 1 ngày cho all-day và lệch múi giờ; lọc chính xác bằng phép giao khoảng ở dưới.
  const padStartDate = new Date(windowStartMs - DAY_MS).toISOString().slice(0, 10);
  const padEndDate = new Date(windowEndMs + DAY_MS).toISOString().slice(0, 10);

  const events = await db.$queryRaw<BusyEventRow[]>`
    SELECT e.id, e.is_all_day, e.start_at, e.end_at,
           to_char(e.start_date, 'YYYY-MM-DD') AS start_date,
           to_char(e.end_date, 'YYYY-MM-DD') AS end_date,
           e.timezone, e.rrule,
           to_char(e.recurrence_dtstart_local, 'YYYY-MM-DD HH24:MI:SS') AS recurrence_dtstart_local,
           e.recurrence_tz
    FROM events e
    JOIN calendars c ON c.id = e.calendar_id
    WHERE c.owner_id = ${hostId}::uuid
      AND c.deleted_at IS NULL
      AND e.deleted_at IS NULL
      AND e.status <> 'CANCELLED'::event_status
      AND (
        e.rrule IS NOT NULL
        OR (e.is_all_day = false AND e.start_at < ${we} AND e.end_at > ${ws})
        OR (e.is_all_day = true AND e.start_date < ${padEndDate}::date AND e.end_date > ${padStartDate}::date)
      )`;

  let exceptions: EventExceptionRow[] = [];
  if (events.length > 0) {
    const idList = Prisma.join(events.map((e) => Prisma.sql`${e.id}::uuid`));
    exceptions = await db.$queryRaw<EventExceptionRow[]>`
      SELECT event_id, occurrence_key, action::text AS action, is_all_day, start_at, end_at,
             to_char(start_date, 'YYYY-MM-DD') AS start_date,
             to_char(end_date, 'YYYY-MM-DD') AS end_date
      FROM event_exceptions
      WHERE event_id IN (${idList})`;
  }

  const ignore = ignoreBookingId ?? null;
  const bookingRows = await db.$queryRaw<Array<{ start_at: Date; end_at: Date }>>`
    SELECT lower(reserved_range) AS start_at, upper(reserved_range) AS end_at
    FROM bookings
    WHERE host_id = ${hostId}::uuid
      AND status IN ('PENDING'::booking_status, 'ACCEPTED'::booking_status)
      AND reserved_range && tstzrange(${ws}::timestamptz, ${we}::timestamptz, '[)')
      AND (${ignore}::uuid IS NULL OR id <> ${ignore}::uuid)`;

  const out: Interval[] = busyFromEvents(events, exceptions, windowStartMs, windowEndMs);
  for (const b of bookingRows) {
    const s = new Date(b.start_at).getTime();
    const e = new Date(b.end_at).getTime();
    if (e > s) out.push({ start: s, end: e });
  }
  return out;
}

// ------------------------------------------------------------------ slot generation
export interface ComputeSlotsInput {
  type: BookingTypeRow;
  rules: AvailabilityRuleRow[];
  overrides: DateOverrideRow[];
  busy: Interval[];
  /** 'YYYY-MM-DD' theo TZ host */
  from: string;
  to: string;
  /** TZ hiển thị của khách */
  guestTz: string;
  now: Date;
}

export function computeSlots(input: ComputeSlotsInput): { slots: SlotDto[]; truncated: boolean } {
  const { type, rules, overrides, busy, guestTz } = input;
  const tz = type.timezone;
  const durMs = Number(type.duration_minutes) * 60_000;
  const b1 = Number(type.buffer_before_minutes);
  const b2 = Number(type.buffer_after_minutes);
  const nowMs = input.now.getTime();
  const minStart = nowMs + Number(type.min_notice_minutes) * 60_000;
  const maxStart = nowMs + Number(type.max_days_ahead) * DAY_MS;

  // Khoảng bận đã được thu thập một lần cho cả cửa sổ; kiểm tra giao nhau trong JS (không N+1 SQL).
  // Chỉ giữ các khoảng có thể ảnh hưởng để giảm chi phí so sánh.
  const sortedBusy = busy.filter((b) => b.end > b.start).sort((a, b) => a.start - b.start);

  const slots: SlotDto[] = [];
  let truncated = false;
  const dates = enumerateDateStrings(input.from, input.to);
  outer: for (const dateStr of dates) {
    const intervals = getDayIntervals(dateStr, tz, rules, overrides);
    for (const iv of intervals) {
      for (let t = iv.start; t + durMs <= iv.end; t += durMs) {
        if (t < minStart || t > maxStart) continue;
        const rs = t - b1 * 60_000;
        const re = t + durMs + b2 * 60_000;
        let conflict = false;
        for (const b of sortedBusy) {
          if (b.start >= re) break;
          if (overlaps(rs, re, b.start, b.end)) {
            conflict = true;
            break;
          }
        }
        if (conflict) continue;
        const startDt = DateTime.fromMillis(t, { zone: guestTz });
        const endDt = DateTime.fromMillis(t + durMs, { zone: guestTz });
        if (!startDt.isValid || !endDt.isValid) continue;
        slots.push({
          startAt: new Date(t).toISOString(),
          endAt: new Date(t + durMs).toISOString(),
          date: startDt.toFormat('yyyy-MM-dd'),
          startLocal: startDt.toFormat('HH:mm'),
          endLocal: endDt.toFormat('HH:mm'),
        });
        if (slots.length >= MAX_SLOTS) {
          truncated = true;
          break outer;
        }
      }
    }
  }
  slots.sort((a, b) => (a.startAt < b.startAt ? -1 : a.startAt > b.startAt ? 1 : 0));
  return { slots, truncated };
}

// ------------------------------------------------------------------ validation of a single start time
export type SlotTimeError = 'SLOT_OUTSIDE_AVAILABILITY' | 'TOO_SOON' | 'TOO_FAR';

/**
 * Kiểm tra một thời điểm bắt đầu có nằm trên lưới slot hợp lệ của lịch rảnh không
 * (chưa xét lịch bận). Trả về mã lỗi hoặc null nếu hợp lệ.
 */
export function checkSlotTime(
  type: BookingTypeRow,
  rules: AvailabilityRuleRow[],
  overrides: DateOverrideRow[],
  startMs: number,
  nowMs: number,
  durationMsOverride?: number,
): SlotTimeError | null {
  if (!Number.isFinite(startMs)) return 'SLOT_OUTSIDE_AVAILABILITY';
  const durMs = durationMsOverride ?? Number(type.duration_minutes) * 60_000;
  if (startMs > nowMs + Number(type.max_days_ahead) * DAY_MS) return 'TOO_FAR';
  if (startMs < nowMs + Number(type.min_notice_minutes) * 60_000) return 'TOO_SOON';
  const tz = type.timezone;
  const startDt = DateTime.fromMillis(startMs, { zone: tz });
  if (!startDt.isValid) return 'SLOT_OUTSIDE_AVAILABILITY';
  const dateStr = startDt.toFormat('yyyy-MM-dd');
  const intervals = getDayIntervals(dateStr, tz, rules, overrides);
  const aligned = intervals.some(
    (iv) => startMs >= iv.start && startMs + durMs <= iv.end && (startMs - iv.start) % durMs === 0,
  );
  return aligned ? null : 'SLOT_OUTSIDE_AVAILABILITY';
}

export { DAY_MS };
