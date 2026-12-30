import { DateTime } from 'luxon';
import { RRule } from 'rrule';

export const LOCAL_DATETIME_FORMAT = 'yyyy-MM-dd HH:mm:ss';
export const MAX_RECURRENCE_OCCURRENCES = 1000;

export interface RecurringEventShape {
  rrule: string | null;
  /** Giờ tường địa phương 'YYYY-MM-DD HH:mm:ss' (timed) hoặc 'YYYY-MM-DD 00:00:00' (all-day) */
  recurrence_dtstart_local: string | null;
  recurrence_tz: string | null;
  is_all_day?: boolean;
}

export interface Occurrence {
  /** timed: ISO UTC của thời điểm bắt đầu; all-day: 'YYYY-MM-DD' (ngày địa phương) */
  key: string;
  /** Thời điểm bắt đầu thật (UTC) — all-day là 00:00 giờ địa phương quy đổi UTC */
  startUtc: Date;
  /** Giờ tường địa phương 'YYYY-MM-DD HH:mm:ss' */
  localStart: string;
  isAllDay: boolean;
}

/** Kiểm tra chuỗi RRULE (không cho DTSTART/EXDATE/RDATE — các trường này do hệ thống quản lý). */
export function validateRruleString(rrule: string): string | null {
  if (typeof rrule !== 'string' || rrule.trim().length === 0) return 'RRULE is empty';
  const cleaned = rrule.trim().replace(/^RRULE:/i, '');
  if (cleaned.length > 500) return 'RRULE is too long';
  if (/(DTSTART|EXDATE|RDATE|UNTIL=.*;.*UNTIL)/i.test(cleaned)) return 'DTSTART/EXDATE/RDATE are not allowed inside rrule';
  try {
    const opts = RRule.parseString(cleaned);
    if (opts.freq === undefined || opts.freq === null) return 'Missing FREQ';
    if (![RRule.DAILY, RRule.WEEKLY, RRule.MONTHLY, RRule.YEARLY].includes(opts.freq)) return 'Unsupported FREQ';
    if (opts.interval !== undefined && opts.interval !== null && (opts.interval < 1 || opts.interval > 100)) return 'INTERVAL out of range (1..100)';
    if (opts.count !== undefined && opts.count !== null && (opts.count < 1 || opts.count > MAX_RECURRENCE_OCCURRENCES)) {
      return `COUNT out of range (1..${MAX_RECURRENCE_OCCURRENCES})`;
    }
    return null;
  } catch (err) {
    return (err as Error).message;
  }
}

export function normalizeRrule(rrule: string): string {
  return rrule.trim().replace(/^RRULE:/i, '');
}

function pseudo(local: DateTime): DateTime {
  // "Giờ tường" địa phương được biểu diễn như UTC để RRule mở rộng theo lịch (không bị DST làm lệch giờ)
  return DateTime.fromObject(
    { year: local.year, month: local.month, day: local.day, hour: local.hour, minute: local.minute, second: local.second },
    { zone: 'utc' },
  );
}

/**
 * Mở rộng các lần lặp của một chuỗi trong khoảng [rangeStartUtc, rangeEndUtc).
 *
 * Quy tắc DST: RRULE được mở rộng theo giờ tường địa phương (wall-clock) của `recurrence_tz`,
 * sau đó từng lần lặp được quy đổi độc lập sang UTC bằng IANA timezone. Nhờ vậy chuỗi 09:00
 * America/New_York vẫn là 09:00 sau mốc đổi giờ (UTC đổi từ 14:00Z sang 13:00Z).
 */
export function expandRecurrence(
  event: RecurringEventShape,
  rangeStartUtc: Date,
  rangeEndUtc: Date,
  opts: { max?: number } = {},
): Occurrence[] {
  const max = opts.max ?? MAX_RECURRENCE_OCCURRENCES;
  if (!event.rrule || !event.recurrence_dtstart_local || !event.recurrence_tz) return [];
  if (rangeEndUtc.getTime() <= rangeStartUtc.getTime() || max <= 0) return [];
  if (validateRruleString(event.rrule)) return [];

  const tz = event.recurrence_tz;
  const isAllDay = event.is_all_day === true;
  const dtLocal = DateTime.fromFormat(event.recurrence_dtstart_local.slice(0, 19), LOCAL_DATETIME_FORMAT, { zone: tz });
  if (!dtLocal.isValid) return [];

  const ruleOpts = RRule.parseString(normalizeRrule(event.rrule));
  const rule = new RRule({ ...ruleOpts, dtstart: pseudo(dtLocal).toJSDate() });

  // Khoảng truy vấn (UTC thật) → khoảng giờ tường địa phương tương ứng, nới ±1 ngày để bù lệch offset/DST
  const fromWall = pseudo(DateTime.fromJSDate(rangeStartUtc, { zone: tz }).minus({ days: 1 }));
  const toWall = pseudo(DateTime.fromJSDate(rangeEndUtc, { zone: tz }).plus({ days: 1 }));
  const candidates = rule.between(fromWall.toJSDate(), toWall.toJSDate(), true);

  const out: Occurrence[] = [];
  for (const candidate of candidates) {
    const wall = DateTime.fromJSDate(candidate, { zone: 'utc' });
    if (isAllDay) {
      const dateStr = wall.toFormat('yyyy-MM-dd');
      const dayStart = DateTime.fromISO(dateStr, { zone: tz }).startOf('day');
      if (!dayStart.isValid) continue;
      const startUtc = dayStart.toUTC().toJSDate();
      if (startUtc.getTime() >= rangeStartUtc.getTime() && startUtc.getTime() < rangeEndUtc.getTime()) {
        out.push({ key: dateStr, startUtc, localStart: `${dateStr} 00:00:00`, isAllDay: true });
      }
    } else {
      const real = DateTime.fromObject(
        { year: wall.year, month: wall.month, day: wall.day, hour: wall.hour, minute: wall.minute, second: wall.second },
        { zone: tz },
      );
      if (!real.isValid) continue;
      const startUtc = real.toUTC().toJSDate();
      if (startUtc.getTime() >= rangeStartUtc.getTime() && startUtc.getTime() < rangeEndUtc.getTime()) {
        out.push({ key: startUtc.toISOString(), startUtc, localStart: real.toFormat(LOCAL_DATETIME_FORMAT), isAllDay: false });
      }
    }
    if (out.length >= max) break;
  }
  return out;
}

/** Thời điểm bắt đầu của một occurrence (UTC) của event đơn (không lặp). */
export function singleEventStartUtc(ev: {
  is_all_day: boolean;
  start_at: Date | null;
  start_date: Date | null;
  timezone: string;
}): Date | null {
  if (!ev.is_all_day) return ev.start_at;
  if (!ev.start_date) return null;
  // start_date là DATE (UTC midnight trong Prisma) → lấy chuỗi ngày rồi dựng 00:00 giờ địa phương của event
  const dateStr = ev.start_date.toISOString().slice(0, 10);
  const dt = DateTime.fromISO(dateStr, { zone: ev.timezone }).startOf('day');
  return dt.isValid ? dt.toUTC().toJSDate() : null;
}

/** Khoảng thời lượng (ms) của một event để suy ra end của từng occurrence (timed). */
export function eventDurationMs(ev: { is_all_day: boolean; start_at: Date | null; end_at: Date | null; start_date: Date | null; end_date: Date | null }): number {
  if (!ev.is_all_day && ev.start_at && ev.end_at) return Math.max(0, ev.end_at.getTime() - ev.start_at.getTime());
  if (ev.start_date && ev.end_date) return Math.max(0, ev.end_date.getTime() - ev.start_date.getTime());
  return 0;
}