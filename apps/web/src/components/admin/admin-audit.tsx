'use client';

import { useMemo, useState, type FormEvent } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { api, describeError } from '@/lib/api';
import { downloadFile } from '@/lib/api';
import { formatDateTime, localInputToIso, shortId } from '@/lib/format';
import { useToast } from '@/components/toast';
import { preferencesOf, useMe } from '@/lib/hooks';
import { useI18n } from '@/lib/i18n';
import { ROLE_KEY } from '@/lib/labels';
import { queryKeys } from '@/lib/query';
import type { AuditLogItem, Paged } from '@/lib/types';
import { DownloadIcon } from '@/components/icons';
import { Alert, Badge, Button, Field, Input, Skeleton } from '@/components/ui';

const PAGE_LIMIT = 25;

interface AuditFilters {
  action: string;
  from: string;
  to: string;
}

function changesToText(changes: unknown): string {
  if (changes === null || changes === undefined) return '—';
  try {
    const text = typeof changes === 'string' ? changes : JSON.stringify(changes, null, 2);
    return text.length > 4000 ? `${text.slice(0, 4000)}…` : text;
  } catch {
    return '—';
  }
}

export function AdminAudit() {
  const { t, locale } = useI18n();
  const { showToast } = useToast();
  const meQuery = useMe();
  const prefs = preferencesOf(meQuery.data);
  const dateOptions = {
    timezone: prefs.timezone,
    dateFormat: prefs.dateFormat,
    timeFormat: prefs.timeFormat,
    locale,
  };

  const [actionInput, setActionInput] = useState('');
  const [fromInput, setFromInput] = useState('');
  const [toInput, setToInput] = useState('');
  const [applied, setApplied] = useState<AuditFilters>({ action: '', from: '', to: '' });
  const [filterError, setFilterError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  const auditQuery = useInfiniteQuery({
    queryKey: queryKeys.adminAudit(applied),
    queryFn: ({ pageParam }) =>
      api.get<Paged<AuditLogItem>>('/admin/audit-logs', {
        query: {
          action: applied.action || undefined,
          from: applied.from || undefined,
          to: applied.to || undefined,
          limit: PAGE_LIMIT,
          cursor: pageParam,
        },
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });
  const items = useMemo(() => auditQuery.data?.pages.flatMap((page) => page.items) ?? [], [auditQuery.data]);

  function applyFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fromIso = fromInput ? localInputToIso(fromInput) : null;
    const toIso = toInput ? localInputToIso(toInput) : null;
    if ((fromInput && !fromIso) || (toInput && !toIso)) {
      setFilterError(t('admin.audit.invalidRange'));
      return;
    }
    if (fromIso && toIso && new Date(fromIso).getTime() >= new Date(toIso).getTime()) {
      setFilterError(t('admin.audit.invalidRange'));
      return;
    }
    setFilterError(null);
    setApplied({ action: actionInput.trim(), from: fromIso ?? '', to: toIso ?? '' });
  }

  function clearFilters() {
    setActionInput('');
    setFromInput('');
    setToInput('');
    setFilterError(null);
    setApplied({ action: '', from: '', to: '' });
  }

  async function exportCsv() {
    setExporting(true);
    try {
      await downloadFile(
        '/admin/audit-logs/export.csv',
        { action: applied.action || undefined, from: applied.from || undefined, to: applied.to || undefined },
        `audit-logs-${new Date().toISOString().slice(0, 10)}.csv`,
      );
    } catch (err) {
      showToast(`${t('admin.audit.exportError')} ${describeError(err, t)}`, 'error');
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold text-ink">{t('admin.audit.heading')}</h2>
        <Button variant="secondary" size="sm" onClick={() => void exportCsv()} loading={exporting}>
          {exporting ? null : <DownloadIcon className="h-4 w-4" />}
          {exporting ? t('admin.audit.exporting') : t('admin.audit.export')}
        </Button>
      </div>

      <form onSubmit={applyFilters} className="card grid gap-3 p-3 sm:grid-cols-[minmax(0,1fr)_13rem_13rem_auto] sm:items-end sm:p-4" role="search">
        <Field id="audit-action" label={t('admin.audit.action')}>
          <Input
            id="audit-action"
            value={actionInput}
            onChange={(event) => setActionInput(event.target.value)}
            placeholder={t('admin.audit.actionPlaceholder')}
            maxLength={120}
          />
        </Field>
        <Field id="audit-from" label={t('admin.audit.from')}>
          <Input id="audit-from" type="datetime-local" value={fromInput} onChange={(event) => setFromInput(event.target.value)} />
        </Field>
        <Field id="audit-to" label={t('admin.audit.to')}>
          <Input id="audit-to" type="datetime-local" value={toInput} onChange={(event) => setToInput(event.target.value)} />
        </Field>
        <div className="flex gap-2">
          <Button type="submit" variant="primary">
            {t('admin.audit.apply')}
          </Button>
          <Button type="button" variant="secondary" onClick={clearFilters}>
            {t('common.clear')}
          </Button>
        </div>
      </form>

      {filterError ? <Alert variant="error">{filterError}</Alert> : null}

      {auditQuery.isLoading ? (
        <div className="space-y-2" role="status" aria-live="polite">
          <span className="sr-only">{t('common.loading')}</span>
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-12 w-full" />
          ))}
        </div>
      ) : auditQuery.isError ? (
        <Alert
          variant="error"
          title={t('admin.audit.loadError')}
          action={
            <Button size="sm" variant="secondary" onClick={() => void auditQuery.refetch()}>
              {t('common.retry')}
            </Button>
          }
        >
          {describeError(auditQuery.error, t)}
        </Alert>
      ) : items.length === 0 ? (
        <p className="rounded-xl border border-dashed border-line px-4 py-8 text-center text-sm text-muted">
          {t('admin.audit.empty')}
        </p>
      ) : (
        <>
          <div className="scroll-thin overflow-x-auto rounded-xl border border-line bg-panel">
            <table className="w-full min-w-[1100px] text-left text-sm">
              <thead className="bg-panel-2 text-xs uppercase tracking-wide text-muted">
                <tr>
                  <th scope="col" className="px-3 py-2.5 font-semibold">{t('admin.audit.col.time')}</th>
                  <th scope="col" className="px-3 py-2.5 font-semibold">{t('admin.audit.col.actor')}</th>
                  <th scope="col" className="px-3 py-2.5 font-semibold">{t('admin.audit.col.action')}</th>
                  <th scope="col" className="px-3 py-2.5 font-semibold">{t('admin.audit.col.resource')}</th>
                  <th scope="col" className="px-3 py-2.5 font-semibold">{t('admin.audit.col.target')}</th>
                  <th scope="col" className="px-3 py-2.5 font-semibold">{t('admin.audit.col.ip')}</th>
                  <th scope="col" className="px-3 py-2.5 font-semibold">{t('admin.audit.col.changes')}</th>
                  <th scope="col" className="px-3 py-2.5 font-semibold">{t('admin.audit.col.requestId')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {items.map((item) => (
                  <tr key={item.id} className="align-top">
                    <td className="whitespace-nowrap px-3 py-2.5 text-muted">{formatDateTime(item.createdAt, dateOptions)}</td>
                    <td className="px-3 py-2.5">
                      <p className="break-all text-ink">{item.actorEmail ?? t('admin.audit.system')}</p>
                      {item.actorRole ? (
                        <Badge variant="neutral" className="mt-1">
                          {t(ROLE_KEY[item.actorRole])}
                        </Badge>
                      ) : null}
                    </td>
                    <td className="px-3 py-2.5">
                      <code className="break-all font-mono text-xs text-ink">{item.action}</code>
                    </td>
                    <td className="px-3 py-2.5 text-xs text-muted">
                      {item.resourceType ? (
                        <>
                          <span className="block font-medium text-ink">{item.resourceType}</span>
                          {item.resourceId ? (
                            <span className="font-mono" title={item.resourceId}>
                              {shortId(item.resourceId)}
                            </span>
                          ) : null}
                        </>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="break-all px-3 py-2.5 text-xs text-muted">{item.targetEmail ?? '—'}</td>
                    <td className="whitespace-nowrap px-3 py-2.5 font-mono text-xs text-muted">{item.ipAddress ?? '—'}</td>
                    <td className="px-3 py-2.5">
                      {item.changes === null || item.changes === undefined ? (
                        <span className="text-xs text-muted">—</span>
                      ) : (
                        <details className="group max-w-[22rem]">
                          <summary className="cursor-pointer text-xs font-medium text-accent hover:underline">
                            {t('admin.audit.col.changes')}
                          </summary>
                          <pre className="scroll-thin mt-1.5 max-h-56 overflow-auto whitespace-pre-wrap break-all rounded-lg border border-line bg-panel-2 p-2 font-mono text-[0.7rem] leading-relaxed text-ink">
                            {changesToText(item.changes)}
                          </pre>
                        </details>
                      )}
                    </td>
                    <td className="px-3 py-2.5 font-mono text-xs text-muted" title={item.requestId ?? undefined}>
                      {item.requestId ? shortId(item.requestId, 10) : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {auditQuery.hasNextPage ? (
            <div className="flex justify-center">
              <Button variant="secondary" onClick={() => void auditQuery.fetchNextPage()} loading={auditQuery.isFetchingNextPage}>
                {auditQuery.isFetchingNextPage ? t('common.loadingMore') : t('common.loadMore')}
              </Button>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}