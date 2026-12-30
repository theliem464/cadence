'use client';

import { useCallback } from 'react';
import { apiFetch, type QueryParams, type RequestOptions } from './api';
import { useI18n } from './i18n';

/**
 * Tiện ích Phase 2: dịch nhanh theo cặp (vi, en) dùng locale hiện tại của I18nProvider
 * (các chuỗi mới của Phase 2 nằm gọn trong component thay vì mở rộng từ điển Phase 1).
 */
export function useL(): (vi: string, en: string, vars?: Record<string, string | number>) => string {
  const { locale } = useI18n();
  return useCallback(
    (vi: string, en: string, vars?: Record<string, string | number>) => {
      let text = locale === 'en' ? en : vi;
      if (vars) for (const [k, v] of Object.entries(vars)) text = text.split(`{${k}}`).join(String(v));
      return text;
    },
    [locale],
  );
}

/** Gọi API công khai (không refresh/redirect khi 401) — dùng cho /public/*, /invites/:token. */
export function publicApi<T = unknown>(
  path: string,
  opts: { method?: RequestOptions['method']; body?: unknown; query?: QueryParams; headers?: Record<string, string> } = {},
): Promise<T> {
  return apiFetch<T>(path, { ...opts, auth: 'none' });
}

export function formatDateTime(iso: string | null | undefined, timezone?: string, locale: 'vi' | 'en' = 'vi'): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  try {
    return new Intl.DateTimeFormat(locale === 'en' ? 'en-GB' : 'vi-VN', {
      timeZone: timezone,
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).format(d);
  } catch {
    return d.toLocaleString();
  }
}

export function formatDateOnly(dateStr: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : dateStr;
}

/** uuid ngẫu nhiên cho Idempotency-Key. */
export function newIdempotencyKey(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  } catch {
    /* fallthrough */
  }
  return `idem-${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}

/** Đọc cookie phía trình duyệt (dùng cho twofa_challenge). */
export function readBrowserCookie(name: string): string | null {
  if (typeof document === 'undefined') return null;
  for (const part of document.cookie ? document.cookie.split('; ') : []) {
    const i = part.indexOf('=');
    if (i > -1 && part.slice(0, i) === name) return decodeURIComponent(part.slice(i + 1));
  }
  return null;
}

export function clearBrowserCookie(name: string): void {
  if (typeof document === 'undefined') return;
  document.cookie = `${name}=; Max-Age=0; path=/; SameSite=Lax`;
}

export const ROLE_LABEL: Record<string, { vi: string; en: string }> = {
  OWNER: { vi: 'Chủ sở hữu', en: 'Owner' },
  EDITOR: { vi: 'Người sửa', en: 'Editor' },
  COMMENTER: { vi: 'Người bình luận', en: 'Commenter' },
  VIEWER: { vi: 'Người xem', en: 'Viewer' },
};