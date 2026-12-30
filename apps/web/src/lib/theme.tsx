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
import type { ThemeMode } from './types';

const STORAGE_KEY = 'cadence.theme';
const ORDER: ThemeMode[] = ['light', 'dark', 'system'];

export type ResolvedTheme = 'light' | 'dark';

export function systemPrefersDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

export function resolveTheme(mode: ThemeMode, systemDark: boolean): ResolvedTheme {
  if (mode === 'system') return systemDark ? 'dark' : 'light';
  return mode;
}

export function applyThemeToDocument(mode: ThemeMode, systemDark: boolean = systemPrefersDark()): void {
  if (typeof document === 'undefined') return;
  const dark = resolveTheme(mode, systemDark) === 'dark';
  document.documentElement.classList.toggle('dark', dark);
}

export function readStoredTheme(): ThemeMode {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved === 'light' || saved === 'dark' || saved === 'system') return saved;
  } catch {
    /* bỏ qua */
  }
  return 'system';
}

interface ThemeContextValue {
  theme: ThemeMode;
  resolved: ResolvedTheme;
  setTheme: (mode: ThemeMode) => void;
  cycleTheme: () => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState<ThemeMode>('system');
  const [systemDark, setSystemDark] = useState(false);
  const [ready, setReady] = useState(false);

  // Đọc lựa chọn đã lưu + trạng thái hệ thống sau khi mount (tránh lệch hydration).
  useEffect(() => {
    const stored = readStoredTheme();
    setThemeState(stored);
    const dark = systemPrefersDark();
    setSystemDark(dark);
    applyThemeToDocument(stored, dark);
    setReady(true);

    if (typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (event: MediaQueryListEvent) => setSystemDark(event.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    if (!ready) return;
    applyThemeToDocument(theme, systemDark);
  }, [theme, systemDark, ready]);

  const setTheme = useCallback((mode: ThemeMode) => {
    setThemeState(mode);
    try {
      window.localStorage.setItem(STORAGE_KEY, mode);
    } catch {
      /* bỏ qua */
    }
    applyThemeToDocument(mode);
  }, []);

  const cycleTheme = useCallback(() => {
    setThemeState((current) => {
      const next = ORDER[(ORDER.indexOf(current) + 1) % ORDER.length] ?? 'system';
      try {
        window.localStorage.setItem(STORAGE_KEY, next);
      } catch {
        /* bỏ qua */
      }
      applyThemeToDocument(next);
      return next;
    });
  }, []);

  const resolved = resolveTheme(theme, systemDark);
  const value = useMemo(() => ({ theme, resolved, setTheme, cycleTheme }), [theme, resolved, setTheme, cycleTheme]);

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme must be used inside ThemeProvider');
  return ctx;
}

/** Chỉ dùng ở client: người dùng đã từng chủ động chọn giao diện chưa. */
export function hasStoredTheme(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) !== null;
  } catch {
    return false;
  }
}
