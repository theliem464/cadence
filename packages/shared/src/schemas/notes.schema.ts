import { z } from 'zod';
import { LIMITS } from '../constants';
import { paginationShape, uuidSchema } from './common';

export const noteTitleSchema = z.string().max(LIMITS.NOTE_TITLE_MAX);

export const createNoteSchema = z
  .object({
    title: noteTitleSchema.optional(),
    contentJson: z.unknown().optional(),
    folderId: uuidSchema.nullable().optional(),
  })
  .strict();
export type CreateNoteInput = z.infer<typeof createNoteSchema>;

export const updateNoteSchema = z
  .object({
    title: noteTitleSchema.optional(),
    contentJson: z.unknown().optional(),
    viewerDownloadEnabled: z.boolean().optional(),
    version: z.number().int().min(1),
  })
  .strict();
export type UpdateNoteInput = z.infer<typeof updateNoteSchema>;

export const updateNoteStateSchema = z
  .object({
    isPinned: z.boolean().optional(),
    isFavorite: z.boolean().optional(),
    isArchived: z.boolean().optional(),
  })
  .strict();
export type UpdateNoteStateInput = z.infer<typeof updateNoteStateSchema>;

export const noteScopeSchema = z.enum(['all', 'pinned', 'favorite', 'archived', 'trash']);
export type NoteScope = z.infer<typeof noteScopeSchema>;

export const listNotesQuerySchema = z
  .object({
    ...paginationShape,
    scope: noteScopeSchema.default('all'),
    folderId: uuidSchema.optional(),
    tagId: uuidSchema.optional(),
  })
  .strict();
export type ListNotesQuery = z.infer<typeof listNotesQuerySchema>;