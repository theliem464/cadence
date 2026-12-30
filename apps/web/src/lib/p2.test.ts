import { describe, expect, it } from 'vitest';
import { formatDateOnly, formatDateTime, newIdempotencyKey } from './p2';

describe('p2 helpers', () => {
  it('formatDateOnly đổi YYYY-MM-DD → DD/MM/YYYY và giữ nguyên chuỗi lạ', () => {
    expect(formatDateOnly('2027-03-05')).toBe('05/03/2027');
    expect(formatDateOnly('bad')).toBe('bad');
  });
  it('formatDateTime theo múi giờ và trả — cho giá trị rỗng', () => {
    expect(formatDateTime(null)).toBe('—');
    const iso = '2027-03-15T13:00:00.000Z';
    expect(formatDateTime(iso, 'America/New_York', 'en')).toBe('15/03/2027, 09:00');
    expect(formatDateTime(iso, 'Asia/Ho_Chi_Minh', 'vi')).toBe('20:00 15/03/2027');
    // qua DST: 2027-03-15 là EDT (UTC-4) → 09:00; 2027-03-08 là EST (UTC-5) → 08:00
    expect(formatDateTime('2027-03-08T13:00:00.000Z', 'America/New_York', 'en')).toBe('08/03/2027, 08:00');
  });
  it('newIdempotencyKey tạo khoá duy nhất', () => {
    const a = newIdempotencyKey();
    const b = newIdempotencyKey();
    expect(a).not.toBe(b);
    expect(a.length).toBeGreaterThan(8);
  });
});