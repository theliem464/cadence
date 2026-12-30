'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { COMMON_TIMEZONES } from '@cadence/shared';
import { ApiError, describeError } from '@/lib/api';
import { formatDateTime, newIdempotencyKey, useL } from '@/lib/p2';
import { Alert, Badge, Button, Field, Input, Select, Spinner, Textarea } from '@/components/ui';

interface BookingTypeInfo {
  slug: string;
  name: string;
  description: string | null;
  durationMinutes: number;
  bufferBeforeMinutes: number;
  bufferAfterMinutes: number;
  minNoticeMinutes: number;
  maxDaysAhead: number;
  approvalMode: 'AUTO' | 'MANUAL';
  timezone: string;
  locationText: string | null;
  meetingUrl: string | null;
  color: string | null;
  hostDisplayName: string | null;
}
interface Slot {
  startAt: string;
  endAt: string;
  date: string;
  startLocal: string;
  endLocal: string;
}
interface BookingResult {
  booking: { id: string; status: string; startAt: string; endAt: string; guestTimezone: string; guestName: string };
  manageToken: string | null;
  manageUrl: string | null;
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
function weekdayLabel(dateStr: string, locale: string): string {
  const d = new Date(`${dateStr}T12:00:00Z`);
  return new Intl.DateTimeFormat(locale === 'en' ? 'en-GB' : 'vi-VN', { weekday: 'short', day: '2-digit', month: '2-digit', timeZone: 'UTC' }).format(d);
}

export default function PublicBookingPage() {
  const L = useL();
  const params = useParams<{ slug: string }>();
  const slug = decodeURIComponent(params.slug);
  const [info, setInfo] = useState<BookingTypeInfo | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [tz, setTz] = useState('Asia/Ho_Chi_Minh');
  const [rangeStart, setRangeStart] = useState<string>('');
  const [slots, setSlots] = useState<Slot[]>([]);
  const [slotsLoading, setSlotsLoading] = useState(false);
  const [slotsError, setSlotsError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Slot | null>(null);
  const [guestName, setGuestName] = useState('');
  const [guestEmail, setGuestEmail] = useState('');
  const [guestPhone, setGuestPhone] = useState('');
  const [guestMessage, setGuestMessage] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [result, setResult] = useState<BookingResult | null>(null);
  const idemRef = useRef<{ startAt: string; key: string } | null>(null);

  useEffect(() => {
    try {
      const resolved = Intl.DateTimeFormat().resolvedOptions().timeZone;
      if (resolved) setTz(resolved);
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    setLoadError(null);
    setNotFound(false);
    import('@/lib/p2').then(({ publicApi }) =>
      publicApi<BookingTypeInfo>(`/public/booking/${encodeURIComponent(slug)}`)
        .then((data) => setInfo(data))
        .catch((err) => {
          if (err instanceof ApiError && err.status === 404) setNotFound(true);
          else setLoadError(describeError(err, (k) => k));
        }),
    );
  }, [slug]);

  const from = useMemo(() => (rangeStart ? rangeStart : todayIn(tz)), [rangeStart, tz]);
  const to = useMemo(() => addDays(from, 13), [from]);
  const tzOptions = useMemo(() => (COMMON_TIMEZONES.includes(tz) ? COMMON_TIMEZONES : [tz, ...COMMON_TIMEZONES]), [tz]);

  const loadSlots = useCallback(async () => {
    if (!info) return;
    setSlotsLoading(true);
    setSlotsError(null);
    try {
      const { publicApi } = await import('@/lib/p2');
      const res = await publicApi<{ timezone: string; slots: Slot[] }>(`/public/booking/${encodeURIComponent(slug)}/slots`, {
        query: { from, to, tz },
      });
      setSlots(res.slots ?? []);
    } catch (err) {
      setSlots([]);
      setSlotsError(describeError(err, (k) => k));
    } finally {
      setSlotsLoading(false);
    }
  }, [info, slug, from, to, tz]);

  useEffect(() => {
    void loadSlots();
  }, [loadSlots]);

  const grouped = useMemo(() => {
    const map = new Map<string, Slot[]>();
    for (const s of slots) {
      const list = map.get(s.date) ?? [];
      list.push(s);
      map.set(s.date, list);
    }
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [slots]);

  const submit = async () => {
    if (!selected || submitting) return;
    setSubmitting(true);
    setSubmitError(null);
    if (!idemRef.current || idemRef.current.startAt !== selected.startAt) {
      idemRef.current = { startAt: selected.startAt, key: newIdempotencyKey() };
    }
    try {
      const { publicApi } = await import('@/lib/p2');
      const res = await publicApi<BookingResult>(`/public/booking/${encodeURIComponent(slug)}/book`, {
        method: 'POST',
        headers: { 'Idempotency-Key': idemRef.current.key },
        body: {
          startAt: selected.startAt,
          guestName: guestName.trim(),
          guestEmail: guestEmail.trim(),
          guestPhone: guestPhone.trim() || null,
          guestTimezone: tz,
          guestMessage: guestMessage.trim() || null,
        },
      });
      setResult(res);
    } catch (err) {
      const code = err instanceof ApiError ? err.code : '';
      if (code === 'SLOT_TAKEN') {
        setSubmitError(L('Khung giờ này vừa được đặt. Vui lòng chọn khung giờ khác.', 'That slot was just taken. Please choose another.'));
        setSelected(null);
        idemRef.current = null;
        void loadSlots();
      } else {
        setSubmitError(describeError(err, (k) => k));
      }
    } finally {
      setSubmitting(false);
    }
  };

  if (notFound) {
    return (
      <div className="rounded-xl border border-line bg-panel p-6 text-center">
        <h1 className="text-lg font-bold text-ink">{L('Không tìm thấy trang đặt lịch', 'Booking page not found')}</h1>
        <p className="mt-1 text-sm text-muted">{L('Liên kết có thể đã bị tắt hoặc không tồn tại.', 'This link may be disabled or does not exist.')}</p>
      </div>
    );
  }
  if (loadError) return <Alert variant="error">{loadError}</Alert>;
  if (!info) return <div className="flex justify-center py-16"><Spinner label={L('Đang tải…', 'Loading…')} /></div>;

  if (result) {
    const manageToken = result.manageToken ?? (result.manageUrl ? result.manageUrl.split('/').pop() : null);
    return (
      <div className="space-y-4 rounded-xl border border-line bg-panel p-6">
        <div className="flex items-center gap-2">
          <Badge variant={result.booking.status === 'ACCEPTED' ? 'success' : 'warn'}>
            {result.booking.status === 'ACCEPTED' ? L('Đã xác nhận', 'Confirmed') : L('Chờ chủ nhà duyệt', 'Awaiting host approval')}
          </Badge>
        </div>
        <h1 className="text-xl font-bold text-ink">{result.booking.status === 'ACCEPTED' ? L('Đặt lịch thành công!', 'Booking confirmed!') : L('Đã gửi yêu cầu đặt lịch', 'Booking request sent')}</h1>
        <p className="text-sm text-ink">
          <strong>{info.name}</strong> · {formatDateTime(result.booking.startAt, result.booking.guestTimezone)} – {formatDateTime(result.booking.endAt, result.booking.guestTimezone)}
        </p>
        <p className="text-sm text-muted">
          {L('Chúng tôi đã gửi email xác nhận kèm liên kết quản lý lịch hẹn (hủy/đổi giờ).', 'We emailed you a confirmation with a management link (cancel/reschedule).')}
        </p>
        {manageToken ? (
          <Link href={`/booking/manage/${encodeURIComponent(manageToken)}`} className="inline-block text-sm font-medium text-accent underline">
            {L('Quản lý lịch hẹn của tôi', 'Manage my booking')}
          </Link>
        ) : null}
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <header className="rounded-xl border border-line bg-panel p-5">
        <p className="text-xs font-medium uppercase tracking-wide text-muted">{L('Đặt lịch với', 'Book with')} {info.hostDisplayName ?? 'Host'}</p>
        <h1 className="mt-1 text-2xl font-bold text-ink">{info.name}</h1>
        {info.description ? <p className="mt-2 whitespace-pre-wrap text-sm text-muted">{info.description}</p> : null}
        <div className="mt-3 flex flex-wrap gap-2 text-xs">
          <Badge variant="info">{info.durationMinutes} {L('phút', 'min')}</Badge>
          <Badge variant="neutral">{info.approvalMode === 'AUTO' ? L('Xác nhận tự động', 'Auto-confirm') : L('Cần duyệt', 'Manual approval')}</Badge>
          {info.locationText ? <Badge variant="neutral">{info.locationText}</Badge> : null}
          {info.meetingUrl ? <Badge variant="neutral">{L('Có link họp', 'Online meeting')}</Badge> : null}
        </div>
        <p className="mt-2 text-xs text-muted">{L('Múi giờ của chủ nhà', "Host's timezone")}: {info.timezone}</p>
      </header>

      <section className="space-y-3 rounded-xl border border-line bg-panel p-5">
        <h2 className="text-base font-semibold text-ink">{L('1. Chọn khung giờ', '1. Pick a time')}</h2>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field id="bk-tz" label={L('Múi giờ của bạn', 'Your timezone')}>
            <Select id="bk-tz" value={tz} onChange={(e) => setTz(e.target.value)}>
              {tzOptions.map((z) => (
                <option key={z} value={z}>{z}</option>
              ))}
            </Select>
          </Field>
          <Field id="bk-from" label={L('Từ ngày', 'From date')}>
            <Input id="bk-from" type="date" value={from} onChange={(e) => setRangeStart(e.target.value || todayIn(tz))} />
          </Field>
          <div className="flex items-end gap-2">
            <Button variant="outline" onClick={() => setRangeStart(addDays(from, -14))}>{L('← 2 tuần trước', '← 2 weeks')}</Button>
            <Button variant="outline" onClick={() => setRangeStart(addDays(from, 14))}>{L('2 tuần sau →', '2 weeks →')}</Button>
          </div>
        </div>
        {slotsError ? <Alert variant="error">{slotsError}</Alert> : null}
        {slotsLoading ? (
          <Spinner label={L('Đang tìm khung giờ trống…', 'Finding available slots…')} />
        ) : grouped.length === 0 ? (
          <p className="text-sm text-muted">{L('Không còn khung giờ trống trong khoảng này. Hãy thử khoảng ngày khác.', 'No available slots in this range. Try another range.')}</p>
        ) : (
          <div className="space-y-3">
            {grouped.map(([date, daySlots]) => (
              <div key={date}>
                <p className="mb-1.5 text-sm font-medium capitalize text-ink">{weekdayLabel(date, L('vi', 'en'))}</p>
                <div className="flex flex-wrap gap-2">
                  {daySlots.map((s) => {
                    const active = selected?.startAt === s.startAt;
                    return (
                      <button
                        key={s.startAt}
                        type="button"
                        aria-pressed={active}
                        onClick={() => {
                          setSelected(s);
                          setSubmitError(null);
                        }}
                        className={`rounded-lg border px-3 py-1.5 text-sm font-medium transition-colors ${active ? 'border-accent bg-accent text-accent-fg' : 'border-line bg-panel text-ink hover:border-accent hover:text-accent'}`}
                      >
                        {s.startLocal}–{s.endLocal}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {selected ? (
        <section className="space-y-3 rounded-xl border border-line bg-panel p-5">
          <h2 className="text-base font-semibold text-ink">{L('2. Thông tin của bạn', '2. Your details')}</h2>
          <p className="text-sm text-muted">
            {L('Khung giờ đã chọn:', 'Selected:')} <strong className="text-ink">{formatDateTime(selected.startAt, tz)}</strong> ({tz})
          </p>
          {submitError ? <Alert variant="error">{submitError}</Alert> : null}
          <div className="grid gap-3 sm:grid-cols-2">
            <Field id="bk-name" label={L('Họ và tên', 'Full name')} required>
              <Input id="bk-name" value={guestName} onChange={(e) => setGuestName(e.target.value)} autoComplete="name" required />
            </Field>
            <Field id="bk-email" label={L('Email', 'Email')} required>
              <Input id="bk-email" type="email" value={guestEmail} onChange={(e) => setGuestEmail(e.target.value)} autoComplete="email" required />
            </Field>
            <Field id="bk-phone" label={L('Số điện thoại (tuỳ chọn)', 'Phone (optional)')}>
              <Input id="bk-phone" value={guestPhone} onChange={(e) => setGuestPhone(e.target.value)} autoComplete="tel" />
            </Field>
            <Field id="bk-msg" label={L('Ghi chú (tuỳ chọn)', 'Note (optional)')} className="sm:col-span-2">
              <Textarea id="bk-msg" rows={3} value={guestMessage} onChange={(e) => setGuestMessage(e.target.value)} />
            </Field>
          </div>
          <Button variant="primary" loading={submitting} disabled={!guestName.trim() || !guestEmail.trim()} onClick={() => void submit()}>
            {info.approvalMode === 'AUTO' ? L('Xác nhận đặt lịch', 'Confirm booking') : L('Gửi yêu cầu đặt lịch', 'Request booking')}
          </Button>
          <p className="text-xs text-muted">{L('Bằng việc đặt lịch, bạn đồng ý nhận email xác nhận và nhắc lịch cho cuộc hẹn này.', 'By booking you agree to receive confirmation and reminder emails for this appointment.')}</p>
        </section>
      ) : null}
    </div>
  );
}