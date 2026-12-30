'use client';

import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { api, describeError } from '@/lib/api';
import { formatBytes } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import { queryKeys } from '@/lib/query';
import type { AdminDashboard } from '@/lib/types';
import {
  ArchiveIcon,
  CalendarIcon,
  ClockIcon,
  NoteIcon,
  RefreshIcon,
  ShieldIcon,
  UsersIcon,
} from '@/components/icons';
import { Alert, Button, Skeleton, cn } from '@/components/ui';

function StatCard({
  label,
  icon,
  value,
  children,
  className,
}: {
  label: string;
  icon: ReactNode;
  value?: string;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('card flex flex-col gap-2 p-4', className)}>
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">{label}</h3>
        <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent-soft text-accent">{icon}</span>
      </div>
      {value !== undefined ? <p className="text-2xl font-bold tracking-tight text-ink">{value}</p> : null}
      {children}
    </div>
  );
}

function MiniStat({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-lg bg-panel-2 px-2.5 py-2">
      <p className="text-[0.7rem] font-medium leading-tight text-muted">{label}</p>
      <p className="mt-0.5 text-base font-bold text-ink">{value}</p>
    </div>
  );
}

export function AdminOverview() {
  const { t, locale } = useI18n();
  const query = useQuery({
    queryKey: queryKeys.adminDashboard,
    queryFn: () => api.get<AdminDashboard>('/admin/dashboard'),
  });

  const data = query.data;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold text-ink">{t('admin.overview.heading')}</h2>
        <Button variant="secondary" size="sm" onClick={() => void query.refetch()} loading={query.isFetching}>
          {query.isFetching ? null : <RefreshIcon className="h-4 w-4" />}
          {t('admin.overview.refresh')}
        </Button>
      </div>

      {query.isLoading ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3" role="status" aria-live="polite">
          <span className="sr-only">{t('common.loading')}</span>
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="card space-y-3 p-4">
              <Skeleton className="h-3 w-1/3" />
              <Skeleton className="h-7 w-1/2" />
              <Skeleton className="h-3 w-full" />
            </div>
          ))}
        </div>
      ) : query.isError || !data ? (
        <Alert
          variant="error"
          title={t('admin.overview.loadError')}
          action={
            <Button size="sm" variant="secondary" onClick={() => void query.refetch()}>
              {t('common.retry')}
            </Button>
          }
        >
          {describeError(query.error, t)}
        </Alert>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          <StatCard label={t('admin.overview.totalUsers')} icon={<UsersIcon className="h-4 w-4" />} value={String(data.users.total)}>
            <div className="grid grid-cols-3 gap-2">
              <MiniStat label={t('admin.overview.activeUsers')} value={data.users.active} />
              <MiniStat label={t('admin.overview.lockedUsers')} value={data.users.locked} />
              <MiniStat label={t('admin.overview.newUsers')} value={data.users.newLast30Days} />
            </div>
          </StatCard>

          <StatCard label={t('admin.overview.notes')} icon={<NoteIcon className="h-4 w-4" />} value={String(data.notes.total)} />
          <StatCard label={t('admin.overview.events')} icon={<CalendarIcon className="h-4 w-4" />} value={String(data.events.total)} />
          <StatCard label={t('admin.overview.bookings')} icon={<ClockIcon className="h-4 w-4" />} value={String(data.bookings.total)} />

          <StatCard label={t('admin.overview.storage')} icon={<ArchiveIcon className="h-4 w-4" />}>
            {(() => {
              const percent = data.storage.quotaBytes > 0 ? Math.min(100, Math.round((data.storage.usedBytes / data.storage.quotaBytes) * 100)) : 0;
              return (
                <>
                  <p className="text-sm font-semibold text-ink">
                    {t('admin.overview.storageUsage', {
                      used: formatBytes(data.storage.usedBytes, locale),
                      quota: formatBytes(data.storage.quotaBytes, locale),
                      percent,
                    })}
                  </p>
                  <div
                    className="h-2.5 w-full overflow-hidden rounded-full bg-panel-2"
                    role="progressbar"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={percent}
                    aria-label={t('admin.overview.storage')}
                  >
                    <div
                      className={cn('h-full rounded-full transition-all', percent >= 90 ? 'bg-danger' : 'bg-accent')}
                      style={{ width: `${percent}%` }}
                    />
                  </div>
                </>
              );
            })()}
          </StatCard>

          <StatCard
            label={t('admin.overview.audit24h')}
            icon={<ClockIcon className="h-4 w-4" />}
            value={String(data.auditEventsLast24h)}
          />
        </div>
      )}

      <p className="flex items-center gap-1.5 text-xs text-muted">
        <ShieldIcon className="h-3.5 w-3.5" />
        {t('admin.subtitle')}
      </p>
    </div>
  );
}