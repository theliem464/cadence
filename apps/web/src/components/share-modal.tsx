'use client';

import { useCallback, useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, describeError } from '@/lib/api';
import { ROLE_LABEL, formatDateTime, useL } from '@/lib/p2';
import { useToast } from './toast';
import { Alert, Badge, Button, Field, Input, Modal, Select, Spinner, cn } from './ui';

export type ShareResourceType = 'notes' | 'folders' | 'calendars';

interface MemberRow {
  id: string | null;
  userId: string;
  displayName: string;
  email: string | null;
  role: 'OWNER' | 'EDITOR' | 'COMMENTER' | 'VIEWER';
  isOwner: boolean;
  isDirectOwner: boolean;
  grantedBy: string | null;
  createdAt: string | null;
}
interface InviteRow {
  id: string;
  email: string;
  role: string;
  status: 'PENDING' | 'ACCEPTED' | 'REVOKED' | 'EXPIRED';
  expiresAt: string;
  resendCount: number;
  createdAt: string;
}
interface ShareLinkRow {
  id: string;
  permission: 'VIEW' | 'COMMENT' | 'EDIT';
  hasPassword: boolean;
  allowAttachmentDownload: boolean;
  expiresAt: string | null;
  isRevoked: boolean;
  revokedAt: string | null;
  accessCount: number;
  lastAccessedAt: string | null;
  createdAt: string;
}
interface ActivityRow {
  id: string;
  action: string;
  actor: { id: string; displayName: string | null } | null;
  changes: unknown;
  createdAt: string;
}

type Tab = 'members' | 'link' | 'activity';

const PERM_LABEL: Record<string, { vi: string; en: string }> = {
  VIEW: { vi: 'Chỉ xem', en: 'View only' },
  COMMENT: { vi: 'Xem & bình luận', en: 'View & comment' },
  EDIT: { vi: 'Xem, bình luận & sửa', en: 'View, comment & edit' },
};

function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(text).then(() => true).catch(() => false);
  } catch {
    /* ignore */
  }
  return Promise.resolve(false);
}

export function ShareModal({
  open,
  onClose,
  type,
  resourceId,
  resourceName,
  onChanged,
}: {
  open: boolean;
  onClose: () => void;
  type: ShareResourceType;
  resourceId: string;
  resourceName: string;
  onChanged?: () => void;
}) {
  const L = useL();
  const { showToast } = useToast();
  const qc = useQueryClient();
  const [tab, setTab] = useState<Tab>('members');
  const [error, setError] = useState<string | null>(null);
  const base = `/resources/${type}/${resourceId}`;

  useEffect(() => {
    if (open) {
      setTab('members');
      setError(null);
    }
  }, [open, resourceId]);

  const invalidate = useCallback(() => {
    void qc.invalidateQueries({ queryKey: ['share', type, resourceId] });
    onChanged?.();
  }, [qc, type, resourceId, onChanged]);

  const run = useCallback(
    async (fn: () => Promise<unknown>, okMsg?: string) => {
      setError(null);
      try {
        await fn();
        if (okMsg) showToast(okMsg, 'success');
        invalidate();
      } catch (err) {
        setError(describeError(err, (k) => k));
      }
    },
    [invalidate, showToast],
  );

  const tabs: Array<{ id: Tab; label: string }> = [
    { id: 'members', label: L('Thành viên', 'Members') },
    { id: 'link', label: L('Link công khai', 'Public link') },
    { id: 'activity', label: L('Hoạt động', 'Activity') },
  ];

  return (
    <Modal open={open} onClose={onClose} title={L('Chia sẻ "{name}"', 'Share "{name}"', { name: resourceName })} size="lg">
      <div className="space-y-4">
        <div role="tablist" aria-label={L('Mục chia sẻ', 'Share sections')} className="flex flex-wrap gap-1 rounded-lg bg-panel-2 p-1">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              onClick={() => {
                setTab(t.id);
                setError(null);
              }}
              className={cn(
                'rounded-md px-3 py-1.5 text-sm font-medium transition-colors',
                tab === t.id ? 'bg-panel text-ink shadow-sm' : 'text-muted hover:text-ink',
              )}
            >
              {t.label}
            </button>
          ))}
        </div>
        {error ? <Alert variant="error">{error}</Alert> : null}
        {tab === 'members' ? <MembersTab type={type} resourceId={resourceId} base={base} run={run} /> : null}
        {tab === 'link' ? <LinkTab type={type} resourceId={resourceId} base={base} run={run} setError={setError} /> : null}
        {tab === 'activity' ? <ActivityTab base={base} /> : null}
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ Members
function MembersTab({
  type,
  resourceId,
  base,
  run,
}: {
  type: ShareResourceType;
  resourceId: string;
  base: string;
  run: (fn: () => Promise<unknown>, okMsg?: string) => Promise<void>;
}) {
  const L = useL();
  const { showToast } = useToast();
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<'EDITOR' | 'COMMENTER' | 'VIEWER'>('VIEWER');
  const [transferTo, setTransferTo] = useState('');
  const [leaveAction, setLeaveAction] = useState<'EDITOR' | 'LEAVE'>('EDITOR');

  const membersQuery = useQuery({
    queryKey: ['share', type, resourceId, 'members'],
    queryFn: () => api.get<{ items: MemberRow[] }>(`${base}/members`, { query: { limit: 100 } }),
    enabled: !!resourceId,
  });
  const invitesQuery = useQuery({
    queryKey: ['share', type, resourceId, 'invites'],
    queryFn: () => api.get<{ items: InviteRow[] }>(`${base}/invites`),
    enabled: !!resourceId,
  });

  const members = (membersQuery.data?.items ?? []).filter((m) => m.id !== null || m.isDirectOwner);
  const pending = (invitesQuery.data?.items ?? []).filter((i) => i.status === 'PENDING');
  const directMembers = (membersQuery.data?.items ?? []).filter((m) => m.id !== null && !m.isOwner);

  const add = async () => {
    const value = email.trim().toLowerCase();
    if (!value) return;
    await run(async () => {
      const res = await api.post<{ member?: unknown; invitation?: { email: string } }>(`${base}/members`, { email: value, role });
      setEmail('');
      showToast(res.invitation ? L('Đã gửi lời mời tới {email}', 'Invitation sent to {email}', { email: value }) : L('Đã thêm thành viên', 'Member added'), 'success');
    });
  };

  return (
    <div className="space-y-5">
      <div>
        <h3 className="mb-2 text-sm font-semibold text-ink">{L('Mời bằng email', 'Invite by email')}</h3>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <Field id="share-email" label={L('Email', 'Email')} className="flex-1">
            <Input id="share-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="ban@example.com" />
          </Field>
          <Field id="share-role" label={L('Quyền', 'Role')}>
            <Select id="share-role" value={role} onChange={(e) => setRole(e.target.value as typeof role)}>
              <option value="VIEWER">{L(ROLE_LABEL.VIEWER.vi, ROLE_LABEL.VIEWER.en)}</option>
              <option value="COMMENTER">{L(ROLE_LABEL.COMMENTER.vi, ROLE_LABEL.COMMENTER.en)}</option>
              <option value="EDITOR">{L(ROLE_LABEL.EDITOR.vi, ROLE_LABEL.EDITOR.en)}</option>
            </Select>
          </Field>
          <Button variant="primary" onClick={() => void add()} disabled={!email.trim()} className="sm:mb-0.5">
            {L('Mời / Thêm', 'Invite / Add')}
          </Button>
        </div>
        <p className="mt-1 text-xs text-muted">{L('Email chưa có tài khoản sẽ nhận lời mời có hiệu lực 7 ngày (chỉ chấp nhận được khi email đã xác thực).', 'Emails without an account get a 7-day invite (accepted only after the email is verified).')}</p>
      </div>

      <div>
        <h3 className="mb-2 text-sm font-semibold text-ink">{L('Thành viên', 'Members')}</h3>
        {membersQuery.isLoading ? (
          <Spinner label={L('Đang tải…', 'Loading…')} />
        ) : members.length === 0 ? (
          <p className="text-sm text-muted">{L('Chưa có thành viên.', 'No members yet.')}</p>
        ) : (
          <ul className="divide-y divide-line rounded-lg border border-line">
            {members.map((m) => (
              <li key={`${m.userId}-${m.id ?? 'owner'}`} className="flex flex-wrap items-center gap-2 px-3 py-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-ink">
                    {m.displayName} {m.isOwner ? <Badge variant="accent">{L('Chủ sở hữu', 'Owner')}</Badge> : null}
                  </p>
                  <p className="truncate text-xs text-muted">{m.email ?? '—'}</p>
                </div>
                {m.id && !m.isOwner ? (
                  <>
                    <Select
                      aria-label={L('Đổi quyền cho {name}', 'Change role for {name}', { name: m.displayName })}
                      className="w-auto"
                      value={m.role}
                      onChange={(e) => void run(() => api.patch(`${base}/members/${m.id}`, { role: e.target.value }), L('Đã cập nhật quyền', 'Role updated'))}
                    >
                      <option value="VIEWER">{L(ROLE_LABEL.VIEWER.vi, ROLE_LABEL.VIEWER.en)}</option>
                      <option value="COMMENTER">{L(ROLE_LABEL.COMMENTER.vi, ROLE_LABEL.COMMENTER.en)}</option>
                      <option value="EDITOR">{L(ROLE_LABEL.EDITOR.vi, ROLE_LABEL.EDITOR.en)}</option>
                    </Select>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        if (window.confirm(L('Gỡ quyền của {name}?', 'Remove {name}?', { name: m.displayName }))) {
                          void run(() => api.del(`${base}/members/${m.id}`), L('Đã gỡ thành viên', 'Member removed'));
                        }
                      }}
                    >
                      {L('Gỡ', 'Remove')}
                    </Button>
                  </>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </div>

      {pending.length > 0 ? (
        <div>
          <h3 className="mb-2 text-sm font-semibold text-ink">{L('Lời mời đang chờ', 'Pending invitations')}</h3>
          <ul className="divide-y divide-line rounded-lg border border-line">
            {pending.map((inv) => (
              <li key={inv.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm text-ink">{inv.email}</p>
                  <p className="text-xs text-muted">
                    {inv.role} · {L('hết hạn', 'expires')} {formatDateTime(inv.expiresAt)}
                  </p>
                </div>
                <Button variant="outline" size="sm" onClick={() => void run(() => api.post(`/invites/${inv.id}/resend`), L('Đã gửi lại lời mời', 'Invitation resent'))}>
                  {L('Gửi lại', 'Resend')}
                </Button>
                <Button variant="ghost" size="sm" onClick={() => void run(() => api.del(`/invites/${inv.id}`), L('Đã thu hồi lời mời', 'Invitation revoked'))}>
                  {L('Thu hồi', 'Revoke')}
                </Button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {directMembers.length > 0 ? (
        <div className="rounded-lg border border-line p-3">
          <h3 className="mb-2 text-sm font-semibold text-ink">{L('Chuyển quyền sở hữu', 'Transfer ownership')}</h3>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
            <Field id="transfer-to" label={L('Thành viên nhận', 'New owner')} className="flex-1">
              <Select id="transfer-to" value={transferTo} onChange={(e) => setTransferTo(e.target.value)}>
                <option value="">{L('— Chọn thành viên —', '— Choose a member —')}</option>
                {directMembers.map((m) => (
                  <option key={m.userId} value={m.userId}>
                    {m.displayName} ({m.role})
                  </option>
                ))}
              </Select>
            </Field>
            <Field id="transfer-action" label={L('Sau khi chuyển, bạn', 'After transfer, you')}>
              <Select id="transfer-action" value={leaveAction} onChange={(e) => setLeaveAction(e.target.value as typeof leaveAction)}>
                <option value="EDITOR">{L('Giữ quyền EDITOR', 'Keep EDITOR access')}</option>
                <option value="LEAVE">{L('Rời khỏi tài nguyên', 'Leave the resource')}</option>
              </Select>
            </Field>
            <Button
              variant="danger"
              disabled={!transferTo}
              onClick={() => {
                if (!window.confirm(L('Chuyển quyền sở hữu? Hành động này thay đổi quyền của bạn ngay lập tức.', 'Transfer ownership? Your access changes immediately.'))) return;
                void run(() => api.post(`${base}/transfer-ownership`, { userId: transferTo, oldOwnerAction: leaveAction }), L('Đã chuyển quyền sở hữu', 'Ownership transferred'));
              }}
            >
              {L('Chuyển', 'Transfer')}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------------ Public link
function LinkTab({
  type,
  resourceId,
  base,
  run,
  setError,
}: {
  type: ShareResourceType;
  resourceId: string;
  base: string;
  run: (fn: () => Promise<unknown>, okMsg?: string) => Promise<void>;
  setError: (e: string | null) => void;
}) {
  const L = useL();
  const { showToast } = useToast();
  const isCalendar = type === 'calendars';
  const [permission, setPermission] = useState<'VIEW' | 'COMMENT' | 'EDIT'>('VIEW');
  const [password, setPassword] = useState('');
  const [expiresAt, setExpiresAt] = useState('');
  const [allowDownload, setAllowDownload] = useState(false);
  const [created, setCreated] = useState<{ id: string; token: string; url: string } | null>(null);
  const [editId, setEditId] = useState<string | null>(null);
  const [editPermission, setEditPermission] = useState<'VIEW' | 'COMMENT' | 'EDIT'>('VIEW');
  const [editPassword, setEditPassword] = useState('');
  const [editClearPassword, setEditClearPassword] = useState(false);
  const [editExpires, setEditExpires] = useState('');
  const [editAllow, setEditAllow] = useState(false);

  const linksQuery = useQuery({
    queryKey: ['share', type, resourceId, 'links'],
    queryFn: () => api.get<{ items: ShareLinkRow[] }>(`${base}/share-links`),
    enabled: !!resourceId,
  });
  const links = linksQuery.data?.items ?? [];
  const active = links.find((l) => !l.isRevoked) ?? null;

  const copy = async (text: string) => {
    const ok = await copyText(text);
    showToast(ok ? L('Đã sao chép link', 'Link copied') : text, ok ? 'success' : 'info');
  };

  const create = async () => {
    setError(null);
    try {
      const res = await api.post<ShareLinkRow & { token: string; url: string }>(`${base}/share-links`, {
        permission: isCalendar ? 'VIEW' : permission,
        ...(password.trim() ? { password: password.trim() } : {}),
        ...(expiresAt ? { expiresAt: new Date(expiresAt).toISOString() } : {}),
        allowAttachmentDownload: isCalendar ? false : allowDownload,
      });
      setCreated({ id: res.id, token: res.token, url: res.url });
      setPassword('');
      setExpiresAt('');
      await linksQuery.refetch();
    } catch (err) {
      setError(describeError(err, (k) => k));
    }
  };

  return (
    <div className="space-y-4">
      {created ? (
        <Alert variant="success">
          <p className="font-medium">{L('Link công khai đã được tạo (token chỉ hiển thị lần này — có thể bấm “Sao chép link” để lấy lại).', 'Public link created (token shown once — use “Copy link” to reveal it again).')}</p>
          <div className="mt-2 flex flex-col gap-2 sm:flex-row">
            <Input readOnly value={created.url} aria-label="URL" onFocus={(e) => e.currentTarget.select()} />
            <Button variant="primary" onClick={() => void copy(created.url)}>
              {L('Sao chép', 'Copy')}
            </Button>
          </div>
        </Alert>
      ) : null}

      {linksQuery.isLoading ? (
        <Spinner label={L('Đang tải…', 'Loading…')} />
      ) : active ? (
        <div className="space-y-2 rounded-lg border border-line p-3">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="success">{L('Đang hoạt động', 'Active')}</Badge>
            <Badge variant="info">{L(PERM_LABEL[active.permission].vi, PERM_LABEL[active.permission].en)}</Badge>
            {active.hasPassword ? <Badge variant="warn">{L('Có mật khẩu', 'Password')}</Badge> : null}
            {active.expiresAt ? <Badge variant="neutral">{L('Hết hạn {t}', 'Expires {t}', { t: formatDateTime(active.expiresAt) })}</Badge> : <Badge variant="neutral">{L('Không hết hạn', 'No expiry')}</Badge>}
            {active.allowAttachmentDownload ? <Badge variant="neutral">{L('Cho tải tệp', 'Downloads on')}</Badge> : null}
          </div>
          <p className="text-xs text-muted">
            {L('Lượt truy cập', 'Views')}: {active.accessCount}
            {active.lastAccessedAt ? ` · ${L('gần nhất', 'last')} ${formatDateTime(active.lastAccessedAt)}` : ''}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() =>
                void (async () => {
                  setError(null);
                  try {
                    const r = await api.post<{ url: string }>(`/share-links/${active.id}/reveal`);
                    await copy(r.url);
                  } catch (err) {
                    setError(describeError(err, (k) => k));
                  }
                })()
              }
            >
              {L('Sao chép link', 'Copy link')}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setEditId(editId === active.id ? null : active.id);
                setEditPermission(active.permission);
                setEditPassword('');
                setEditClearPassword(false);
                setEditExpires(active.expiresAt ? active.expiresAt.slice(0, 16) : '');
                setEditAllow(active.allowAttachmentDownload);
              }}
            >
              {L('Sửa', 'Edit')}
            </Button>
            <Button
              variant="dangerSoft"
              size="sm"
              onClick={() => {
                if (window.confirm(L('Thu hồi link công khai? Người đang truy cập sẽ bị chặn ngay.', 'Revoke the public link? Visitors are blocked immediately.'))) {
                  void run(() => api.del(`/share-links/${active.id}`), L('Đã thu hồi link', 'Link revoked'));
                }
              }}
            >
              {L('Thu hồi', 'Revoke')}
            </Button>
          </div>
          {editId === active.id ? (
            <div className="mt-3 grid gap-2 rounded-md bg-panel-2 p-3 sm:grid-cols-2">
              <Field id="link-edit-perm" label={L('Quyền', 'Permission')}>
                <Select id="link-edit-perm" value={isCalendar ? 'VIEW' : editPermission} onChange={(e) => setEditPermission(e.target.value as typeof editPermission)} disabled={isCalendar}>
                  <option value="VIEW">{L(PERM_LABEL.VIEW.vi, PERM_LABEL.VIEW.en)}</option>
                  {!isCalendar ? <option value="COMMENT">{L(PERM_LABEL.COMMENT.vi, PERM_LABEL.COMMENT.en)}</option> : null}
                  {!isCalendar ? <option value="EDIT">{L(PERM_LABEL.EDIT.vi, PERM_LABEL.EDIT.en)}</option> : null}
                </Select>
              </Field>
              <Field id="link-edit-exp" label={L('Hết hạn (tuỳ chọn)', 'Expiry (optional)')}>
                <Input id="link-edit-exp" type="datetime-local" value={editExpires} onChange={(e) => setEditExpires(e.target.value)} />
              </Field>
              <Field id="link-edit-pw" label={L('Mật khẩu mới (để trống = giữ nguyên)', 'New password (blank = unchanged)')}>
                <Input id="link-edit-pw" type="password" value={editPassword} onChange={(e) => setEditPassword(e.target.value)} autoComplete="new-password" disabled={editClearPassword} />
              </Field>
              <label className="flex items-center gap-2 text-sm text-ink">
                <input type="checkbox" checked={editClearPassword} onChange={(e) => setEditClearPassword(e.target.checked)} /> {L('Xoá mật khẩu', 'Remove password')}
              </label>
              {!isCalendar ? (
                <label className="flex items-center gap-2 text-sm text-ink">
                  <input type="checkbox" checked={editAllow} onChange={(e) => setEditAllow(e.target.checked)} /> {L('Cho phép tải tệp đính kèm', 'Allow attachment downloads')}
                </label>
              ) : null}
              <div className="sm:col-span-2">
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() =>
                    void run(async () => {
                      const payload: Record<string, unknown> = {
                        permission: isCalendar ? 'VIEW' : editPermission,
                        allowAttachmentDownload: isCalendar ? false : editAllow,
                        expiresAt: editExpires ? new Date(editExpires).toISOString() : null,
                      };
                      if (editClearPassword) payload.password = null;
                      else if (editPassword.trim()) payload.password = editPassword.trim();
                      await api.patch(`/share-links/${active.id}`, payload);
                      setEditId(null);
                    }, L('Đã cập nhật link', 'Link updated'))
                  }
                >
                  {L('Lưu thay đổi', 'Save changes')}
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      ) : (
        <div className="space-y-3 rounded-lg border border-line p-3">
          <h3 className="text-sm font-semibold text-ink">{L('Tạo link công khai', 'Create public link')}</h3>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field id="link-perm" label={L('Quyền của khách', 'Guest permission')}>
              <Select id="link-perm" value={isCalendar ? 'VIEW' : permission} onChange={(e) => setPermission(e.target.value as typeof permission)} disabled={isCalendar}>
                <option value="VIEW">{L(PERM_LABEL.VIEW.vi, PERM_LABEL.VIEW.en)}</option>
                {!isCalendar ? <option value="COMMENT">{L(PERM_LABEL.COMMENT.vi, PERM_LABEL.COMMENT.en)}</option> : null}
                {!isCalendar ? <option value="EDIT">{L(PERM_LABEL.EDIT.vi, PERM_LABEL.EDIT.en)}</option> : null}
              </Select>
            </Field>
            <Field id="link-exp" label={L('Hết hạn (tuỳ chọn)', 'Expiry (optional)')}>
              <Input id="link-exp" type="datetime-local" value={expiresAt} onChange={(e) => setExpiresAt(e.target.value)} />
            </Field>
            <Field id="link-pw" label={L('Mật khẩu (tuỳ chọn, ≥ 6 ký tự)', 'Password (optional, ≥ 6 chars)')}>
              <Input id="link-pw" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
            </Field>
            {!isCalendar ? (
              <label className="flex items-center gap-2 self-end text-sm text-ink">
                <input type="checkbox" checked={allowDownload} onChange={(e) => setAllowDownload(e.target.checked)} /> {L('Cho phép tải tệp đính kèm', 'Allow attachment downloads')}
              </label>
            ) : null}
          </div>
          <Button variant="primary" onClick={() => void create()}>
            {L('Tạo link', 'Create link')}
          </Button>
          <p className="text-xs text-muted">
            {isCalendar
              ? L('Link lịch công khai chỉ cho phép xem sự kiện. Sự kiện PRIVATE bị ẩn, sự kiện BUSY_ONLY chỉ hiển thị khung giờ bận.', 'Public calendar links are view-only. PRIVATE events are hidden; BUSY_ONLY events show only their busy time block.')
              : L('Khách không xem được lịch sử phiên bản, danh sách thành viên và không thể xoá/chia sẻ tiếp.', 'Guests cannot see version history or members and cannot delete or re-share.')}
          </p>
        </div>
      )}

      {links.some((l) => l.isRevoked) ? (
        <div>
          <h3 className="mb-1 text-sm font-semibold text-ink">{L('Link đã thu hồi', 'Revoked links')}</h3>
          <ul className="space-y-1 text-xs text-muted">
            {links
              .filter((l) => l.isRevoked)
              .map((l) => (
                <li key={l.id}>
                  {L(PERM_LABEL[l.permission].vi, PERM_LABEL[l.permission].en)} · {L('thu hồi lúc', 'revoked')} {formatDateTime(l.revokedAt)}
                </li>
              ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------------ Activity
function ActivityTab({ base }: { base: string }) {
  const L = useL();
  const [items, setItems] = useState<ActivityRow[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (nextCursor?: string | null) => {
      setLoading(true);
      setError(null);
      try {
        const res = await api.get<{ items: ActivityRow[]; nextCursor: string | null }>(`${base}/activity`, {
          query: { limit: 20, cursor: nextCursor ?? undefined },
        });
        setItems((prev) => (nextCursor ? [...prev, ...res.items] : res.items));
        setCursor(res.nextCursor);
      } catch (err) {
        setError(describeError(err, (k) => k));
      } finally {
        setLoading(false);
      }
    },
    [base],
  );

  useEffect(() => {
    void load(null);
  }, [load]);

  return (
    <div className="space-y-2">
      {error ? <Alert variant="error">{error}</Alert> : null}
      {items.length === 0 && !loading ? (
        <p className="text-sm text-muted">{L('Chưa có hoạt động nào.', 'No activity yet.')}</p>
      ) : (
        <ul className="divide-y divide-line rounded-lg border border-line">
          {items.map((a) => (
            <li key={a.id} className="px-3 py-2 text-sm">
              <p className="text-ink">
                <span className="font-medium">{a.actor?.displayName ?? L('Hệ thống', 'System')}</span> · <code className="text-xs">{a.action}</code>
              </p>
              <p className="text-xs text-muted">{formatDateTime(a.createdAt)}</p>
              {a.changes ? (
                <details className="mt-1">
                  <summary className="cursor-pointer text-xs text-muted">{L('Chi tiết thay đổi', 'Changes')}</summary>
                  <pre className="mt-1 max-h-40 overflow-auto rounded bg-panel-2 p-2 text-[11px]">{JSON.stringify(a.changes, null, 2)}</pre>
                </details>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {loading ? <Spinner label={L('Đang tải…', 'Loading…')} /> : null}
      {cursor ? (
        <Button variant="outline" size="sm" onClick={() => void load(cursor)} loading={loading}>
          {L('Tải thêm', 'Load more')}
        </Button>
      ) : null}
    </div>
  );
}