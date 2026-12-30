import { z } from 'zod';
import { isoDateTimeSchema, paginationShape, uuidSchema } from './common';

export const listVersionsQuerySchema = z.object({ ...paginationShape }).strict();
export type ListVersionsQuery = z.infer<typeof listVersionsQuerySchema>;

export const versionParamsSchema = z.object({ id: uuidSchema, versionId: uuidSchema }).strict();
export const noteIdParamsSchema = z.object({ id: uuidSchema }).strict();

export const versionDiffQuerySchema = z.object({ from: uuidSchema, to: uuidSchema }).strict();
export type VersionDiffQuery = z.infer<typeof versionDiffQuerySchema>;

export const createManualVersionSchema = z.object({}).strict();