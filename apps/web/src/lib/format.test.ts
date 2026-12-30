import { describe, expect, it } from 'vitest';
import {
  addDaysToDate,
  bytesToMb,
  daysBetweenDates,
  formatBytes,
  formatDate,
  formatDateTime,
  formatTime,
  localInputToIso,
  mbToBytes,
  normalizeHexColor,
  parseReminderOffsets,
  pickTextColor,
  shortId,
  toDateTimeLocal,
} from './format';

describe('formatDate / formatTime / formatDateTime', () => {
  // 2026-01-15T12:30:00Z = 19:30 ngày 15/01/2026 tại Asia/Ho_Chi_Minh (UTC+7)
  const iso = '2026-01-15T12:30:00.000Z';

  it('formats date as DD/MM/YYYY in the user timezone', () => {
    expect(formatDate(iso, { timezone: 'Asia/Ho_Chi_Minh' })).toBe('15/01/2026');
  });

  it('formats date as YYYY-MM-DD when requested', () => {
    expect(formatDate(iso, { timezone: 'Asia/Ho_Chi_Minh', dateFormat: 'YYYY-MM-DD' })).toBe('2026-01-15');
  });

  it('respects the timezone when the UTC date differs from the local date', () => {
    expect(formatDate('2026-01-15T20:00:00.000Z', { timezone: 'Asia/Ho_Chi_Minh' })).toBe('16/01/2026');
    expect(formatDate('2026-01-15T20:00:00.000Z', { timezone: 'America/New_York' })).toBe('15/01/2026');
  });

  it('formats 24h and 12h time', () => {
    expect(formatTime(iso, { timezone: 'Asia/Ho_Chi_Minh', timeFormat: '24h' })).toBe('19:30');
    expect(formatTime('2026-01-15T07:05:00.000Z', { timezone: 'Asia/Ho_Chi_Minh', timeFormat: '24h' })).toBe('14:05');
    const twelve = formatTime('2026-01-15T07:30:00.000Z', {
      timezone: 'Asia/Ho_Chi_Minh',
      timeFormat: '12h',
      locale: 'en',
    });
    expect(twelve).toBe('2:30 PM');
  });

  it('combines date and time', () => {
    expect(
      formatDateTime(iso, { timezone: 'Asia/Ho_Chi_Minh', dateFormat: 'DD/MM/YYYY', timeFormat: '24h' }),
    ).toBe('15/01/2026 19:30');
  });

  it('returns an empty string for invalid or missing input', () => {
    expect(formatDate(null)).toBe('');
    expect(formatDate('not-a-date')).toBe('');
    expect(formatDateTime(undefined)).toBe('');
  });
});

describe('formatBytes', () => {
  it('returns 0 B for zero or invalid values', () => {
    expect(formatBytes(0, 'en')).toBe('0 B');
    expect(formatBytes(-5, 'en')).toBe('0 B');
    expect(formatBytes(Number.NaN, 'en')).toBe('0 B');
  });

  it('uses binary units', () => {
    expect(formatBytes(512, 'en')).toBe('512 B');
    expect(formatBytes(1024, 'en')).toBe('1 KB');
    expect(formatBytes(1536, 'en')).toBe('1.5 KB');
    expect(formatBytes(1024 * 1024, 'en')).toBe('1 MB');
    expect(formatBytes(1024 ** 3, 'en')).toBe('1 GB');
    expect(formatBytes(1024 ** 3 * 1.5, 'en')).toBe('1.5 GB');
    expect(formatBytes(1024 ** 4, 'en')).toBe('1 TB');
  });

  it('uses Vietnamese number formatting for vi locale', () => {
    expect(formatBytes(1536, 'vi')).toContain('KB');
    expect(formatBytes(1536, 'vi')).toContain(',');
  });
});

describe('date/time input helpers', () => {
  it('converts ISO to datetime-local in the given zone', () => {
    expect(toDateTimeLocal('2026-01-15T12:30:00.000Z', 'Asia/Ho_Chi_Minh')).toBe('2026-01-15T19:30');
    expect(toDateTimeLocal('2026-01-15T12:30:00.000Z', 'UTC')).toBe('2026-01-15T12:30');
    expect(toDateTimeLocal(null, 'UTC')).toBe('');
  });

  it('adds days across month and year boundaries', () => {
    expect(addDaysToDate('2026-01-31', 1)).toBe('2026-02-01');
    expect(addDaysToDate('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDaysToDate('2026-03-01', -1)).toBe('2026-02-28');
  });

  it('computes the number of days between two dates', () => {
    expect(daysBetweenDates('2026-01-01', '2026-01-03')).toBe(2);
    expect(daysBetweenDates('2026-01-03', '2026-01-01')).toBe(-2);
    expect(daysBetweenDates('2026-01-01', '2026-01-01')).toBe(0);
  });

  it('rejects malformed datetime-local input', () => {
    expect(localInputToIso('')).toBeNull();
    expect(localInputToIso('2026-01-15')).toBeNull();
    expect(localInputToIso('hello')).toBeNull();
  });

  it('parses local datetime-local values as a valid instant', () => {
    const iso = localInputToIso('2026-01-15T19:30');
    expect(iso).not.toBeNull();
    expect(new Date(iso as string).getTime()).toBe(new Date(2026, 0, 15, 19, 30, 0, 0).getTime());
  });
});

describe('colors', () => {
  it('normalizes valid hex colors to lowercase and falls back otherwise', () => {
    expect(normalizeHexColor('#AABBCC')).toBe('#aabbcc');
    expect(normalizeHexColor('red')).toBe('#64748b');
    expect(normalizeHexColor(null, '#000000')).toBe('#000000');
  });

  it('picks a readable text color', () => {
    expect(pickTextColor('#ffffff')).toBe('#0f172a');
    expect(pickTextColor('#fde047')).toBe('#0f172a');
    expect(pickTextColor('#000000')).toBe('#ffffff');
    expect(pickTextColor('#4f46e5')).toBe('#ffffff');
  });
});

describe('parseReminderOffsets', () => {
  it('returns an empty list for blank input', () => {
    expect(parseReminderOffsets('')).toEqual({ ok: true, values: [] });
    expect(parseReminderOffsets('   ')).toEqual({ ok: true, values: [] });
  });

  it('parses comma separated integers', () => {
    expect(parseReminderOffsets('1440, 60, 15')).toEqual({ ok: true, values: [1440, 60, 15] });
    expect(parseReminderOffsets('0')).toEqual({ ok: true, values: [0] });
  });

  it('rejects negative, decimal or out-of-range values', () => {
    expect(parseReminderOffsets('-5')).toEqual({ ok: false, error: 'format' });
    expect(parseReminderOffsets('1.5')).toEqual({ ok: false, error: 'format' });
    expect(parseReminderOffsets('abc')).toEqual({ ok: false, error: 'format' });
    expect(parseReminderOffsets('10081')).toEqual({ ok: false, error: 'format' });
  });

  it('rejects more than ten offsets', () => {
    const eleven = Array.from({ length: 11 }, () => '5').join(',');
    expect(parseReminderOffsets(eleven)).toEqual({ ok: false, error: 'count' });
  });
});

describe('size conversions and ids', () => {
  it('converts between MB and bytes', () => {
    expect(mbToBytes(1)).toBe(1048576);
    expect(mbToBytes(1024)).toBe(1073741824);
    expect(bytesToMb(1073741824)).toBe(1024);
    expect(bytesToMb(1572864)).toBe(1.5);
  });

  it('shortens long ids', () => {
    expect(shortId('1234567890abcdef')).toBe('12345678…');
    expect(shortId('abc')).toBe('abc');
    expect(shortId(null)).toBe('');
  });
});
