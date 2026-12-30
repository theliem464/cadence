'use client';

import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { LIMITS } from '@cadence/shared';
import { api, ApiError, describeError } from '@/lib/api';
import { useMe } from '@/lib/hooks';
import { useL } from '@/lib/p2';
import { addDaysToDate, daysBetweenDates, localInputToIso, toDateTimeLocal } from '@/lib/format';
import { fieldErrorMap } from '@/lib/form-errors';
import { useI18n } from '@/lib/i18n';
import { isHttpUrl } from '@/lib/links';
import { EVENT_STATUS_KEY, VISIBILITY_KEY } from '@/lib/labels';
import { dateInputValue, dateTimeInputValue } from '@/lib/calendar';
import type {
  Calendar,
  CreateEventInput,
  EventStatus,
  FullEvent,
  UpdateEventInput,
  Visibility,
} from '@/lib/types';
import { ExternalLinkIcon, TrashIcon } from '@/components/icons';
import { useToast } from '@/components/toast';
import {
  Alert,
  Button,
  ConfirmDialog,
  Field,
  Input,
  Modal,
  Select,
  Textarea,
  cn,
} from '@/components/ui';

export interface EventDraftSeed {
  isAllDay: boolean;
  startDate?: string;
  endDate?: string;
  startLocal?: string;
  endLocal?: string;
}

const STATUS_OPTIONS: EventStatus[] = ['CONFIRMED', 'TENTATIVE', 'CANCELLED'];
const VISIBILITY_OPTIONS: Visibility[] = ['FULL_DETAILS', 'BUSY_ONLY', 'PRIVATE'];

type RruleFreq = 'NONE' | 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';
interface ParsedRrule {
  freq: RruleFreq;
  interval: number;
  byDay: string[];
  end: 'never' | 'count' | 'until';
  count: number;
  until: string;
}

/** Phân tích RRULE đã lưu (vd 'FREQ=WEEKLY;BYDAY=MO,WE;COUNT=4') để đổ vào biểu mẫu sửa chuỗi. */
function parseRrule(rule: string | null | undefined): ParsedRrule {
  const def: ParsedRrule = { freq: 'NONE', interval: 1, byDay: [], end: 'never', count: 10, until: '' };
  if (!rule) return def;
  const parts: Record<string, string> = {};
  for (const kv of rule.replace(/^RRULE:/i, '').split(';')) {
    const i = kv.indexOf('=');
    if (i > 0) parts[kv.slice(0, i).trim().toUpperCase()] = kv.slice(i + 1).trim();
  }
  const freqRaw = (parts.FREQ ?? '').toUpperCase();
  const freq: RruleFreq = ['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(freqRaw) ? (freqRaw as RruleFreq) : 'NONE';
  const interval = Math.min(100, Math.max(1, Math.floor(Number(parts.INTERVAL ?? 1) || 1)));
  const byDay = (parts.BYDAY ?? '')
    .split(',')
    .map((s) => s.trim().toUpperCase())
    .filter((d) => ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'].includes(d));
  let end: ParsedRrule['end'] = 'never';
  let count = 10;
  let until = '';
  if (parts.COUNT) {
    end = 'count';
    count = Math.min(1000, Math.max(1, Math.floor(Number(parts.COUNT) || 10)));
  } else if (parts.UNTIL) {
    end = 'until';
    const m = /^(\d{4})(\d{2})(\d{2})/.exec(parts.UNTIL);
    if (m) until = `${m[1]}-${m[2]}-${m[3]}`;
  }
  return { freq, interval, byDay, end, count, until };
}
const ALLOWED_FIELDS = [
  'calendarId',
  'title',
  'description',
  'locationText',
  'locationUrl',
  'meetingUrl',
  'color',
  'timezone',
  'visibilityOverride',
  'status',
  'startAt',
  'endAt',
  'startDate',
  'endDate',
] as const;

function nextHourLocal(offsetHours: number): string {
  const date = new Date();
  date.setMinutes(0, 0, 0);
  date.setHours(date.getHours() + offsetHours);
  return dateTimeInputValue(date);
}

export function defaultSeed(): EventDraftSeed {
  return {
    isAllDay: false,
    startLocal: nextHourLocal(1),
    endLocal: nextHourLocal(2),
  };
}

export function EventModal({
  mode,
  seed,
  event,
  calendars,
  defaultTimezone,
  onClose,
}: {
  mode: 'create' | 'edit';
  seed?: EventDraftSeed;
  event?: FullEvent;
  calendars: Calendar[];
  defaultTimezone: string;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const { showToast } = useToast();

  const writable = useMemo(
    () => calendars.filter((calendar) => calendar.role === 'OWNER' || calendar.role === 'EDITOR'),
    [calendars],
  );
  const defaultCalendar = useMemo(
    () => writable.find((calendar) => calendar.isDefault) ?? writable[0] ?? null,
    [writable],
  );
  const editCalendar = useMemo(
    () => (event ? calendars.find((calendar) => calendar.id === event.calendarId) ?? null : null),
    [calendars, event],
  );

  const [calendarId, setCalendarId] = useState<string>(
    mode === 'edit' && event ? event.calendarId : (defaultCalendar?.id ?? ''),
  );
  const [title, setTitle] = useState(event?.title ?? '');
  const [description, setDescription] = useState(event?.description ?? '');
  const [allDay, setAllDay] = useState<boolean>(event ? event.isAllDay : (seed?.isAllDay ?? false));
  const [startDate, setStartDate] = useState<string>(
    event?.startDate ?? seed?.startDate ?? dateInputValue(new Date()),
  );
  const [endDate, setEndDate] = useState<string>(() => {
    if (event?.endDate) return event.endDate;
    if (seed?.endDate) return seed.endDate;
    return addDaysToDate(seed?.startDate ?? dateInputValue(new Date()), 1);
  });
  const [startLocal, setStartLocal] = useState<string>(
    event?.startAt ? toDateTimeLocal(event.startAt) : (seed?.startLocal ?? nextHourLocal(1)),
  );
  const [endLocal, setEndLocal] = useState<string>(
    event?.endAt ? toDateTimeLocal(event.endAt) : (seed?.endLocal ?? nextHourLocal(2)),
  );
  const [locationText, setLocationText] = useState(event?.locationText ?? '');
  const [locationUrl, setLocationUrl] = useState(event?.locationUrl ?? '');
  const [meetingUrl, setMeetingUrl] = useState(event?.meetingUrl ?? '');
  const [color, setColor] = useState<string | null>(event?.color ?? null);
  const [visibilityOverride, setVisibilityOverride] = useState<string>(event?.visibilityOverride ?? '');
  const [status, setStatus] = useState<EventStatus>(event?.status ?? 'CONFIRMED');

  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  // ---- Phase 2: lặp lại, phạm vi sửa/xoá, người tham dự, RSVP, nhắc nhở
  const L = useL();
  const meQuery = useMe();
  const parsedRrule = useMemo(() => parseRrule(event?.rrule), [event?.rrule]);
  const [rruleFreq, setRruleFreq] = useState<RruleFreq>(parsedRrule.freq);
  const [rruleInterval, setRruleInterval] = useState(parsedRrule.interval);
  const [rruleByDay, setRruleByDay] = useState<string[]>(parsedRrule.byDay);
  const [rruleEnd, setRruleEnd] = useState<'never' | 'count' | 'until'>(parsedRrule.end);
  const [rruleCount, setRruleCount] = useState(parsedRrule.count);
  const [rruleUntil, setRruleUntil] = useState(parsedRrule.until);
  const [rruleDirty, setRruleDirty] = useState(false);
  const [editScope, setEditScope] = useState<'single' | 'following' | 'all'>('single');
  const [attendeesText, setAttendeesText] = useState('');
  const [attendeesLoaded, setAttendeesLoaded] = useState(false);
  const [reminderOffsets, setReminderOffsets] = useState<number[]>([]);
  const [rsvpState, setRsvpState] = useState<'NONE' | 'NEEDS_ACTION' | 'ACCEPTED' | 'DECLINED' | 'TENTATIVE'>('NONE');
  const [rsvpBusy, setRsvpBusy] = useState(false);

  useEffect(() => {
    if (mode !== 'edit' || !event?.id) return;
    let cancelled = false;
    api
      .get<{ items: Array<{ userId: string | null; email: string | null; isOrganizer: boolean; responseStatus: string }> }>(`/events/${event.id}/attendees`)
      .then((res) => {
        if (cancelled) return;
        const others = res.items.filter((a) => !a.isOrganizer);
        setAttendeesText(others.map((a) => a.email).filter(Boolean).join(', '));
        setAttendeesLoaded(true);
        const mine = res.items.find((a) => a.userId && a.userId === meQuery.data?.user.id && !a.isOrganizer);
        if (mine) setRsvpState(mine.responseStatus as typeof rsvpState);
      })
      .catch(() => undefined);
    api
      .get<{ offsets: number[] }>(`/events/${event.id}/reminders`)
      .then((res) => {
        if (!cancelled) setReminderOffsets(res.offsets ?? []);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, event?.id]);

  const selectedCalendar = useMemo(
    () => calendars.find((calendar) => calendar.id === calendarId) ?? null,
    [calendars, calendarId],
  );
  const calendarOptions = mode === 'edit' ? (editCalendar ? [editCalendar] : []) : writable;
  const noWritableCalendar = mode === 'create' && writable.length === 0;

  function toggleAllDay(next: boolean) {
    setAllDay(next);
    if (next) {
      const start = startLocal && /^\d{4}-\d{2}-\d{2}/.test(startLocal) ? startLocal.slice(0, 10) : startDate;
      const endFromLocal = endLocal && /^\d{4}-\d{2}-\d{2}/.test(endLocal) ? endLocal.slice(0, 10) : '';
      const derivedEnd = endFromLocal && endFromLocal > start ? endFromLocal : addDaysToDate(start, 1);
      setStartDate(start);
      setEndDate(derivedEnd);
    } else {
      const s = startDate || dateInputValue(new Date());
      const days = daysBetweenDates(s, endDate);
      setStartLocal(`${s}T09:00`);
      // Sự kiện cả ngày 1 ngày có endDate = hôm sau (độc quyền) → giờ kết thúc cùng ngày.
      setEndLocal(`${endDate && days > 1 ? endDate : s}T10:00`);
    }
  }

  function buildRrule(): string | null {
    if (rruleFreq === 'NONE') return null;
    const parts = [`FREQ=${rruleFreq}`];
    if (rruleInterval > 1) parts.push(`INTERVAL=${Math.max(1, Math.floor(rruleInterval))}`);
    if (rruleFreq === 'WEEKLY' && rruleByDay.length > 0) parts.push(`BYDAY=${rruleByDay.join(',')}`);
    const datePart = allDay ? startDate : startLocal ? startLocal.slice(0, 10) : startDate;
    if (rruleFreq === 'MONTHLY') parts.push(`BYMONTHDAY=${Number((datePart || '').slice(8, 10)) || 1}`);
    if (rruleFreq === 'YEARLY') parts.push(`BYMONTH=${Number((datePart || '').slice(5, 7)) || 1}`);
    if (rruleEnd === 'count') parts.push(`COUNT=${Math.min(1000, Math.max(1, Math.floor(rruleCount)))}`);
    if (rruleEnd === 'until' && rruleUntil) parts.push(`UNTIL=${rruleUntil.replace(/-/g, '')}T235959Z`);
    return parts.join(';');
  }

  function parseAttendees() {
    return attendeesText
      .split(/[,\n;]+/)
      .map((s) => s.trim())
      .filter(Boolean)
      .map((email) => ({ email }));
  }

  function validate(): { ok: true; payload: CreateEventInput | UpdateEventInput } | { ok: false } {
    const nextErrors: Record<string, string> = {};
    const trimmedTitle = title.trim();
    if (!trimmedTitle) nextErrors.title = t('event.titleRequired');
    else if (trimmedTitle.length > LIMITS.EVENT_TITLE_MAX) nextErrors.title = t('event.titleMax');
    if (description.length > LIMITS.EVENT_DESCRIPTION_MAX) nextErrors.description = t('event.descriptionMax');
    if (locationText.length > 500) nextErrors.locationText = t('event.locationMax');

    const trimmedLocationUrl = locationUrl.trim();
    const trimmedMeetingUrl = meetingUrl.trim();
    if (trimmedLocationUrl && !isHttpUrl(trimmedLocationUrl)) nextErrors.locationUrl = t('event.urlInvalid');
    if (trimmedMeetingUrl && !isHttpUrl(trimmedMeetingUrl)) nextErrors.meetingUrl = t('event.urlInvalid');

    let isoStart: string | null = null;
    let isoEnd: string | null = null;
    if (allDay) {
      if (!startDate || !endDate) nextErrors.endDate = t('event.dateRequired');
      else if (endDate <= startDate) nextErrors.endDate = t('event.endBeforeStartDate');
    } else {
      isoStart = startLocal ? localInputToIso(startLocal) : null;
      isoEnd = endLocal ? localInputToIso(endLocal) : null;
      if (!isoStart || !isoEnd) nextErrors.endLocal = t('event.timeRequired');
      else if (new Date(isoEnd).getTime() <= new Date(isoStart).getTime()) nextErrors.endLocal = t('event.endBeforeStart');
    }

    const targetCalendarId = mode === 'edit' && event ? event.calendarId : calendarId;
    if (!targetCalendarId) nextErrors.calendarId = t('event.noWritableCalendar');

    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) {
      setFormError(null);
      return { ok: false };
    }

    const common = {
      title: trimmedTitle,
      description: description.trim() ? description : null,
      locationText: locationText.trim() ? locationText.trim() : null,
      locationUrl: trimmedLocationUrl || null,
      meetingUrl: trimmedMeetingUrl || null,
      color: color ?? null,
      timezone:
        mode === 'edit' && event ? event.timezone : (selectedCalendar?.timezone ?? defaultTimezone),
      visibilityOverride: visibilityOverride === '' ? null : (visibilityOverride as Visibility),
      status,
    };

    if (mode === 'create') {
      const base: CreateEventInput = allDay
        ? { calendarId: targetCalendarId, ...common, isAllDay: true, startDate, endDate }
        : { calendarId: targetCalendarId, ...common, isAllDay: false, startAt: isoStart as string, endAt: isoEnd as string };
      const payload: CreateEventInput = {
        ...base,
        ...(buildRrule() ? { rrule: buildRrule() } : {}),
        ...(parseAttendees().length > 0 ? { attendees: parseAttendees() } : {}),
        ...(reminderOffsets.length > 0 ? { reminders: reminderOffsets } : {}),
      };
      return { ok: true, payload };
    }

    // PATCH: gửi rõ các trường thời gian cần xóa (null) để server merge đúng khi đổi cả ngày ↔ theo giờ.
    const payload: UpdateEventInput = allDay
      ? { ...common, isAllDay: true, startDate, endDate, startAt: null, endAt: null }
      : { ...common, isAllDay: false, startAt: isoStart as string, endAt: isoEnd as string, startDate: null, endDate: null };
    if (attendeesLoaded || parseAttendees().length > 0) payload.attendees = parseAttendees();
    // Sửa RRULE của chuỗi đã tạo: chỉ áp dụng khi phạm vi "Tất cả các lần" (scope=all)
    if (event?.isRecurring && editScope === 'all') {
      payload.rrule = rruleDirty ? buildRrule() : (event.rrule ?? null);
    }
    return { ok: true, payload };
  }

  async function refreshEvents() {
    await queryClient.invalidateQueries({ queryKey: ['events'] });
  }

  async function onSubmit(formEvent: FormEvent<HTMLFormElement>) {
    formEvent.preventDefault();
    setFormError(null);
    const result = validate();
    if (!result.ok) return;

    setSaving(true);
    try {
      if (mode === 'create') {
        await api.post<FullEvent>('/events', result.payload);
        showToast(t('event.created'));
      } else if (event) {
        const scopeQs = event.isRecurring && event.occurrenceKey ? `?scope=${editScope}&occurrence=${encodeURIComponent(event.occurrenceKey)}` : '';
        await api.patch(`/events/${event.id}${scopeQs}`, result.payload);
        showToast(t('event.updated'));
      }
      await refreshEvents();
      onClose();
    } catch (err) {
      if (err instanceof ApiError && (err.status === 404 || err.code === 'NOT_FOUND')) {
        showToast(t('event.notFound'), 'info');
        await refreshEvents();
        onClose();
        return;
      }
      const mapped = fieldErrorMap(err, t, ALLOWED_FIELDS);
      setErrors(mapped);
      if (Object.keys(mapped).length === 0) setFormError(describeError(err, t));
    } finally {
      setSaving(false);
    }
  }

  async function onDelete() {
    if (!event) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      const scopeQs = event.isRecurring && event.occurrenceKey ? `?scope=${editScope}&occurrence=${encodeURIComponent(event.occurrenceKey)}` : '';
      await api.del(`/events/${event.id}${scopeQs}`);
      showToast(t('event.deleted'));
      setConfirmDelete(false);
      await refreshEvents();
      onClose();
    } catch (err) {
      if (err instanceof ApiError && (err.status === 404 || err.code === 'NOT_FOUND')) {
        setConfirmDelete(false);
        showToast(t('event.notFound'), 'info');
        await refreshEvents();
        onClose();
        return;
      }
      setDeleteError(describeError(err, t));
    } finally {
      setDeleting(false);
    }
  }

  return (
    <>
      <Modal
        open
        onClose={() => {
          if (!saving && !deleting) onClose();
        }}
        title={mode === 'create' ? t('event.createTitle') : t('event.editTitle')}
        size="lg"
        footer={
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div>
              {mode === 'edit' && event ? (
                <Button
                  variant="dangerSoft"
                  onClick={() => {
                    setDeleteError(null);
                    setConfirmDelete(true);
                  }}
                  disabled={saving}
                >
                  <TrashIcon className="h-4 w-4" />
                  {t('event.delete')}
                </Button>
              ) : null}
            </div>
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button variant="secondary" onClick={onClose} disabled={saving}>
                {t('common.cancel')}
              </Button>
              <Button
                variant="primary"
                type="submit"
                form="event-form"
                loading={saving}
                disabled={noWritableCalendar}
              >
                {saving ? t('event.saving') : mode === 'create' ? t('event.create') : t('event.save')}
              </Button>
            </div>
          </div>
        }
      >
        <form id="event-form" onSubmit={onSubmit} noValidate className="space-y-4">
          {formError ? <Alert variant="error">{formError}</Alert> : null}
          {noWritableCalendar ? <Alert variant="warning">{t('event.noWritableCalendar')}</Alert> : null}
          {mode === 'edit' && event?.isRecurring ? <Alert variant="info">{t('event.recurringNotice')}</Alert> : null}

          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="event-calendar" label={t('event.calendar')} error={errors.calendarId} required>
              <Select
                id="event-calendar"
                value={calendarId}
                onChange={(changeEvent) => setCalendarId(changeEvent.target.value)}
                disabled={mode === 'edit' || saving || noWritableCalendar}
                error={Boolean(errors.calendarId)}
                aria-invalid={Boolean(errors.calendarId) || undefined}
                aria-describedby={errors.calendarId ? 'event-calendar-error' : undefined}
              >
                {calendarOptions.length === 0 ? <option value="">{t('calendar.calendarsEmpty')}</option> : null}
                {calendarOptions.map((calendar) => (
                  <option key={calendar.id} value={calendar.id}>
                    {calendar.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field id="event-status" label={t('event.status')}>
              <Select
                id="event-status"
                value={status}
                onChange={(changeEvent) => setStatus(changeEvent.target.value as EventStatus)}
                disabled={saving}
              >
                {STATUS_OPTIONS.map((option) => (
                  <option key={option} value={option}>
                    {t(EVENT_STATUS_KEY[option])}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          {mode === 'edit' ? <p className="-mt-2 text-xs text-muted">{t('event.calendarNoEdit')}</p> : null}

          <Field id="event-title" label={t('event.title')} error={errors.title} required>
            <Input
              id="event-title"
              value={title}
              onChange={(changeEvent) => setTitle(changeEvent.target.value)}
              placeholder={t('event.titlePlaceholder')}
              maxLength={LIMITS.EVENT_TITLE_MAX}
              error={Boolean(errors.title)}
              aria-invalid={Boolean(errors.title) || undefined}
              aria-describedby={errors.title ? 'event-title-error' : undefined}
              disabled={saving}
              required
            />
          </Field>

          <div className="space-y-3 rounded-xl border border-line bg-panel-2/50 p-3 sm:p-4">
            <label className="inline-flex cursor-pointer items-center gap-2 text-sm font-medium text-ink">
              <input
                type="checkbox"
                className="h-4 w-4 cursor-pointer rounded accent-accent"
                checked={allDay}
                onChange={(changeEvent) => toggleAllDay(changeEvent.target.checked)}
                disabled={saving}
              />
              {t('event.allDay')}
            </label>

            {allDay ? (
              <div className="space-y-2">
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field id="event-start-date" label={t('event.startDate')} error={errors.startDate}>
                    <Input
                      id="event-start-date"
                      type="date"
                      value={startDate}
                      onChange={(changeEvent) => setStartDate(changeEvent.target.value)}
                      error={Boolean(errors.startDate || errors.endDate)}
                      disabled={saving}
                    />
                  </Field>
                  <Field id="event-end-date" label={t('event.endDate')} error={errors.endDate}>
                    <Input
                      id="event-end-date"
                      type="date"
                      value={endDate}
                      min={startDate ? addDaysToDate(startDate, 1) : undefined}
                      onChange={(changeEvent) => setEndDate(changeEvent.target.value)}
                      error={Boolean(errors.endDate)}
                      aria-invalid={Boolean(errors.endDate) || undefined}
                      aria-describedby={errors.endDate ? 'event-end-date-error' : 'event-end-date-hint'}
                      disabled={saving}
                    />
                  </Field>
                </div>
                <p id="event-end-date-hint" className="text-xs leading-relaxed text-muted">
                  {t('event.allDayHint')}
                </p>
              </div>
            ) : (
              <div className="grid gap-3 sm:grid-cols-2">
                <Field id="event-start-local" label={t('event.start')} error={errors.startAt}>
                  <Input
                    id="event-start-local"
                    type="datetime-local"
                    value={startLocal}
                    onChange={(changeEvent) => setStartLocal(changeEvent.target.value)}
                    error={Boolean(errors.startAt || errors.endLocal)}
                    disabled={saving}
                  />
                </Field>
                <Field id="event-end-local" label={t('event.end')} error={errors.endLocal ?? errors.endAt}>
                  <Input
                    id="event-end-local"
                    type="datetime-local"
                    value={endLocal}
                    onChange={(changeEvent) => setEndLocal(changeEvent.target.value)}
                    error={Boolean(errors.endAt || errors.endLocal)}
                    aria-invalid={Boolean(errors.endAt || errors.endLocal) || undefined}
                    aria-describedby={errors.endLocal || errors.endAt ? 'event-end-local-error' : undefined}
                    disabled={saving}
                  />
                </Field>
              </div>
            )}
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="event-location-text" label={t('event.locationText')} error={errors.locationText}>
              <Input
                id="event-location-text"
                value={locationText}
                onChange={(changeEvent) => setLocationText(changeEvent.target.value)}
                placeholder={t('event.locationPlaceholder')}
                maxLength={500}
                error={Boolean(errors.locationText)}
                disabled={saving}
              />
            </Field>
            <Field id="event-location-url" label={`${t('event.locationUrl')} (${t('common.optional')})`} error={errors.locationUrl}>
              <Input
                id="event-location-url"
                type="url"
                inputMode="url"
                value={locationUrl}
                onChange={(changeEvent) => setLocationUrl(changeEvent.target.value)}
                placeholder="https://maps.google.com/..."
                error={Boolean(errors.locationUrl)}
                aria-invalid={Boolean(errors.locationUrl) || undefined}
                aria-describedby={errors.locationUrl ? 'event-location-url-error' : undefined}
                disabled={saving}
              />
            </Field>
            <Field id="event-meeting-url" label={`${t('event.meetingUrl')} (${t('common.optional')})`} error={errors.meetingUrl}>
              <Input
                id="event-meeting-url"
                type="url"
                inputMode="url"
                value={meetingUrl}
                onChange={(changeEvent) => setMeetingUrl(changeEvent.target.value)}
                placeholder="https://meet.google.com/..."
                error={Boolean(errors.meetingUrl)}
                aria-invalid={Boolean(errors.meetingUrl) || undefined}
                aria-describedby={errors.meetingUrl ? 'event-meeting-url-error' : undefined}
                disabled={saving}
              />
            </Field>
            <Field id="event-visibility" label={t('event.visibility')} error={errors.visibilityOverride}>
              <Select
                id="event-visibility"
                value={visibilityOverride}
                onChange={(changeEvent) => setVisibilityOverride(changeEvent.target.value)}
                disabled={saving}
              >
                <option value="">{t('event.visibilityDefault')}</option>
                {VISIBILITY_OPTIONS.map((option) => (
                  <option key={option} value={option}>
                    {t(VISIBILITY_KEY[option])}
                  </option>
                ))}
              </Select>
            </Field>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <span className="block text-sm font-medium text-ink">
                {t('event.color')} <span className="font-normal text-muted">({t('common.optional')})</span>
              </span>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  id="event-color"
                  type="color"
                  value={color ?? selectedCalendar?.color ?? '#4f46e5'}
                  onChange={(changeEvent) => setColor(changeEvent.target.value)}
                  className={cn('h-9 w-12 rounded-md', !color && 'opacity-60')}
                  aria-label={t('event.color')}
                  disabled={saving}
                />
                {color ? (
                  <Button variant="ghost" size="sm" onClick={() => setColor(null)} disabled={saving}>
                    {t('event.useCalendarColor')}
                  </Button>
                ) : (
                  <span className="text-xs text-muted">{t('event.useCalendarColor')}</span>
                )}
              </div>
            </div>
            <Field id="event-description" label={`${t('event.description')} (${t('common.optional')})`} error={errors.description}>
              <Textarea
                id="event-description"
                value={description}
                onChange={(changeEvent) => setDescription(changeEvent.target.value)}
                placeholder={t('event.descriptionPlaceholder')}
                rows={2}
                className="min-h-[72px]"
                error={Boolean(errors.description)}
                disabled={saving}
              />
            </Field>
          </div>

          {mode === 'edit' && event ? (
            <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-sm">
              {event.locationUrl ? (
                <a
                  href={event.locationUrl}
                  target="_blank"
                  rel="noopener noreferrer nofollow"
                  className="inline-flex items-center gap-1 font-medium text-accent hover:underline"
                >
                  <ExternalLinkIcon className="h-3.5 w-3.5" />
                  {t('event.openLocation')}
                </a>
              ) : null}
              {event.meetingUrl ? (
                <a
                  href={event.meetingUrl}
                  target="_blank"
                  rel="noopener noreferrer nofollow"
                  className="inline-flex items-center gap-1 font-medium text-accent hover:underline"
                >
                  <ExternalLinkIcon className="h-3.5 w-3.5" />
                  {t('event.openMeeting')}
                </a>
              ) : null}
            </div>
          ) : null}

          {/* Phase 2: phạm vi sửa/xoá cho sự kiện lặp */}
          {mode === 'edit' && event?.isRecurring && event.occurrenceKey ? (
            <fieldset className="rounded-lg border border-line p-3">
              <legend className="px-1 text-sm font-medium text-ink">{L('Áp dụng thay đổi cho', 'Apply changes to')}</legend>
              <div className="flex flex-col gap-1.5 text-sm text-ink">
                {(['single', 'following', 'all'] as const).map((sc) => (
                  <label key={sc} className="flex items-center gap-2">
                    <input type="radio" name="edit-scope" checked={editScope === sc} onChange={() => setEditScope(sc)} disabled={saving || deleting} />
                    {sc === 'single' ? L('Chỉ lần này', 'This occurrence only') : sc === 'following' ? L('Lần này và các lần sau', 'This and following occurrences') : L('Tất cả các lần', 'All occurrences')}
                  </label>
                ))}
              </div>
              <p className="mt-1 text-xs text-muted">
                {editScope === 'all'
                  ? L('Đang sửa cả chuỗi: có thể đổi quy tắc lặp (RRULE) bên dưới. Thay đổi thời gian/quy tắc sẽ đặt lại các ngoại lệ của chuỗi.', 'Editing the whole series: you can change the RRULE below. Changing time/rule resets the series exceptions.')
                  : L('Đổi quy tắc lặp (RRULE) chỉ áp dụng khi chọn "Tất cả các lần".', 'Changing the RRULE only applies when "All occurrences" is selected.')}
              </p>
            </fieldset>
          ) : null}

          {/* Tạo sự kiện lặp (mode=create) hoặc sửa RRULE chuỗi đã tạo (mode=edit + phạm vi tất cả các lần) */}
          {mode === 'create' || (mode === 'edit' && event?.isRecurring && editScope === 'all') ? (
            <fieldset className="space-y-3 rounded-lg border border-line p-3">
              <legend className="px-1 text-sm font-medium text-ink">{mode === 'create' ? L('Lặp lại', 'Repeat') : L('Quy tắc lặp (RRULE)', 'Recurrence rule (RRULE)')}</legend>
              <div className="grid gap-3 sm:grid-cols-3">
                <Field id="event-rrule-freq" label={L('Tần suất', 'Frequency')}>
                  <Select id="event-rrule-freq" value={rruleFreq} onChange={(e) => { setRruleFreq(e.target.value as RruleFreq); setRruleDirty(true); }} disabled={saving}>
                    <option value="NONE">{mode === 'edit' ? L('Không lặp (chuyển thành sự kiện đơn)', 'Does not repeat (convert to single event)') : L('Không lặp', 'Does not repeat')}</option>
                    <option value="DAILY">{L('Hàng ngày', 'Daily')}</option>
                    <option value="WEEKLY">{L('Hàng tuần', 'Weekly')}</option>
                    <option value="MONTHLY">{L('Hàng tháng', 'Monthly')}</option>
                    <option value="YEARLY">{L('Hàng năm', 'Yearly')}</option>
                  </Select>
                </Field>
                {rruleFreq !== 'NONE' ? (
                  <>
                    <Field id="event-rrule-interval" label={L('Mỗi (khoảng)', 'Every')}>
                      <Input id="event-rrule-interval" type="number" min={1} max={100} value={rruleInterval} onChange={(e) => { setRruleInterval(Number(e.target.value)); setRruleDirty(true); }} disabled={saving} />
                    </Field>
                    <Field id="event-rrule-end" label={L('Kết thúc', 'Ends')}>
                      <Select id="event-rrule-end" value={rruleEnd} onChange={(e) => { setRruleEnd(e.target.value as typeof rruleEnd); setRruleDirty(true); }} disabled={saving}>
                        <option value="never">{L('Không bao giờ', 'Never')}</option>
                        <option value="count">{L('Sau số lần', 'After N times')}</option>
                        <option value="until">{L('Đến ngày', 'On date')}</option>
                      </Select>
                    </Field>
                  </>
                ) : null}
              </div>
              {rruleFreq === 'WEEKLY' ? (
                <div className="flex flex-wrap gap-2" role="group" aria-label={L('Các thứ trong tuần', 'Days of week')}>
                  {[
                    ['MO', 'T2', 'Mon'], ['TU', 'T3', 'Tue'], ['WE', 'T4', 'Wed'], ['TH', 'T5', 'Thu'], ['FR', 'T6', 'Fri'], ['SA', 'T7', 'Sat'], ['SU', 'CN', 'Sun'],
                  ].map(([code, vi, en]) => {
                    const on = rruleByDay.includes(code);
                    return (
                      <button
                        key={code}
                        type="button"
                        aria-pressed={on}
                        onClick={() => {
                          setRruleByDay((prev) => (on ? prev.filter((d) => d !== code) : [...prev, code]));
                          setRruleDirty(true);
                        }}
                        className={cn('rounded-lg border px-2.5 py-1 text-sm font-medium', on ? 'border-accent bg-accent text-accent-fg' : 'border-line bg-panel text-ink')}
                      >
                        {L(vi, en)}
                      </button>
                    );
                  })}
                </div>
              ) : null}
              {rruleFreq !== 'NONE' && rruleEnd === 'count' ? (
                <Field id="event-rrule-count" label={L('Số lần lặp', 'Number of occurrences')}>
                  <Input id="event-rrule-count" type="number" min={1} max={1000} value={rruleCount} onChange={(e) => { setRruleCount(Number(e.target.value)); setRruleDirty(true); }} className="max-w-[10rem]" disabled={saving} />
                </Field>
              ) : null}
              {rruleFreq !== 'NONE' && rruleEnd === 'until' ? (
                <Field id="event-rrule-until" label={L('Lặp đến hết ngày', 'Repeat until')}>
                  <Input id="event-rrule-until" type="date" value={rruleUntil} onChange={(e) => { setRruleUntil(e.target.value); setRruleDirty(true); }} className="max-w-[14rem]" disabled={saving} />
                </Field>
              ) : null}
              {rruleFreq !== 'NONE' ? <p className="text-xs text-muted">{L('Chuỗi lặp giữ đúng giờ địa phương kể cả khi đổi giờ mùa hè (DST).', 'Recurrence keeps the local wall-clock time across DST changes.')}</p> : null}
            </fieldset>
          ) : null}

          {/* Phase 2: người tham dự, nhắc nhở, RSVP */}
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="event-attendees" label={L('Người tham dự (email, cách nhau bởi dấu phẩy)', 'Attendees (emails, comma separated)')}>
              <Input
                id="event-attendees"
                value={attendeesText}
                onChange={(e) => setAttendeesText(e.target.value)}
                placeholder="an@example.com, bao@example.com"
                disabled={saving || (mode === 'edit' && !attendeesLoaded)}
              />
            </Field>
            <div className="space-y-1.5">
              <span className="block text-sm font-medium text-ink">{L('Nhắc nhở trước (cho bạn)', 'Remind me before')}</span>
              <div className="flex flex-wrap gap-3 text-sm text-ink">
                {[[1440, '1 ngày', '1 day'], [60, '1 giờ', '1 hour'], [15, '15 phút', '15 min'], [5, '5 phút', '5 min']].map(([min, vi, en]) => {
                  const on = reminderOffsets.includes(min as number);
                  return (
                    <label key={min} className="flex items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={on}
                        disabled={saving || (mode === 'edit' && !attendeesLoaded)}
                        onChange={(e) => setReminderOffsets((prev) => (e.target.checked ? Array.from(new Set([...prev, min as number])) : prev.filter((x) => x !== min)))}
                      />
                      {L(vi as string, en as string)}
                    </label>
                  );
                })}
              </div>
              {mode === 'edit' ? <p className="text-xs text-muted">{L('Mốc nhắc tuỳ chỉnh khác (nếu có) được giữ nguyên khi không đổi lựa chọn này.', 'Other custom reminder offsets (if any) are kept when these checkboxes stay untouched.')}</p> : null}
            </div>
          </div>

          {mode === 'edit' && event && rsvpState !== 'NONE' ? (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-line p-3">
              <span className="text-sm font-medium text-ink">{L('Trả lời lời mời:', 'Your RSVP:')}</span>
              {([
                ['ACCEPTED', 'Tham gia', 'Going'],
                ['TENTATIVE', 'Có thể', 'Maybe'],
                ['DECLINED', 'Từ chối', 'Decline'],
              ] as const).map(([val, vi, en]) => (
                <Button
                  key={val}
                  size="sm"
                  variant={rsvpState === val ? 'primary' : 'outline'}
                  loading={rsvpBusy && rsvpState !== val ? false : rsvpBusy}
                  disabled={rsvpBusy}
                  onClick={() =>
                    void (async () => {
                      setRsvpBusy(true);
                      try {
                        await api.post(`/events/${event.id}/rsvp`, { response: val });
                        setRsvpState(val);
                        showToast(L('Đã ghi nhận câu trả lời của bạn.', 'Your response was saved.'), 'success');
                      } catch (err) {
                        showToast(describeError(err, (k) => k), 'error');
                      } finally {
                        setRsvpBusy(false);
                      }
                    })()
                  }
                >
                  {L(vi, en)}
                </Button>
              ))}
            </div>
          ) : null}
        </form>
      </Modal>

      <ConfirmDialog
        open={confirmDelete}
        title={t('event.delete')}
        message={t('event.deleteConfirm')}
        confirmLabel={t('event.delete')}
        danger
        loading={deleting}
        error={deleteError}
        onConfirm={() => void onDelete()}
        onCancel={() => {
          if (!deleting) {
            setConfirmDelete(false);
            setDeleteError(null);
          }
        }}
      />
    </>
  );
}