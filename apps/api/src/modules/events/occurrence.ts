import { DateTime } from 'luxon';
import {
  eventDurationMs,
  expandRecurrence,
  LOCAL_DATETIME_FORMAT,
  normalizeRrule,
  type Occurrence,
  type RecurringEventShape,
} from '@cadence/shared';
import type { PrivacyEvent, EventVisibility, OccurrenceMeta } from './event-privacy';

export type EventStatus = 'CONFIRMED' | 'TENTATIVE' | 'CANCELLED';

/** Hình dạng một dòng bảng events (đủ cột cho Phase 2). */
export interface EventRow {
  id: string;
  calendar_id: string;
  created_by: string;
  title: string;
  description: string | null;
  location_text: string | null;
  location_url: string | null;
  meeting_url: string | null;
  color: string | null;
  is_all_day: boolean;
  start_at: Date | null;
  end_at: Date | null;
  start_date: Date | null;
  end_date: Date | null;
  timezone: string;
  rrule: string | null;
  series_id: string;
  recurrence_dtstart_local: Date | null;
  recurrence_tz: string | null;
  visibility_override: EventVisibility | null;
  status: EventStatus;
  created_at: Date;
  updated_at: Date;
  deleted_at: Date | null;
}

export const eventSelect = {
  id: true,
  calendar_id: true,
  created_by: true,
  title: true,
  description: true,
  location_text: true,
  location_url: true,
  meeting_url: true,
  color: true,
  is_all_day: true,
  start_at: true,
  end_at: true,
  start_date: true,
  end_date: true,
  timezone: true,
  rrule: true,
  series_id: true,
  recurrence_dtstart_local: true,
  recurrence_tz: true,
  visibility_override: true,
  status: true,
  created_at: true,
  updated_at: true,
  deleted_at: true,
} as const;

export interface ExceptionRow {
  id: string;
  event_id: string;
  occurrence_key: string;
  occurrence_start_at: Date | null;
  occurrence_start_date: Date | string | null;
  action: 'CANCELLED' | 'MODIFIED';
  title: string | null;
  description: string | null;
  location_text: string | null;
  location_url: string | null;
  meeting_url: string | null;
  color: string | null;
  is_all_day: boolean | null;
  start_at: Date | null;
  end_at: Date | null;
  start_date: Date | string | null;
  end_date: Date | string | null;
  visibility_override: EventVisibility | null;
  created_by: string;
  created_at: Date;
  updated_at: Date;
}

// ------------------------------------------------------------------ wall-clock / date helpers

const pad2 = (n: number) => String(n).padStart(2, '0');

/** Format một Date (đang biểu diễn giờ tường trong các thành phần UTC) thành 'yyyy-MM-dd HH:mm:ss'. */
export function formatWallUtc(d: Date): string {
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}`;
}

/** Giờ tường địa phương 'yyyy-MM-dd HH:mm:ss' của một instant UTC trong timezone IANA. */
export function wallFromInstant(instant: Date, tz: string): string {
  return DateTime.fromJSDate(instant, { zone: tz }).toFormat(LOCAL_DATETIME_FORMAT);
}

/** Quy đổi giờ tường địa phương trong tz → instant UTC. */
export function wallToInstant(local: string, tz: string): Date | null {
  const dt = DateTime.fromFormat(local.slice(0, 19), LOCAL_DATETIME_FORMAT, { zone: tz });
  return dt.isValid ? dt.toUTC().toJSDate() : null;
}

/** Giờ tường 'yyyy-MM-dd HH:mm:ss' → Date có các thành phần UTC tương ứng (để lưu timestamp without tz). */
export function wallToDate(local: string): Date {
  const dt = DateTime.fromFormat(local.slice(0, 19), LOCAL_DATETIME_FORMAT, { zone: 'utc' });
  return dt.toJSDate();
}

export function dateOnlyToDate(s: string): Date {
  return new Date(`${s.slice(0, 10)}T00:00:00.000Z`);
}

export function dateToDateOnly(d: Date | string): string {
  if (typeof d === 'string') return d.slice(0, 10);
  return d.toISOString().slice(0, 10);
}

export function addDaysToDateOnly(s: string, days: number): string {
  const d = dateOnlyToDate(s);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function asDateOrNull(v: Date | string | null | undefined): Date | null {
  if (v === null || v === undefined) return null;
  return v instanceof Date ? v : new Date(v);
}

function asDateOnlyOrNull(v: Date | string | null | undefined): Date | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return new Date(Date.UTC(v.getUTCFullYear(), v.getUTCMonth(), v.getUTCDate()));
  return dateOnlyToDate(v);
}

/** Chuẩn hóa dòng event_exceptions thô (pg trả date dạng Date hoặc string tùy driver). */
export function mapExceptionRow(r: ExceptionRow): ExceptionRow {
  return {
    ...r,
    occurrence_start_at: asDateOrNull(r.occurrence_start_at),
    occurrence_start_date: asDateOnlyOrNull(r.occurrence_start_date),
    start_at: asDateOrNull(r.start_at),
    end_at: asDateOrNull(r.end_at),
    start_date: asDateOnlyOrNull(r.start_date),
    end_date: asDateOnlyOrNull(r.end_date),
  };
}

// ------------------------------------------------------------------ recurrence helpers

export function toRecurrenceShape(master: Pick<EventRow, 'rrule' | 'recurrence_dtstart_local' | 'recurrence_tz' | 'is_all_day'>): RecurringEventShape {
  return {
    rrule: master.rrule,
    recurrence_dtstart_local: master.recurrence_dtstart_local ? formatWallUtc(master.recurrence_dtstart_local) : null,
    recurrence_tz: master.recurrence_tz,
    is_all_day: master.is_all_day,
  };
}

/** Instant UTC của lần lặp đầu tiên (dtstart) theo recurrence_tz. */
export function dtstartInstant(master: EventRow): Date | null {
  if (!master.recurrence_dtstart_local || !master.recurrence_tz) return null;
  const local = formatWallUtc(master.recurrence_dtstart_local);
  if (master.is_all_day) {
    const dt = DateTime.fromISO(local.slice(0, 10), { zone: master.recurrence_tz }).startOf('day');
    return dt.isValid ? dt.toUTC().toJSDate() : null;
  }
  return wallToInstant(local, master.recurrence_tz);
}

/** Timed: ISO UTC chuẩn hóa; all-day: 'YYYY-MM-DD'. Trả null nếu key sai định dạng. */
export function normalizeOccurrenceParam(master: Pick<EventRow, 'is_all_day'>, raw: string): string | null {
  if (master.is_all_day) {
    return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : null;
  }
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(raw)) return null;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/**
 * Tìm một occurrence của chuỗi theo key (cục bộ quanh key ±2 ngày, không phụ thuộc vị trí trong chuỗi).
 */
export function findOccurrence(master: EventRow, rawKey: string): Occurrence | null {
  if (!master.rrule || !master.recurrence_dtstart_local || !master.recurrence_tz) return null;
  const key = normalizeOccurrenceParam(master, rawKey);
  if (!key) return null;
  const shape = toRecurrenceShape(master);
  if (master.is_all_day) {
    const dayStart = DateTime.fromISO(key, { zone: master.recurrence_tz }).startOf('day');
    if (!dayStart.isValid) return null;
    const startUtc = dayStart.toUTC().toJSDate();
    const occs = expandRecurrence(shape, new Date(startUtc.getTime() - 2 * 86400000), new Date(startUtc.getTime() + 2 * 86400000), { max: 20 });
    return occs.find((o) => o.key === key) ?? null;
  }
  const t = new Date(key).getTime();
  const occs = expandRecurrence(shape, new Date(t - 2 * 86400000), new Date(t + 2 * 86400000), { max: 20 });
  return occs.find((o) => o.key === key) ?? null;
}

/**
 * Xác định vị trí (index) của occurrence trong toàn chuỗi tính từ dtstart.
 * Dùng cho scope=following. Giới hạn 1000 lần lặp đầu tiên.
 */
export function locateOccurrence(
  master: EventRow,
  rawKey: string,
): { key: string; occ: Occurrence; index: number; occurrences: Occurrence[] } | null {
  if (!master.rrule || !master.recurrence_dtstart_local || !master.recurrence_tz) return null;
  const key = normalizeOccurrenceParam(master, rawKey);
  if (!key) return null;
  const startUtc = dtstartInstant(master);
  if (!startUtc) return null;
  let keyDate: Date;
  if (master.is_all_day) {
    const dt = DateTime.fromISO(key, { zone: master.recurrence_tz }).startOf('day');
    if (!dt.isValid) return null;
    keyDate = dt.toUTC().toJSDate();
  } else {
    keyDate = new Date(key);
  }
  const rangeEnd = new Date(keyDate.getTime() + (master.is_all_day ? 86400000 : 1));
  if (rangeEnd.getTime() <= startUtc.getTime()) return null;
  const occurrences = expandRecurrence(toRecurrenceShape(master), startUtc, rangeEnd, { max: 1000 });
  const index = occurrences.findIndex((o) => o.key === key);
  if (index < 0) return null;
  return { key, occ: occurrences[index], index, occurrences };
}

/** Dựng lại một occurrence từ exception khi occurrence không còn trong chuỗi mở rộng (hiếm). */
export function occurrenceFromException(master: EventRow, ex: ExceptionRow, key: string): Occurrence {
  if (master.is_all_day) {
    const tz = master.recurrence_tz ?? master.timezone;
    const dt = DateTime.fromISO(key, { zone: tz }).startOf('day');
    return {
      key,
      startUtc: dt.isValid ? dt.toUTC().toJSDate() : dateOnlyToDate(key),
      localStart: `${key} 00:00:00`,
      isAllDay: true,
    };
  }
  const startUtc = ex.occurrence_start_at ?? new Date(key);
  return { key, startUtc, localStart: '', isAllDay: false };
}

// ------------------------------------------------------------------ RRULE string manipulation (không cần import rrule)

export function getRruleValue(rrule: string, name: string): string | null {
  const up = name.toUpperCase();
  for (const part of normalizeRrule(rrule).split(';')) {
    const p = part.trim();
    if (!p) continue;
    const eq = p.indexOf('=');
    if (eq < 0) continue;
    if (p.slice(0, eq).toUpperCase() === up) return p.slice(eq + 1);
  }
  return null;
}

export function setRruleValue(rrule: string, name: string, value: string): string {
  const up = name.toUpperCase();
  let found = false;
  const parts = normalizeRrule(rrule)
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((p) => {
      const eq = p.indexOf('=');
      if (eq < 0) return p;
      const k = p.slice(0, eq);
      if (k.toUpperCase() === up) {
        found = true;
        return `${k}=${value}`;
      }
      return p;
    });
  if (!found) parts.push(`${up}=${value}`);
  return parts.join(';');
}

/**
 * UNTIL cho RRULE sao cho lần lặp `occ` (giờ tường địa phương) là lần cuối được bao gồm.
 * expandRecurrence mở rộng theo "giờ tường giả UTC" nên UNTIL được viết từ localStart dạng UTC.
 */
export function pseudoUntilForOccurrence(occ: Occurrence): string {
  const local = occ.localStart.slice(0, 19);
  return `${local.slice(0, 4)}${local.slice(5, 7)}${local.slice(8, 10)}T${local.slice(11, 13)}${local.slice(14, 16)}${local.slice(17, 19)}Z`;
}

// ------------------------------------------------------------------ effective occurrence (gộp exception)

export interface EffectiveOccurrence {
  /** Các trường hiệu lực (id = master.id) với thời gian hiệu lực đã áp exception. */
  view: PrivacyEvent & { series_id: string; recurrence_tz: string | null };
  isAllDay: boolean;
  startAt: Date | null;
  endAt: Date | null;
  /** UTC midnight của ngày bắt đầu (all-day) */
  startDate: Date | null;
  endDate: Date | null;
}

/**
 * Gộp exception (nếu có) lên master cho một occurrence:
 *  - trường văn bản/màu/visibility: override nếu khác null, ngược lại lấy master;
 *  - thời gian: timed ưu tiên start_at/end_at của exception, nếu không có thì occurrence.startUtc + duration master;
 *  - all-day: start_date = ngày của key, end_date = start + (master.end_date - master.start_date) ngày, hoặc override.
 */
export function buildEffectiveOccurrence(master: EventRow, occ: Occurrence, exception: ExceptionRow | null): EffectiveOccurrence {
  const ex = exception && exception.action === 'MODIFIED' ? exception : null;
  const visibility_override = ex?.visibility_override ?? master.visibility_override;
  const isAllDay = ex?.is_all_day ?? master.is_all_day;
  const base = {
    id: master.id,
    calendar_id: master.calendar_id,
    created_by: master.created_by,
    title: ex?.title ?? master.title,
    description: ex?.description ?? master.description,
    location_text: ex?.location_text ?? master.location_text,
    location_url: ex?.location_url ?? master.location_url,
    meeting_url: ex?.meeting_url ?? master.meeting_url,
    color: ex?.color ?? master.color,
    timezone: master.timezone,
    rrule: master.rrule,
    visibility_override,
    status: master.status,
    created_at: master.created_at,
    updated_at: exception?.updated_at ?? master.updated_at,
    series_id: master.series_id,
    recurrence_tz: master.recurrence_tz,
  };

  if (isAllDay) {
    let startStr: string;
    let endStr: string;
    if (master.is_all_day) {
      startStr = ex?.start_date ? dateToDateOnly(ex.start_date) : occ.key.slice(0, 10);
      if (ex?.end_date) {
        endStr = dateToDateOnly(ex.end_date);
      } else {
        const masterDays =
          master.start_date && master.end_date
            ? Math.max(1, Math.round((dateOnlyToDate(dateToDateOnly(master.end_date)).getTime() - dateOnlyToDate(dateToDateOnly(master.start_date)).getTime()) / 86400000))
            : 1;
        endStr = addDaysToDateOnly(startStr, masterDays);
      }
    } else {
      startStr = ex?.start_date ? dateToDateOnly(ex.start_date) : occ.key.slice(0, 10);
      endStr = ex?.end_date ? dateToDateOnly(ex.end_date) : addDaysToDateOnly(startStr, 1);
    }
    const startDate = dateOnlyToDate(startStr);
    const endDate = dateOnlyToDate(endStr);
    return {
      view: {
        ...base,
        is_all_day: true,
        start_at: null,
        end_at: null,
        start_date: startDate,
        end_date: endDate,
      },
      isAllDay: true,
      startAt: null,
      endAt: null,
      startDate,
      endDate,
    };
  }

  let startAt: Date;
  let endAt: Date;
  if (master.is_all_day) {
    // Master cả ngày nhưng occurrence bị đổi sang timed qua exception
    startAt = ex?.start_at ?? occ.startUtc;
    const masterDays =
      master.start_date && master.end_date
        ? Math.max(1, Math.round((dateOnlyToDate(dateToDateOnly(master.end_date)).getTime() - dateOnlyToDate(dateToDateOnly(master.start_date)).getTime()) / 86400000))
        : 1;
    endAt = ex?.end_at ?? new Date(startAt.getTime() + masterDays * 86400000);
  } else {
    const duration = eventDurationMs(master);
    startAt = ex?.start_at ?? occ.startUtc;
    endAt = ex?.end_at ?? new Date(startAt.getTime() + duration);
  }
  return {
    view: {
      ...base,
      is_all_day: false,
      start_at: startAt,
      end_at: endAt,
      start_date: null,
      end_date: null,
    },
    isAllDay: false,
    startAt,
    endAt,
    startDate: null,
    endDate: null,
  };
}

export function occurrenceMetaFor(master: EventRow, occ: Occurrence, exception: ExceptionRow | null): OccurrenceMeta {
  return {
    masterId: master.id,
    seriesId: master.series_id,
    rrule: normalizeRrule(master.rrule ?? ''),
    recurrenceTz: master.recurrence_tz,
    occurrenceKey: occ.key,
    occurrenceStartAt: occ.startUtc,
    originalStartAt: occ.key,
  };
}
