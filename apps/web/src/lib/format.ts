import { DateTime } from 'luxon';
import type { DateFormat, TimeFormat } from './types';

export interface DateFormatOptions {
  timezone?: string;
  dateFormat?: DateFormat;
  timeFormat?: TimeFormat;
  locale?: 'vi' | 'en';
}

function toZoned(iso: string | Date | null | undefined, timezone: string): DateTime | null {
  if (iso === null || iso === undefined || iso === '') return null;
  const dt = iso instanceof Date ? DateTime.fromJSDate(iso) : DateTime.fromISO(iso, { setZone: true });
  if (!dt.isValid) return null;
  const zoned = dt.setZone(timezone);
  return zoned.isValid ? zoned : null;
}

function luxonLocale(locale: 'vi' | 'en' | undefined): string {
  return locale === 'en' ? 'en-US' : 'vi';
}

/** Định dạng ngày theo preference (DD/MM/YYYY hoặc YYYY-MM-DD) trong múi giờ người dùng. */
export function formatDate(iso: string | Date | null | undefined, opts: DateFormatOptions = {}): string {
  const dt = toZoned(iso, opts.timezone ?? 'UTC');
  if (!dt) return '';
  return dt.setLocale(luxonLocale(opts.locale)).toFormat(opts.dateFormat === 'YYYY-MM-DD' ? 'yyyy-MM-dd' : 'dd/MM/yyyy');
}

/** Định dạng giờ theo preference (12h/24h). */
export function formatTime(iso: string | Date | null | undefined, opts: DateFormatOptions = {}): string {
  const dt = toZoned(iso, opts.timezone ?? 'UTC');
  if (!dt) return '';
  return dt.setLocale(luxonLocale(opts.locale)).toFormat(opts.timeFormat === '12h' ? 'h:mm a' : 'HH:mm');
}

/** Ngày + giờ theo preference. */
export function formatDateTime(iso: string | Date | null | undefined, opts: DateFormatOptions = {}): string {
  const date = formatDate(iso, opts);
  if (!date) return '';
  const time = formatTime(iso, opts);
  return time ? `${date} ${time}` : date;
}

/** Định dạng dung lượng (nhị phân 1024). */
export function formatBytes(bytes: number, locale: 'vi' | 'en' = 'vi'): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  const exponent = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / 1024 ** exponent;
  const formatted = new Intl.NumberFormat(locale === 'en' ? 'en-US' : 'vi-VN', {
    maximumFractionDigits: exponent === 0 ? 0 : 1,
  }).format(value);
  return `${formatted} ${units[exponent]}`;
}

/** ISO -> giá trị cho <input type="datetime-local"> (yyyy-MM-dd'T'HH:mm) theo múi giờ chỉ định. */
export function toDateTimeLocal(iso: string | null | undefined, zone = 'local'): string {
  const dt = toZoned(iso, zone);
  if (!dt) return '';
  return dt.toFormat("yyyy-MM-dd'T'HH:mm");
}

/** Giá trị datetime-local (giờ địa phương của trình duyệt) -> ISO UTC. */
export function localInputToIso(value: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value)) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

/** Cộng/trừ ngày trên chuỗi 'YYYY-MM-DD' (không phụ thuộc múi giờ máy). */
export function addDaysToDate(dateStr: string, days: number): string {
  const dt = DateTime.fromISO(dateStr, { zone: 'utc' });
  if (!dt.isValid) return dateStr;
  return dt.plus({ days }).toISODate() ?? dateStr;
}

/** Số ngày (ngày lịch) giữa 2 chuỗi 'YYYY-MM-DD': b - a. */
export function daysBetweenDates(startDate: string, endDate: string): number {
  const a = DateTime.fromISO(startDate, { zone: 'utc' });
  const b = DateTime.fromISO(endDate, { zone: 'utc' });
  if (!a.isValid || !b.isValid) return NaN;
  return Math.round(b.diff(a, 'days').days);
}

/** Chọn màu chữ tương phản cho nền hex (#rrggbb). */
export function pickTextColor(hex: string | null | undefined): '#ffffff' | '#0f172a' {
  const normalized = normalizeHexColor(hex, '#4f46e5');
  const r = parseInt(normalized.slice(1, 3), 16);
  const g = parseInt(normalized.slice(3, 5), 16);
  const b = parseInt(normalized.slice(5, 7), 16);
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.62 ? '#0f172a' : '#ffffff';
}

/** Chuẩn hóa mã màu hex 6 ký tự; trả về fallback nếu không hợp lệ. */
export function normalizeHexColor(value: string | null | undefined, fallback = '#64748b'): string {
  if (typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value)) return value.toLowerCase();
  return fallback;
}

export type ReminderParseResult = { ok: true; values: number[] } | { ok: false; error: 'format' | 'count' };

/** Phân tích danh sách mốc nhắc nhở (phút) từ chuỗi cách nhau bởi dấu phẩy. */
export function parseReminderOffsets(input: string): ReminderParseResult {
  const trimmed = input.trim();
  if (!trimmed) return { ok: true, values: [] };
  const parts = trimmed.split(/[,\s;]+/).filter(Boolean);
  const values: number[] = [];
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return { ok: false, error: 'format' };
    const value = Number(part);
    if (!Number.isSafeInteger(value) || value < 0 || value > 10080) return { ok: false, error: 'format' };
    values.push(value);
  }
  if (values.length > 10) return { ok: false, error: 'count' };
  return { ok: true, values };
}

/** Quy đổi MB -> byte (dùng cho form hạn mức / kích thước tệp). */
export function mbToBytes(mb: number): number {
  return Math.round(mb * 1024 * 1024);
}

/** Quy đổi byte -> MB (số thực, giữ tối đa 4 chữ số thập phân). */
export function bytesToMb(bytes: number): number {
  return Math.round((bytes / (1024 * 1024)) * 10000) / 10000;
}

/** Rút gọn ID dài để hiển thị trong bảng. */
export function shortId(id: string | null | undefined, length = 8): string {
  if (!id) return '';
  return id.length > length ? `${id.slice(0, length)}…` : id;
}
