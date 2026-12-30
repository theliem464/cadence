'use client';

import { useCallback, useMemo, useRef, useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import FullCalendar from '@fullcalendar/react';
import dayGridPlugin from '@fullcalendar/daygrid';
import timeGridPlugin from '@fullcalendar/timegrid';
import listPlugin from '@fullcalendar/list';
import multimonthPlugin from '@fullcalendar/multimonth';
import interactionPlugin from '@fullcalendar/interaction';
import viLocale from '@fullcalendar/core/locales/vi';
import enGbLocale from '@fullcalendar/core/locales/en-gb';
import type {
  DatesSetArg,
  DateSelectArg,
  EventApi,
  EventClickArg,
  EventContentArg,
  EventDropArg,
  EventInput,
} from '@fullcalendar/core';
import type { DateClickArg } from '@fullcalendar/interaction';
import type { TranslationKey } from '@/i18n/vi';
import { api, describeError } from '@/lib/api';
import { addDaysToDate, daysBetweenDates, formatDateTime, pickTextColor } from '@/lib/format';
import {
  computeEventRange,
  dateInputValue,
  dateTimeInputValue,
  isFullEvent,
} from '@/lib/calendar';
import { preferencesOf, useMe } from '@/lib/hooks';
import { useI18n } from '@/lib/i18n';
import { queryKeys } from '@/lib/query';
import type { ApiEvent, Calendar, FullEvent } from '@/lib/types';
import { ChevronLeftIcon, ChevronRightIcon, PlusIcon } from '@/components/icons';
import { Alert, Button, IconButton, Spinner, cn } from '@/components/ui';
import { useToast } from '@/components/toast';
import { CalendarPanel } from './calendar-panel';
import { EventModal, defaultSeed, type EventDraftSeed } from './event-modal';

type ViewKey = 'dayGridMonth' | 'timeGridWeek' | 'timeGridDay' | 'multiMonthYear' | 'listWeek';

const VIEW_OPTIONS: Array<{ key: ViewKey; labelKey: TranslationKey }> = [
  { key: 'dayGridMonth', labelKey: 'calendar.view.month' },
  { key: 'timeGridWeek', labelKey: 'calendar.view.week' },
  { key: 'timeGridDay', labelKey: 'calendar.view.day' },
  { key: 'multiMonthYear', labelKey: 'calendar.view.year' },
  { key: 'listWeek', labelKey: 'calendar.view.list' },
];

type ModalState = { mode: 'create'; seed: EventDraftSeed } | { mode: 'edit'; event: FullEvent } | null;

const DATE_SELECT_DEDUPE_MS = 350;

export function CalendarView() {
  const { t, locale } = useI18n();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const meQuery = useMe();
  const prefs = preferencesOf(meQuery.data);

  const calendarRef = useRef<FullCalendar>(null);
  const lastOpenRef = useRef(0);

  const [title, setTitle] = useState('');
  const [activeView, setActiveView] = useState<ViewKey>('dayGridMonth');
  const [range, setRange] = useState<{ from: string; to: string } | null>(null);
  const [hiddenIds, setHiddenIds] = useState<Set<string>>(new Set());
  const [modal, setModal] = useState<ModalState>(null);

  const calendarsQuery = useQuery({
    queryKey: queryKeys.calendars,
    queryFn: () => api.get<{ items: Calendar[] }>('/calendars'),
  });
  const calendars = useMemo(() => calendarsQuery.data?.items ?? [], [calendarsQuery.data]);
  const calendarById = useMemo(() => new Map(calendars.map((calendar) => [calendar.id, calendar])), [calendars]);

  const visibleIds = useMemo(
    () => calendars.filter((calendar) => !hiddenIds.has(calendar.id)).map((calendar) => calendar.id),
    [calendars, hiddenIds],
  );
  const calendarIdsParam = visibleIds.join(',');
  const eventsEnabled = Boolean(range) && calendarsQuery.isSuccess && visibleIds.length > 0;

  const eventsQuery = useQuery({
    queryKey: queryKeys.eventRange(range?.from ?? '', range?.to ?? '', calendarIdsParam),
    queryFn: () =>
      api.get<{ items: ApiEvent[] }>('/events', {
        query: {
          from: range?.from,
          to: range?.to,
          tz: prefs.timezone,
          calendarIds: calendarIdsParam,
        },
      }),
    enabled: eventsEnabled,
    placeholderData: keepPreviousData,
  });

  const fcEvents = useMemo<EventInput[]>(() => {
    const items = eventsQuery.data?.items ?? [];
    const out: EventInput[] = [];
    items.forEach((item, index) => {
      if (isFullEvent(item)) {
        const calendar = calendarById.get(item.calendarId);
        const color = item.color ?? calendar?.color ?? '#4f46e5';
        const start = item.isAllDay ? (item.startDate ?? undefined) : (item.startAt ?? undefined);
        const end = item.isAllDay ? (item.endDate ?? undefined) : (item.endAt ?? undefined);
        const canEditThis = calendar?.role === 'OWNER' || calendar?.role === 'EDITOR';
        out.push({
          id: `event-${item.id}`,
          // Ở chế độ danh sách FullCalendar tự vẽ tiêu đề, nên ghép hậu tố "Lặp (sắp có)" vào title;
          // các chế độ khác dùng eventContent để vẽ badge riêng với tiêu đề gốc.
          title: item.isRecurring ? `${item.title} · ${t('calendar.recurringBadge')}` : item.title,
          start,
          end,
          allDay: item.isAllDay,
          backgroundColor: color,
          borderColor: color,
          textColor: pickTextColor(color),
          editable: canEditThis,
          startEditable: canEditThis,
          durationEditable: canEditThis,
          extendedProps: { kind: 'full', event: item, color },
        });
      } else {
        const start = item.isAllDay ? (item.startDate ?? undefined) : (item.startAt ?? undefined);
        const end = item.isAllDay ? (item.endDate ?? undefined) : (item.endAt ?? undefined);
        out.push({
          id: `busy-${index}-${start ?? ''}`,
          title: t('calendar.busy'),
          start,
          end,
          allDay: item.isAllDay,
          editable: false,
          startEditable: false,
          durationEditable: false,
          classNames: ['fc-busy-event'],
          backgroundColor: 'transparent',
          borderColor: 'transparent',
          extendedProps: { kind: 'busy' },
        });
      }
    });
    return out;
  }, [eventsQuery.data, calendarById, t]);

  const handleDatesSet = useCallback((info: DatesSetArg) => {
    setTitle(info.view.title);
    setActiveView(info.view.type as ViewKey);
    const next = computeEventRange(info.view.currentStart, info.view.currentEnd);
    setRange((prev) => (prev && prev.from === next.from && prev.to === next.to ? prev : next));
  }, []);

  function getApi() {
    return calendarRef.current?.getApi() ?? null;
  }

  const openCreate = useCallback((seed: EventDraftSeed) => {
    // select và dateClick có thể cùng kích hoạt cho một cú nhấp → chỉ mở một lần.
    const now = Date.now();
    if (now - lastOpenRef.current < DATE_SELECT_DEDUPE_MS) return;
    lastOpenRef.current = now;
    setModal({ mode: 'create', seed });
  }, []);

  function handleSelect(info: DateSelectArg) {
    if (info.allDay) {
      const startDate = dateInputValue(info.start);
      let endDate = dateInputValue(info.end);
      if (daysBetweenDates(startDate, endDate) < 1) endDate = addDaysToDate(startDate, 1);
      openCreate({ isAllDay: true, startDate, endDate });
    } else {
      const start = info.start;
      const end = info.end.getTime() > start.getTime() ? info.end : new Date(start.getTime() + 3_600_000);
      openCreate({ isAllDay: false, startLocal: dateTimeInputValue(start), endLocal: dateTimeInputValue(end) });
    }
    info.view.calendar.unselect();
  }

  function handleDateClick(info: DateClickArg) {
    if (info.allDay) {
      const startDate = dateInputValue(info.date);
      openCreate({ isAllDay: true, startDate, endDate: addDaysToDate(startDate, 1) });
    } else {
      const start = info.date;
      openCreate({
        isAllDay: false,
        startLocal: dateTimeInputValue(start),
        endLocal: dateTimeInputValue(new Date(start.getTime() + 3_600_000)),
      });
    }
  }

  function handleEventClick(info: EventClickArg) {
    const kind = info.event.extendedProps.kind as string | undefined;
    if (kind !== 'full') {
      info.jsEvent.preventDefault();
      return;
    }
    const event = info.event.extendedProps.event as FullEvent | undefined;
    if (event) setModal({ mode: 'edit', event });
  }

  /** Kéo-thả / đổi độ dài sự kiện trên lưới → PATCH thời gian (sự kiện lặp chỉ sửa lần này: scope=single). */
  async function handleEventTimeChange(info: EventDropArg | { event: EventApi; revert: () => void }) {
    const ev = info.event.extendedProps.event as FullEvent | undefined;
    const start = info.event.start;
    if (!ev || !start) {
      info.revert();
      return;
    }
    const allDay = info.event.allDay;
    if (allDay !== ev.isAllDay) {
      info.revert();
      showToast(
        locale === 'en'
          ? 'Dragging between all-day and timed rows is not supported yet. Edit the event to switch type.'
          : 'Chưa hỗ trợ kéo giữa hàng cả ngày và khung giờ. Hãy mở sự kiện để đổi loại.',
        'info',
      );
      return;
    }
    let body: Record<string, unknown>;
    if (allDay) {
      const startDate = dateInputValue(start);
      const endCal = info.event.end;
      const endDate = endCal ? dateInputValue(endCal) : addDaysToDate(startDate, 1);
      if (endDate <= startDate) {
        info.revert();
        return;
      }
      body = { startDate, endDate };
    } else {
      const endCal = info.event.end ?? new Date(start.getTime() + 60 * 60 * 1000);
      if (endCal.getTime() <= start.getTime()) {
        info.revert();
        return;
      }
      body = { startAt: start.toISOString(), endAt: endCal.toISOString() };
    }
    const query = ev.isRecurring && ev.occurrenceKey ? `?scope=single&occurrence=${encodeURIComponent(ev.occurrenceKey)}` : '';
    try {
      await api.patch(`/events/${ev.id}${query}`, body);
      showToast(
        ev.isRecurring
          ? locale === 'en'
            ? 'This occurrence was moved (only this occurrence changed).'
            : 'Đã dời lần lặp này (chỉ lần này thay đổi).'
          : locale === 'en'
            ? 'Event time updated.'
            : 'Đã cập nhật thời gian sự kiện.',
        'success',
      );
      await queryClient.invalidateQueries({ queryKey: queryKeys.events });
    } catch (err) {
      info.revert();
      showToast(describeError(err, t), 'error');
    }
  }

  function renderEventContent(arg: EventContentArg) {
    const kind = arg.event.extendedProps.kind as string | undefined;
    if (kind === 'busy') {
      return (
        <div className="fc-event-main-frame">
          <div className="fc-event-title-container">
            <div className="fc-event-title fc-sticky">{t('calendar.busy')}</div>
          </div>
        </div>
      );
    }
    const event = arg.event.extendedProps.event as FullEvent | undefined;
    const rawTitle = event?.title ?? arg.event.title;
    return (
      <div className="fc-event-main-frame">
        <div className="fc-event-title-container">
          <div className="fc-event-title fc-sticky">
            {arg.timeText ? <span className="mr-1 font-semibold opacity-90">{arg.timeText}</span> : null}
            {rawTitle}
            {event?.isRecurring ? <span className="fc-recurring-badge">{t('calendar.recurringBadge')}</span> : null}
          </div>
        </div>
      </div>
    );
  }

  function toggleCalendarVisible(id: string) {
    setHiddenIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const allHidden = calendarsQuery.isSuccess && calendars.length > 0 && visibleIds.length === 0;
  const editingEvent =
    modal?.mode === 'edit'
      ? ((eventsQuery.data?.items ?? []).find(
          (item): item is FullEvent => isFullEvent(item) && item.id === modal.event.id,
        ) ?? modal.event)
      : undefined;

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl font-bold tracking-tight text-ink sm:text-2xl">{t('calendar.title')}</h1>
          <p className="mt-0.5 hidden text-xs text-muted sm:block">{t('calendar.gridHint')}</p>
        </div>
      </header>

      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_20rem]">
        <section className="min-w-0 space-y-3" aria-label={t('calendar.title')}>
          {/* Thanh điều khiển */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5">
              <Button variant="secondary" size="sm" onClick={() => getApi()?.today()}>
                {t('calendar.today')}
              </Button>
              <IconButton
                label={t('calendar.prev')}
                variant="secondary"
                size="icon"
                onClick={() => getApi()?.prev()}
              >
                <ChevronLeftIcon className="h-4 w-4" />
              </IconButton>
              <IconButton
                label={t('calendar.next')}
                variant="secondary"
                size="icon"
                onClick={() => getApi()?.next()}
              >
                <ChevronRightIcon className="h-4 w-4" />
              </IconButton>
              <h2 className="ml-1 min-w-0 truncate text-sm font-semibold capitalize text-ink sm:text-base" aria-live="polite">
                {title}
              </h2>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div
                className="flex rounded-lg border border-line bg-panel p-0.5"
                role="group"
                aria-label={t('calendar.viewsLabel')}
              >
                {VIEW_OPTIONS.map((view) => {
                  const active = activeView === view.key;
                  return (
                    <button
                      key={view.key}
                      type="button"
                      aria-pressed={active}
                      onClick={() => getApi()?.changeView(view.key)}
                      className={cn(
                        'rounded-md px-2 py-1.5 text-xs font-medium transition-colors sm:px-2.5 sm:text-sm',
                        active ? 'bg-accent text-accent-fg shadow-sm' : 'text-muted hover:text-ink',
                      )}
                    >
                      {t(view.labelKey)}
                    </button>
                  );
                })}
              </div>
              <Button variant="primary" size="sm" onClick={() => setModal({ mode: 'create', seed: defaultSeed() })}>
                <PlusIcon className="h-4 w-4" />
                {t('calendar.addEvent')}
              </Button>
            </div>
          </div>

          {eventsQuery.isError ? (
            <Alert
              variant="error"
              title={t('calendar.loadError')}
              action={
                <Button size="sm" variant="secondary" onClick={() => void eventsQuery.refetch()}>
                  {t('common.retry')}
                </Button>
              }
            >
              {describeError(eventsQuery.error, t)}
            </Alert>
          ) : null}

          {allHidden ? <Alert variant="info">{t('calendar.noVisibleCalendars')}</Alert> : null}

          <div className="card relative p-1.5 sm:p-3">
            {eventsQuery.isFetching ? (
              <div
                className="absolute right-3 top-3 z-10 inline-flex items-center gap-1.5 rounded-full border border-line bg-panel px-2.5 py-1 text-xs text-muted shadow-sm"
                role="status"
                aria-live="polite"
              >
                <Spinner className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">{t('calendar.eventsLoading')}</span>
                <span className="sr-only sm:hidden">{t('calendar.eventsLoading')}</span>
              </div>
            ) : null}
            <div className="h-[68vh] min-h-[520px] xl:h-[calc(100vh-14rem)] xl:min-h-[560px]">
              <FullCalendar
                ref={calendarRef}
                plugins={[dayGridPlugin, timeGridPlugin, listPlugin, multimonthPlugin, interactionPlugin]}
                initialView="dayGridMonth"
                headerToolbar={false}
                footerToolbar={false}
                locales={[viLocale, enGbLocale]}
                locale={locale === 'en' ? 'en-gb' : 'vi'}
                firstDay={prefs.weekStart === 'Sun' ? 0 : 1}
                timeZone="local"
                height="100%"
                expandRows
                nowIndicator
                fixedWeekCount={false}
                dayMaxEvents={3}
                multiMonthMaxColumns={3}
                selectable
                selectMirror
                editable
                eventStartEditable
                eventDurationEditable
                eventDrop={(info) => void handleEventTimeChange(info)}
                eventResize={(info) => void handleEventTimeChange(info)}
                events={fcEvents}
                eventClick={handleEventClick}
                select={handleSelect}
                dateClick={handleDateClick}
                datesSet={handleDatesSet}
                eventContent={renderEventContent}
                eventDisplay="block"
              />
            </div>
          </div>

          {eventsQuery.data && eventsQuery.data.items.some((item) => isFullEvent(item) && item.isRecurring) ? (
            <p className="text-xs text-muted">{t('event.recurringNotice')}</p>
          ) : null}
        </section>

        <CalendarPanel
          calendars={calendars}
          isLoading={calendarsQuery.isLoading}
          error={calendarsQuery.error}
          onRetry={() => void calendarsQuery.refetch()}
          hiddenIds={hiddenIds}
          onToggleVisible={toggleCalendarVisible}
          defaultTimezone={prefs.timezone}
        />
      </div>

      {/* Danh sách sự kiện đầy đủ đang hiển thị (dùng cho trình đọc màn hình) */}
      {eventsQuery.data && eventsQuery.data.items.length > 0 ? (
        <p className="sr-only" aria-live="polite">
          {eventsQuery.data.items
            .filter(isFullEvent)
            .map((event) =>
              formatDateTime(event.isAllDay ? `${event.startDate ?? ''}T00:00:00` : (event.startAt ?? ''), {
                timezone: prefs.timezone,
                dateFormat: prefs.dateFormat,
                timeFormat: prefs.timeFormat,
                locale,
              }) + ` ${event.title}`,
            )
            .join('; ')}
        </p>
      ) : null}

      {modal?.mode === 'create' ? (
        <EventModal
          key={`create-${modal.seed.startLocal ?? modal.seed.startDate ?? ''}`}
          mode="create"
          seed={modal.seed}
          calendars={calendars}
          defaultTimezone={prefs.timezone}
          onClose={() => setModal(null)}
        />
      ) : null}
      {modal?.mode === 'edit' && editingEvent ? (
        <EventModal
          key={`edit-${editingEvent.id}`}
          mode="edit"
          event={editingEvent}
          calendars={calendars}
          defaultTimezone={prefs.timezone}
          onClose={() => setModal(null)}
        />
      ) : null}
    </div>
  );
}