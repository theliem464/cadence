'use client';

import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { COMMON_TIMEZONES, LIMITS } from '@cadence/shared';
import type { TranslationKey } from '@/i18n/vi';
import { api, describeError } from '@/lib/api';
import { parseReminderOffsets } from '@/lib/format';
import { fieldErrorMap } from '@/lib/form-errors';
import { preferencesOf, useMe } from '@/lib/hooks';
import { useI18n } from '@/lib/i18n';
import { useL } from '@/lib/p2';
import { queryKeys } from '@/lib/query';
import { useTheme } from '@/lib/theme';
import type {
  DateFormat,
  Locale,
  MeResponse,
  Preferences,
  ThemeMode,
  TimeFormat,
  WeekStart,
} from '@/lib/types';
import { useToast } from '@/components/toast';
import { Alert, Badge, Button, Field, Input, PageSpinner, Select, buttonClasses, cn } from '@/components/ui';
import { DangerSection, LoginLogsSection, SessionsSection } from './settings-security';
import { SettingsPhase2 } from './settings-phase2';
import { SettingsPhase3 } from './settings-phase3';

const SECTION_LINKS: Array<{ id: string; labelKey: TranslationKey }> = [
  { id: 'profile', labelKey: 'settings.profile.title' },
  { id: 'password', labelKey: 'settings.password.title' },
  { id: 'preferences', labelKey: 'settings.prefs.title' },
  { id: 'sessions', labelKey: 'settings.sessions.title' },
  { id: 'logs', labelKey: 'settings.logs.title' },
  { id: 'danger', labelKey: 'settings.danger.title' },
];

function Section({
  id,
  title,
  description,
  danger = false,
  children,
}: {
  id: string;
  title: string;
  description?: string;
  danger?: boolean;
  children: ReactNode;
}) {
  return (
    <section
      id={id}
      aria-labelledby={`${id}-title`}
      className={cn('card scroll-mt-20 p-5 sm:p-6', danger && 'border-red-200 dark:border-red-900/60')}
    >
      <h2 id={`${id}-title`} className={cn('text-base font-semibold', danger ? 'text-red-700 dark:text-red-300' : 'text-ink')}>
        {title}
      </h2>
      {description ? <p className="mt-1 text-sm leading-relaxed text-muted">{description}</p> : null}
      <div className="mt-4">{children}</div>
    </section>
  );
}

// ------------------------------------------------------------------ Hồ sơ
function ProfileSection({ me }: { me: MeResponse }) {
  const { t } = useI18n();
  const L = useL();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const user = me.user;

  const [displayName, setDisplayName] = useState(user.displayName);
  const [nameError, setNameError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [avatarError, setAvatarError] = useState<string | null>(null);

  async function onAvatarSelected(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setAvatarError(null);
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type)) {
      setAvatarError(L('Chỉ hỗ trợ ảnh PNG, JPEG, WebP hoặc GIF.', 'Only PNG, JPEG, WebP or GIF images are supported.'));
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setAvatarError(L('Ảnh đại diện tối đa 5 MB.', 'Avatar image must be 5 MB or smaller.'));
      return;
    }
    setAvatarBusy(true);
    try {
      const pre = await api.post<{ key: string; uploadUrl: string; headers: Record<string, string> }>('/me/avatar/presign', {
        fileName: file.name || 'avatar',
        mimeType: file.type,
        sizeBytes: file.size,
      });
      const put = await fetch(pre.uploadUrl, { method: 'PUT', headers: pre.headers, body: file });
      if (!put.ok) throw new Error('UPLOAD_FAILED');
      await api.post('/me/avatar/complete', { key: pre.key });
      await queryClient.invalidateQueries({ queryKey: queryKeys.me });
      showToast(L('Đã cập nhật ảnh đại diện.', 'Avatar updated.'), 'success');
    } catch (err) {
      setAvatarError(describeError(err, t));
    } finally {
      setAvatarBusy(false);
    }
  }

  async function removeAvatar() {
    setAvatarError(null);
    setAvatarBusy(true);
    try {
      await api.del('/me/avatar');
      await queryClient.invalidateQueries({ queryKey: queryKeys.me });
      showToast(L('Đã xóa ảnh đại diện.', 'Avatar removed.'), 'success');
    } catch (err) {
      setAvatarError(describeError(err, t));
    } finally {
      setAvatarBusy(false);
    }
  }

  // Nếu dữ liệu /me tải lại với người dùng khác (hiếm), đồng bộ lại ô nhập.
  const lastUserIdRef = useRef(user.id);
  useEffect(() => {
    if (lastUserIdRef.current !== user.id) {
      lastUserIdRef.current = user.id;
      setDisplayName(user.displayName);
    }
  }, [user.id, user.displayName]);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = displayName.trim();
    if (!trimmed) {
      setNameError(t('settings.profile.nameRequired'));
      return;
    }
    if (trimmed.length > LIMITS.DISPLAY_NAME_MAX) {
      setNameError(t('settings.profile.nameMax'));
      return;
    }
    setNameError(null);
    setFormError(null);
    setSaving(true);
    try {
      const res = await api.patch<{ user: MeResponse['user'] }>('/me', { displayName: trimmed });
      queryClient.setQueryData<MeResponse>(queryKeys.me, (old) =>
        old ? { ...old, user: { ...res.user, avatarUrl: old.user.avatarUrl ?? res.user.avatarUrl ?? null } } : old,
      );
      void queryClient.invalidateQueries({ queryKey: queryKeys.me });
      setDisplayName(res.user.displayName);
      showToast(t('settings.profile.saved'));
    } catch (err) {
      const mapped = fieldErrorMap(err, t, ['displayName']);
      setNameError(mapped.displayName ?? null);
      if (!mapped.displayName) setFormError(describeError(err, t));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={onSubmit} noValidate className="space-y-4">
      {formError ? <Alert variant="error">{formError}</Alert> : null}
      <div className="flex flex-wrap items-center gap-3">
        {user.avatarUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={user.avatarUrl} alt={L('Ảnh đại diện', 'Avatar')} className="h-16 w-16 rounded-full border border-line object-cover" />
        ) : (
          <span aria-hidden="true" className="flex h-16 w-16 items-center justify-center rounded-full bg-accent text-xl font-bold uppercase text-accent-fg">
            {user.displayName.slice(0, 1).toUpperCase() || '?'}
          </span>
        )}
        <div className="space-y-1">
          <div className="flex flex-wrap gap-2">
            <label className={buttonClasses('secondary', 'sm', `cursor-pointer ${avatarBusy ? 'pointer-events-none opacity-60' : ''}`)}>
              {avatarBusy ? L('Đang tải ảnh…', 'Uploading…') : L('Đổi ảnh đại diện', 'Change avatar')}
              <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" className="sr-only" onChange={(e) => void onAvatarSelected(e)} disabled={avatarBusy} />
            </label>
            {user.avatarUrl ? (
              <Button type="button" variant="ghost" size="sm" onClick={() => void removeAvatar()} disabled={avatarBusy}>
                {L('Xóa ảnh', 'Remove')}
              </Button>
            ) : null}
          </div>
          <p className="text-xs text-muted">{L('PNG/JPEG/WebP/GIF, tối đa 5 MB (tính vào hạn mức lưu trữ).', 'PNG/JPEG/WebP/GIF, up to 5 MB (counts toward storage quota).')}</p>
          {avatarError ? <p className="text-xs font-medium text-red-600 dark:text-red-400">{avatarError}</p> : null}
        </div>
      </div>
      <Field id="profile-display-name" label={t('settings.profile.displayName')} error={nameError}>
        <Input
          id="profile-display-name"
          value={displayName}
          onChange={(event) => setDisplayName(event.target.value)}
          maxLength={LIMITS.DISPLAY_NAME_MAX}
          autoComplete="name"
          error={Boolean(nameError)}
          aria-invalid={Boolean(nameError) || undefined}
          aria-describedby={nameError ? 'profile-display-name-error' : undefined}
          disabled={saving}
          className="sm:max-w-sm"
          required
        />
      </Field>
      <div className="sm:max-w-sm">
        <p className="text-sm font-medium text-ink">{t('settings.profile.email')}</p>
        <p className="mt-1.5 flex flex-wrap items-center gap-2 break-all text-sm text-muted">
          <span>{user.email ?? '—'}</span>
          {user.emailVerified ? (
            <Badge variant="success">{t('settings.profile.verified')}</Badge>
          ) : (
            <Badge variant="warn">{t('settings.profile.unverified')}</Badge>
          )}
        </p>
      </div>
      <Button type="submit" variant="primary" loading={saving}>
        {t('settings.profile.save')}
      </Button>
    </form>
  );
}

// ------------------------------------------------------------------ Đổi mật khẩu
function PasswordSection({ me }: { me: MeResponse }) {
  const { t } = useI18n();
  const { showToast } = useToast();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [errors, setErrors] = useState<{ currentPassword?: string; newPassword?: string; confirmPassword?: string }>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  if (!me.auth.hasPassword) {
    return <Alert variant="info">{t('settings.password.noPassword')}</Alert>;
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const nextErrors: typeof errors = {};
    if (!currentPassword) nextErrors.currentPassword = t('auth.error.passwordRequired');
    if (!newPassword) nextErrors.newPassword = t('auth.error.passwordRequired');
    else if (newPassword.length < LIMITS.PASSWORD_MIN_LENGTH) nextErrors.newPassword = t('auth.error.passwordMin');
    else if (newPassword.length > LIMITS.PASSWORD_MAX_LENGTH) nextErrors.newPassword = t('auth.error.passwordMax');
    if (!confirmPassword) nextErrors.confirmPassword = t('auth.error.passwordRequired');
    else if (confirmPassword !== newPassword) nextErrors.confirmPassword = t('auth.error.passwordMismatch');
    setErrors(nextErrors);
    setFormError(null);
    if (Object.keys(nextErrors).length > 0) return;

    setSaving(true);
    try {
      await api.post('/auth/password/change', { currentPassword, newPassword });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      showToast(t('settings.password.success'));
    } catch (err) {
      const mapped = fieldErrorMap(err, t, ['currentPassword', 'newPassword']) as typeof errors;
      setErrors(mapped);
      if (Object.keys(mapped).length === 0) setFormError(describeError(err, t));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={onSubmit} noValidate className="space-y-4">
      {formError ? <Alert variant="error">{formError}</Alert> : null}
      <div className="grid gap-4 sm:max-w-2xl sm:grid-cols-1">
        <Field id="pw-current" label={t('settings.password.current')} error={errors.currentPassword}>
          <Input
            id="pw-current"
            type="password"
            autoComplete="current-password"
            value={currentPassword}
            onChange={(event) => setCurrentPassword(event.target.value)}
            error={Boolean(errors.currentPassword)}
            aria-invalid={Boolean(errors.currentPassword) || undefined}
            aria-describedby={errors.currentPassword ? 'pw-current-error' : undefined}
            disabled={saving}
            className="sm:max-w-sm"
            required
          />
        </Field>
        <div className="grid gap-4 sm:max-w-2xl sm:grid-cols-2">
          <Field id="pw-new" label={t('settings.password.new')} error={errors.newPassword} hint={t('auth.register.passwordHint')}>
            <Input
              id="pw-new"
              type="password"
              autoComplete="new-password"
              value={newPassword}
              onChange={(event) => setNewPassword(event.target.value)}
              error={Boolean(errors.newPassword)}
              aria-invalid={Boolean(errors.newPassword) || undefined}
              aria-describedby={errors.newPassword ? 'pw-new-error' : 'pw-new-hint'}
              disabled={saving}
              required
            />
          </Field>
          <Field id="pw-confirm" label={t('settings.password.confirm')} error={errors.confirmPassword}>
            <Input
              id="pw-confirm"
              type="password"
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(event) => setConfirmPassword(event.target.value)}
              error={Boolean(errors.confirmPassword)}
              aria-invalid={Boolean(errors.confirmPassword) || undefined}
              aria-describedby={errors.confirmPassword ? 'pw-confirm-error' : undefined}
              disabled={saving}
              required
            />
          </Field>
        </div>
      </div>
      <Button type="submit" variant="primary" loading={saving}>
        {saving ? t('settings.password.submitting') : t('settings.password.submit')}
      </Button>
    </form>
  );
}

// ------------------------------------------------------------------ Tùy chọn hiển thị
const TIME_FORMAT_OPTIONS: Array<{ value: TimeFormat; labelKey: TranslationKey }> = [
  { value: '24h', labelKey: 'settings.prefs.hours24' },
  { value: '12h', labelKey: 'settings.prefs.hours12' },
];
const DATE_FORMAT_OPTIONS: DateFormat[] = ['DD/MM/YYYY', 'YYYY-MM-DD'];
const WEEK_START_OPTIONS: Array<{ value: WeekStart; labelKey: TranslationKey }> = [
  { value: 'Mon', labelKey: 'settings.prefs.weekStart.Mon' },
  { value: 'Sun', labelKey: 'settings.prefs.weekStart.Sun' },
];
const THEME_OPTIONS: Array<{ value: ThemeMode; labelKey: TranslationKey }> = [
  { value: 'light', labelKey: 'settings.prefs.themeLight' },
  { value: 'dark', labelKey: 'settings.prefs.themeDark' },
  { value: 'system', labelKey: 'settings.prefs.themeSystem' },
];

function PreferencesSection({ me }: { me: MeResponse }) {
  const { t, setLocale } = useI18n();
  const { setTheme } = useTheme();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const initial = useMemo(() => preferencesOf(me), [me]);

  const [timezone, setTimezone] = useState(initial.timezone);
  const [localeValue, setLocaleValue] = useState<Locale>(initial.locale);
  const [timeFormat, setTimeFormat] = useState<TimeFormat>(initial.timeFormat);
  const [dateFormat, setDateFormat] = useState<DateFormat>(initial.dateFormat);
  const [weekStart, setWeekStart] = useState<WeekStart>(initial.weekStart);
  const [themeValue, setThemeValue] = useState<ThemeMode>(initial.theme);
  const [quietStart, setQuietStart] = useState(initial.quietHoursStart ?? '');
  const [quietEnd, setQuietEnd] = useState(initial.quietHoursEnd ?? '');
  const [remindersText, setRemindersText] = useState(initial.defaultReminderOffsets.join(', '));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Đồng bộ khi theme/locale trong /me thay đổi từ nơi khác (ví dụ nút đổi giao diện ở header).
  useEffect(() => {
    setThemeValue(initial.theme);
  }, [initial.theme]);
  useEffect(() => {
    setLocaleValue(initial.locale);
  }, [initial.locale]);

  const timezones = useMemo(() => {
    const list = [...COMMON_TIMEZONES];
    if (!list.includes(initial.timezone)) list.unshift(initial.timezone);
    if (!list.includes(timezone)) list.unshift(timezone);
    return list;
  }, [initial.timezone, timezone]);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const nextErrors: Record<string, string> = {};
    const start = quietStart.trim();
    const end = quietEnd.trim();
    if ((start && !end) || (!start && end)) nextErrors.quietHoursEnd = t('settings.prefs.quietBoth');
    else if (start && end && start === end) nextErrors.quietHoursEnd = t('settings.prefs.quietSame');

    const parsedReminders = parseReminderOffsets(remindersText);
    if (!parsedReminders.ok) {
      nextErrors.defaultReminderOffsets =
        parsedReminders.error === 'count' ? t('settings.prefs.remindersMax') : t('settings.prefs.remindersInvalid');
    }

    setErrors(nextErrors);
    setFormError(null);
    if (Object.keys(nextErrors).length > 0) return;

    const payload: Preferences = {
      timezone,
      locale: localeValue,
      timeFormat,
      dateFormat,
      weekStart,
      theme: themeValue,
      quietHoursStart: start || null,
      quietHoursEnd: end || null,
      defaultReminderOffsets: parsedReminders.ok ? parsedReminders.values : [],
    };

    setSaving(true);
    try {
      const res = await api.patch<Preferences>('/me/preferences', payload);
      queryClient.setQueryData<MeResponse>(queryKeys.me, (old) => (old ? { ...old, preferences: res } : old));
      // Áp dụng ngay ngôn ngữ & giao diện vừa lưu.
      setLocale(res.locale);
      setTheme(res.theme);
      setQuietStart(res.quietHoursStart ?? '');
      setQuietEnd(res.quietHoursEnd ?? '');
      setRemindersText(res.defaultReminderOffsets.join(', '));
      showToast(t('settings.prefs.saved'));
    } catch (err) {
      const mapped = fieldErrorMap(err, t, [
        'timezone',
        'locale',
        'timeFormat',
        'dateFormat',
        'weekStart',
        'theme',
        'quietHoursStart',
        'quietHoursEnd',
        'defaultReminderOffsets',
      ]);
      setErrors(mapped);
      if (Object.keys(mapped).length === 0) setFormError(describeError(err, t));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={onSubmit} noValidate className="space-y-5">
      {formError ? <Alert variant="error">{formError}</Alert> : null}

      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="pref-timezone" label={t('settings.prefs.timezone')} error={errors.timezone} hint={t('settings.prefs.timezoneCurrent', { tz: initial.timezone })}>
          <Select
            id="pref-timezone"
            value={timezone}
            onChange={(event) => setTimezone(event.target.value)}
            error={Boolean(errors.timezone)}
            aria-describedby={errors.timezone ? 'pref-timezone-error' : 'pref-timezone-hint'}
            disabled={saving}
          >
            {timezones.map((zone) => (
              <option key={zone} value={zone}>
                {zone}
              </option>
            ))}
          </Select>
        </Field>
        <Field id="pref-locale" label={t('settings.prefs.locale')} error={errors.locale}>
          <Select
            id="pref-locale"
            value={localeValue}
            onChange={(event) => setLocaleValue(event.target.value as Locale)}
            disabled={saving}
          >
            <option value="vi">{t('lang.vi')}</option>
            <option value="en">{t('lang.en')}</option>
          </Select>
        </Field>
        <Field id="pref-time-format" label={t('settings.prefs.timeFormat')} error={errors.timeFormat}>
          <Select
            id="pref-time-format"
            value={timeFormat}
            onChange={(event) => setTimeFormat(event.target.value as TimeFormat)}
            disabled={saving}
          >
            {TIME_FORMAT_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {t(option.labelKey)}
              </option>
            ))}
          </Select>
        </Field>
        <Field id="pref-date-format" label={t('settings.prefs.dateFormat')} error={errors.dateFormat}>
          <Select
            id="pref-date-format"
            value={dateFormat}
            onChange={(event) => setDateFormat(event.target.value as DateFormat)}
            disabled={saving}
          >
            {DATE_FORMAT_OPTIONS.map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </Select>
        </Field>
        <Field id="pref-week-start" label={t('settings.prefs.weekStart')} error={errors.weekStart}>
          <Select
            id="pref-week-start"
            value={weekStart}
            onChange={(event) => setWeekStart(event.target.value as WeekStart)}
            disabled={saving}
          >
            {WEEK_START_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {t(option.labelKey)}
              </option>
            ))}
          </Select>
        </Field>
        <Field id="pref-theme" label={t('settings.prefs.theme')} error={errors.theme}>
          <Select
            id="pref-theme"
            value={themeValue}
            onChange={(event) => setThemeValue(event.target.value as ThemeMode)}
            disabled={saving}
          >
            {THEME_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {t(option.labelKey)}
              </option>
            ))}
          </Select>
        </Field>
      </div>

      <fieldset className="space-y-3 rounded-xl border border-line bg-panel-2/40 p-3 sm:p-4">
        <legend className="px-1 text-sm font-medium text-ink">{t('settings.prefs.quietHours')}</legend>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="pref-quiet-start" label={t('settings.prefs.quietStart')} error={errors.quietHoursStart}>
            <Input
              id="pref-quiet-start"
              type="time"
              value={quietStart}
              onChange={(event) => setQuietStart(event.target.value)}
              error={Boolean(errors.quietHoursStart)}
              aria-invalid={Boolean(errors.quietHoursStart) || undefined}
              aria-describedby={errors.quietHoursStart ? 'pref-quiet-start-error' : 'pref-quiet-end-hint'}
              disabled={saving}
              className="sm:max-w-[11rem]"
            />
          </Field>
          <Field id="pref-quiet-end" label={t('settings.prefs.quietEnd')} error={errors.quietHoursEnd}>
            <Input
              id="pref-quiet-end"
              type="time"
              value={quietEnd}
              onChange={(event) => setQuietEnd(event.target.value)}
              error={Boolean(errors.quietHoursEnd)}
              aria-invalid={Boolean(errors.quietHoursEnd) || undefined}
              aria-describedby={errors.quietHoursEnd ? 'pref-quiet-end-error' : 'pref-quiet-end-hint'}
              disabled={saving}
              className="sm:max-w-[11rem]"
            />
          </Field>
        </div>
        {errors.quietHoursEnd ? null : (
          <p id="pref-quiet-end-hint" className="text-xs leading-relaxed text-muted">
            {t('settings.prefs.quietHint')}
          </p>
        )}
      </fieldset>

      <Field
        id="pref-reminders"
        label={t('settings.prefs.reminders')}
        error={errors.defaultReminderOffsets}
        hint={t('settings.prefs.remindersHint')}
      >
        <Input
          id="pref-reminders"
          value={remindersText}
          onChange={(event) => setRemindersText(event.target.value)}
          placeholder="1440, 60, 15"
          inputMode="numeric"
          error={Boolean(errors.defaultReminderOffsets)}
          aria-invalid={Boolean(errors.defaultReminderOffsets) || undefined}
          aria-describedby={errors.defaultReminderOffsets ? 'pref-reminders-error' : 'pref-reminders-hint'}
          disabled={saving}
          className="sm:max-w-md"
        />
      </Field>

      <Button type="submit" variant="primary" loading={saving}>
        {t('settings.prefs.save')}
      </Button>
    </form>
  );
}

// ------------------------------------------------------------------ Trang Cài đặt
export function SettingsView() {
  const { t } = useI18n();
  const meQuery = useMe();

  if (meQuery.isLoading) return <PageSpinner label={t('common.loading')} />;

  if (meQuery.isError || !meQuery.data) {
    return (
      <div className="mx-auto max-w-lg py-10">
        <Alert
          variant="error"
          title={t('settings.loadError')}
          action={
            <Button size="sm" variant="secondary" onClick={() => void meQuery.refetch()}>
              {t('common.retry')}
            </Button>
          }
        >
          {describeError(meQuery.error, t)}
        </Alert>
      </div>
    );
  }

  const me = meQuery.data;

  return (
    <div className="mx-auto w-full max-w-6xl space-y-4">
      <header>
        <h1 className="text-xl font-bold tracking-tight text-ink sm:text-2xl">{t('settings.title')}</h1>
        <p className="mt-0.5 text-sm text-muted">{t('settings.subtitle')}</p>
      </header>

      <div className="grid items-start gap-5 lg:grid-cols-[11.5rem_minmax(0,1fr)]">
        <nav aria-label={t('settings.sectionsLabel')} className="lg:sticky lg:top-20">
          <ul className="scroll-thin flex gap-1.5 overflow-x-auto pb-1 lg:flex-col lg:gap-0.5 lg:overflow-visible lg:pb-0">
            {SECTION_LINKS.map((section) => (
              <li key={section.id} className="shrink-0">
                <a
                  href={`#${section.id}`}
                  className="block whitespace-nowrap rounded-lg px-3 py-1.5 text-sm font-medium text-muted transition-colors hover:bg-panel-2 hover:text-ink"
                >
                  {t(section.labelKey)}
                </a>
              </li>
            ))}
          </ul>
        </nav>

        <div className="min-w-0 space-y-5">
          <Section id="profile" title={t('settings.profile.title')} description={t('settings.profile.desc')}>
            <ProfileSection me={me} />
          </Section>
          <Section id="password" title={t('settings.password.title')} description={t('settings.password.desc')}>
            <PasswordSection me={me} />
          </Section>
          <Section id="preferences" title={t('settings.prefs.title')} description={t('settings.prefs.desc')}>
            <PreferencesSection me={me} />
          </Section>
          <Section id="sessions" title={t('settings.sessions.title')}>
            <SessionsSection me={me} />
          </Section>
          <Section id="logs" title={t('settings.logs.title')}>
            <LoginLogsSection me={me} />
          </Section>
          <Section id="danger" title={t('settings.danger.title')} danger>
            <DangerSection me={me} />
          </Section>
          <SettingsPhase2 />
        <SettingsPhase3 />
        </div>
      </div>
    </div>
  );
}