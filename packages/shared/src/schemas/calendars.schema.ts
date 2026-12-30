import { z } from 'zod';
import { LIMITS } from '../constants';
import { emailSchema } from './auth.schema';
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

export const eventAttendeeInputSchema = z
  .object({
    userId: uuidSchema.optional(),
    email: emailSchema.optional(),
    displayName: z.string().trim().max(160).optional(),
  })
  .strict()
  .refine((v) => Boolean(v.userId || v.email), { message: 'Attendee requires userId or email' });
export type EventAttendeeInput = z.infer<typeof eventAttendeeInputSchema>;

export const eventLocalDateTimeSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/, 'Expected YYYY-MM-DD HH:mm:ss local wall-clock time');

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
  /** RRULE không gồm DTSTART (vd 'FREQ=WEEKLY;BYDAY=MO;COUNT=10'); null/không có = sự kiện đơn */
  rrule: z.string().trim().max(500).nullable().optional(),
  /** Giờ tường địa phương của lần lặp đầu tiên 'YYYY-MM-DD HH:mm:ss' (bắt buộc khi có rrule, trừ khi suy ra từ start) */
  recurrenceDtstartLocal: eventLocalDateTimeSchema.nullable().optional(),
  /** IANA timezone dùng cho chuỗi lặp (mặc định = timezone của event) */
  recurrenceTz: timezoneSchema.nullable().optional(),
  /** Danh sách người tham dự (userId hoặc email ngoài) */
  attendees: z.array(eventAttendeeInputSchema).max(50).optional(),
  /** Mốc nhắc (phút trước khi bắt đầu) cho người tạo */
  reminders: z.array(z.number().int().min(0).max(10080)).max(10).optional(),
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
    recurrenceDtstartLocal: eventLocalDateTimeSchema.nullable().optional(),
    recurrenceTz: timezoneSchema.nullable().optional(),
    rrule: z.string().trim().max(500).nullable().optional(),
    attendees: z.array(eventAttendeeInputSchema).max(50).optional(),
    isAllDay: z.boolean().optional(),
    startAt: isoDateTimeSchema.nullable().optional(),
    endAt: isoDateTimeSchema.nullable().optional(),
    startDate: dateOnlySchema.nullable().optional(),
    endDate: dateOnlySchema.nullable().optional(),
  })
  .strict();
export type UpdateEventInput = z.infer<typeof updateEventSchema>;

/** ?scope=single|following|all&occurrence=<ISO UTC hoặc YYYY-MM-DD> cho PATCH/DELETE event lặp */
export const eventOccurrenceKeySchema = z
  .string()
  .regex(/^(\d{4}-\d{2}-\d{2}|\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z)$/, 'Invalid occurrence key');
export const eventMutationQuerySchema = z
  .object({
    scope: z.enum(['single', 'following', 'all']).optional(),
    occurrence: eventOccurrenceKeySchema.optional(),
  })
  .strict();
export type EventMutationQuery = z.infer<typeof eventMutationQuerySchema>;

export const eventOccurrenceQuerySchema = z.object({ occurrence: eventOccurrenceKeySchema.optional() }).strict();

export const rsvpSchema = z.object({ response: z.enum(['ACCEPTED', 'DECLINED', 'TENTATIVE']) }).strict();
export type RsvpInput = z.infer<typeof rsvpSchema>;

export const eventNoteLinkSchema = z.object({ noteId: uuidSchema }).strict();
export const eventNoteParamsSchema = z.object({ id: uuidSchema, noteId: uuidSchema }).strict();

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