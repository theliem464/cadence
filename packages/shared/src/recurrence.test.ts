import { describe, expect, it } from 'vitest';
import { DateTime } from 'luxon';
import { expandRecurrence, singleEventStartUtc, validateRruleString } from './recurrence';

describe('validateRruleString', () => {
  it('chấp nhận RRULE hợp lệ (có/không tiền tố RRULE:)', () => {
    expect(validateRruleString('FREQ=WEEKLY;BYDAY=MO,WE;COUNT=10')).toBeNull();
    expect(validateRruleString('RRULE:FREQ=DAILY;INTERVAL=2;UNTIL=20271231T235959Z')).toBeNull();
    expect(validateRruleString('FREQ=MONTHLY;BYMONTHDAY=15')).toBeNull();
    expect(validateRruleString('FREQ=YEARLY;BYMONTH=3;BYMONTHDAY=1')).toBeNull();
  });
  it('từ chối chuỗi rỗng, thiếu FREQ, FREQ lạ, COUNT/INTERVAL ngoài phạm vi, chèn DTSTART/EXDATE', () => {
    expect(validateRruleString('')).not.toBeNull();
    expect(validateRruleString('COUNT=5')).not.toBeNull();
    expect(validateRruleString('FREQ=HOURLY')).not.toBeNull();
    expect(validateRruleString('FREQ=DAILY;COUNT=0')).not.toBeNull();
    expect(validateRruleString('FREQ=DAILY;COUNT=5000')).not.toBeNull();
    expect(validateRruleString('FREQ=DAILY;INTERVAL=500')).not.toBeNull();
    expect(validateRruleString('DTSTART:20270101T000000Z\nRRULE:FREQ=DAILY')).not.toBeNull();
    expect(validateRruleString('FREQ=WEEKLY;EXDATE=20270101T090000Z')).not.toBeNull();
    expect(validateRruleString('FREQ=NOTREAL')).not.toBeNull();
  });
});

describe('expandRecurrence — giờ tường địa phương qua DST America/New_York', () => {
  // Chủ nhật 2027-03-14 là ngày đổi giờ DST của Mỹ (EST UTC-5 → EDT UTC-4) lúc 02:00
  const ev = {
    rrule: 'FREQ=WEEKLY;BYDAY=MO;COUNT=6',
    recurrence_dtstart_local: '2027-03-01 09:00:00',
    recurrence_tz: 'America/New_York',
    is_all_day: false,
  };

  it('giữ đúng 09:00 giờ New York cho mọi lần lặp, UTC đổi từ 14:00Z (EST) sang 13:00Z (EDT)', () => {
    const occ = expandRecurrence(ev, new Date('2027-02-28T00:00:00Z'), new Date('2027-04-10T00:00:00Z'));
    expect(occ).toHaveLength(6);
    expect(occ.map((o) => o.startUtc.toISOString())).toEqual([
      '2027-03-01T14:00:00.000Z', // EST (UTC-5)
      '2027-03-08T14:00:00.000Z', // EST
      '2027-03-15T13:00:00.000Z', // EDT (UTC-4) — sau mốc đổi giờ
      '2027-03-22T13:00:00.000Z',
      '2027-03-29T13:00:00.000Z',
      '2027-04-05T13:00:00.000Z',
    ]);
    for (const o of occ) {
      expect(o.localStart.endsWith('09:00:00')).toBe(true);
      expect(o.key).toBe(o.startUtc.toISOString());
      // kiểm chứng độc lập bằng Intl: giờ NY luôn là 09:00
      const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(o.startUtc);
      expect(parts).toBe('09:00');
    }
    // chắc chắn các lần sau DST đúng là ngày thứ Hai
    expect(occ[2].localStart.startsWith('2027-03-15')).toBe(true);
  });

  it('chỉ sinh các lần lặp nằm trong khoảng truy vấn [from, to)', () => {
    const occ = expandRecurrence(ev, new Date('2027-03-14T00:00:00Z'), new Date('2027-03-23T00:00:00Z'));
    expect(occ.map((o) => o.key)).toEqual(['2027-03-15T13:00:00.000Z', '2027-03-22T13:00:00.000Z']);
    // hết hạn COUNT=6 → khoảng xa hơn không còn occurrence nào
    expect(expandRecurrence(ev, new Date('2027-04-06T00:00:00Z'), new Date('2027-06-01T00:00:00Z'))).toEqual([]);
  });

  it('múi giờ không có DST (Asia/Ho_Chi_Minh) giữ 09:00 = 02:00Z', () => {
    const vn = { rrule: 'FREQ=WEEKLY;BYDAY=MO;COUNT=3', recurrence_dtstart_local: '2027-01-04 09:00:00', recurrence_tz: 'Asia/Ho_Chi_Minh', is_all_day: false };
    const occ = expandRecurrence(vn, new Date('2027-01-01T00:00:00Z'), new Date('2027-02-01T00:00:00Z'));
    expect(occ.map((o) => o.key)).toEqual(['2027-01-04T02:00:00.000Z', '2027-01-11T02:00:00.000Z', '2027-01-18T02:00:00.000Z']);
  });

  it('DAILY, WEEKLY nhiều thứ, INTERVAL, UNTIL, MONTHLY, YEARLY', () => {
    const daily = { rrule: 'FREQ=DAILY;INTERVAL=2;COUNT=3', recurrence_dtstart_local: '2027-01-01 08:30:00', recurrence_tz: 'Asia/Ho_Chi_Minh', is_all_day: false };
    expect(expandRecurrence(daily, new Date('2027-01-01T00:00:00Z'), new Date('2027-01-10T00:00:00Z')).map((o) => o.key)).toEqual([
      '2027-01-01T01:30:00.000Z', '2027-01-03T01:30:00.000Z', '2027-01-05T01:30:00.000Z',
    ]);
    const multiDay = { rrule: 'FREQ=WEEKLY;BYDAY=MO,WE,FR;UNTIL=20270115T235959Z', recurrence_dtstart_local: '2027-01-04 07:00:00', recurrence_tz: 'Asia/Ho_Chi_Minh', is_all_day: false };
    expect(expandRecurrence(multiDay, new Date('2027-01-01T00:00:00Z'), new Date('2027-02-01T00:00:00Z')).map((o) => o.localStart.slice(0, 10))).toEqual([
      '2027-01-04', '2027-01-06', '2027-01-08', '2027-01-11', '2027-01-13', '2027-01-15',
    ]);
    const monthly = { rrule: 'FREQ=MONTHLY;BYMONTHDAY=15;COUNT=2', recurrence_dtstart_local: '2027-01-15 10:00:00', recurrence_tz: 'Asia/Ho_Chi_Minh', is_all_day: false };
    expect(expandRecurrence(monthly, new Date('2027-01-01T00:00:00Z'), new Date('2027-04-01T00:00:00Z')).map((o) => o.localStart.slice(0, 10))).toEqual(['2027-01-15', '2027-02-15']);
    const yearly = { rrule: 'FREQ=YEARLY;COUNT=2', recurrence_dtstart_local: '2027-06-01 10:00:00', recurrence_tz: 'Asia/Ho_Chi_Minh', is_all_day: false };
    expect(expandRecurrence(yearly, new Date('2027-01-01T00:00:00Z'), new Date('2029-01-01T00:00:00Z')).map((o) => o.localStart.slice(0, 4))).toEqual(['2027', '2028']);
  });

  it('sự kiện cả ngày lặp: key là ngày địa phương, startUtc là 00:00 giờ địa phương quy đổi UTC', () => {
    const allDay = { rrule: 'FREQ=WEEKLY;BYDAY=MO;COUNT=3', recurrence_dtstart_local: '2027-03-01 00:00:00', recurrence_tz: 'America/New_York', is_all_day: true };
    const occ = expandRecurrence(allDay, new Date('2027-02-28T00:00:00Z'), new Date('2027-03-20T00:00:00Z'));
    expect(occ.map((o) => o.key)).toEqual(['2027-03-01', '2027-03-08', '2027-03-15']);
    expect(occ.map((o) => o.startUtc.toISOString())).toEqual([
      '2027-03-01T05:00:00.000Z', // EST (UTC-5)
      '2027-03-08T05:00:00.000Z', // EST
      '2027-03-15T04:00:00.000Z', // EDT (UTC-4) — sau mốc đổi giờ
    ]);
    // khoảng hẹp sau DST vẫn trả đúng ngày địa phương
    const after = expandRecurrence(allDay, new Date('2027-03-14T00:00:00Z'), new Date('2027-03-16T00:00:00Z'));
    expect(after).toHaveLength(1);
    expect(after[0].key).toBe('2027-03-15');
    expect(after[0].startUtc.toISOString()).toBe('2027-03-15T04:00:00.000Z');
  });

  it('giới hạn max và không lặp (rrule null) trả rỗng', () => {
    const daily = { rrule: 'FREQ=DAILY;COUNT=100', recurrence_dtstart_local: '2027-01-01 09:00:00', recurrence_tz: 'UTC', is_all_day: false };
    expect(expandRecurrence(daily, new Date('2027-01-01T00:00:00Z'), new Date('2028-01-01T00:00:00Z'), { max: 10 })).toHaveLength(10);
    expect(expandRecurrence({ ...daily, rrule: null }, new Date('2027-01-01T00:00:00Z'), new Date('2028-01-01T00:00:00Z'))).toEqual([]);
    expect(expandRecurrence({ ...daily, rrule: 'FREQ=DAILY;DTSTART:20270101T000000Z' }, new Date('2027-01-01T00:00:00Z'), new Date('2028-01-01T00:00:00Z'))).toEqual([]);
  });
});

describe('singleEventStartUtc', () => {
  it('timed trả start_at; all-day trả 00:00 giờ địa phương của event quy đổi UTC', () => {
    expect(singleEventStartUtc({ is_all_day: false, start_at: new Date('2027-02-10T02:00:00Z'), start_date: null, timezone: 'Asia/Ho_Chi_Minh' })?.toISOString()).toBe('2027-02-10T02:00:00.000Z');
    expect(singleEventStartUtc({ is_all_day: true, start_at: null, start_date: new Date('2027-02-10T00:00:00Z'), timezone: 'Asia/Ho_Chi_Minh' })?.toISOString()).toBe('2027-02-09T17:00:00.000Z');
    expect(DateTime.fromISO('2027-02-09T17:00:00Z').setZone('Asia/Ho_Chi_Minh').toFormat('yyyy-MM-dd HH:mm')).toBe('2027-02-10 00:00');
    expect(singleEventStartUtc({ is_all_day: true, start_at: null, start_date: null, timezone: 'UTC' })).toBeNull();
  });
});