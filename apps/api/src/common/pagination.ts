import { ApiError } from './api-error';

export function encodeCursor(payload: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

export function decodeCursor<T extends Record<string, unknown>>(cursor: string | undefined | null): T | null {
  if (!cursor) return null;
  try {
    const raw = Buffer.from(cursor, 'base64url').toString('utf8');
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') throw new Error('bad cursor');
    return parsed as T;
  } catch {
    throw ApiError.badRequest('VALIDATION_ERROR', { issues: [{ path: 'cursor', message: 'Invalid cursor' }] });
  }
}

export type CursorPage<T> = { items: T[]; nextCursor: string | null };

export function pageFromRows<T>(rows: T[], limit: number, cursorOf: (row: T) => Record<string, unknown>): CursorPage<T> {
  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : rows;
  const last = items[items.length - 1];
  return { items, nextCursor: hasMore && last !== undefined ? encodeCursor(cursorOf(last)) : null };
}