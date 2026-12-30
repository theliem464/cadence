import { z } from 'zod';
import { isoDateTimeSchema, paginationShape, uuidSchema } from './common';
import { notificationTypeSchema } from './notifications.schema';

// ------------------------------------------------------------------ Note Lock
export const lockNoteSchema = z
  .object({
    pin: z.string().regex(/^\d{4,8}$/, 'PIN gồm 4–8 chữ số').optional(),
    password: z.string().min(8).max(128).optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    const count = (v.pin !== undefined ? 1 : 0) + (v.password !== undefined ? 1 : 0);
    if (count !== 1) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['pin'], message: 'Cần đúng một trong hai: pin hoặc password' });
  });
export type LockNoteInput = z.infer<typeof lockNoteSchema>;

export const unlockNoteSchema = z.object({ secret: z.string().min(1).max(128) }).strict();
export type UnlockNoteInput = z.infer<typeof unlockNoteSchema>;

// ------------------------------------------------------------------ Templates
export const templateCategorySchema = z.enum(['MEETING_MINUTES', 'DAILY_PLAN', 'JOURNAL', 'TASK_CHECKLIST', 'CUSTOM']);

export const createTemplateSchema = z
  .object({
    name: z.string().trim().min(1).max(160),
    description: z.string().max(2000).nullable().optional(),
    category: templateCategorySchema.default('CUSTOM'),
    contentJson: z.unknown(),
  })
  .strict();
export type CreateTemplateInput = z.infer<typeof createTemplateSchema>;

export const updateTemplateSchema = z
  .object({
    name: z.string().trim().min(1).max(160).optional(),
    description: z.string().max(2000).nullable().optional(),
    category: templateCategorySchema.optional(),
    contentJson: z.unknown().optional(),
  })
  .strict();
export type UpdateTemplateInput = z.infer<typeof updateTemplateSchema>;

export const listTemplatesQuerySchema = z
  .object({
    category: templateCategorySchema.optional(),
    ...paginationShape,
  })
  .strict();
export type ListTemplatesQuery = z.infer<typeof listTemplatesQuerySchema>;

export const useTemplateSchema = z
  .object({
    folderId: uuidSchema.nullable().optional(),
    title: z.string().trim().max(500).optional(),
  })
  .strict();
export type UseTemplateInput = z.infer<typeof useTemplateSchema>;

export const convertToTemplateSchema = z
  .object({
    name: z.string().trim().min(1).max(160).optional(),
    description: z.string().max(2000).nullable().optional(),
    category: templateCategorySchema.optional(),
  })
  .strict();

// ------------------------------------------------------------------ Search
const boolQuery = z
  .enum(['true', 'false'])
  .transform((v) => v === 'true')
  .optional();

export const searchQuerySchema = z
  .object({
    q: z.string().trim().max(200).optional(),
    folderId: uuidSchema.optional(),
    tagId: uuidSchema.optional(),
    authorId: uuidSchema.optional(),
    createdFrom: isoDateTimeSchema.optional(),
    createdTo: isoDateTimeSchema.optional(),
    updatedFrom: isoDateTimeSchema.optional(),
    updatedTo: isoDateTimeSchema.optional(),
    pinned: boolQuery,
    archived: boolQuery,
    locked: boolQuery,
    ...paginationShape,
  })
  .strict();
export type SearchQuery = z.infer<typeof searchQuerySchema>;

// ------------------------------------------------------------------ OTP điện thoại
export const phoneSchema = z
  .string()
  .trim()
  .regex(/^\+?[0-9]{8,15}$/, 'Số điện thoại không hợp lệ (8–15 chữ số, có thể bắt đầu bằng +)');

export const otpRequestSchema = z
  .object({
    phone: phoneSchema,
    purpose: z.enum(['LOGIN', 'REGISTER']).optional(),
  })
  .strict();
export type OtpRequestInput = z.infer<typeof otpRequestSchema>;

export const otpVerifySchema = z
  .object({
    phone: phoneSchema,
    code: z.string().regex(/^\d{6}$/, 'Mã OTP gồm 6 chữ số'),
  })
  .strict();
export type OtpVerifyInput = z.infer<typeof otpVerifySchema>;

// ------------------------------------------------------------------ Push & Webhook
export const createPushSubscriptionSchema = z
  .object({
    endpoint: z.string().url().max(2048).refine((u) => u.startsWith('https://'), 'Endpoint phải là https'),
    keys: z.object({ p256dh: z.string().min(8).max(400), auth: z.string().min(8).max(400) }).strict(),
    deviceName: z.string().trim().max(160).optional(),
  })
  .strict();
export type CreatePushSubscriptionInput = z.infer<typeof createPushSubscriptionSchema>;

export const webhookProviderSchema = z.enum(['TELEGRAM', 'ZALO']);

export const createWebhookSchema = z
  .object({
    provider: webhookProviderSchema,
    events: z.array(notificationTypeSchema).min(1).max(12),
    /** TELEGRAM: { botToken, chatId }; ZALO: { accessToken, userId } */
    config: z.record(z.string().trim().min(1).max(500)),
  })
  .strict();
export type CreateWebhookInput = z.infer<typeof createWebhookSchema>;

export const updateWebhookSchema = z
  .object({
    events: z.array(notificationTypeSchema).min(1).max(12).optional(),
    config: z.record(z.string().trim().min(1).max(500)).optional(),
    isActive: z.boolean().optional(),
  })
  .strict();
export type UpdateWebhookInput = z.infer<typeof updateWebhookSchema>;