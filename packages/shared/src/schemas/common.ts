import { z } from 'zod';
import { LIMITS } from '../constants';
import { isValidIanaTimezone } from '../utils';

export const uuidSchema = z.string().uuid();
export const hexColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Must be a hex color like #3b82f6');
export const timezoneSchema = z
  .string()
  .min(1)
  .max(64)
  .refine((v) => isValidIanaTimezone(v), 'INVALID_TIMEZONE');
export const isoDateTimeSchema = z.string().datetime({ offset: true });
export const dateOnlySchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD')
  .refine((v) => {
    const d = new Date(`${v}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
  }, 'Invalid calendar date');
export const hhmmSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Expected HH:mm');

export const paginationShape = {
  cursor: z.string().max(500).optional(),
  limit: z.coerce.number().int().min(1).max(LIMITS.MAX_PAGE_SIZE).default(LIMITS.DEFAULT_PAGE_SIZE),
};

export const idParamSchema = z.object({ id: uuidSchema }).strict();

export function parseCsvUuids(value: string | undefined): string[] | undefined {
  if (value === undefined || value === '') return undefined;
  const parts = value.split(',').map((s) => s.trim()).filter(Boolean);
  if (parts.length > 100) throw new Error('too many ids');
  for (const p of parts) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(p)) throw new Error('invalid uuid in list');
  }
  return parts;
}