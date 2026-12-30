'use client';

import type { ReactNode } from 'react';
import Link from 'next/link';
import { useI18n } from '@/lib/i18n';
import { SparklesIcon } from '@/components/icons';
import { LangToggle, ThemeToggle } from '@/components/toggles';

/** Khung bố cục cho các trang xác thực (đăng nhập, đăng ký, quên/đặt lại mật khẩu...). */
export function AuthShell({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  return (
    <div className="relative flex min-h-dvh flex-col">
      <div className="pointer-events-none absolute inset-0 -z-10 overflow-hidden" aria-hidden="true">
        <div className="absolute -left-24 -top-24 h-72 w-72 rounded-full bg-accent/20 blur-3xl" />
        <div className="absolute -bottom-24 -right-24 h-80 w-80 rounded-full bg-sky-400/20 blur-3xl dark:bg-sky-500/10" />
      </div>
      <header className="flex items-center justify-between gap-3 px-4 py-4 sm:px-6">
        <Link href="/login" className="inline-flex items-center gap-2 rounded-lg text-ink" aria-label={t('app.name')}>
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent text-accent-fg">
            <SparklesIcon className="h-4 w-4" />
          </span>
          <span className="text-base font-bold tracking-tight">Cadence</span>
        </Link>
        <div className="flex items-center gap-2">
          <LangToggle compact />
          <ThemeToggle compact />
        </div>
      </header>
      <main
        id="main-content"
        tabIndex={-1}
        className="flex flex-1 items-start justify-center px-4 pb-12 pt-2 outline-none sm:items-center sm:pt-0"
      >
        <div className="w-full max-w-md">
          <div className="card p-6 sm:p-7">{children}</div>
          <p className="mt-4 text-center text-xs text-muted">{t('app.tagline')}</p>
        </div>
      </main>
    </div>
  );
}
