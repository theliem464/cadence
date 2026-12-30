'use client';

import { useParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ApiError, describeError } from '@/lib/api';
import { formatDateTime, publicApi, useL } from '@/lib/p2';
import { Alert, Badge, Button, Spinner } from '@/components/ui';

interface ManageBooking {
  id: string;
  status: 'PENDING' | 'ACCEPTED' | 'DECLINED' | 'PROPOSE_NEW_TIME' | 'CANCELLED' | 'EXPIRED';
  startAt: string;
  endAt: string;
  guestName: string;
  guestTimezone: string;
  proposedStartAt: string | null;
  proposedEndAt: string | null;
  proposedBy: 'HOST' | 'GUEST' | null;
  statusReason: string | null;
  expiresAt: string | null;
  locationText?: string | null;
  meetingUrl?: string | null;
}
interface ManageResponse {
  booking: ManageBooking;
  bookingType: { name: string; slug: string | null; durationMinutes: number; timezone: string; locationText: string | null; meetingUrl: string | null; hostDisplayName: string };
}
interface Slot {
  startAt: string;
  endAt: string;
  date: string;
  startLocal: string;
  endLocal: string;
}

function addDays(dateStr: string, n: number): string {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function todayIn(tz: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

export default function BookingManagePage() {
  const L = useL();
  const params = useParams<{ token: string }>();
  const token = decodeURIComponent(params.token);
  const [data, setData] = useState<ManageResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [rescheduleOpen, setRescheduleOpen] = useState(false);
  const [slots, setSlots] = useState<Slot[]>([]);
  const [slotsLoading, setSlotsLoading] = useState(false);
  const [pickedSlot, setPickedSlot] = useState<Slot | null>(null);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const res = await publicApi<ManageResponse>(`/public/booking/${encodeURIComponent(token)}`);
      setData(res);
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) setNotFound(true);
      else setLoadError(describeError(err, (k) => k));
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  const b = data?.booking;
  const bt = data?.bookingType;

  const act = async (fn: () => Promise<unknown>, okMsg: string) => {
    setBusy(true);
    setActionError(null);
    try {
      await fn();
      setRescheduleOpen(false);
      setPickedSlot(null);
      await load();
      setActionError(null);
      window.alert(okMsg);
    } catch (err) {
      setActionError(describeError(err, (k) => k));
    } finally {
      setBusy(false);
    }
  };

  const loadSlots = useCallback(async () => {
    if (!bt?.slug || !b) return;
    setSlotsLoading(true);
    setActionError(null);
    try {
      const tz = b.guestTimezone || 'Asia/Ho_Chi_Minh';
      const from = todayIn(tz);
      const res = await publicApi<{ slots: Slot[] }>(`/public/booking/${encodeURIComponent(bt.slug)}/slots`, {
        query: { from, to: addDays(from, 13), tz },
      });
      setSlots(res.slots ?? []);
    } catch (err) {
      setActionError(describeError(err, (k) => k));
    } finally {
      setSlotsLoading(false);
    }
  }, [bt, b]);

  useEffect(() => {
    if (rescheduleOpen) void loadSlots();
  }, [rescheduleOpen, loadSlots]);

  const grouped = useMemo(() => {
    const map = new Map<string, Slot[]>();
    for (const s of slots) {
      const list = map.get(s.date) ?? [];
      list.push(s);
      map.set(s.date, list);
    }
    return [...map.entries()].sort(([a], [b2]) => a.localeCompare(b2));
  }, [slots]);

  if (notFound) {
    return (
      <div className="rounded-xl border border-line bg-panel p-6 text-center">
        <h1 className="text-lg font-bold text-ink">{L('Không tìm thấy lịch hẹn', 'Booking not found')}</h1>
        <p className="mt-1 text-sm text-muted">{L('Liên kết quản lý không hợp lệ hoặc đã hết hiệu lực.', 'This management link is invalid or no longer available.')}</p>
      </div>
    );
  }
  if (loadError) return <Alert variant="error">{loadError}</Alert>;
  if (!data || !b || !bt) return <div className="flex justify-center py-16"><Spinner label={L('Đang tải…', 'Loading…')} /></div>;

  const tz = b.guestTimezone;
  const canCancel = ['PENDING', 'ACCEPTED', 'PROPOSE_NEW_TIME'].includes(b.status);
  const canReschedule = ['PENDING', 'ACCEPTED'].includes(b.status) && !!bt.slug;
  const awaitingGuestProposal = b.status === 'PROPOSE_NEW_TIME' && b.proposedBy === 'HOST';

  const statusLabel: Record<string, string> = {
    PENDING: L('Chờ chủ nhà duyệt', 'Pending approval'),
    ACCEPTED: L('Đã xác nhận', 'Confirmed'),
    DECLINED: L('Bị từ chối', 'Declined'),
    PROPOSE_NEW_TIME: L('Đề xuất giờ mới', 'New time proposed'),
    CANCELLED: L('Đã hủy', 'Cancelled'),
    EXPIRED: L('Đã hết hạn', 'Expired'),
  };

  return (
    <div className="space-y-4">
      <header className="rounded-xl border border-line bg-panel p-5">
        <p className="text-xs font-medium uppercase tracking-wide text-muted">{L('Quản lý lịch hẹn', 'Manage booking')}</p>
        <h1 className="mt-1 text-2xl font-bold text-ink">{bt.name}</h1>
        <p className="text-sm text-muted">{L('với', 'with')} {bt.hostDisplayName}</p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Badge variant={b.status === 'ACCEPTED' ? 'success' : b.status === 'PENDING' || b.status === 'PROPOSE_NEW_TIME' ? 'warn' : 'danger'}>{statusLabel[b.status]}</Badge>
          <span className="text-sm text-ink">{formatDateTime(b.startAt, tz)} – {formatDateTime(b.endAt, tz)}</span>
          <span className="text-xs text-muted">({tz})</span>
        </div>
        {b.proposedStartAt && b.proposedEndAt ? (
          <p className="mt-2 rounded-lg bg-accent-soft px-3 py-2 text-sm text-accent">
            {L('Giờ đề xuất mới:', 'Proposed new time:')} <strong>{formatDateTime(b.proposedStartAt, tz)} – {formatDateTime(b.proposedEndAt, tz)}</strong>
            {b.statusReason ? ` · ${b.statusReason}` : ''}
          </p>
        ) : null}
        {b.statusReason && !b.proposedStartAt ? <p className="mt-2 text-sm text-muted">{L('Lý do:', 'Reason:')} {b.statusReason}</p> : null}
        {b.status === 'PENDING' && b.expiresAt ? (
          <p className="mt-1 text-xs text-muted">{L('Yêu cầu được giữ chỗ đến', 'Held until')} {formatDateTime(b.expiresAt, tz)}</p>
        ) : null}
        {bt.locationText ? <p className="mt-2 text-sm text-ink">{L('Địa điểm:', 'Location:')} {bt.locationText}</p> : null}
        {bt.meetingUrl ? <p className="mt-1 text-sm"><a className="text-accent underline" href={bt.meetingUrl} target="_blank" rel="noopener noreferrer">{L('Link họp', 'Meeting link')}</a></p> : null}
      </header>

      {actionError ? <Alert variant="error">{actionError}</Alert> : null}

      {awaitingGuestProposal ? (
        <section className="space-y-3 rounded-xl border border-line bg-panel p-5">
          <h2 className="text-base font-semibold text-ink">{L('Chủ nhà đề xuất giờ khác', 'The host proposed another time')}</h2>
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" loading={busy} onClick={() => void act(() => publicApi(`/public/booking/${encodeURIComponent(token)}/proposal/accept`, { method: 'POST', body: {} }), L('Đã xác nhận giờ đề xuất.', 'Proposed time accepted.'))}>
              {L('Đồng ý giờ đề xuất', 'Accept proposed time')}
            </Button>
            <Button variant="dangerSoft" loading={busy} onClick={() => void act(() => publicApi(`/public/booking/${encodeURIComponent(token)}/proposal/decline`, { method: 'POST', body: {} }), L('Đã từ chối giờ đề xuất.', 'Proposed time declined.'))}>
              {L('Từ chối', 'Decline')}
            </Button>
          </div>
        </section>
      ) : null}

      {canReschedule ? (
        <section className="space-y-3 rounded-xl border border-line bg-panel p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-ink">{L('Đổi giờ hẹn', 'Reschedule')}</h2>
            <Button variant="outline" size="sm" onClick={() => setRescheduleOpen((v) => !v)}>
              {rescheduleOpen ? L('Đóng', 'Close') : L('Chọn giờ khác', 'Pick a new time')}
            </Button>
          </div>
          {rescheduleOpen ? (
            slotsLoading ? (
              <Spinner label={L('Đang tìm khung giờ trống…', 'Finding available slots…')} />
            ) : grouped.length === 0 ? (
              <p className="text-sm text-muted">{L('Không còn khung giờ trống trong 2 tuần tới.', 'No available slots in the next 2 weeks.')}</p>
            ) : (
              <div className="space-y-3">
                {grouped.map(([date, list]) => (
                  <div key={date}>
                    <p className="mb-1 text-sm font-medium text-ink">{date.split('-').reverse().join('/')}</p>
                    <div className="flex flex-wrap gap-2">
                      {list.map((s) => (
                        <button
                          key={s.startAt}
                          type="button"
                          aria-pressed={pickedSlot?.startAt === s.startAt}
                          onClick={() => setPickedSlot(s)}
                          className={`rounded-lg border px-3 py-1.5 text-sm font-medium ${pickedSlot?.startAt === s.startAt ? 'border-accent bg-accent text-accent-fg' : 'border-line bg-panel text-ink hover:border-accent'}`}
                        >
                          {s.startLocal}–{s.endLocal}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
                <Button
                  variant="primary"
                  loading={busy}
                  disabled={!pickedSlot}
                  onClick={() => {
                    if (!pickedSlot) return;
                    void act(
                      () => publicApi(`/public/booking/${encodeURIComponent(token)}/reschedule`, { method: 'POST', body: { startAt: pickedSlot.startAt } }),
                      L('Đã đổi giờ hẹn.', 'Booking rescheduled.'),
                    );
                  }}
                >
                  {L('Xác nhận giờ mới', 'Confirm new time')}
                </Button>
              </div>
            )
          ) : null}
        </section>
      ) : null}

      {canCancel ? (
        <section className="rounded-xl border border-line bg-panel p-5">
          <Button
            variant="dangerSoft"
            loading={busy}
            onClick={() => {
              if (window.confirm(L('Bạn chắc chắn muốn hủy lịch hẹn này?', 'Are you sure you want to cancel this booking?'))) {
                void act(() => publicApi(`/public/booking/${encodeURIComponent(token)}/cancel`, { method: 'POST', body: {} }), L('Đã hủy lịch hẹn.', 'Booking cancelled.'));
              }
            }}
          >
            {L('Hủy lịch hẹn', 'Cancel booking')}
          </Button>
        </section>
      ) : null}

      {!canCancel && !awaitingGuestProposal ? (
        <p className="text-sm text-muted">{L('Lịch hẹn này không còn thao tác nào khả dụng.', 'No further actions are available for this booking.')}</p>
      ) : null}
    </div>
  );
}