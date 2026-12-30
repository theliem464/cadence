import { z } from 'zod';
import { isoDateTimeSchema, uuidSchema } from './common';

// ------------------------------------------------------------------ Attachments
export const attachmentPresignSchema = z
  .object({
    fileName: z.string().trim().min(1).max(255),
    mimeType: z.string().trim().min(3).max(120),
    sizeBytes: z.number().int().positive(),
  })
  .strict();
export type AttachmentPresignInput = z.infer<typeof attachmentPresignSchema>;

export const attachmentParamsSchema = z.object({ id: z.string().uuid() }).strict();
export const noteAttachmentParamsSchema = z.object({ id: z.string().uuid(), attachmentId: z.string().uuid() }).strict();

// ------------------------------------------------------------------ Avatar
export const avatarPresignSchema = z
  .object({
    fileName: z.string().trim().min(1).max(255),
    mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif']),
    sizeBytes: z.number().int().positive(),
  })
  .strict();
export type AvatarPresignInput = z.infer<typeof avatarPresignSchema>;

export const avatarCompleteSchema = z.object({ key: z.string().trim().min(1).max(400) }).strict();
export type AvatarCompleteInput = z.infer<typeof avatarCompleteSchema>;

// ------------------------------------------------------------------ Link preview
export const linkPreviewSchema = z
  .object({
    url: z.string().trim().min(1).max(2048),
  })
  .strict();
export type LinkPreviewInput = z.infer<typeof linkPreviewSchema>;

// ------------------------------------------------------------------ Public calendar share
export const publicCalendarQuerySchema = z
  .object({
    from: isoDateTimeSchema,
    to: isoDateTimeSchema,
  })
  .strict();
export type PublicCalendarQuery = z.infer<typeof publicCalendarQuerySchema>;

export const publicAttachmentParamsSchema = z
  .object({ token: z.string().min(16).max(256), attachmentId: uuidSchema })
  .strict();
export type PublicAttachmentParams = z.infer<typeof publicAttachmentParamsSchema>;
