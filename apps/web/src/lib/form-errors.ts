import { fieldErrorsFrom, localizeIssueMessage, type ApiError } from './api';
import type { TranslateFn } from './i18n';

/**
 * Chuyển details.issues của API thành map { field: message } đã bản địa hóa.
 * Chỉ giữ các trường nằm trong `allowed` (nếu truyền vào).
 */
export function fieldErrorMap(err: unknown, t: TranslateFn, allowed?: readonly string[]): Record<string, string> {
  const raw = fieldErrorsFrom(err);
  const out: Record<string, string> = {};
  for (const [path, message] of Object.entries(raw)) {
    const field = path.split('.')[0] ?? '';
    if (!field) continue;
    if (allowed && !allowed.includes(field)) continue;
    if (!(field in out)) out[field] = localizeIssueMessage(message, t);
  }
  return out;
}

/** Có lỗi nào không gắn với trường cụ thể (để hiển thị banner chung) hay không. */
export function hasUnmappedIssues(err: unknown, allowed: readonly string[]): boolean {
  return Object.keys(fieldErrorsFrom(err)).some((path) => {
    const field = path.split('.')[0] ?? '';
    return !field || !allowed.includes(field);
  });
}

export function errorCode(err: unknown): string | null {
  return err && typeof err === 'object' && 'code' in err ? String((err as ApiError).code) : null;
}

export function errorStatus(err: unknown): number | null {
  return err && typeof err === 'object' && 'status' in err ? Number((err as ApiError).status) : null;
}
