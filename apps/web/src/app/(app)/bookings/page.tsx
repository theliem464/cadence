'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { COMMON_TIMEZONES } from '@cadence/shared';
import { api, describeError } from '@/lib/api';
import { preferencesOf, useMe } from '@/lib/hooks';
import { formatDateTime, useL } from '@/lib/p2';
import { Alert, Badge, Button, Field, Input, Select, Spinner, Textarea, cn } from '@/components/ui';

type Tab = 'requests' | 'types' | 'availability';

interface BookingRow {
  id: string;
  bookingTypeId: string;
  bookingTypeName?: string | null;
  guestName: string;
  guestEmail: string;
  guestPhone: string | null;
  guestTimezone: string;
  startAt: string;
  endAt: string;
  status: 'PENDING' | 'ACCEPTED' | 'DECLINED' | 'PROPOSE_NEW_TIME' | 'CANCELLED' | 'EXPIRED';
  proposedStartAt: string | null;
  proposedEndAt: string | null;
  proposedBy: 'HOST' | 'GUEST' | null;
  statusReason: string | null;
  expiresAt: string | null;
  guestMessage: string | null;
}
interface BookingTypeRow {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  durationMinutes: 15 | 30 | 60;
  bufferBeforeMinutes: number;
  bufferAfterMinutes: number;
  minNoticeMinutes: number;
  maxDaysAhead: number;
  approvalMode: 'AUTO' | 'MANUAL';
  timezone: string;
  locationText: string | null;
  meetingUrl: string | null;
  color: string | null;
  isActive: boolean;
}
interface RuleRow {
  id?: string;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  timezone: string;
  isEnabled: boolean;
}
interface OverrideRow {
  id: string;
  date: string;
  kind: 'UNAVAILABLE' | 'EXTRA_AVAILABLE';
  startTime: string | null;
  endTime: string | null;
  timezone: string;
  reason: string | null;
}

const DAY_LABELS = [
  { vi: 'Chủ nhật', en: 'Sunday' },
  { vi: 'Thứ 2', en: 'Monday' },
  { vi: 'Thứ 3', en: 'Tuesday' },
  { vi: 'Thứ 4', en: 'Wednesday' },
  { vi: 'Thứ 5', en: 'Thursday' },
  { vi: 'Thứ 6', en: 'Friday' },
  { vi: 'Thứ 7', en: 'Saturday' },
];

function emptyTypeForm(tz: string): Omit<BookingTypeRow, 'id' | 'color'> & { color: string } {
  return {
    name: '', slug: '', description: '', durationMinutes: 30, bufferBeforeMinutes: 0, bufferAfterMinutes: 0,
    minNoticeMinutes: 120, maxDaysAhead: 30, approvalMode: 'AUTO', timezone: tz, locationText: '', meetingUrl: '', color: '#3b82f6', isActive: true,
  };
}

export default function BookingsPage() {
  const L = useL();
  const meQuery = useMe();
  const hostTz = preferencesOf(meQuery.data).timezone;
  const [tab, setTab] = useState<Tab>('requests');
  const tabs: Array<{ id: Tab; label: string }> = [
    { id: 'requests', label: L('Yêu cầu đặt lịch', 'Booking requests') },
    { id: 'types', label: L('Loại lịch hẹn', 'Booking types') },
    { id: 'availability', label: L('Lịch rảnh', 'Availability') },
  ];
  return (
    <div className="mx-auto w-full max-w-5xl space-y-4">
      <header>
        <h1 className="text-xl font-bold text-ink sm:text-2xl">{L('Đặt lịch', 'Bookings')}</h1>
        <p className="mt-1 text-sm text-muted">{L('Quản lý yêu cầu đặt lịch, loại lịch hẹn công khai và khung giờ rảnh của bạn.', 'Manage booking requests, public booking types and your availability.')}</p>
      </header>
      <div role="tablist" aria-label={L('Mục đặt lịch', 'Booking sections')} className="flex flex-wrap gap-1 rounded-lg bg-panel-2 p-1">
        {tabs.map((t) => (
          <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)} className={cn('rounded-md px-3 py-1.5 text-sm font-medium', tab === t.id ? 'bg-panel text-ink shadow-sm' : 'text-muted hover:text-ink')}>
            {t.label}
          </button>
        ))}
      </div>
      {tab === 'requests' ? <RequestsTab hostTz={hostTz} /> : null}
      {tab === 'types' ? <TypesTab defaultTz={hostTz} /> : null}
      {tab === 'availability' ? <AvailabilityTab defaultTz={hostTz} /> : null}
    </div>
  );
}

// ------------------------------------------------------------------ Requests
function RequestsTab({ hostTz }: { hostTz: string }) {
  const L = useL();
  const [status, setStatus] = useState('');
  const [items, setItems] = useState<BookingRow[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [proposeId, setProposeId] = useState<string | null>(null);
  const [proposeAt, setProposeAt] = useState('');
  const [proposeReason, setProposeReason] = useState('');

  const load = useCallback(async (nextCursor?: string | null) => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.get<{ items: BookingRow[]; nextCursor: string | null }>('/bookings', {
        query: { limit: 20, status: status || undefined, cursor: nextCursor ?? undefined },
      });
      setItems((prev) => (nextCursor ? [...prev, ...res.items] : res.items));
      setCursor(res.nextCursor);
    } catch (err) {
      setError(describeError(err, (k) => k));
    } finally {
      setLoading(false);
    }
  }, [status]);

  useEffect(() => {
    void load(null);
  }, [load]);

  const act = async (id: string, fn: () => Promise<unknown>) => {
    setBusyId(id);
    setError(null);
    try {
      await fn();
      setProposeId(null);
      await load(null);
    } catch (err) {
      setError(describeError(err, (k) => k));
    } finally {
      setBusyId(null);
    }
  };

  const statusBadge = (s: BookingRow['status']) => {
    const map: Record<string, { v: 'neutral' | 'success' | 'warn' | 'danger' | 'info'; vi: string; en: string }> = {
      PENDING: { v: 'warn', vi: 'Chờ duyệt', en: 'Pending' },
      ACCEPTED: { v: 'success', vi: 'Đã nhận', en: 'Accepted' },
      DECLINED: { v: 'danger', vi: 'Từ chối', en: 'Declined' },
      PROPOSE_NEW_TIME: { v: 'info', vi: 'Đề xuất giờ mới', en: 'Proposed new time' },
      CANCELLED: { v: 'neutral', vi: 'Đã huỷ', en: 'Cancelled' },
      EXPIRED: { v: 'neutral', vi: 'Hết hạn', en: 'Expired' },
    };
    const x = map[s];
    return <Badge variant={x.v}>{L(x.vi, x.en)}</Badge>;
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-2">
        <Field id="bk-filter" label={L('Lọc theo trạng thái', 'Filter by status')}>
          <Select id="bk-filter" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">{L('Tất cả', 'All')}</option>
            {['PENDING', 'ACCEPTED', 'PROPOSE_NEW_TIME', 'DECLINED', 'CANCELLED', 'EXPIRED'].map((s) => (
              <option key={s} value={s}>{s}</option>
            ))}
          </Select>
        </Field>
        <Button variant="outline" onClick={() => void load(null)}>{L('Làm mới', 'Refresh')}</Button>
      </div>
      {error ? <Alert variant="error">{error}</Alert> : null}
      {loading && items.length === 0 ? <Spinner label={L('Đang tải…', 'Loading…')} /> : items.length === 0 ? (
        <p className="rounded-xl border border-dashed border-line bg-panel p-8 text-center text-sm text-muted">{L('Chưa có yêu cầu đặt lịch nào.', 'No booking requests yet.')}</p>
      ) : (
        <ul className="space-y-3">
          {items.map((b) => (
            <li key={b.id} className="rounded-xl border border-line bg-panel p-4">
              <div className="flex flex-wrap items-center gap-2">
                {statusBadge(b.status)}
                <span className="text-sm font-semibold text-ink">{b.guestName}</span>
                <span className="text-xs text-muted">{b.guestEmail}{b.guestPhone ? ` · ${b.guestPhone}` : ''}</span>
                {b.bookingTypeName ? <Badge variant="neutral">{b.bookingTypeName}</Badge> : null}
              </div>
              <p className="mt-1 text-sm text-ink">
                {formatDateTime(b.startAt, hostTz)} – {formatDateTime(b.endAt, hostTz)} <span className="text-xs text-muted">({hostTz})</span>
              </p>
              {b.guestTimezone !== hostTz ? <p className="text-xs text-muted">{L('Giờ người đặt', "Guest's time")}: {formatDateTime(b.startAt, b.guestTimezone)} ({b.guestTimezone})</p> : null}
              {b.proposedStartAt && b.proposedEndAt ? (
                <p className="mt-1 rounded bg-accent-soft px-2 py-1 text-xs text-accent">
                  {L('Đề xuất', 'Proposed')} ({b.proposedBy}): {formatDateTime(b.proposedStartAt, hostTz)} – {formatDateTime(b.proposedEndAt, hostTz)}
                </p>
              ) : null}
              {b.statusReason ? <p className="mt-1 text-xs text-muted">{L('Lý do', 'Reason')}: {b.statusReason}</p> : null}
              {b.guestMessage ? <p className="mt-1 whitespace-pre-wrap text-xs text-muted">{L('Lời nhắn', 'Message')}: {b.guestMessage}</p> : null}
              {b.status === 'PENDING' && b.expiresAt ? <p className="mt-1 text-[11px] text-muted">{L('Hết hạn giữ chỗ', 'Hold expires')}: {formatDateTime(b.expiresAt, hostTz)}</p> : null}

              <div className="mt-3 flex flex-wrap gap-2">
                {b.status === 'PENDING' ? (
                  <>
                    <Button size="sm" variant="primary" loading={busyId === b.id} onClick={() => void act(b.id, () => api.post(`/bookings/${b.id}/accept`))}>{L('Chấp nhận', 'Accept')}</Button>
                    <Button size="sm" variant="outline" onClick={() => { setProposeId(proposeId === b.id ? null : b.id); setProposeAt(''); setProposeReason(''); }}>{L('Đề xuất giờ khác', 'Propose new time')}</Button>
                    <Button size="sm" variant="dangerSoft" loading={busyId === b.id} onClick={() => { const reason = window.prompt(L('Lý do từ chối (tuỳ chọn):', 'Decline reason (optional):')) ?? undefined; void act(b.id, () => api.post(`/bookings/${b.id}/decline`, reason ? { reason } : {})); }}>{L('Từ chối', 'Decline')}</Button>
                  </>
                ) : null}
                {['PENDING', 'ACCEPTED', 'PROPOSE_NEW_TIME'].includes(b.status) ? (
                  <Button size="sm" variant="ghost" loading={busyId === b.id} onClick={() => { const reason = window.prompt(L('Lý do huỷ (tuỳ chọn):', 'Cancel reason (optional):')) ?? undefined; void act(b.id, () => api.post(`/bookings/${b.id}/cancel`, reason ? { reason } : {})); }}>{L('Huỷ lịch', 'Cancel')}</Button>
                ) : null}
              </div>
              {proposeId === b.id ? (
                <div className="mt-2 grid gap-2 rounded-lg bg-panel-2 p-3 sm:grid-cols-3">
                  <Field id={`prop-at-${b.id}`} label={L('Giờ mới', 'New time')}>
                    <Input id={`prop-at-${b.id}`} type="datetime-local" value={proposeAt} onChange={(e) => setProposeAt(e.target.value)} />
                  </Field>
                  <Field id={`prop-reason-${b.id}`} label={L('Lý do', 'Reason')} required>
                    <Input id={`prop-reason-${b.id}`} value={proposeReason} onChange={(e) => setProposeReason(e.target.value)} />
                  </Field>
                  <div className="flex items-end">
                    <Button size="sm" variant="primary" loading={busyId === b.id} disabled={!proposeAt || !proposeReason.trim()} onClick={() => void act(b.id, () => api.post(`/bookings/${b.id}/propose-time`, { startAt: new Date(proposeAt).toISOString(), reason: proposeReason.trim() }))}>
                      {L('Gửi đề xuất', 'Send proposal')}
                    </Button>
                  </div>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {cursor ? <Button variant="outline" loading={loading} onClick={() => void load(cursor)}>{L('Tải thêm', 'Load more')}</Button> : null}
    </div>
  );
}

// ------------------------------------------------------------------ Booking types
function TypesTab({ defaultTz }: { defaultTz: string }) {
  const L = useL();
  const [items, setItems] = useState<BookingTypeRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState(emptyTypeForm(defaultTz));
  const [editingId, setEditingId] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.get<{ items: BookingTypeRow[] }>('/booking-types', { query: { limit: 50 } });
      setItems(res.items);
    } catch (err) {
      setError(describeError(err, (k) => k));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const openCreate = () => {
    setEditingId(null);
    setForm(emptyTypeForm(defaultTz));
    setShowForm(true);
  };
  const openEdit = (t: BookingTypeRow) => {
    setEditingId(t.id);
    setForm({ ...t, description: t.description ?? '', locationText: t.locationText ?? '', meetingUrl: t.meetingUrl ?? '', color: t.color ?? '#3b82f6' });
    setShowForm(true);
  };

  const save = async () => {
    setBusy(true);
    setError(null);
    const payload = {
      name: form.name.trim(), slug: form.slug.trim().toLowerCase(), description: form.description?.trim() || null,
      durationMinutes: Number(form.durationMinutes), bufferBeforeMinutes: Number(form.bufferBeforeMinutes), bufferAfterMinutes: Number(form.bufferAfterMinutes),
      minNoticeMinutes: Number(form.minNoticeMinutes), maxDaysAhead: Number(form.maxDaysAhead), approvalMode: form.approvalMode, timezone: form.timezone,
      locationText: form.locationText?.trim() || null, meetingUrl: form.meetingUrl?.trim() || null, color: form.color, isActive: form.isActive,
    };
    try {
      if (editingId) await api.patch(`/booking-types/${editingId}`, payload);
      else await api.post('/booking-types', payload);
      setShowForm(false);
      await load();
    } catch (err) {
      setError(describeError(err, (k) => k));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (t: BookingTypeRow) => {
    if (!window.confirm(L('Xoá loại lịch hẹn "{name}"?', 'Delete booking type "{name}"?', { name: t.name }))) return;
    setError(null);
    try {
      await api.del(`/booking-types/${t.id}`);
      await load();
    } catch (err) {
      setError(describeError(err, (k) => k));
    }
  };

  const toggleActive = async (t: BookingTypeRow) => {
    setError(null);
    try {
      await api.patch(`/booking-types/${t.id}`, { isActive: !t.isActive });
      await load();
    } catch (err) {
      setError(describeError(err, (k) => k));
    }
  };

  const copyUrl = async (slug: string) => {
    const url = `${window.location.origin}/booking/${slug}`;
    try {
      await navigator.clipboard.writeText(url);
      window.alert(L('Đã sao chép link đặt lịch:\n', 'Booking link copied:\n') + url);
    } catch {
      window.prompt(L('Link đặt lịch công khai:', 'Public booking link:'), url);
    }
  };

  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) => setForm((f) => ({ ...f, [key]: value }));

  return (
    <div className="space-y-3">
      {error ? <Alert variant="error">{error}</Alert> : null}
      <div className="flex justify-end">
        <Button variant="primary" onClick={openCreate}>{L('+ Tạo loại lịch hẹn', '+ New booking type')}</Button>
      </div>
      {showForm ? (
        <div className="space-y-3 rounded-xl border border-line bg-panel p-4">
          <h2 className="text-base font-semibold text-ink">{editingId ? L('Sửa loại lịch hẹn', 'Edit booking type') : L('Tạo loại lịch hẹn', 'New booking type')}</h2>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field id="bt-name" label={L('Tên', 'Name')} required>
              <Input id="bt-name" value={form.name} onChange={(e) => set('name', e.target.value)} />
            </Field>
            <Field id="bt-slug" label={L('Slug (URL công khai)', 'Slug (public URL)')} required>
              <Input id="bt-slug" value={form.slug} onChange={(e) => set('slug', e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '-'))} placeholder="tu-van-30" />
            </Field>
            <Field id="bt-dur" label={L('Thời lượng', 'Duration')}>
              <Select id="bt-dur" value={form.durationMinutes} onChange={(e) => set('durationMinutes', Number(e.target.value) as 15 | 30 | 60)}>
                <option value={15}>15 {L('phút', 'min')}</option>
                <option value={30}>30 {L('phút', 'min')}</option>
                <option value={60}>60 {L('phút', 'min')}</option>
              </Select>
            </Field>
            <Field id="bt-approval" label={L('Duyệt', 'Approval')}>
              <Select id="bt-approval" value={form.approvalMode} onChange={(e) => set('approvalMode', e.target.value as 'AUTO' | 'MANUAL')}>
                <option value="AUTO">{L('Tự động xác nhận', 'Auto-confirm')}</option>
                <option value="MANUAL">{L('Cần tôi duyệt', 'Manual approval')}</option>
              </Select>
            </Field>
            <Field id="bt-bufb" label={L('Đệm trước (phút)', 'Buffer before (min)')}>
              <Input id="bt-bufb" type="number" min={0} max={240} value={form.bufferBeforeMinutes} onChange={(e) => set('bufferBeforeMinutes', Number(e.target.value))} />
            </Field>
            <Field id="bt-bufa" label={L('Đệm sau (phút)', 'Buffer after (min)')}>
              <Input id="bt-bufa" type="number" min={0} max={240} value={form.bufferAfterMinutes} onChange={(e) => set('bufferAfterMinutes', Number(e.target.value))} />
            </Field>
            <Field id="bt-notice" label={L('Báo trước tối thiểu (phút)', 'Min notice (min)')}>
              <Input id="bt-notice" type="number" min={0} value={form.minNoticeMinutes} onChange={(e) => set('minNoticeMinutes', Number(e.target.value))} />
            </Field>
            <Field id="bt-max" label={L('Đặt trước tối đa (ngày)', 'Max days ahead')}>
              <Input id="bt-max" type="number" min={1} max={365} value={form.maxDaysAhead} onChange={(e) => set('maxDaysAhead', Number(e.target.value))} />
            </Field>
            <Field id="bt-tz" label={L('Múi giờ', 'Timezone')}>
              <Select id="bt-tz" value={form.timezone} onChange={(e) => set('timezone', e.target.value)}>
                {(COMMON_TIMEZONES.includes(form.timezone) ? COMMON_TIMEZONES : [form.timezone, ...COMMON_TIMEZONES]).map((z) => (
                  <option key={z} value={z}>{z}</option>
                ))}
              </Select>
            </Field>
            <Field id="bt-color" label={L('Màu', 'Color')}>
              <Input id="bt-color" type="color" value={form.color} onChange={(e) => set('color', e.target.value)} />
            </Field>
            <Field id="bt-loc" label={L('Địa điểm', 'Location')}>
              <Input id="bt-loc" value={form.locationText ?? ''} onChange={(e) => set('locationText', e.target.value)} />
            </Field>
            <Field id="bt-meet" label={L('Link họp', 'Meeting URL')}>
              <Input id="bt-meet" value={form.meetingUrl ?? ''} onChange={(e) => set('meetingUrl', e.target.value)} placeholder="https://meet.google.com/..." />
            </Field>
            <Field id="bt-desc" label={L('Mô tả', 'Description')} className="sm:col-span-2">
              <Textarea id="bt-desc" rows={2} value={form.description ?? ''} onChange={(e) => set('description', e.target.value)} />
            </Field>
            <label className="flex items-center gap-2 text-sm text-ink">
              <input type="checkbox" checked={form.isActive} onChange={(e) => set('isActive', e.target.checked)} /> {L('Đang bật (nhận đặt lịch)', 'Active (accepting bookings)')}
            </label>
          </div>
          <div className="flex gap-2">
            <Button variant="primary" loading={busy} disabled={!form.name.trim() || !form.slug.trim()} onClick={() => void save()}>{L('Lưu', 'Save')}</Button>
            <Button variant="ghost" onClick={() => setShowForm(false)}>{L('Huỷ', 'Cancel')}</Button>
          </div>
        </div>
      ) : null}
      {loading && items.length === 0 ? <Spinner label={L('Đang tải…', 'Loading…')} /> : items.length === 0 && !showForm ? (
        <p className="rounded-xl border border-dashed border-line bg-panel p-8 text-center text-sm text-muted">{L('Chưa có loại lịch hẹn nào. Hãy tạo loại đầu tiên để nhận đặt lịch công khai.', 'No booking types yet. Create one to start receiving public bookings.')}</p>
      ) : (
        <ul className="space-y-2">
          {items.map((t) => (
            <li key={t.id} className="flex flex-wrap items-center gap-2 rounded-xl border border-line bg-panel p-3">
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-2 text-sm font-semibold text-ink">
                  {t.name} <Badge variant={t.isActive ? 'success' : 'neutral'}>{t.isActive ? L('Đang bật', 'Active') : L('Đang tắt', 'Paused')}</Badge>
                  <Badge variant="info">{t.durationMinutes} {L('phút', 'min')}</Badge>
                  <Badge variant="neutral">{t.approvalMode === 'AUTO' ? L('Tự động', 'Auto') : L('Duyệt tay', 'Manual')}</Badge>
                </p>
                <p className="text-xs text-muted">/booking/{t.slug} · {t.timezone} · {L('đệm', 'buffer')} {t.bufferBeforeMinutes}/{t.bufferAfterMinutes}′ · {L('báo trước', 'notice')} {t.minNoticeMinutes}′ · {L('tối đa', 'max')} {t.maxDaysAhead} {L('ngày', 'days')}</p>
              </div>
              <Button size="sm" variant="outline" onClick={() => void copyUrl(t.slug)}>{L('Sao chép link', 'Copy link')}</Button>
              <Button size="sm" variant="ghost" onClick={() => void toggleActive(t)}>{t.isActive ? L('Tắt', 'Pause') : L('Bật', 'Activate')}</Button>
              <Button size="sm" variant="ghost" onClick={() => openEdit(t)}>{L('Sửa', 'Edit')}</Button>
              <Button size="sm" variant="ghost" onClick={() => void remove(t)}>{L('Xoá', 'Delete')}</Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ Availability
function AvailabilityTab({ defaultTz }: { defaultTz: string }) {
  const L = useL();
  const [rules, setRules] = useState<RuleRow[]>([]);
  const [timezone, setTimezone] = useState(defaultTz);
  const [overrides, setOverrides] = useState<OverrideRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [ov, setOv] = useState<{ date: string; kind: 'UNAVAILABLE' | 'EXTRA_AVAILABLE'; startTime: string; endTime: string; reason: string }>({ date: '', kind: 'UNAVAILABLE', startTime: '', endTime: '', reason: '' });

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.get<{ rules: RuleRow[]; overrides: OverrideRow[]; timezone: string }>('/availability');
      setTimezone(res.timezone || defaultTz);
      setRules(res.rules.map((r) => ({ ...r, timezone: r.timezone || res.timezone || defaultTz })));
      setOverrides(res.overrides);
    } catch (err) {
      setError(describeError(err, (k) => k));
    } finally {
      setLoading(false);
    }
  }, [defaultTz]);

  useEffect(() => {
    void load();
  }, [load]);

  const byDay = useMemo(() => {
    const map = new Map<number, RuleRow[]>();
    for (let d = 0; d < 7; d++) map.set(d, []);
    for (const r of rules) map.get(r.dayOfWeek)?.push(r);
    return map;
  }, [rules]);

  const saveRules = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.put<{ rules: Array<RuleRow & { id: string }> }>('/availability/rules', {
        rules: rules.map((r) => ({ dayOfWeek: r.dayOfWeek, startTime: r.startTime, endTime: r.endTime, timezone: r.timezone || timezone, isEnabled: r.isEnabled })),
      });
      setRules(res.rules.map((r) => ({ ...r, timezone: r.timezone || timezone })));
      setNotice(L('Đã lưu lịch rảnh.', 'Availability saved.'));
    } catch (err) {
      setError(describeError(err, (k) => k));
    } finally {
      setBusy(false);
    }
  };

  const addRule = (day: number) => setRules((prev) => [...prev, { dayOfWeek: day, startTime: '09:00', endTime: '17:00', timezone, isEnabled: true }]);
  const updateRule = (index: number, patch: Partial<RuleRow>) => setRules((prev) => prev.map((r, i) => (i === index ? { ...r, ...patch } : r)));
  const removeRule = (index: number) => setRules((prev) => prev.filter((_, i) => i !== index));

  const addOverride = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.post('/availability/overrides', {
        date: ov.date,
        kind: ov.kind,
        startTime: ov.kind === 'EXTRA_AVAILABLE' || ov.startTime ? ov.startTime : null,
        endTime: ov.kind === 'EXTRA_AVAILABLE' || ov.endTime ? ov.endTime : null,
        timezone,
        reason: ov.reason.trim() || null,
      });
      setOv({ date: '', kind: 'UNAVAILABLE', startTime: '', endTime: '', reason: '' });
      await load();
    } catch (err) {
      setError(describeError(err, (k) => k));
    } finally {
      setBusy(false);
    }
  };

  const removeOverride = async (id: string) => {
    setError(null);
    try {
      await api.del(`/availability/overrides/${id}`);
      await load();
    } catch (err) {
      setError(describeError(err, (k) => k));
    }
  };

  return (
    <div className="space-y-5">
      {error ? <Alert variant="error">{error}</Alert> : null}
      {notice ? <Alert variant="success">{notice}</Alert> : null}
      <section className="space-y-3 rounded-xl border border-line bg-panel p-4">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-ink">{L('Khung giờ rảnh hằng tuần', 'Weekly availability')}</h2>
            <p className="text-xs text-muted">{L('Giờ được tính theo múi giờ bên dưới. Mỗi ngày có thể có nhiều khung giờ, không được chồng lấn.', 'Times use the timezone below. Multiple intervals per day are allowed but must not overlap.')}</p>
          </div>
          <Field id="av-tz" label={L('Múi giờ', 'Timezone')}>
            <Select id="av-tz" value={timezone} onChange={(e) => { setTimezone(e.target.value); setRules((prev) => prev.map((r) => ({ ...r, timezone: e.target.value }))); }}>
              {(COMMON_TIMEZONES.includes(timezone) ? COMMON_TIMEZONES : [timezone, ...COMMON_TIMEZONES]).map((z) => (
                <option key={z} value={z}>{z}</option>
              ))}
            </Select>
          </Field>
        </div>
        {loading && rules.length === 0 ? <Spinner label={L('Đang tải…', 'Loading…')} /> : (
          <div className="space-y-2">
            {Array.from({ length: 7 }, (_, day) => (
              <div key={day} className="flex flex-wrap items-start gap-2 rounded-lg border border-line/70 p-2">
                <span className="w-20 shrink-0 pt-1.5 text-sm font-medium text-ink">{L(DAY_LABELS[day].vi, DAY_LABELS[day].en)}</span>
                <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                  {(byDay.get(day) ?? []).map((r) => {
                    const idx = rules.indexOf(r);
                    return (
                      <div key={idx} className="flex flex-wrap items-center gap-2">
                        <Input aria-label={`${L('Bắt đầu', 'Start')} ${day}`} type="time" className="w-32" value={r.startTime} onChange={(e) => updateRule(idx, { startTime: e.target.value })} />
                        <span className="text-muted">–</span>
                        <Input aria-label={`${L('Kết thúc', 'End')} ${day}`} type="time" className="w-32" value={r.endTime} onChange={(e) => updateRule(idx, { endTime: e.target.value })} />
                        <label className="flex items-center gap-1 text-xs text-muted">
                          <input type="checkbox" checked={r.isEnabled} onChange={(e) => updateRule(idx, { isEnabled: e.target.checked })} /> {L('Bật', 'On')}
                        </label>
                        <Button size="sm" variant="ghost" onClick={() => removeRule(idx)}>{L('Xoá', 'Remove')}</Button>
                      </div>
                    );
                  })}
                  {(byDay.get(day) ?? []).length === 0 ? <span className="pt-1.5 text-xs text-muted">{L('Không rảnh', 'Unavailable')}</span> : null}
                </div>
                <Button size="sm" variant="outline" onClick={() => addRule(day)}>+ {L('Thêm giờ', 'Add hours')}</Button>
              </div>
            ))}
          </div>
        )}
        <Button variant="primary" loading={busy} onClick={() => void saveRules()}>{L('Lưu lịch rảnh', 'Save availability')}</Button>
      </section>

      <section className="space-y-3 rounded-xl border border-line bg-panel p-4">
        <h2 className="text-base font-semibold text-ink">{L('Ngày nghỉ / ngoại lệ', 'Date overrides')}</h2>
        <div className="grid gap-2 sm:grid-cols-6">
          <Field id="ov-date" label={L('Ngày', 'Date')}>
            <Input id="ov-date" type="date" value={ov.date} onChange={(e) => setOv((v) => ({ ...v, date: e.target.value }))} />
          </Field>
          <Field id="ov-kind" label={L('Loại', 'Kind')}>
            <Select id="ov-kind" value={ov.kind} onChange={(e) => setOv((v) => ({ ...v, kind: e.target.value as typeof v.kind }))}>
              <option value="UNAVAILABLE">{L('Không rảnh', 'Unavailable')}</option>
              <option value="EXTRA_AVAILABLE">{L('Rảnh thêm', 'Extra available')}</option>
            </Select>
          </Field>
          <Field id="ov-start" label={L('Từ (tuỳ chọn)', 'From (optional)')}>
            <Input id="ov-start" type="time" value={ov.startTime} onChange={(e) => setOv((v) => ({ ...v, startTime: e.target.value }))} />
          </Field>
          <Field id="ov-end" label={L('Đến (tuỳ chọn)', 'To (optional)')}>
            <Input id="ov-end" type="time" value={ov.endTime} onChange={(e) => setOv((v) => ({ ...v, endTime: e.target.value }))} />
          </Field>
          <Field id="ov-reason" label={L('Ghi chú', 'Reason')}>
            <Input id="ov-reason" value={ov.reason} onChange={(e) => setOv((v) => ({ ...v, reason: e.target.value }))} />
          </Field>
          <div className="flex items-end">
            <Button variant="primary" loading={busy} disabled={!ov.date || (ov.kind === 'EXTRA_AVAILABLE' && (!ov.startTime || !ov.endTime))} onClick={() => void addOverride()}>{L('Thêm', 'Add')}</Button>
          </div>
        </div>
        {overrides.length === 0 ? <p className="text-sm text-muted">{L('Chưa có ngoại lệ nào.', 'No overrides yet.')}</p> : (
          <ul className="divide-y divide-line rounded-lg border border-line">
            {overrides.map((o) => (
              <li key={o.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
                <span className="font-medium text-ink">{o.date}</span>
                <Badge variant={o.kind === 'UNAVAILABLE' ? 'danger' : 'success'}>{o.kind === 'UNAVAILABLE' ? L('Không rảnh', 'Unavailable') : L('Rảnh thêm', 'Extra available')}</Badge>
                <span className="text-muted">{o.startTime && o.endTime ? `${o.startTime}–${o.endTime}` : L('cả ngày', 'all day')}{o.reason ? ` · ${o.reason}` : ''}</span>
                <Button size="sm" variant="ghost" className="ml-auto" onClick={() => void removeOverride(o.id)}>{L('Xoá', 'Remove')}</Button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}