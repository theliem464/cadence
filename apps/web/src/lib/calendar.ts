import type { ApiEvent, FullEvent } from './types';

/** Khoảng thời gian tối đa cho một truy vấn sự kiện (API giới hạn 730 ngày; giữ biên an toàn 700). */
export const MAX_EVENT_RANGE_DAYS = 700;
export const EVENT_RANGE_MARGIN_DAYS = 31;

const DAY_MS = 86_400_000;

/**
 * Tính khoảng [from, to) gửi lên GET /events từ khoảng đang hiển thị của FullCalendar,
 * cộng thêm biên mỗi phía và cắt bớt để không vượt quá maxDays ngày.
 */
export function computeEventRange(
  viewStart: Date,
  viewEnd: Date,
  marginDays: number = EVENT_RANGE_MARGIN_DAYS,
  maxDays: number = MAX_EVENT_RANGE_DAYS,
): { from: string; to: string } {
  const marginMs = Math.max(0, marginDays) * DAY_MS;
  const startMs = viewStart.getTime();
  const endMs = viewEnd.getTime();
  const fromMs = startMs - marginMs;
  const maxMs = fromMs + Math.max(1, maxDays) * DAY_MS;
  let toMs = (endMs > startMs ? endMs : startMs + DAY_MS) + marginMs;
  if (toMs > maxMs) toMs = maxMs;
  if (toMs <= fromMs) toMs = fromMs + DAY_MS;
  return { from: new Date(fromMs).toISOString(), to: new Date(toMs).toISOString() };
}

/** Sự kiện đầy đủ (không phải khung "Bận" đã ẩn danh). */
export function isFullEvent(event: ApiEvent): event is FullEvent {
  return !(event && 'busy' in event && event.busy === true);
}

/** Khoảng thời gian dạng ngày 'YYYY-MM-DD' cộng thêm n ngày (dùng cho input date). */
export function dateInputValue(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** Khoảng thời gian dạng datetime-local từ một Date (giờ địa phương của trình duyệt). */
export function dateTimeInputValue(date: Date): string {
  const h = String(date.getHours()).padStart(2, '0');
  const min = String(date.getMinutes()).padStart(2, '0');
  return `${dateInputValue(date)}T${h}:${min}`;
}
