'use client';

import Link from 'next/link';
import { useI18n } from '@/lib/i18n';
import { SparklesIcon } from './icons';
import { buttonClasses } from './ui';

/** Trang 404 dùng chung cho not-found.tsx và đường dẫn /not-found. */
export function NotFoundView() {
  const { t } = useI18n();
  return (
    <div className="flex min-h-dvh items-center justify-center px-4 py-12">
      <main id="main-content" className="w-full max-w-md text-center">
        <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-accent text-accent-fg">
          <SparklesIcon className="h-6 w-6" />
        </div>
        <p className="text-sm font-semibold uppercase tracking-widest text-accent">404</p>
        <h1 className="mt-2 text-2xl font-bold text-ink">{t('common.notFoundTitle')}</h1>
        <p className="mt-2 text-sm leading-relaxed text-muted">{t('common.notFoundDesc')}</p>
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <Link href="/notes" className={buttonClasses('primary', 'md')}>
            {t('common.goHome')}
          </Link>
          <Link href="/login" className={buttonClasses('secondary', 'md')}>
            {t('auth.login.title')}
          </Link>
        </div>
      </main>
    </div>
  );
}
