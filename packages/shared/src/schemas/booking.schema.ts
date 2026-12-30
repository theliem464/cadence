import { z } from 'zod';
import {
  dateOnlySchema,
  hexColorSchema,
  hhmmSchema,
  isoDateTimeSchema,
  paginationShape,
  timezoneSchema,
  uuidSchema,
} from './common';
import { emailSchema } from './auth.schema';

// ------------------------------------------------------------------ availability
export const availabilityRuleInputSchema = z
  .object({
    dayOfWeek: z.number().int().min(0).max(6),
    startTime: hhmmSchema,
    endTime: hhmmSchema,
    timezone: timezoneSchema,
    isEnabled: z.boolean().optional(),
  })
  .strict()
  .refine((v) => v.endTime > v.startTime, { path: ['endTime'], message: 'END_BEFORE_START' });
export type AvailabilityRuleInput = z.infer<typeof availabilityRuleInputSchema>;

export const putAvailabilityRulesSchema = z.object({ rules: z.array(availabilityRuleInputSchema).max(100) }).strict();
export type PutAvailabilityRulesInput = z.infer<typeof putAvailabilityRulesSchema>;

export const overrideInputSchema = z
  .object({
    date: dateOnlySchema,
    kind: z.enum(['UNAVAILABLE', 'EXTRA_AVAILABLE']),
    startTime: hhmmSchema.nullable().optional(),
    endTime: hhmmSchema.nullable().optional(),
    timezone: timezoneSchema,
    reason: z.string().trim().max(200).nullable().optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    const hasStart = v.startTime !== undefined && v.startTime !== null;
    const hasEnd = v.endTime !== undefined && v.endTime !== null;
    if (hasStart !== hasEnd) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['endTime'], message: 'startTime and endTime must both be set or both null' });
      return;
    }
    if (hasStart && hasEnd && v.endTime! <= v.startTime!) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['endTime'], message: 'END_BEFORE_START' });
    }
    if (v.kind === 'EXTRA_AVAILABLE' && !hasStart) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['startTime'], message: 'EXTRA_AVAILABLE requires startTime and endTime' });
    }
  });
export type OverrideInput = z.infer<typeof overrideInputSchema>;

export const overridesQuerySchema = z.object({ from: dateOnlySchema.optional(), to: dateOnlySchema.optional(), ...paginationShape }).strict();

// ------------------------------------------------------------------ booking types
export const bookingSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(1)
  .max(80)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'Slug chỉ gồm chữ thường, số và dấu gạch ngang');

const bookingTypeFields = {
  name: z.string().trim().min(1).max(160),
  slug: bookingSlugSchema,
  description: z.string().max(2000).nullable().optional(),
  durationMinutes: z.union([z.literal(15), z.literal(30), z.literal(60)]),
  bufferBeforeMinutes: z.number().int().min(0).max(240).optional(),
  bufferAfterMinutes: z.number().int().min(0).max(240).optional(),
  minNoticeMinutes: z.number().int().min(0).max(525600).optional(),
  maxDaysAhead: z.number().int().min(1).max(365).optional(),
  approvalMode: z.enum(['AUTO', 'MANUAL']).optional(),
  timezone: timezoneSchema.optional(),
  locationText: z.string().max(500).nullable().optional(),
  meetingUrl: z
    .string()
    .max(2048)
    .refine((v) => /^https?:\/\//i.test(v), 'URL must use http or https')
    .nullable()
    .optional(),
  color: hexColorSchema.nullable().optional(),
  isActive: z.boolean().optional(),
};

export const createBookingTypeSchema = z
  .object({
    ...bookingTypeFields,
    durationMinutes: z.union([z.literal(15), z.literal(30), z.literal(60)]),
    name: bookingTypeFields.name,
    slug: bookingTypeFields.slug,
  })
  .strict();
export type CreateBookingTypeInput = z.infer<typeof createBookingTypeSchema>;

export const updateBookingTypeSchema = z
  .object({
    ...bookingTypeFields,
    name: bookingTypeFields.name.optional(),
    slug: bookingTypeFields.slug.optional(),
    durationMinutes: z.union([z.literal(15), z.literal(30), z.literal(60)]).optional(),
  })
  .strict();
export type UpdateBookingTypeInput = z.infer<typeof updateBookingTypeSchema>;

export const bookingTypesQuerySchema = z.object({ ...paginationShape }).strict();

// ------------------------------------------------------------------ bookings (host)
export const listBookingsQuerySchema = z
  .object({
    status: z.enum(['PENDING', 'ACCEPTED', 'DECLINED', 'PROPOSE_NEW_TIME', 'CANCELLED', 'EXPIRED']).optional(),
    from: isoDateTimeSchema.optional(),
    to: isoDateTimeSchema.optional(),
    bookingTypeId: uuidSchema.optional(),
    ...paginationShape,
  })
  .strict();

export const hostDeclineSchema = z.object({ reason: z.string().trim().max(500).optional() }).strict();
export const hostCancelSchema = z.object({ reason: z.string().trim().max(500).optional() }).strict();
export const hostProposeSchema = z
  .object({
    startAt: isoDateTimeSchema,
    reason: z.string().trim().min(1).max(500),
  })
  .strict();

export const guestTokenParamsSchema = z.object({ token: z.string().min(16).max(256) }).strict();
export const guestDeclineProposalSchema = z.object({ reason: z.string().trim().max(500).optional() }).strict();
export const guestCancelSchema = z.object({ reason: z.string().trim().max(200).optional() }).strict();
export const guestRescheduleSchema = z.object({ startAt: isoDateTimeSchema }).strict();

export const bookingIdParamsSchema = z.object({ id: uuidSchema }).strict();
export const bookingTypeIdParamsSchema = z.object({ id: uuidSchema }).strict();
export const availabilityRuleIdParamsSchema = z.object({ id: uuidSchema }).strict();
export const overrideIdParamsSchema = z.object({ id: uuidSchema }).strict();
export const publicSlugParamsSchema = z.object({ slug: bookingSlugSchema }).strict();

// ------------------------------------------------------------------ public booking
export const publicSlotsQuerySchema = z
  .object({
    from: dateOnlySchema,
    to: dateOnlySchema,
    tz: timezoneSchema,
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.to < v.from) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['to'], message: 'INVALID_RANGE' });
    const days = (new Date(`${v.to}T00:00:00Z`).getTime() - new Date(`${v.from}T00:00:00Z`).getTime()) / 86_400_000;
    if (days > 62) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['to'], message: 'RANGE_TOO_LARGE (max 62 days)' });
  });
export type PublicSlotsQuery = z.infer<typeof publicSlotsQuerySchema>;

export const publicBookingSchema = z
  .object({
    startAt: isoDateTimeSchema,
    guestName: z.string().trim().min(1).max(160),
    guestEmail: emailSchema,
    guestPhone: z.string().trim().min(3).max(30).nullable().optional(),
    guestTimezone: timezoneSchema,
    guestMessage: z.string().max(2000).nullable().optional(),
  })
  .strict();
export type PublicBookingInput = z.infer<typeof publicBookingSchema>;