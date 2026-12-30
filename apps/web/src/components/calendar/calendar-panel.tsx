'use client';

import { useMemo, useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { COMMON_TIMEZONES, LIMITS } from '@cadence/shared';
import { api, describeError } from '@/lib/api';
import { fieldErrorMap } from '@/lib/form-errors';
import { useI18n } from '@/lib/i18n';
import { ROLE_BADGE, ROLE_KEY, VISIBILITY_KEY } from '@/lib/labels';
import { queryKeys } from '@/lib/query';
import type { Calendar, Visibility } from '@/lib/types';
import { PencilIcon, PlusIcon, TrashIcon } from '@/components/icons';
import { ShareModal } from '@/components/share-modal';
import { useToast } from '@/components/toast';
import {
  Alert,
  Badge,
  Button,
  ConfirmDialog,
  Field,
  IconButton,
  Input,
  Modal,
  Select,
  Skeleton,
  checkboxClass,
} from '@/components/ui';

const VISIBILITY_OPTIONS: Visibility[] = ['FULL_DETAILS', 'BUSY_ONLY', 'PRIVATE'];

type PanelDialog =
  | { kind: 'create' }
  | { kind: 'edit'; calendar: Calendar }
  | { kind: 'delete'; calendar: Calendar }
  | null;

function CalendarFormDialog({
  mode,
  calendar,
  defaultTimezone,
  onClose,
}: {
  mode: 'create' | 'edit';
  calendar: Calendar | null;
  defaultTimezone: string;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [name, setName] = useState(calendar?.name ?? '');
  const [color, setColor] = useState(calendar?.color ?? '#4f46e5');
  const [timezone, setTimezone] = useState(calendar?.timezone ?? defaultTimezone);
  const [visibility, setVisibility] = useState<Visibility>(calendar?.defaultVisibility ?? 'FULL_DETAILS');
  const [nameError, setNameError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const timezones = useMemo(() => {
    const list = [...COMMON_TIMEZONES];
    if (!list.includes(timezone)) list.unshift(timezone);
    return list;
  }, [timezone]);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setNameError(t('calendar.calendarNameRequired'));
      return;
    }
    setNameError(null);
    setFormError(null);
    setSaving(true);
    try {
      const body = { name: trimmed, color, timezone, defaultVisibility: visibility };
      if (mode === 'create') {
        await api.post<Calendar>('/calendars', body);
        showToast(t('calendar.calendarCreated'));
      } else if (calendar) {
        await api.patch<Calendar>(`/calendars/${calendar.id}`, body);
        showToast(t('calendar.calendarUpdated'));
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.calendars }),
        queryClient.invalidateQueries({ queryKey: queryKeys.events }),
      ]);
      onClose();
    } catch (err) {
      const mapped = fieldErrorMap(err, t, ['name', 'color', 'timezone', 'defaultVisibility']);
      setNameError(mapped.name ?? null);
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
      title={mode === 'create' ? t('calendar.createCalendarTitle') : t('calendar.editCalendarTitle')}
      size="sm"
      footer={
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" type="submit" form="calendar-form" loading={saving}>
            {mode === 'create' ? t('calendar.createCalendar') : t('calendar.saveCalendar')}
          </Button>
        </div>
      }
    >
      <form id="calendar-form" onSubmit={onSubmit} noValidate className="space-y-4">
        {formError ? <Alert variant="error">{formError}</Alert> : null}
        <Field id="calendar-name" label={t('calendar.calendarName')} error={nameError} required>
          <Input
            id="calendar-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder={t('calendar.calendarNamePlaceholder')}
            maxLength={LIMITS.CALENDAR_NAME_MAX}
            error={Boolean(nameError)}
            aria-invalid={Boolean(nameError) || undefined}
            aria-describedby={nameError ? 'calendar-name-error' : undefined}
            disabled={saving}
            required
          />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <label htmlFor="calendar-color" className="block text-sm font-medium text-ink">
              {t('calendar.calendarColor')}
            </label>
            <input
              id="calendar-color"
              type="color"
              value={color}
              onChange={(event) => setColor(event.target.value)}
              className="block h-9 w-14 rounded-md"
              disabled={saving}
            />
          </div>
          <Field id="calendar-timezone" label={t('calendar.calendarTimezone')}>
            <Select
              id="calendar-timezone"
              value={timezone}
              onChange={(event) => setTimezone(event.target.value)}
              disabled={saving}
            >
              {timezones.map((zone) => (
                <option key={zone} value={zone}>
                  {zone}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <Field
          id="calendar-visibility"
          label={t('calendar.defaultVisibility')}
          hint={t('calendar.defaultVisibilityHint')}
        >
          <Select
            id="calendar-visibility"
            value={visibility}
            onChange={(event) => setVisibility(event.target.value as Visibility)}
            disabled={saving}
            aria-describedby="calendar-visibility-hint"
          >
            {VISIBILITY_OPTIONS.map((option) => (
              <option key={option} value={option}>
                {t(VISIBILITY_KEY[option])}
              </option>
            ))}
          </Select>
        </Field>
      </form>
    </Modal>
  );
}

export function CalendarPanel({
  calendars,
  isLoading,
  error,
  onRetry,
  hiddenIds,
  onToggleVisible,
  defaultTimezone,
}: {
  calendars: Calendar[];
  isLoading: boolean;
  error: unknown;
  onRetry: () => void;
  hiddenIds: Set<string>;
  onToggleVisible: (id: string) => void;
  defaultTimezone: string;
}) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [dialog, setDialog] = useState<PanelDialog>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [shareCalendar, setShareCalendar] = useState<Calendar | null>(null);

  const sorted = useMemo(
    () =>
      calendars.slice().sort((a, b) => {
        if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1;
        return a.name.localeCompare(b.name, 'vi', { sensitivity: 'base' });
      }),
    [calendars],
  );

  async function confirmDelete() {
    if (!dialog || dialog.kind !== 'delete') return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await api.del(`/calendars/${dialog.calendar.id}`);
      showToast(t('calendar.calendarDeleted'));
      setDialog(null);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.calendars }),
        queryClient.invalidateQueries({ queryKey: queryKeys.events }),
      ]);
    } catch (err) {
      setDeleteError(describeError(err, t));
    } finally {
      setDeleting(false);
    }
  }

  return (
    <section className="card p-4" aria-labelledby="calendars-heading">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 id="calendars-heading" className="text-sm font-semibold text-ink">
          {t('calendar.calendarsHeading')}
        </h2>
        <Button variant="secondary" size="sm" onClick={() => setDialog({ kind: 'create' })}>
          <PlusIcon className="h-3.5 w-3.5" />
          {t('calendar.addCalendar')}
        </Button>
      </div>

      {isLoading ? (
        <div className="space-y-2" role="status" aria-live="polite">
          <span className="sr-only">{t('common.loading')}</span>
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-16 w-full" />
          ))}
        </div>
      ) : error ? (
        <Alert
          variant="error"
          action={
            <Button size="sm" variant="secondary" onClick={onRetry}>
              {t('common.retry')}
            </Button>
          }
        >
          {t('calendar.calendarsLoadError')}
        </Alert>
      ) : sorted.length === 0 ? (
        <p className="rounded-lg border border-dashed border-line px-3 py-5 text-center text-sm text-muted">
          {t('calendar.calendarsEmpty')}
        </p>
      ) : (
        <ul className="space-y-2" aria-label={t('calendar.manageCalendarsLabel')}>
          {sorted.map((calendar) => {
            const visible = !hiddenIds.has(calendar.id);
            return (
              <li key={calendar.id} className="rounded-xl border border-line bg-panel-2/40 p-2.5">
                <div className="flex items-start gap-2">
                  <input
                    type="checkbox"
                    className={`${checkboxClass} mt-1`}
                    checked={visible}
                    onChange={() => onToggleVisible(calendar.id)}
                    aria-label={t('calendar.showCalendar', { name: calendar.name })}
                  />
                  <span
                    className="mt-1.5 h-3 w-3 shrink-0 rounded-full border border-line"
                    style={{ backgroundColor: calendar.color }}
                    aria-hidden="true"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-ink" title={calendar.name}>
                      {calendar.name}
                    </p>
                    <div className="mt-1 flex flex-wrap gap-1">
                      <Badge variant={ROLE_BADGE[calendar.role]}>{t(ROLE_KEY[calendar.role])}</Badge>
                      <Badge variant="neutral" title={t('calendar.defaultVisibility')}>
                        {t(VISIBILITY_KEY[calendar.defaultVisibility])}
                      </Badge>
                      {calendar.isDefault ? <Badge variant="accent">{t('calendar.default')}</Badge> : null}
                      {!visible ? <Badge variant="neutral">{t('calendar.hidden')}</Badge> : null}
                    </div>
                  </div>
                  {calendar.role === 'OWNER' ? (
                    <div className="flex shrink-0 items-center">
                      <Button variant="ghost" size="sm" onClick={() => setShareCalendar(calendar)}>
                        {t('nav.notes') === 'Ghi chú' ? 'Chia sẻ' : 'Share'}
                      </Button>
                      <IconButton
                        label={t('calendar.editCalendar', { name: calendar.name })}
                        onClick={() => setDialog({ kind: 'edit', calendar })}
                      >
                        <PencilIcon className="h-3.5 w-3.5" />
                      </IconButton>
                      <IconButton
                        label={t('calendar.deleteCalendar', { name: calendar.name })}
                        onClick={() => {
                          setDeleteError(null);
                          setDialog({ kind: 'delete', calendar });
                        }}
                        className="hover:text-red-600 dark:hover:text-red-400"
                      >
                        <TrashIcon className="h-3.5 w-3.5" />
                      </IconButton>
                    </div>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {shareCalendar ? (
        <ShareModal
          open
          onClose={() => setShareCalendar(null)}
          type="calendars"
          resourceId={shareCalendar.id}
          resourceName={shareCalendar.name}
          onChanged={() => {
            void queryClient.invalidateQueries({ queryKey: queryKeys.calendars });
            void queryClient.invalidateQueries({ queryKey: queryKeys.events });
          }}
        />
      ) : null}

      {dialog?.kind === 'create' ? (
        <CalendarFormDialog
          key="create"
          mode="create"
          calendar={null}
          defaultTimezone={defaultTimezone}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog?.kind === 'edit' ? (
        <CalendarFormDialog
          key={`edit-${dialog.calendar.id}`}
          mode="edit"
          calendar={dialog.calendar}
          defaultTimezone={defaultTimezone}
          onClose={() => setDialog(null)}
        />
      ) : null}

      <ConfirmDialog
        open={dialog?.kind === 'delete'}
        title={t('calendar.deleteCalendarTitle')}
        message={dialog?.kind === 'delete' ? t('calendar.deleteCalendarConfirm', { name: dialog.calendar.name }) : undefined}
        confirmLabel={t('common.delete')}
        danger
        loading={deleting}
        error={deleteError}
        onConfirm={() => void confirmDelete()}
        onCancel={() => {
          if (!deleting) {
            setDialog(null);
            setDeleteError(null);
          }
        }}
      />
    </section>
  );
}