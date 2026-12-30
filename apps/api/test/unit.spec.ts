import { describe, expect, it } from 'vitest';
import {
  isCommonPassword,
  isValidIanaTimezone,
  eventTimingError,
  sanitizeTiptapDoc,
  TiptapValidationError,
  LIMITS,
} from '@cadence/shared';
import { csvCell, toCsv } from '../src/common/csv';
import { redactSecrets } from '../src/infra/audit.service';
import { serializeEventForAccess, toBusyEventDto, type PrivacyEvent } from '../src/modules/events/event-privacy';
import { normalizeIp } from '../src/common/crypto';

describe('csvCell / toCsv — chống CSV injection', () => {
  it('thêm tiền tố nháy đơn cho ô bắt đầu bằng = + - @ tab CR', () => {
    expect(csvCell('=cmd|calc')).toBe(`"'=cmd|calc"`);
    expect(csvCell('+1+1')).toBe(`"'+1+1"`);
    expect(csvCell('-2+3')).toBe(`"'-2+3"`);
    expect(csvCell('@SUM(A1)')).toBe(`"'@SUM(A1)"`);
    expect(csvCell('\t=1')).toBe(`"'\t=1"`);
    expect(csvCell('\r=1')).toBe(`"'\r=1"`);
  });
  it('quote kép chuẩn RFC4180 và không thêm tiền tố cho ô an toàn', () => {
    expect(csvCell('a"b,c')).toBe('"a""b,c"');
    expect(csvCell('bình thường')).toBe('"bình thường"');
    expect(csvCell(null)).toBe('""');
    expect(csvCell('=1\n=2')).toBe(`"'=1\n=2"`);
    expect(toCsv(['a', 'b'], [['=x', 'y']])).toBe('"a","b"\r\n"\'=x","y"\r\n');
  });
});

describe('redactSecrets — audit không lưu secrets', () => {
  it('ẩn khóa nhạy cảm ở mọi độ sâu, cắt chuỗi dài', () => {
    const redacted = redactSecrets({
      email: 'a@b.c',
      password: 'secret',
      nested: { access_token: 'abc', newPassword: 'x', ok: 1 },
      list: [{ otp: '123456', hash: 'zzz', keep: true }],
      long: 'x'.repeat(2000),
    }) as Record<string, unknown>;
    expect(redacted.email).toBe('a@b.c');
    expect(redacted.password).toBe('***');
    expect((redacted.nested as Record<string, unknown>).access_token).toBe('***');
    expect((redacted.nested as Record<string, unknown>).newPassword).toBe('***');
    expect((redacted.nested as Record<string, unknown>).ok).toBe(1);
    expect((redacted.list as Array<Record<string, unknown>>)[0]).toEqual({ otp: '***', hash: '***', keep: true });
    expect((redacted.long as string).length).toBeLessThan(1100);
  });
});

describe('sanitizeTiptapDoc — whitelist chống XSS', () => {
  it('nhận tài liệu hợp lệ và giữ node/mark được phép', () => {
    const input = {
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Tiêu đề' }] },
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'đậm', marks: [{ type: 'bold' }, { type: 'highlight', attrs: { color: '#ffff00' } }] },
            { type: 'text', text: 'link', marks: [{ type: 'link', attrs: { href: 'https://example.com', target: '_self' } }] },
          ],
        },
        { type: 'codeBlock', attrs: { language: 'ts' }, content: [{ type: 'text', text: 'const a = 1;' }] },
        { type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: true }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'xong' }] }] }] },
        { type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableHeader', attrs: { colspan: 2 }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'A' }] }] }] }] },
        { type: 'image', attrs: { src: 'https://cdn.example.com/a.png', alt: 'ảnh' } },
      ],
    };
    const { doc, text } = sanitizeTiptapDoc(input);
    expect(doc.type).toBe('doc');
    const heading = doc.content![0]!;
    expect(heading.attrs).toEqual({ level: 2 });
    const marks = doc.content![1]!.content![1]!.marks!;
    expect(marks).toEqual([{ type: 'link', attrs: { href: 'https://example.com/', target: '_blank', rel: 'noopener noreferrer nofollow' } }]);
    expect(doc.content![2]!.attrs).toEqual({ language: 'ts' });
    expect(text).toContain('Tiêu đề');
    expect(text).toContain('const a = 1;');
    expect(text).toContain('xong');
  });

  it('loại script/iframe/style, thuộc tính on*, URL javascript:, màu không hợp lệ, level ngoài 1..6', () => {
    const evil = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'hi', marks: [{ type: 'link', attrs: { href: ' JaVaScRiPt:alert(1)' } }, { type: 'textStyle', attrs: { color: 'red' } }] }] },
        { type: 'script', content: [{ type: 'text', text: 'alert(1)' }] },
        { type: 'iframe', attrs: { src: 'https://evil.example' } },
        { type: 'heading', attrs: { level: 99 }, content: [{ type: 'text', text: 'h' }] },
        { type: 'image', attrs: { src: 'data:image/svg+xml;base64,PHN2Zz4=', alt: 'x', onerror: 'alert(1)' } },
        { type: 'image', attrs: { src: 'https://ok.example/i.png', alt: 'ok', onerror: 'alert(1)', style: 'x' } },
        { type: 'paragraph', content: [{ type: 'text', text: 'giữ text', marks: [{ type: 'unknownMark' }] }] },
      ],
    };
    const { doc, text } = sanitizeTiptapDoc(evil);
    const json = JSON.stringify(doc);
    expect(json).not.toContain('script');
    expect(json).not.toContain('iframe');
    expect(json).not.toContain('javascript');
    expect(json).not.toContain('onerror');
    expect(json).not.toContain('data:image');
    expect(json).not.toContain('unknownMark');
    expect(doc.content![0]!.content![0]!.marks).toBeUndefined();
    expect(doc.content![1]).toEqual({ type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'h' }] });
    const imgs = doc.content!.filter((n) => n.type === 'image');
    expect(imgs).toHaveLength(1);
    expect(imgs[0]!.attrs).toEqual({ src: 'https://ok.example/i.png', alt: 'ok' });
    expect(doc.content!.some((n) => n.type === 'script' || n.type === 'iframe')).toBe(false);
    expect(text).toContain('giữ text');
    expect(text).not.toContain('alert(1)');
  });

  it('giữ căn lề hợp lệ (textAlign left/center/right/justify) trên paragraph & heading, loại giá trị lạ', () => {
    const { doc } = sanitizeTiptapDoc({
      type: 'doc',
      content: [
        { type: 'paragraph', attrs: { textAlign: 'center' }, content: [{ type: 'text', text: 'giữa' }] },
        { type: 'heading', attrs: { level: 3, textAlign: 'right' }, content: [{ type: 'text', text: 'phải' }] },
        { type: 'paragraph', attrs: { textAlign: 'expression(alert(1))' }, content: [{ type: 'text', text: 'lạ' }] },
        { type: 'heading', attrs: { level: 2, textAlign: 'justify', onclick: 'x' }, content: [{ type: 'text', text: 'đều' }] },
      ],
    });
    expect(doc.content![0]!.attrs).toEqual({ textAlign: 'center' });
    expect(doc.content![1]!.attrs).toEqual({ level: 3, textAlign: 'right' });
    expect(doc.content![2]!.attrs).toBeUndefined();
    expect(doc.content![3]!.attrs).toEqual({ level: 2, textAlign: 'justify' });
  });

  it('từ chối root không phải doc, node thiếu type, quá sâu, quá lớn, text quá dài', () => {
    expect(() => sanitizeTiptapDoc(null)).toThrow(TiptapValidationError);
    expect(() => sanitizeTiptapDoc({ type: 'paragraph' })).toThrow(TiptapValidationError);
    expect(() => sanitizeTiptapDoc({ type: 'doc', content: [{ type: 'paragraph', content: 'string' }] })).not.toThrow();
    expect(() => sanitizeTiptapDoc({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 5 }] }] })).toThrow(TiptapValidationError);
    // quá sâu
    let node: Record<string, unknown> = { type: 'paragraph', content: [{ type: 'text', text: 'deep' }] };
    for (let i = 0; i < 60; i++) node = { type: 'blockquote', content: [node] };
    expect(() => sanitizeTiptapDoc({ type: 'doc', content: [node] })).toThrow(/too deeply/i);
    // text quá dài
    expect(() => sanitizeTiptapDoc({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'a'.repeat(LIMITS.NOTE_TEXT_MAX + 1) }] }] })).toThrow(/too long/i);
    // quá nhiều node
    const many = Array.from({ length: 21000 }, () => ({ type: 'paragraph' }));
    expect(() => sanitizeTiptapDoc({ type: 'doc', content: many })).toThrow(/too many nodes/i);
  });
});

describe('Tiện ích thời gian & mật khẩu', () => {
  it('timezone IANA hợp lệ / không hợp lệ', () => {
    expect(isValidIanaTimezone('Asia/Ho_Chi_Minh')).toBe(true);
    expect(isValidIanaTimezone('America/New_York')).toBe(true);
    expect(isValidIanaTimezone('UTC')).toBe(true);
    expect(isValidIanaTimezone('Mars/Olympus')).toBe(false);
    expect(isValidIanaTimezone('')).toBe(false);
    expect(isValidIanaTimezone('Asia/Ho_Chi_Minh; DROP TABLE')).toBe(false);
    expect(isValidIanaTimezone('<script>')).toBe(false);
  });
  it('chặn mật khẩu phổ biến & biến thể, không chặn mật khẩu mạnh', () => {
    expect(isCommonPassword('password')).toBe(true);
    expect(isCommonPassword('Password123!')).toBe(true);
    expect(isCommonPassword('matkhau123')).toBe(true);
    expect(isCommonPassword('aaaaaaaaaaaa')).toBe(true);
    expect(isCommonPassword('Str0ng-Pass!2026')).toBe(false);
    expect(isCommonPassword('X7#pQ2$vL9@m')).toBe(false);
  });
  it('eventTimingError phát hiện đúng lỗi', () => {
    expect(eventTimingError({ isAllDay: false, startAt: '2027-01-01T02:00:00Z', endAt: '2027-01-01T03:00:00Z', startDate: null, endDate: null })).toBeNull();
    expect(eventTimingError({ isAllDay: false, startAt: '2027-01-01T03:00:00Z', endAt: '2027-01-01T02:00:00Z', startDate: null, endDate: null })).toBe('END_BEFORE_START');
    expect(eventTimingError({ isAllDay: false, startAt: null, endAt: null, startDate: null, endDate: null })).toBe('INVALID_RANGE');
    expect(eventTimingError({ isAllDay: true, startAt: null, endAt: null, startDate: '2027-01-01', endDate: '2027-01-02' })).toBeNull();
    expect(eventTimingError({ isAllDay: true, startAt: null, endAt: null, startDate: '2027-01-02', endDate: '2027-01-02' })).toBe('END_BEFORE_START');
    expect(eventTimingError({ isAllDay: true, startAt: null, endAt: null, startDate: '2027-01-01', endDate: null })).toBe('INVALID_RANGE');
  });
  it('normalizeIp chuẩn hóa IPv4-mapped và loại giá trị rác', () => {
    expect(normalizeIp('::ffff:127.0.0.1')).toBe('127.0.0.1');
    expect(normalizeIp('::1')).toBe('127.0.0.1');
    expect(normalizeIp('203.0.113.5:5555')).toBe('203.0.113.5');
    expect(normalizeIp('2001:db8::1')).toBe('2001:db8::1');
    expect(normalizeIp('not-an-ip')).toBeNull();
    expect(normalizeIp(undefined)).toBeNull();
  });
});

describe('serializeEventForAccess — quyền riêng tư lịch thuần', () => {
  const baseEvent: PrivacyEvent = {
    id: 'evt-secret-id',
    calendar_id: 'cal-1',
    created_by: 'owner-1',
    title: 'Tiêu đề bí mật',
    description: 'Mô tả bí mật',
    location_text: 'Địa điểm bí mật',
    location_url: 'https://maps.example/secret',
    meeting_url: 'https://meet.example/secret',
    color: '#111111',
    is_all_day: false,
    start_at: new Date('2027-02-10T02:00:00Z'),
    end_at: new Date('2027-02-10T03:00:00Z'),
    start_date: null,
    end_date: null,
    timezone: 'Asia/Ho_Chi_Minh',
    rrule: null,
    visibility_override: null,
    status: 'CONFIRMED',
    created_at: new Date('2027-01-01T00:00:00Z'),
    updated_at: new Date('2027-01-01T00:00:00Z'),
  };
  const calFull = { owner_id: 'owner-1', default_visibility: 'FULL_DETAILS' as const };

  it('BUSY_ONLY chỉ còn 4 trường busy/isAllDay/startAt/endAt', () => {
    const calBusyOnly = { owner_id: 'owner-1', default_visibility: 'BUSY_ONLY' as const };
    const busy = serializeEventForAccess(baseEvent, calBusyOnly, { role: 'VIEWER' })!;
    expect(busy).toEqual({ busy: true, isAllDay: false, startAt: '2027-02-10T02:00:00.000Z', endAt: '2027-02-10T03:00:00.000Z' });
    const raw = JSON.stringify(busy);
    for (const s of ['evt-secret-id', 'Tiêu đề bí mật', 'Mô tả bí mật', 'Địa điểm bí mật', 'cal-1', 'owner-1', 'meet.example']) {
      expect(raw).not.toContain(s);
    }
    expect(Object.keys(busy).sort()).toEqual(['busy', 'endAt', 'isAllDay', 'startAt']);
  });
  it('BUSY_ONLY cho sự kiện cả ngày chỉ có busy/isAllDay/startDate/endDate', () => {
    const allDay: PrivacyEvent = { ...baseEvent, is_all_day: true, start_at: null, end_at: null, start_date: new Date('2027-02-01T00:00:00Z'), end_date: new Date('2027-02-03T00:00:00Z') };
    expect(toBusyEventDto(allDay)).toEqual({ busy: true, isAllDay: true, startDate: '2027-02-01', endDate: '2027-02-03' });
    expect(serializeEventForAccess({ ...allDay, visibility_override: 'BUSY_ONLY' }, calFull, { role: 'COMMENTER' })).toEqual({
      busy: true, isAllDay: true, startDate: '2027-02-01', endDate: '2027-02-03',
    });
  });
  it('PRIVATE → null với non-owner (kể cả EDITOR); OWNER luôn thấy đủ', () => {
    expect(serializeEventForAccess({ ...baseEvent, visibility_override: 'PRIVATE' }, calFull, { role: 'EDITOR' })).toBeNull();
    expect(serializeEventForAccess(baseEvent, { owner_id: 'owner-1', default_visibility: 'PRIVATE' }, { role: 'VIEWER' })).toBeNull();
    const ownerView = serializeEventForAccess({ ...baseEvent, visibility_override: 'PRIVATE' }, { owner_id: 'owner-1', default_visibility: 'PRIVATE' }, { role: 'OWNER' })!;
    expect(ownerView).toMatchObject({ id: 'evt-secret-id', title: 'Tiêu đề bí mật' });
  });
  it('ghi đè theo event: FULL_DETAILS trên calendar BUSY_ONLY → thấy đủ; BUSY_ONLY trên calendar FULL → chỉ bận', () => {
    const calBusy = { owner_id: 'owner-1', default_visibility: 'BUSY_ONLY' as const };
    expect(serializeEventForAccess({ ...baseEvent, visibility_override: 'FULL_DETAILS' }, calBusy, { role: 'VIEWER' })).toMatchObject({ title: 'Tiêu đề bí mật' });
    expect(serializeEventForAccess({ ...baseEvent, visibility_override: 'BUSY_ONLY' }, calFull, { role: 'VIEWER' })).toEqual({
      busy: true, isAllDay: false, startAt: '2027-02-10T02:00:00.000Z', endAt: '2027-02-10T03:00:00.000Z',
    });
  });
});