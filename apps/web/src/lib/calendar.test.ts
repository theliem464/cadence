import { describe, expect, it } from 'vitest';
import { computeEventRange, isFullEvent, MAX_EVENT_RANGE_DAYS } from './calendar';
import type { ApiEvent } from './types';

const DAY = 86_400_000;

describe('computeEventRange', () => {
  it('adds a margin around the visible range', () => {
    const start = new Date('2026-03-01T00:00:00.000Z');
    const end = new Date('2026-04-01T00:00:00.000Z');
    const range = computeEventRange(start, end, 10);
    expect(range.from).toBe('2026-02-19T00:00:00.000Z');
    expect(range.to).toBe('2026-04-11T00:00:00.000Z');
  });

  it('clamps long ranges to maxDays', () => {
    const start = new Date('2026-01-01T00:00:00.000Z');
    const end = new Date('2028-01-01T00:00:00.000Z');
    const range = computeEventRange(start, end);
    const spanDays = (new Date(range.to).getTime() - new Date(range.from).getTime()) / DAY;
    expect(spanDays).toBeLessThanOrEqual(MAX_EVENT_RANGE_DAYS);
    expect(spanDays).toBe(MAX_EVENT_RANGE_DAYS);
  });

  it('keeps a one-year view within limits', () => {
    const start = new Date('2026-01-01T00:00:00.000Z');
    const end = new Date('2027-01-01T00:00:00.000Z');
    const range = computeEventRange(start, end);
    const spanDays = (new Date(range.to).getTime() - new Date(range.from).getTime()) / DAY;
    expect(spanDays).toBe(365 + 62);
    expect(spanDays).toBeLessThanOrEqual(MAX_EVENT_RANGE_DAYS);
  });

  it('never returns an empty or inverted range', () => {
    const start = new Date('2026-05-10T00:00:00.000Z');
    const range = computeEventRange(start, new Date(start.getTime() - DAY), 0);
    expect(new Date(range.to).getTime()).toBeGreaterThan(new Date(range.from).getTime());
  });
});

describe('isFullEvent', () => {
  it('distinguishes full events from anonymous busy blocks', () => {
    const busy: ApiEvent = { busy: true, isAllDay: false, startAt: '2026-01-01T09:00:00.000Z', endAt: '2026-01-01T10:00:00.000Z' };
    const full: ApiEvent = {
      id: 'e1',
      calendarId: 'c1',
      createdBy: 'u1',
      title: 'Họp nhóm',
      description: null,
      locationText: null,
      locationUrl: null,
      meetingUrl: null,
      color: null,
      isAllDay: false,
      startAt: '2026-01-01T09:00:00.000Z',
      endAt: '2026-01-01T10:00:00.000Z',
      startDate: null,
      endDate: null,
      timezone: 'Asia/Ho_Chi_Minh',
      visibilityOverride: null,
      status: 'CONFIRMED',
      isRecurring: false,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    expect(isFullEvent(busy)).toBe(false);
    expect(isFullEvent(full)).toBe(true);
  });
});
