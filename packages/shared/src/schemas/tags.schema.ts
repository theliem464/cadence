import { z } from 'zod';
import { LIMITS } from '../constants';
import { hexColorSchema, paginationShape, uuidSchema } from './common';

export const tagColorSchema = hexColorSchema;

export const createTagSchema = z
  .object({
    name: z.string().trim().min(1).max(LIMITS.TAG_NAME_MAX),
    color: hexColorSchema.optional(),
  })
  .strict();
export type CreateTagInput = z.infer<typeof createTagSchema>;

export const updateTagSchema = z
  .object({
    name: z.string().trim().min(1).max(LIMITS.TAG_NAME_MAX).optional(),
    color: hexColorSchema.optional(),
  })
  .strict();
export type UpdateTagInput = z.infer<typeof updateTagSchema>;

export const putNoteTagsSchema = z
  .object({ tagIds: z.array(uuidSchema).max(LIMITS.TAGS_PER_NOTE_MAX) })
  .strict();
export type PutNoteTagsInput = z.infer<typeof putNoteTagsSchema>;

export const listTagsQuerySchema = z.object({ ...paginationShape }).strict();