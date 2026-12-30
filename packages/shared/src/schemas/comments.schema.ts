import { z } from 'zod';
import { paginationShape, uuidSchema } from './common';

export const commentTargetSchema = z.enum(['NOTE', 'EVENT']);
export type CommentTarget = z.infer<typeof commentTargetSchema>;

export const commentAnchorSchema = z
  .object({
    from: z.number().int().min(0),
    to: z.number().int().min(1),
    text: z.string().max(2000),
    /** Vị trí trong tài liệu TipTap (tuỳ chọn) — lưu nguyên JSON đã được giới hạn kích thước */
    json: z.unknown().optional(),
  })
  .strict()
  .refine((v) => v.to > v.from, { message: 'anchor.to must be greater than anchor.from', path: ['to'] });
export type CommentAnchorInput = z.infer<typeof commentAnchorSchema>;

export const createCommentSchema = z
  .object({
    resourceType: commentTargetSchema,
    resourceId: uuidSchema,
    body: z.string().trim().min(1).max(5000),
    parentId: uuidSchema.optional(),
    anchor: commentAnchorSchema.optional(),
  })
  .strict();
export type CreateCommentInput = z.infer<typeof createCommentSchema>;

export const updateCommentSchema = z.object({ body: z.string().trim().min(1).max(5000) }).strict();
export type UpdateCommentInput = z.infer<typeof updateCommentSchema>;

export const listCommentsQuerySchema = z
  .object({
    resourceType: commentTargetSchema,
    resourceId: uuidSchema,
    includeResolved: z
      .enum(['true', 'false'])
      .transform((v) => v === 'true')
      .optional(),
    ...paginationShape,
  })
  .strict();
export type ListCommentsQuery = z.infer<typeof listCommentsQuerySchema>;

export const commentIdParamsSchema = z.object({ id: uuidSchema }).strict();