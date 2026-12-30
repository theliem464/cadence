'use client';

import { useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useI18n } from '@/lib/i18n';
import { queryKeys } from '@/lib/query';
import { useTheme } from '@/lib/theme';
import type { MeResponse, Preferences, ThemeMode } from '@/lib/types';
import { MonitorIcon, MoonIcon, SunIcon } from './icons';
import { buttonClasses, cn } from './ui';

const NEXT_THEME: Record<ThemeMode, ThemeMode> = { light: 'dark', dark: 'system', system: 'light' };

/**
 * Nút chuyển giao diện Sáng → Tối → Theo hệ thống (lưu localStorage + áp dụng class `dark` trên <html>).
 * Khi `persist` bật (trong ứng dụng đã đăng nhập), đồng thời PATCH /me/preferences { theme }.
 */
export function ThemeToggle({
  className,
  compact = false,
  persist = false,
}: {
  className?: string;
  compact?: boolean;
  persist?: boolean;
}) {
  const { theme, setTheme } = useTheme();
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const Icon = theme === 'light' ? SunIcon : theme === 'dark' ? MoonIcon : MonitorIcon;
  const modeLabel = t(theme === 'light' ? 'theme.light' : theme === 'dark' ? 'theme.dark' : 'theme.system');
  const label = t('theme.toggle', { mode: modeLabel });

  async function handleClick() {
    const next = NEXT_THEME[theme];
    setTheme(next);
    if (!persist) return;
    try {
      const res = await api.patch<Preferences>('/me/preferences', { theme: next });
      queryClient.setQueryData<MeResponse>(queryKeys.me, (old) => (old ? { ...old, preferences: res } : old));
    } catch {
      // Giao diện đã được lưu cục bộ; lỗi đồng bộ máy chủ không nên làm gián đoạn người dùng.
    }
  }

  return (
    <button
      type="button"
      onClick={() => void handleClick()}
      aria-label={label}
      title={label}
      className={buttonClasses('secondary', compact ? 'icon' : 'sm', cn('text-ink', className))}
    >
      <Icon className="h-4 w-4" />
      {compact ? null : <span className="hidden sm:inline">{modeLabel}</span>}
    </button>
  );
}

/** Nút chuyển ngôn ngữ vi ↔ en (lưu localStorage). */
export function LangToggle({ className, compact = false }: { className?: string; compact?: boolean }) {
  const { locale, setLocale, t } = useI18n();
  const next = locale === 'vi' ? 'en' : 'vi';
  const label = `${t('lang.toggle')}: ${t(next === 'en' ? 'lang.en' : 'lang.vi')}`;
  return (
    <button
      type="button"
      onClick={() => setLocale(next)}
      aria-label={label}
      title={label}
      className={buttonClasses('secondary', compact ? 'icon' : 'sm', cn('font-semibold uppercase text-ink', className))}
    >
      <span aria-hidden="true" className={compact ? 'text-[0.7rem]' : 'text-xs'}>
        {locale}
      </span>
    </button>
  );
}