import { z } from 'zod';
import { LIMITS } from '../constants';
import { hexColorSchema, paginationShape, uuidSchema } from './common';

export const createFolderSchema = z
  .object({
    name: z.string().trim().min(1).max(LIMITS.FOLDER_NAME_MAX),
    parentId: uuidSchema.nullable().optional(),
    color: hexColorSchema.nullable().optional(),
    icon: z.string().trim().max(64).nullable().optional(),
  })
  .strict();
export type CreateFolderInput = z.infer<typeof createFolderSchema>;

export const updateFolderSchema = z
  .object({
    name: z.string().trim().min(1).max(LIMITS.FOLDER_NAME_MAX).optional(),
    color: hexColorSchema.nullable().optional(),
    icon: z.string().trim().max(64).nullable().optional(),
    sortOrder: z.number().int().min(-1_000_000).max(1_000_000).optional(),
  })
  .strict();
export type UpdateFolderInput = z.infer<typeof updateFolderSchema>;

export const moveResourceSchema = z.object({ targetParentId: uuidSchema.nullable() }).strict();
export type MoveResourceInput = z.infer<typeof moveResourceSchema>;

export const moveImpactQuerySchema = z
  .object({ to: z.union([uuidSchema, z.literal('root')]) })
  .strict();

export const listFoldersQuerySchema = z
  .object({
    ...paginationShape,
    trashed: z
      .enum(['true', 'false'])
      .transform((v) => v === 'true')
      .optional(),
    parentId: uuidSchema.optional(),
  })
  .strict();