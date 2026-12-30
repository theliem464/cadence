'use client';

import Link from 'next/link';
import { useRef, useState, type KeyboardEvent } from 'react';
import type { TranslationKey } from '@/i18n/vi';
import { describeError } from '@/lib/api';
import { useMe } from '@/lib/hooks';
import { useI18n } from '@/lib/i18n';
import { Alert, Button, PageSpinner, buttonClasses, cn } from '@/components/ui';
import { ArrowLeftIcon, LockIcon, ShieldIcon } from '@/components/icons';
import { AdminAudit } from './admin-audit';
import { AdminJobs } from './admin-jobs';
import { AdminOverview } from './admin-overview';
import { AdminSettings } from './admin-settings';
import { AdminUsers } from './admin-users';

type AdminTab = 'overview' | 'users' | 'audit' | 'jobs' | 'settings';

const TABS: Array<{ key: AdminTab; labelKey?: TranslationKey; label?: { vi: string; en: string } }> = [
  { key: 'overview', labelKey: 'admin.tab.overview' },
  { key: 'users', labelKey: 'admin.tab.users' },
  { key: 'audit', labelKey: 'admin.tab.audit' },
  { key: 'jobs', label: { vi: 'Hàng đợi job', en: 'Job queues' } },
  { key: 'settings', labelKey: 'admin.tab.settings' },
];

export function AdminView() {
  const { t, locale } = useI18n();
  const meQuery = useMe();
  const [tab, setTab] = useState<AdminTab>('overview');
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  if (meQuery.isLoading) return <PageSpinner label={t('common.loading')} />;

  if (meQuery.isError || !meQuery.data) {
    return (
      <div className="mx-auto max-w-lg py-10">
        <Alert
          variant="error"
          title={t('common.errorTitle')}
          action={
            <Button size="sm" variant="secondary" onClick={() => void meQuery.refetch()}>
              {t('common.retry')}
            </Button>
          }
        >
          {describeError(meQuery.error, t)}
        </Alert>
      </div>
    );
  }

  const me = meQuery.data;
  const isAdmin = me.user.globalRole === 'ADMIN' || me.user.globalRole === 'SUPER_ADMIN';

  if (!isAdmin) {
    return (
      <div className="mx-auto flex max-w-md flex-col items-center px-2 py-16 text-center">
        <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-red-100 text-red-600 dark:bg-red-950/60 dark:text-red-300">
          <LockIcon className="h-7 w-7" />
        </div>
        <h1 className="text-xl font-bold text-ink">{t('admin.forbiddenTitle')}</h1>
        <p className="mt-2 text-sm leading-relaxed text-muted">{t('admin.forbiddenDesc')}</p>
        <Link href="/notes" className={buttonClasses('primary', 'md', 'mt-5')}>
          <ArrowLeftIcon className="h-4 w-4" />
          {t('admin.backToNotes')}
        </Link>
      </div>
    );
  }

  function onTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % TABS.length;
    else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + TABS.length) % TABS.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = TABS.length - 1;
    if (nextIndex === null) return;
    event.preventDefault();
    const nextTab = TABS[nextIndex].key;
    setTab(nextTab);
    window.requestAnimationFrame(() => tabRefs.current[nextTab]?.focus());
  }

  return (
    <div className="mx-auto w-full max-w-7xl space-y-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="flex items-center gap-2 text-xl font-bold tracking-tight text-ink sm:text-2xl">
            <ShieldIcon className="h-6 w-6 text-accent" />
            {t('admin.title')}
          </h1>
          <p className="mt-0.5 text-sm text-muted">{t('admin.subtitle')}</p>
        </div>
      </header>

      <div
        role="tablist"
        aria-label={t('admin.tabs.label')}
        className="scroll-thin -mx-1 flex gap-1 overflow-x-auto border-b border-line px-1"
      >
        {TABS.map((item, index) => {
          const active = tab === item.key;
          return (
            <button
              key={item.key}
              ref={(element) => {
                tabRefs.current[item.key] = element;
              }}
              type="button"
              role="tab"
              id={`admin-tab-${item.key}`}
              aria-selected={active}
              aria-controls={`admin-panel-${item.key}`}
              tabIndex={active ? 0 : -1}
              onClick={() => setTab(item.key)}
              onKeyDown={(event) => onTabKeyDown(event, index)}
              className={cn(
                '-mb-px shrink-0 whitespace-nowrap border-b-2 px-3.5 py-2.5 text-sm font-medium transition-colors',
                active
                  ? 'border-accent text-accent'
                  : 'border-transparent text-muted hover:border-line hover:text-ink',
              )}
            >
              {item.labelKey ? t(item.labelKey) : locale === 'en' ? item.label?.en : item.label?.vi}
            </button>
          );
        })}
      </div>

      <div role="tabpanel" id={`admin-panel-${tab}`} aria-labelledby={`admin-tab-${tab}`} className="min-w-0 pt-1">
        {tab === 'overview' ? <AdminOverview /> : null}
        {tab === 'users' ? <AdminUsers me={me} /> : null}
        {tab === 'audit' ? <AdminAudit /> : null}
        {tab === 'jobs' ? <AdminJobs /> : null}
        {tab === 'settings' ? <AdminSettings /> : null}
      </div>
    </div>
  );
}