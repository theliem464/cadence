'use client';

import { useRouter } from 'next/navigation';
import { useMemo, useState, type FormEvent } from 'react';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { LIMITS } from '@cadence/shared';
import { api, describeError } from '@/lib/api';
import { bytesToMb, formatBytes, mbToBytes } from '@/lib/format';
import { fieldErrorMap } from '@/lib/form-errors';
import { useI18n } from '@/lib/i18n';
import { ROLE_KEY, USER_STATUS_BADGE, USER_STATUS_KEY } from '@/lib/labels';
import { queryKeys } from '@/lib/query';
import type { GlobalRole, MeResponse, Paged, PublicUser, UserStatus } from '@/lib/types';
import { PlusIcon, SearchIcon } from '@/components/icons';
import { useToast } from '@/components/toast';
import {
  Alert,
  Badge,
  Button,
  ConfirmDialog,
  Field,
  Input,
  Modal,
  Select,
  Skeleton,
  Textarea,
} from '@/components/ui';

const PAGE_LIMIT = 20;
const ROLE_OPTIONS: GlobalRole[] = ['USER', 'ADMIN', 'SUPER_ADMIN'];
const STATUS_OPTIONS: UserStatus[] = ['ACTIVE', 'LOCKED', 'DISABLED', 'PENDING_DELETION'];

interface UserFilters {
  q: string;
  status: string;
  role: string;
}

// ------------------------------------------------------------------ Tạo người dùng
function CreateUserDialog({ actorRole, onClose }: { actorRole: GlobalRole; onClose: () => void }) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const isSuperAdmin = actorRole === 'SUPER_ADMIN';
  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [role, setRole] = useState<GlobalRole>('USER');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmedEmail = email.trim();
    const trimmedName = displayName.trim();
    const nextErrors: Record<string, string> = {};
    if (!trimmedEmail) nextErrors.email = t('auth.error.emailRequired');
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) nextErrors.email = t('auth.error.emailInvalid');
    if (!trimmedName) nextErrors.displayName = t('auth.error.displayNameRequired');
    else if (trimmedName.length > LIMITS.DISPLAY_NAME_MAX) nextErrors.displayName = t('auth.error.displayNameMax');
    setErrors(nextErrors);
    setFormError(null);
    if (Object.keys(nextErrors).length > 0) return;

    setSaving(true);
    try {
      const res = await api.post<{ user: PublicUser; emailSent: boolean }>('/admin/users', {
        email: trimmedEmail,
        displayName: trimmedName,
        role: isSuperAdmin ? role : 'USER',
      });
      showToast(res.emailSent ? t('admin.users.createdEmailSent') : t('admin.users.createdEmailFailed'), res.emailSent ? 'success' : 'info');
      await queryClient.invalidateQueries({ queryKey: ['admin'] });
      onClose();
    } catch (err) {
      const mapped = fieldErrorMap(err, t, ['email', 'displayName', 'role']);
      setErrors(mapped);
      if (Object.keys(mapped).length === 0) setFormError(describeError(err, t));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open
      onClose={() => {
        if (!saving) onClose();
      }}
      title={t('admin.users.createTitle')}
      description={t('admin.users.createDesc')}
      size="sm"
      footer={
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" type="submit" form="admin-create-user-form" loading={saving}>
            {saving ? t('admin.users.creating') : t('admin.users.create')}
          </Button>
        </div>
      }
    >
      <form id="admin-create-user-form" onSubmit={onSubmit} noValidate className="space-y-4">
        {formError ? <Alert variant="error">{formError}</Alert> : null}
        <Field id="create-user-email" label={t('auth.email')} error={errors.email} required>
          <Input
            id="create-user-email"
            type="email"
            inputMode="email"
            autoComplete="off"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder={t('auth.emailPlaceholder')}
            error={Boolean(errors.email)}
            aria-invalid={Boolean(errors.email) || undefined}
            aria-describedby={errors.email ? 'create-user-email-error' : undefined}
            disabled={saving}
            required
          />
        </Field>
        <Field id="create-user-name" label={t('admin.users.col.name')} error={errors.displayName} required>
          <Input
            id="create-user-name"
            value={displayName}
            onChange={(event) => setDisplayName(event.target.value)}
            maxLength={LIMITS.DISPLAY_NAME_MAX}
            error={Boolean(errors.displayName)}
            aria-invalid={Boolean(errors.displayName) || undefined}
            aria-describedby={errors.displayName ? 'create-user-name-error' : undefined}
            disabled={saving}
            required
          />
        </Field>
        <Field
          id="create-user-role"
          label={t('admin.users.col.role')}
          error={errors.role}
          hint={isSuperAdmin ? undefined : t('admin.users.manageDenied')}
        >
          <Select
            id="create-user-role"
            value={isSuperAdmin ? role : 'USER'}
            onChange={(event) => setRole(event.target.value as GlobalRole)}
            disabled={saving || !isSuperAdmin}
            aria-describedby={isSuperAdmin ? undefined : 'create-user-role-hint'}
          >
            {ROLE_OPTIONS.map((option) => (
              <option key={option} value={option}>
                {t(ROLE_KEY[option])}
              </option>
            ))}
          </Select>
        </Field>
      </form>
    </Modal>
  );
}

// ------------------------------------------------------------------ Khóa người dùng
function LockUserDialog({ user, onClose }: { user: PublicUser; onClose: () => void }) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function onConfirm() {
    setSaving(true);
    setError(null);
    try {
      const trimmed = reason.trim();
      const res = await api.post<{ user: PublicUser; revokedSessions: number }>(`/admin/users/${user.id}/lock`, {
        reason: trimmed || undefined,
      });
      showToast(t('admin.users.lockedToast', { n: res.revokedSessions }));
      await queryClient.invalidateQueries({ queryKey: ['admin'] });
      onClose();
    } catch (err) {
      setError(describeError(err, t));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open
      onClose={() => {
        if (!saving) onClose();
      }}
      title={t('admin.users.lockTitle', { name: user.displayName || user.email || '' })}
      description={t('admin.users.lockDesc')}
      size="sm"
      footer={
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            {t('common.cancel')}
          </Button>
          <Button variant="danger" onClick={() => void onConfirm()} loading={saving}>
            {t('admin.users.lock')}
          </Button>
        </div>
      }
    >
      <div className="space-y-3">
        {error ? <Alert variant="error">{error}</Alert> : null}
        <Field id="lock-reason" label={t('admin.users.lockReason')}>
          <Textarea
            id="lock-reason"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            placeholder={t('admin.users.lockReasonPlaceholder')}
            maxLength={500}
            rows={2}
            disabled={saving}
          />
        </Field>
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ Sửa hạn mức
function QuotaDialog({ user, onClose }: { user: PublicUser; onClose: () => void }) {
  const { t, locale } = useI18n();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [quotaMb, setQuotaMb] = useState(String(bytesToMb(user.storageQuotaBytes)));
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = quotaMb.trim();
    const value = Number(trimmed);
    if (!trimmed || !Number.isFinite(value) || value < 0) {
      setFieldError(t('admin.users.quotaInvalid'));
      return;
    }
    const bytes = mbToBytes(value);
    if (!Number.isInteger(bytes) || bytes < 0) {
      setFieldError(t('admin.users.quotaInvalid'));
      return;
    }
    setFieldError(null);
    setError(null);
    setSaving(true);
    try {
      await api.patch<{ user: PublicUser }>(`/admin/users/${user.id}/quota`, { storageQuotaBytes: bytes });
      showToast(t('admin.users.quotaSaved'));
      await queryClient.invalidateQueries({ queryKey: ['admin'] });
      onClose();
    } catch (err) {
      const mapped = fieldErrorMap(err, t, ['storageQuotaBytes']);
      if (mapped.storageQuotaBytes) setFieldError(mapped.storageQuotaBytes);
      else setError(describeError(err, t));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open
      onClose={() => {
        if (!saving) onClose();
      }}
      title={t('admin.users.quotaTitle', { name: user.displayName || user.email || '' })}
      size="sm"
      footer={
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" type="submit" form="quota-form" loading={saving}>
            {t('common.save')}
          </Button>
        </div>
      }
    >
      <form id="quota-form" onSubmit={onSubmit} noValidate className="space-y-3">
        {error ? <Alert variant="error">{error}</Alert> : null}
        <Field
          id="quota-mb"
          label={t('admin.users.quotaMb')}
          error={fieldError}
          hint={t('admin.users.quotaHint', { used: formatBytes(user.storageUsedBytes, locale) })}
        >
          <Input
            id="quota-mb"
            type="number"
            inputMode="decimal"
            min={0}
            step="any"
            value={quotaMb}
            onChange={(event) => setQuotaMb(event.target.value)}
            error={Boolean(fieldError)}
            aria-invalid={Boolean(fieldError) || undefined}
            aria-describedby={fieldError ? 'quota-mb-error' : 'quota-mb-hint'}
            disabled={saving}
            required
          />
        </Field>
      </form>
    </Modal>
  );
}

// ------------------------------------------------------------------ Danh sách người dùng
export function AdminUsers({ me }: { me: MeResponse }) {
  const { t, locale } = useI18n();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const isSuperAdmin = me.user.globalRole === 'SUPER_ADMIN';

  const [qInput, setQInput] = useState('');
  const [statusInput, setStatusInput] = useState('');
  const [roleInput, setRoleInput] = useState('');
  const [filters, setFilters] = useState<UserFilters>({ q: '', status: '', role: '' });

  const [createOpen, setCreateOpen] = useState(false);
  const [lockUser, setLockUser] = useState<PublicUser | null>(null);
  const [quotaUser, setQuotaUser] = useState<PublicUser | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<PublicUser | null>(null);
  const [revokePending, setRevokePending] = useState(false);
  const [revokeError, setRevokeError] = useState<string | null>(null);
  const [roleTarget, setRoleTarget] = useState<{ user: PublicUser; role: GlobalRole } | null>(null);
  const [rolePending, setRolePending] = useState(false);
  const [roleError, setRoleError] = useState<string | null>(null);
  const [rowBusy, setRowBusy] = useState<string | null>(null);

  const usersQuery = useInfiniteQuery({
    queryKey: queryKeys.adminUsers(filters),
    queryFn: ({ pageParam }) =>
      api.get<Paged<PublicUser>>('/admin/users', {
        query: {
          q: filters.q || undefined,
          status: filters.status || undefined,
          role: filters.role || undefined,
          limit: PAGE_LIMIT,
          cursor: pageParam,
        },
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });
  const users = useMemo(() => usersQuery.data?.pages.flatMap((page) => page.items) ?? [], [usersQuery.data]);

  function applyFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFilters({ q: qInput.trim(), status: statusInput, role: roleInput });
  }

  function clearFilters() {
    setQInput('');
    setStatusInput('');
    setRoleInput('');
    setFilters({ q: '', status: '', role: '' });
  }

  function canManage(target: PublicUser): boolean {
    if (target.globalRole === 'USER') return true;
    return isSuperAdmin;
  }

  async function directAction(user: PublicUser, action: 'unlock' | 'reset') {
    setRowBusy(`${user.id}:${action}`);
    try {
      if (action === 'unlock') {
        await api.post(`/admin/users/${user.id}/unlock`);
        showToast(t('admin.users.unlockedToast'));
      } else {
        await api.post(`/admin/users/${user.id}/password-reset-link`);
        showToast(t('admin.users.resetLinkSent'));
      }
      await queryClient.invalidateQueries({ queryKey: ['admin'] });
    } catch (err) {
      showToast(describeError(err, t), 'error');
    } finally {
      setRowBusy(null);
    }
  }

  async function confirmRevoke() {
    if (!revokeTarget) return;
    setRevokePending(true);
    setRevokeError(null);
    try {
      const res = await api.post<{ revoked: number }>(`/admin/users/${revokeTarget.id}/sessions/revoke-all`);
      showToast(t('admin.users.revokedToast', { n: res.revoked }));
      setRevokeTarget(null);
      await queryClient.invalidateQueries({ queryKey: ['admin'] });
    } catch (err) {
      setRevokeError(describeError(err, t));
    } finally {
      setRevokePending(false);
    }
  }

  async function confirmRole() {
    if (!roleTarget) return;
    setRolePending(true);
    setRoleError(null);
    try {
      const res = await api.patch<{ user: PublicUser; changed: boolean }>(`/admin/users/${roleTarget.user.id}/role`, {
        role: roleTarget.role,
      });
      showToast(t(res.changed ? 'admin.users.roleChangedToast' : 'admin.users.roleUnchangedToast'));
      const isSelf = roleTarget.user.id === me.user.id;
      setRoleTarget(null);
      if (isSelf && res.changed) {
        // Đổi vai trò của chính mình → API thu hồi mọi phiên, cần đăng nhập lại.
        queryClient.clear();
        router.replace('/login');
        return;
      }
      await queryClient.invalidateQueries({ queryKey: ['admin'] });
    } catch (err) {
      setRoleError(describeError(err, t));
    } finally {
      setRolePending(false);
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold text-ink">{t('admin.users.heading')}</h2>
        <Button variant="primary" size="sm" onClick={() => setCreateOpen(true)}>
          <PlusIcon className="h-4 w-4" />
          {t('admin.users.add')}
        </Button>
      </div>

      <form onSubmit={applyFilters} className="card grid gap-3 p-3 sm:grid-cols-[minmax(0,1fr)_11rem_11rem_auto] sm:items-end sm:p-4" role="search">
        <Field id="users-search" label={t('admin.users.searchLabel')}>
          <div className="relative">
            <SearchIcon className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
            <Input
              id="users-search"
              type="search"
              value={qInput}
              onChange={(event) => setQInput(event.target.value)}
              placeholder={t('admin.users.searchPlaceholder')}
              className="pl-9"
              maxLength={200}
            />
          </div>
        </Field>
        <Field id="users-status" label={t('admin.users.statusFilter')}>
          <Select id="users-status" value={statusInput} onChange={(event) => setStatusInput(event.target.value)}>
            <option value="">{t('admin.users.all')}</option>
            {STATUS_OPTIONS.map((status) => (
              <option key={status} value={status}>
                {t(USER_STATUS_KEY[status])}
              </option>
            ))}
          </Select>
        </Field>
        <Field id="users-role" label={t('admin.users.roleFilter')}>
          <Select id="users-role" value={roleInput} onChange={(event) => setRoleInput(event.target.value)}>
            <option value="">{t('admin.users.all')}</option>
            {ROLE_OPTIONS.map((role) => (
              <option key={role} value={role}>
                {t(ROLE_KEY[role])}
              </option>
            ))}
          </Select>
        </Field>
        <div className="flex gap-2">
          <Button type="submit" variant="primary">
            {t('admin.users.search')}
          </Button>
          <Button type="button" variant="secondary" onClick={clearFilters}>
            {t('common.clear')}
          </Button>
        </div>
      </form>

      {usersQuery.isLoading ? (
        <div className="space-y-2" role="status" aria-live="polite">
          <span className="sr-only">{t('common.loading')}</span>
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-14 w-full" />
          ))}
        </div>
      ) : usersQuery.isError ? (
        <Alert
          variant="error"
          title={t('admin.users.loadError')}
          action={
            <Button size="sm" variant="secondary" onClick={() => void usersQuery.refetch()}>
              {t('common.retry')}
            </Button>
          }
        >
          {describeError(usersQuery.error, t)}
        </Alert>
      ) : users.length === 0 ? (
        <p className="rounded-xl border border-dashed border-line px-4 py-8 text-center text-sm text-muted">
          {t('admin.users.empty')}
        </p>
      ) : (
        <>
          <div className="scroll-thin overflow-x-auto rounded-xl border border-line bg-panel">
            <table className="w-full min-w-[1000px] text-left text-sm">
              <thead className="bg-panel-2 text-xs uppercase tracking-wide text-muted">
                <tr>
                  <th scope="col" className="px-3 py-2.5 font-semibold">{t('admin.users.col.email')}</th>
                  <th scope="col" className="px-3 py-2.5 font-semibold">{t('admin.users.col.name')}</th>
                  <th scope="col" className="px-3 py-2.5 font-semibold">{t('admin.users.col.role')}</th>
                  <th scope="col" className="px-3 py-2.5 font-semibold">{t('admin.users.col.status')}</th>
                  <th scope="col" className="px-3 py-2.5 font-semibold">{t('admin.users.col.storage')}</th>
                  <th scope="col" className="px-3 py-2.5 font-semibold">{t('admin.users.col.actions')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {users.map((user) => {
                  const displayName = user.displayName || '—';
                  const manageable = canManage(user);
                  const isSelf = user.id === me.user.id;
                  const busyPrefix = rowBusy?.startsWith(`${user.id}:`) ? rowBusy : null;
                  const roleChanging = rolePending && roleTarget?.user.id === user.id;
                  return (
                    <tr key={user.id} className="align-top">
                      <td className="px-3 py-2.5">
                        <p className="break-all font-medium text-ink">{user.email ?? '—'}</p>
                        {!user.emailVerified && user.email ? (
                          <span className="mt-1 inline-block text-xs text-muted">{t('settings.profile.unverified')}</span>
                        ) : null}
                      </td>
                      <td className="px-3 py-2.5">
                        <p className="break-words text-ink">{displayName}</p>
                        {isSelf ? <Badge variant="accent" className="mt-1">{t('admin.users.self')}</Badge> : null}
                      </td>
                      <td className="px-3 py-2.5">
                        {isSuperAdmin ? (
                          <select
                            aria-label={t('admin.users.roleChange', { name: displayName })}
                            value={user.globalRole}
                            disabled={Boolean(busyPrefix) || roleChanging}
                            onChange={(event) => {
                              const nextRole = event.target.value as GlobalRole;
                              if (nextRole === user.globalRole) return;
                              setRoleError(null);
                              setRoleTarget({ user, role: nextRole });
                            }}
                            className="h-8 rounded-lg border border-line bg-panel px-2 text-xs font-medium text-ink focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/25 disabled:opacity-60"
                          >
                            {ROLE_OPTIONS.map((role) => (
                              <option key={role} value={role}>
                                {t(ROLE_KEY[role])}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <Badge variant={user.globalRole === 'USER' ? 'neutral' : 'accent'}>{t(ROLE_KEY[user.globalRole])}</Badge>
                        )}
                      </td>
                      <td className="px-3 py-2.5">
                        <Badge variant={USER_STATUS_BADGE[user.status]}>{t(USER_STATUS_KEY[user.status])}</Badge>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-xs text-muted">
                        <span title={`${user.storageUsedBytes} / ${user.storageQuotaBytes}`}>
                          {formatBytes(user.storageUsedBytes, locale)} / {formatBytes(user.storageQuotaBytes, locale)}
                        </span>
                      </td>
                      <td className="px-3 py-2.5">
                        {!manageable ? (
                          <span className="text-xs text-muted">{t('admin.users.manageDenied')}</span>
                        ) : (
                          <div className="flex w-[17.5rem] flex-wrap items-center gap-1.5" role="group" aria-label={t('admin.users.actionsFor', { name: displayName })}>
                            {!isSelf && user.status === 'ACTIVE' ? (
                              <Button variant="dangerSoft" size="sm" onClick={() => setLockUser(user)} disabled={Boolean(busyPrefix)}>
                                {t('admin.users.lock')}
                              </Button>
                            ) : null}
                            {!isSelf && user.status === 'LOCKED' ? (
                              <Button
                                variant="secondary"
                                size="sm"
                                onClick={() => void directAction(user, 'unlock')}
                                loading={busyPrefix === `${user.id}:unlock`}
                                disabled={Boolean(busyPrefix) && busyPrefix !== `${user.id}:unlock`}
                              >
                                {t('admin.users.unlock')}
                              </Button>
                            ) : null}
                            {user.status === 'ACTIVE' && user.email ? (
                              <Button
                                variant="secondary"
                                size="sm"
                                onClick={() => void directAction(user, 'reset')}
                                loading={busyPrefix === `${user.id}:reset`}
                                disabled={Boolean(busyPrefix) && busyPrefix !== `${user.id}:reset`}
                              >
                                {t('admin.users.resetLink')}
                              </Button>
                            ) : null}
                            {!isSelf ? (
                              <Button
                                variant="secondary"
                                size="sm"
                                onClick={() => {
                                  setRevokeError(null);
                                  setRevokeTarget(user);
                                }}
                                disabled={Boolean(busyPrefix)}
                              >
                                {t('admin.users.revokeSessions')}
                              </Button>
                            ) : null}
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => setQuotaUser(user)}
                              disabled={Boolean(busyPrefix)}
                            >
                              {t('admin.users.quotaEdit')}
                            </Button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {usersQuery.hasNextPage ? (
            <div className="flex justify-center">
              <Button variant="secondary" onClick={() => void usersQuery.fetchNextPage()} loading={usersQuery.isFetchingNextPage}>
                {usersQuery.isFetchingNextPage ? t('common.loadingMore') : t('common.loadMore')}
              </Button>
            </div>
          ) : null}
        </>
      )}

      {createOpen ? <CreateUserDialog actorRole={me.user.globalRole} onClose={() => setCreateOpen(false)} /> : null}
      {lockUser ? <LockUserDialog user={lockUser} onClose={() => setLockUser(null)} /> : null}
      {quotaUser ? <QuotaDialog user={quotaUser} onClose={() => setQuotaUser(null)} /> : null}

      <ConfirmDialog
        open={revokeTarget !== null}
        title={t('admin.users.revokeSessions')}
        message={revokeTarget ? t('admin.users.revokeConfirm', { name: revokeTarget.displayName || revokeTarget.email || '' }) : undefined}
        confirmLabel={t('admin.users.revokeSessions')}
        danger
        loading={revokePending}
        error={revokeError}
        onConfirm={() => void confirmRevoke()}
        onCancel={() => {
          if (!revokePending) {
            setRevokeTarget(null);
            setRevokeError(null);
          }
        }}
      />

      <ConfirmDialog
        open={roleTarget !== null}
        title={
          roleTarget
            ? t('admin.users.roleChangeTitle', { name: roleTarget.user.displayName || roleTarget.user.email || '' })
            : ''
        }
        message={
          roleTarget
            ? t('admin.users.roleChangeDesc', {
                from: t(ROLE_KEY[roleTarget.user.globalRole]),
                to: t(ROLE_KEY[roleTarget.role]),
              })
            : undefined
        }
        confirmLabel={t('common.confirm')}
        loading={rolePending}
        error={roleError}
        onConfirm={() => void confirmRole()}
        onCancel={() => {
          if (!rolePending) {
            setRoleTarget(null);
            setRoleError(null);
          }
        }}
      />

      </div>
  );
}