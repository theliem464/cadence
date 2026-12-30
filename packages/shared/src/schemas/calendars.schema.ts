import { z } from 'zod';
import { LIMITS } from '../constants';
import {
  dateOnlySchema,
  hexColorSchema,
  isoDateTimeSchema,
  paginationShape,
  timezoneSchema,
  uuidSchema,
} from './common';

export const visibilitySchema = z.enum(['FULL_DETAILS', 'BUSY_ONLY', 'PRIVATE']);
export type Visibility = z.infer<typeof visibilitySchema>;

export const createCalendarSchema = z
  .object({
    name: z.string().trim().min(1).max(LIMITS.CALENDAR_NAME_MAX),
    color: hexColorSchema.optional(),
    timezone: timezoneSchema.optional(),
    defaultVisibility: visibilitySchema.optional(),
  })
  .strict();
export type CreateCalendarInput = z.infer<typeof createCalendarSchema>;

export const updateCalendarSchema = z
  .object({
    name: z.string().trim().min(1).max(LIMITS.CALENDAR_NAME_MAX).optional(),
    color: hexColorSchema.optional(),
    timezone: timezoneSchema.optional(),
    defaultVisibility: visibilitySchema.optional(),
  })
  .strict();
export type UpdateCalendarInput = z.infer<typeof updateCalendarSchema>;

function httpUrlSchema() {
  return z
    .string()
    .max(2048)
    .refine((v) => {
      try {
        const u = new URL(v);
        return u.protocol === 'http:' || u.protocol === 'https:';
      } catch {
        return false;
      }
    }, 'URL must use http or https');
}

const eventCommon = {
  calendarId: uuidSchema,
  title: z.string().trim().min(1).max(LIMITS.EVENT_TITLE_MAX),
  description: z.string().max(LIMITS.EVENT_DESCRIPTION_MAX).nullable().optional(),
  locationText: z.string().max(500).nullable().optional(),
  locationUrl: httpUrlSchema().nullable().optional(),
  meetingUrl: httpUrlSchema().nullable().optional(),
  color: hexColorSchema.nullable().optional(),
  timezone: timezoneSchema,
  visibilityOverride: visibilitySchema.nullable().optional(),
  status: z.enum(['CONFIRMED', 'TENTATIVE', 'CANCELLED']).optional(),
};

export const createEventSchema = z
  .discriminatedUnion('isAllDay', [
    z
      .object({
        isAllDay: z.literal(false),
        startAt: isoDateTimeSchema,
        endAt: isoDateTimeSchema,
        ...eventCommon,
      })
      .strict(),
    z
      .object({
        isAllDay: z.literal(true),
        startDate: dateOnlySchema,
        endDate: dateOnlySchema,
        ...eventCommon,
      })
      .strict(),
  ])
  .superRefine((v, ctx) => {
    if (!v.isAllDay && new Date(v.endAt).getTime() <= new Date(v.startAt).getTime()) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['endAt'], message: 'END_BEFORE_START' });
    }
    if (v.isAllDay && v.endDate <= v.startDate) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['endDate'], message: 'END_BEFORE_START' });
    }
  });
export type CreateEventInput = z.infer<typeof createEventSchema>;

export const updateEventSchema = z
  .object({
    title: z.string().trim().min(1).max(LIMITS.EVENT_TITLE_MAX).optional(),
    description: z.string().max(LIMITS.EVENT_DESCRIPTION_MAX).nullable().optional(),
    locationText: z.string().max(500).nullable().optional(),
    locationUrl: httpUrlSchema().nullable().optional(),
    meetingUrl: httpUrlSchema().nullable().optional(),
    color: hexColorSchema.nullable().optional(),
    timezone: timezoneSchema.optional(),
    visibilityOverride: visibilitySchema.nullable().optional(),
    status: z.enum(['CONFIRMED', 'TENTATIVE', 'CANCELLED']).optional(),
    isAllDay: z.boolean().optional(),
    startAt: isoDateTimeSchema.nullable().optional(),
    endAt: isoDateTimeSchema.nullable().optional(),
    startDate: dateOnlySchema.nullable().optional(),
    endDate: dateOnlySchema.nullable().optional(),
  })
  .strict();
export type UpdateEventInput = z.infer<typeof updateEventSchema>;

export interface EventTimingShape {
  isAllDay: boolean;
  startAt: string | null;
  endAt: string | null;
  startDate: string | null;
  endDate: string | null;
}

/** Kiểm tra hình dạng thời gian sau khi merge PATCH; trả mã lỗi hoặc null. */
export function eventTimingError(v: EventTimingShape): 'INVALID_RANGE' | 'END_BEFORE_START' | null {
  if (v.isAllDay) {
    if (!v.startDate || !v.endDate || v.startAt || v.endAt) {
      return v.startDate && v.endDate && v.endDate <= v.startDate ? 'END_BEFORE_START' : 'INVALID_RANGE';
    }
    if (v.endDate <= v.startDate) return 'END_BEFORE_START';
    return null;
  }
  if (!v.startAt || !v.endAt || v.startDate || v.endDate) return 'INVALID_RANGE';
  if (new Date(v.endAt).getTime() <= new Date(v.startAt).getTime()) return 'END_BEFORE_START';
  return null;
}

export const listEventsQuerySchema = z
  .object({
    from: isoDateTimeSchema,
    to: isoDateTimeSchema,
    tz: timezoneSchema.optional(),
    calendarIds: z.string().max(4000).optional(),
    ...paginationShape,
  })
  .strict();
export type ListEventsQuery = z.infer<typeof listEventsQuerySchema>;