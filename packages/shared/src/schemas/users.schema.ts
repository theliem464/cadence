import { z } from 'zod';
import { LIMITS } from '../constants';
import { hhmmSchema, timezoneSchema } from './common';

export const updateMeSchema = z
  .object({
    displayName: z.string().trim().min(1).max(LIMITS.DISPLAY_NAME_MAX).optional(),
  })
  .strict();
export type UpdateMeInput = z.infer<typeof updateMeSchema>;

export const updatePreferencesSchema = z
  .object({
    timezone: timezoneSchema.optional(),
    locale: z.enum(['vi', 'en']).optional(),
    timeFormat: z.enum(['12h', '24h']).optional(),
    dateFormat: z.enum(['DD/MM/YYYY', 'YYYY-MM-DD']).optional(),
    weekStart: z.enum(['Mon', 'Sun']).optional(),
    theme: z.enum(['light', 'dark', 'system']).optional(),
    quietHoursStart: hhmmSchema.nullable().optional(),
    quietHoursEnd: hhmmSchema.nullable().optional(),
    defaultReminderOffsets: z.array(z.number().int().min(0).max(10080)).max(10).optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    const hasStart = v.quietHoursStart !== undefined && v.quietHoursStart !== null;
    const hasEnd = v.quietHoursEnd !== undefined && v.quietHoursEnd !== null;
    if (hasStart !== hasEnd) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['quietHoursEnd'], message: 'Quiet hours need both start and end' });
    }
    if (hasStart && hasEnd && v.quietHoursStart === v.quietHoursEnd) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['quietHoursEnd'], message: 'Quiet hours start and end must differ' });
    }
  });
export type UpdatePreferencesInput = z.infer<typeof updatePreferencesSchema>;

export const deleteMeSchema = z
  .object({
    password: z.string().min(1).max(LIMITS.PASSWORD_MAX_LENGTH).optional(),
  })
  .strict();