'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { vi, type TranslationKey } from '@/i18n/vi';
import { en } from '@/i18n/en';
import type { Locale } from './types';

const DICTS: Record<Locale, Record<TranslationKey, string>> = { vi, en };
const STORAGE_KEY = 'cadence.locale';

export type TranslateVars = Record<string, string | number>;
export type TranslateFn = (key: TranslationKey, vars?: TranslateVars) => string;

interface I18nContextValue {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  t: TranslateFn;
}

const I18nContext = createContext<I18nContextValue | null>(null);

/** Hàm dịch thuần (dùng được ngoài React, ví dụ trong unit test). */
export function translate(locale: Locale, key: TranslationKey, vars?: TranslateVars): string {
  const dict = DICTS[locale] ?? vi;
  let text: string = dict[key] ?? vi[key] ?? key;
  if (vars) {
    for (const [name, value] of Object.entries(vars)) {
      text = text.split(`{${name}}`).join(String(value));
    }
  }
  return text;
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>('vi');

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(STORAGE_KEY);
      if (saved === 'en' || saved === 'vi') setLocaleState(saved);
    } catch {
      /* localStorage không khả dụng */
    }
  }, []);

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      /* bỏ qua */
    }
  }, []);

  const t = useCallback<TranslateFn>((key, vars) => translate(locale, key, vars), [locale]);
  const value = useMemo(() => ({ locale, setLocale, t }), [locale, setLocale, t]);

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) throw new Error('useI18n must be used inside I18nProvider');
  return ctx;
}

/** Chỉ dùng ở client: người dùng đã từng chủ động chọn ngôn ngữ chưa. */
export function hasStoredLocale(): boolean {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    return saved === 'vi' || saved === 'en';
  } catch {
    return false;
  }
}
