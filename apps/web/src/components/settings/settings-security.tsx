'use client';

import { useRouter } from 'next/navigation';
import { useMemo, useState, type FormEvent } from 'react';
import { keepPreviousData, useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, describeError } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { preferencesOf, useMe } from '@/lib/hooks';
import { useI18n } from '@/lib/i18n';
import { queryKeys } from '@/lib/query';
import type { LoginLogItem, MeResponse, Paged, SessionItem, SharedResource } from '@/lib/types';
import { TrashIcon } from '@/components/icons';
import { useToast } from '@/components/toast';
import {
  Alert,
  Badge,
  Button,
  ConfirmDialog,
  Field,
  Input,
  Skeleton,
  checkboxClass,
} from '@/components/ui';

const PAGE_LIMIT = 20;

// ------------------------------------------------------------------ Phiên đăng nhập
export function SessionsSection({ me }: { me: MeResponse }) {
  const { t, locale } = useI18n();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const router = useRouter();
  const prefs = preferencesOf(me);
  const dateOptions = {
    timezone: prefs.timezone,
    dateFormat: prefs.dateFormat,
    timeFormat: prefs.timeFormat,
    locale,
  };

  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);
  const [confirmRevokeAll, setConfirmRevokeAll] = useState(false);
  const [revokingAll, setRevokingAll] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const query = useInfiniteQuery({
    queryKey: queryKeys.sessions,
    queryFn: ({ pageParam }) =>
      api.get<Paged<SessionItem>>('/me/sessions', { query: { limit: PAGE_LIMIT, cursor: pageParam } }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });
  const sessions = useMemo(() => query.data?.pages.flatMap((page) => page.items) ?? [], [query.data]);

  function deviceLabel(session: SessionItem): string {
    const parts = [session.deviceName, session.browser, session.os].filter((part): part is string => Boolean(part && part.trim()));
    return parts.length > 0 ? parts.join(' · ') : t('settings.sessions.unknown');
  }

  async function revokeSession(session: SessionItem) {
    setBusyId(session.id);
    setActionError(null);
    try {
      await api.del(`/me/sessions/${session.id}`);
      setConfirmRevokeId(null);
      if (session.isCurrent) {
        queryClient.clear();
        router.replace('/login');
        return;
      }
      showToast(t('settings.sessions.revokedOne'));
      await queryClient.invalidateQueries({ queryKey: queryKeys.sessions });
    } catch (err) {
      if (session.isCurrent && err instanceof ApiError && err.status === 401) {
        queryClient.clear();
        router.replace('/login');
        return;
      }
      setActionError(describeError(err, t));
    } finally {
      setBusyId(null);
    }
  }

  async function revokeOthers() {
    setRevokingAll(true);
    setActionError(null);
    try {
      const res = await api.del<{ revoked: number }>('/me/sessions');
      setConfirmRevokeAll(false);
      showToast(res.revoked > 0 ? t('settings.sessions.revokedOthers', { n: res.revoked }) : t('settings.sessions.revokedNone'));
      await queryClient.invalidateQueries({ queryKey: queryKeys.sessions });
    } catch (err) {
      setActionError(describeError(err, t));
    } finally {
      setRevokingAll(false);
    }
  }

  const confirmingSession = sessions.find((session) => session.id === confirmRevokeId) ?? null;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted">{t('settings.sessions.desc')}</p>
        <Button variant="dangerSoft" size="sm" onClick={() => setConfirmRevokeAll(true)} disabled={revokingAll || query.isLoading}>
          {t('settings.sessions.revokeOthers')}
        </Button>
      </div>

      {actionError ? <Alert variant="error">{actionError}</Alert> : null}

      {query.isLoading ? (
        <div className="space-y-2" role="status" aria-live="polite">
          <span className="sr-only">{t('common.loading')}</span>
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
        </div>
      ) : query.isError ? (
        <Alert
          variant="error"
          action={
            <Button size="sm" variant="secondary" onClick={() => void query.refetch()}>
              {t('common.retry')}
            </Button>
          }
        >
          {t('settings.sessions.loadError')}
        </Alert>
      ) : sessions.length === 0 ? (
        <p className="rounded-lg border border-dashed border-line px-4 py-6 text-center text-sm text-muted">
          {t('settings.sessions.empty')}
        </p>
      ) : (
        <>
          <div className="scroll-thin overflow-x-auto rounded-xl border border-line">
            <table className="w-full min-w-[720px] text-left text-sm">
              <thead className="bg-panel-2 text-xs uppercase tracking-wide text-muted">
                <tr>
                  <th scope="col" className="px-3 py-2.5 font-semibold">{t('settings.sessions.device')}</th>
                  <th scope="col" className="px-3 py-2.5 font-semibold">{t('settings.sessions.ip')}</th>
                  <th scope="col" className="px-3 py-2.5 font-semibold">{t('settings.sessions.lastActive')}</th>
                  <th scope="col" className="px-3 py-2.5 font-semibold">{t('settings.sessions.created')}</th>
                  <th scope="col" className="px-3 py-2.5 text-right font-semibold">{t('common.actions')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {sessions.map((session) => {
                  const label = deviceLabel(session);
                  return (
                    <tr key={session.id} className="align-top">
                      <td className="px-3 py-2.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="break-words font-medium text-ink">{label}</span>
                          {session.isCurrent ? <Badge variant="success">{t('settings.sessions.current')}</Badge> : null}
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 font-mono text-xs text-muted">
                        {session.ipAddress ?? t('settings.sessions.unknown')}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-muted">
                        {formatDateTime(session.lastActiveAt, dateOptions)}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-muted">
                        {formatDateTime(session.createdAt, dateOptions)}
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => {
                            setActionError(null);
                            setConfirmRevokeId(session.id);
                          }}
                          loading={busyId === session.id}
                          aria-label={t('settings.sessions.revokeAria', { device: label })}
                        >
                          {t('settings.sessions.revoke')}
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {query.hasNextPage ? (
            <div className="flex justify-center">
              <Button variant="secondary" size="sm" onClick={() => void query.fetchNextPage()} loading={query.isFetchingNextPage}>
                {query.isFetchingNextPage ? t('common.loadingMore') : t('common.loadMore')}
              </Button>
            </div>
          ) : null}
        </>
      )}

      <ConfirmDialog
        open={confirmRevokeId !== null}
        title={t('settings.sessions.revoke')}
        message={
          confirmingSession?.isCurrent
            ? t('settings.sessions.revokeCurrentConfirm')
            : confirmingSession
              ? `${t('settings.sessions.revoke')}: ${deviceLabel(confirmingSession)}`
              : undefined
        }
        confirmLabel={t('settings.sessions.revoke')}
        danger
        loading={busyId === confirmRevokeId}
        error={actionError}
        onConfirm={() => {
          if (confirmingSession) void revokeSession(confirmingSession);
        }}
        onCancel={() => {
          if (busyId === null) {
            setConfirmRevokeId(null);
            setActionError(null);
          }
        }}
      />

      <ConfirmDialog
        open={confirmRevokeAll}
        title={t('settings.sessions.revokeOthers')}
        message={t('settings.sessions.revokeOthers')}
        confirmLabel={t('settings.sessions.revokeOthers')}
        danger
        loading={revokingAll}
        error={actionError}
        onConfirm={() => void revokeOthers()}
        onCancel={() => {
          if (!revokingAll) {
            setConfirmRevokeAll(false);
            setActionError(null);
          }
        }}
      />
    </div>
  );
}

// ------------------------------------------------------------------ Lịch sử đăng nhập
export function LoginLogsSection({ me }: { me: MeResponse }) {
  const { t, locale } = useI18n();
  const prefs = preferencesOf(me);
  const dateOptions = {
    timezone: prefs.timezone,
    dateFormat: prefs.dateFormat,
    timeFormat: prefs.timeFormat,
    locale,
  };

  const query = useInfiniteQuery({
    queryKey: queryKeys.loginLogs,
    queryFn: ({ pageParam }) =>
      api.get<Paged<LoginLogItem>>('/me/login-logs', { query: { limit: PAGE_LIMIT, cursor: pageParam } }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
  });
  const logs = useMemo(() => query.data?.pages.flatMap((page) => page.items) ?? [], [query.data]);

  return (
    <div className="space-y-3">
      <p className="text-xs text-muted">{t('settings.logs.desc')}</p>
      {query.isLoading ? (
        <div className="space-y-2" role="status" aria-live="polite">
          <span className="sr-only">{t('common.loading')}</span>
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
        </div>
      ) : query.isError ? (
        <Alert
          variant="error"
          action={
            <Button size="sm" variant="secondary" onClick={() => void query.refetch()}>
              {t('common.retry')}
            </Button>
          }
        >
          {t('settings.logs.loadError')}
        </Alert>
      ) : logs.length === 0 ? (
        <p className="rounded-lg border border-dashed border-line px-4 py-6 text-center text-sm text-muted">
          {t('settings.logs.empty')}
        </p>
      ) : (
        <>
          <div className="scroll-thin overflow-x-auto rounded-xl border border-line">
            <table className="w-full min-w-[720px] text-left text-sm">
              <thead className="bg-panel-2 text-xs uppercase tracking-wide text-muted">
                <tr>
                  <th scope="col" className="px-3 py-2.5 font-semibold">{t('settings.logs.time')}</th>
                  <th scope="col" className="px-3 py-2.5 font-semibold">{t('settings.logs.result')}</th>
                  <th scope="col" className="px-3 py-2.5 font-semibold">{t('settings.sessions.ip')}</th>
                  <th scope="col" className="px-3 py-2.5 font-semibold">{t('settings.logs.device')}</th>
                  <th scope="col" className="px-3 py-2.5 font-semibold">{t('settings.logs.method')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {logs.map((log) => {
                  const device = [log.deviceName, log.browser, log.os].filter((part): part is string => Boolean(part && part.trim()));
                  return (
                    <tr key={log.id} className="align-top">
                      <td className="whitespace-nowrap px-3 py-2.5 text-muted">
                        {formatDateTime(log.createdAt, dateOptions)}
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge variant={log.success ? 'success' : 'danger'}>
                            {log.success ? t('settings.logs.success') : t('settings.logs.failed')}
                          </Badge>
                          {!log.success && log.failureReason ? (
                            <span className="text-xs text-muted">
                              {t('settings.logs.failureReason', { reason: log.failureReason })}
                            </span>
                          ) : null}
                        </div>
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono text-xs text-muted">{log.ipAddress ?? t('settings.sessions.unknown')}</span>
                          {log.isNewIp ? <Badge variant="warn">{t('settings.logs.newIp')}</Badge> : null}
                        </div>
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="break-words text-ink">{device.length > 0 ? device.join(' · ') : t('settings.sessions.unknown')}</span>
                          {log.isNewDevice ? <Badge variant="info">{t('settings.logs.newDevice')}</Badge> : null}
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-xs uppercase text-muted">{log.method}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {query.hasNextPage ? (
            <div className="flex justify-center">
              <Button variant="secondary" size="sm" onClick={() => void query.fetchNextPage()} loading={query.isFetchingNextPage}>
                {query.isFetchingNextPage ? t('common.loadingMore') : t('common.loadMore')}
              </Button>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ Xóa tài khoản
export function DangerSection({ me }: { me: MeResponse }) {
  const { t } = useI18n();
  const router = useRouter();
  const queryClient = useQueryClient();
  const hasPassword = me.auth.hasPassword;

  const [password, setPassword] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [resources, setResources] = useState<SharedResource[]>([]);

  function resourceTypeLabel(type: string): string {
    if (type === 'folder') return t('settings.danger.resource.folder');
    if (type === 'note') return t('settings.danger.resource.note');
    if (type === 'calendar') return t('settings.danger.resource.calendar');
    return t('settings.danger.resource');
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPasswordError(null);
    setFormError(null);
    setResources([]);
    if (hasPassword && !password) {
      setPasswordError(t('settings.danger.needPassword'));
      return;
    }
    if (!confirmed) {
      setFormError(t('settings.danger.confirmRequired'));
      return;
    }
    setSubmitting(true);
    try {
      await api.del('/me', hasPassword ? { password } : {});
      queryClient.clear();
      router.replace('/login');
    } catch (err) {
      if (err instanceof ApiError && err.code === 'OWNERSHIP_TRANSFER_REQUIRED') {
        setResources(err.resources);
        setFormError(null);
      } else if (err instanceof ApiError && (err.code === 'INVALID_CREDENTIALS' || err.code === 'REAUTH_REQUIRED')) {
        setPasswordError(describeError(err, t));
      } else {
        setFormError(describeError(err, t));
      }
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={onSubmit} noValidate className="space-y-4">
      <p className="text-sm leading-relaxed text-muted">{t('settings.danger.desc')}</p>

      {resources.length > 0 ? (
        <Alert variant="warning" title={t('settings.danger.blockedTitle')}>
          <p>{t('settings.danger.blockedDesc')}</p>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            {resources.map((resource) => (
              <li key={`${resource.type}-${resource.id}`} className="break-words">
                <span className="font-medium">{resourceTypeLabel(resource.type)}:</span>{' '}
                {resource.name && resource.name.trim() ? resource.name : t('settings.danger.resourceUnnamed')}
              </li>
            ))}
          </ul>
        </Alert>
      ) : null}

      {formError ? <Alert variant="error">{formError}</Alert> : null}

      {hasPassword ? (
        <Field id="danger-password" label={t('settings.danger.password')} error={passwordError}>
          <Input
            id="danger-password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            error={Boolean(passwordError)}
            aria-invalid={Boolean(passwordError) || undefined}
            aria-describedby={passwordError ? 'danger-password-error' : undefined}
            disabled={submitting}
            className="sm:max-w-sm"
          />
        </Field>
      ) : null}

      <label className="flex cursor-pointer items-start gap-2.5 text-sm text-ink">
        <input
          type="checkbox"
          className={`${checkboxClass} mt-0.5`}
          checked={confirmed}
          onChange={(event) => setConfirmed(event.target.checked)}
          disabled={submitting}
        />
        <span>{t('settings.danger.confirmCheck')}</span>
      </label>

      <Button type="submit" variant="danger" loading={submitting} disabled={submitting}>
        {submitting ? (
          t('settings.danger.deleting')
        ) : (
          <>
            <TrashIcon className="h-4 w-4" />
            {t('settings.danger.submit')}
          </>
        )}
      </Button>
    </form>
  );
}