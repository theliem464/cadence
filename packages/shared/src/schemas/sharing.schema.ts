import { z } from 'zod';
import { emailSchema } from './auth.schema';
import { isoDateTimeSchema, paginationShape, uuidSchema } from './common';

export const resourcePathTypeSchema = z.enum(['folders', 'notes', 'calendars']);
export type ResourcePathType = z.infer<typeof resourcePathTypeSchema>;

export const resourceRoleSchema = z.enum(['OWNER', 'EDITOR', 'COMMENTER', 'VIEWER']);
export const assignableRoleSchema = z.enum(['EDITOR', 'COMMENTER', 'VIEWER']);
export const sharePermissionSchema = z.enum(['VIEW', 'COMMENT', 'EDIT']);

export const resourceParamsSchema = z.object({ type: resourcePathTypeSchema, id: uuidSchema }).strict();

export const addMemberSchema = z
  .object({
    email: emailSchema,
    role: assignableRoleSchema,
  })
  .strict();
export type AddMemberInput = z.infer<typeof addMemberSchema>;

export const updateMemberSchema = z.object({ role: assignableRoleSchema }).strict();
export type UpdateMemberInput = z.infer<typeof updateMemberSchema>;

export const transferOwnershipSchema = z
  .object({
    userId: uuidSchema,
    oldOwnerAction: z.enum(['EDITOR', 'LEAVE']),
  })
  .strict();
export type TransferOwnershipInput = z.infer<typeof transferOwnershipSchema>;

export const listMembersQuerySchema = z.object({ ...paginationShape }).strict();
export const mentionableQuerySchema = z
  .object({
    q: z.string().trim().max(120).optional(),
    ...paginationShape,
  })
  .strict();

const sharePasswordSchema = z.string().min(6, 'Mật khẩu link tối thiểu 6 ký tự').max(128);

export const createShareLinkSchema = z
  .object({
    permission: sharePermissionSchema,
    password: sharePasswordSchema.nullable().optional(),
    expiresAt: isoDateTimeSchema.nullable().optional(),
    allowAttachmentDownload: z.boolean().optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.expiresAt && new Date(v.expiresAt).getTime() <= Date.now()) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['expiresAt'], message: 'expiresAt must be in the future' });
    }
  });
export type CreateShareLinkInput = z.infer<typeof createShareLinkSchema>;

export const updateShareLinkSchema = z
  .object({
    permission: sharePermissionSchema.optional(),
    password: sharePasswordSchema.nullable().optional(),
    expiresAt: isoDateTimeSchema.nullable().optional(),
    allowAttachmentDownload: z.boolean().optional(),
  })
  .strict();
export type UpdateShareLinkInput = z.infer<typeof updateShareLinkSchema>;

export const unlockShareLinkSchema = z.object({ password: z.string().min(1).max(128) }).strict();

export const guestCommentSchema = z
  .object({
    body: z.string().trim().min(1).max(5000),
    guestName: z.string().trim().min(1).max(120),
    parentId: uuidSchema.optional(),
  })
  .strict();
export type GuestCommentInput = z.infer<typeof guestCommentSchema>;

export const guestUpdateCommentSchema = z.object({ body: z.string().trim().min(1).max(5000) }).strict();

export const publicEditNoteSchema = z
  .object({
    title: z.string().max(500).optional(),
    contentJson: z.unknown().optional(),
    version: z.number().int().min(1),
  })
  .strict();
export type PublicEditNoteInput = z.infer<typeof publicEditNoteSchema>;

export const shareLinkParamsSchema = z.object({ id: uuidSchema }).strict();
export const inviteParamsSchema = z.object({ id: uuidSchema }).strict();
export const inviteTokenParamsSchema = z.object({ token: z.string().min(16).max(256) }).strict();
export const shareTokenParamsSchema = z.object({ token: z.string().min(16).max(256) }).strict();
export const publicCommentParamsSchema = z.object({ token: z.string().min(16).max(256), commentId: uuidSchema }).strict();
export const publicNoteParamsSchema = z.object({ token: z.string().min(16).max(256), noteId: uuidSchema }).strict();
export const memberParamsSchema = z.object({ type: resourcePathTypeSchema, id: uuidSchema, memberId: uuidSchema }).strict();