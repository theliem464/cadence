'use client';

import { useMemo, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, describeError } from '@/lib/api';
import { bytesToMb, mbToBytes } from '@/lib/format';
import { fieldErrorMap } from '@/lib/form-errors';
import { useI18n } from '@/lib/i18n';
import { queryKeys } from '@/lib/query';
import type { SystemSettings, SystemSettingsPatch } from '@/lib/types';
import { useToast } from '@/components/toast';
import { Alert, Button, Field, Input, Skeleton, checkboxClass } from '@/components/ui';

function SettingsForm({ settings }: { settings: SystemSettings }) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const { showToast } = useToast();

  const [registrationEnabled, setRegistrationEnabled] = useState(settings.registration_enabled);
  const [shareLinksEnabled, setShareLinksEnabled] = useState(settings.public_share_links_enabled);
  const [trashDays, setTrashDays] = useState(String(settings.trash_retention_days));
  const [quotaMb, setQuotaMb] = useState(String(bytesToMb(settings.default_storage_quota_bytes)));
  const [maxFileMb, setMaxFileMb] = useState(String(bytesToMb(settings.max_file_size_bytes)));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const readOnlyLists = useMemo(
    () => [
      { label: t('admin.settings.allowedMime'), values: settings.allowed_mime_types },
      { label: t('admin.settings.embedDomains'), values: settings.embed_domains_allowlist },
      { label: t('admin.settings.webhookHosts'), values: settings.webhook_allowed_hosts },
    ],
    [settings, t],
  );

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrors({});
    setFormError(null);
    setInfo(null);

    const nextErrors: Record<string, string> = {};

    const trashTrimmed = trashDays.trim();
    const trashNumber = Number(trashTrimmed);
    if (!trashTrimmed || !Number.isFinite(trashNumber)) nextErrors.trash_retention_days = t('admin.settings.numberInvalid');
    else if (!Number.isInteger(trashNumber)) nextErrors.trash_retention_days = t('admin.settings.integerInvalid');
    else if (trashNumber < 1 || trashNumber > 365) nextErrors.trash_retention_days = t('admin.settings.range.trash');

    const quotaTrimmed = quotaMb.trim();
    const quotaNumber = Number(quotaTrimmed);
    let quotaBytes = 0;
    if (!quotaTrimmed || !Number.isFinite(quotaNumber)) nextErrors.default_storage_quota_bytes = t('admin.settings.numberInvalid');
    else if (quotaNumber < 0) nextErrors.default_storage_quota_bytes = t('admin.settings.range.quota');
    else {
      quotaBytes = mbToBytes(quotaNumber);
      if (!Number.isInteger(quotaBytes) || quotaBytes < 0 || quotaBytes > 1_000_000_000_000_000) {
        nextErrors.default_storage_quota_bytes = t('admin.settings.range.quota');
      }
    }

    const fileTrimmed = maxFileMb.trim();
    const fileNumber = Number(fileTrimmed);
    let fileBytes = 0;
    if (!fileTrimmed || !Number.isFinite(fileNumber)) nextErrors.max_file_size_bytes = t('admin.settings.numberInvalid');
    else if (fileNumber < 0) nextErrors.max_file_size_bytes = t('admin.settings.range.fileSize');
    else {
      fileBytes = mbToBytes(fileNumber);
      if (!Number.isInteger(fileBytes) || fileBytes < 0 || fileBytes > 10_000_000_000) {
        nextErrors.max_file_size_bytes = t('admin.settings.range.fileSize');
      }
    }

    if (Object.keys(nextErrors).length > 0) {
      setErrors(nextErrors);
      return;
    }

    // Chỉ gửi các khóa thực sự thay đổi.
    const patch: SystemSettingsPatch = {};
    if (registrationEnabled !== settings.registration_enabled) patch.registration_enabled = registrationEnabled;
    if (shareLinksEnabled !== settings.public_share_links_enabled) patch.public_share_links_enabled = shareLinksEnabled;
    if (trashNumber !== settings.trash_retention_days) patch.trash_retention_days = trashNumber;
    if (quotaBytes !== settings.default_storage_quota_bytes) patch.default_storage_quota_bytes = quotaBytes;
    if (fileBytes !== settings.max_file_size_bytes) patch.max_file_size_bytes = fileBytes;

    if (Object.keys(patch).length === 0) {
      setInfo(t('admin.settings.noChanges'));
      return;
    }

    setSaving(true);
    try {
      const updated = await api.patch<SystemSettings>('/admin/settings', patch);
      queryClient.setQueryData(queryKeys.adminSettings, updated);
      setTrashDays(String(updated.trash_retention_days));
      setQuotaMb(String(bytesToMb(updated.default_storage_quota_bytes)));
      setMaxFileMb(String(bytesToMb(updated.max_file_size_bytes)));
      showToast(t('admin.settings.saved'));
    } catch (err) {
      const mapped = fieldErrorMap(err, t, [
        'registration_enabled',
        'public_share_links_enabled',
        'trash_retention_days',
        'default_storage_quota_bytes',
        'max_file_size_bytes',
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
      {info ? <Alert variant="info">{info}</Alert> : null}

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-line bg-panel-2/40 p-3 text-sm text-ink">
          <input
            type="checkbox"
            className={`${checkboxClass} mt-0.5`}
            checked={registrationEnabled}
            onChange={(event) => setRegistrationEnabled(event.target.checked)}
            disabled={saving}
          />
          <span className="font-medium">{t('admin.settings.registration')}</span>
        </label>
        <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-line bg-panel-2/40 p-3 text-sm text-ink">
          <input
            type="checkbox"
            className={`${checkboxClass} mt-0.5`}
            checked={shareLinksEnabled}
            onChange={(event) => setShareLinksEnabled(event.target.checked)}
            disabled={saving}
          />
          <span className="font-medium">{t('admin.settings.shareLinks')}</span>
        </label>
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <Field id="settings-trash-days" label={t('admin.settings.trashRetention')} error={errors.trash_retention_days}>
          <Input
            id="settings-trash-days"
            type="number"
            inputMode="numeric"
            min={1}
            max={365}
            step={1}
            value={trashDays}
            onChange={(event) => setTrashDays(event.target.value)}
            error={Boolean(errors.trash_retention_days)}
            aria-invalid={Boolean(errors.trash_retention_days) || undefined}
            aria-describedby={errors.trash_retention_days ? 'settings-trash-days-error' : undefined}
            disabled={saving}
          />
        </Field>
        <Field
          id="settings-quota-mb"
          label={t('admin.settings.defaultQuotaMb')}
          error={errors.default_storage_quota_bytes}
          hint={t('admin.settings.defaultQuotaExact', { bytes: settings.default_storage_quota_bytes })}
        >
          <Input
            id="settings-quota-mb"
            type="number"
            inputMode="decimal"
            min={0}
            step="any"
            value={quotaMb}
            onChange={(event) => setQuotaMb(event.target.value)}
            error={Boolean(errors.default_storage_quota_bytes)}
            aria-invalid={Boolean(errors.default_storage_quota_bytes) || undefined}
            aria-describedby={errors.default_storage_quota_bytes ? 'settings-quota-mb-error' : 'settings-quota-mb-hint'}
            disabled={saving}
          />
        </Field>
        <Field
          id="settings-max-file-mb"
          label={t('admin.settings.maxFileSizeMb')}
          error={errors.max_file_size_bytes}
          hint={t('admin.settings.maxFileSizeExact', { bytes: settings.max_file_size_bytes })}
        >
          <Input
            id="settings-max-file-mb"
            type="number"
            inputMode="decimal"
            min={0}
            step="any"
            value={maxFileMb}
            onChange={(event) => setMaxFileMb(event.target.value)}
            error={Boolean(errors.max_file_size_bytes)}
            aria-invalid={Boolean(errors.max_file_size_bytes) || undefined}
            aria-describedby={errors.max_file_size_bytes ? 'settings-max-file-mb-error' : 'settings-max-file-mb-hint'}
            disabled={saving}
          />
        </Field>
      </div>

      <div>
        <h3 className="text-sm font-semibold text-ink">{t('admin.settings.otherHeading')}</h3>
        <dl className="mt-2 space-y-2.5 rounded-xl border border-line bg-panel-2/40 p-3 text-sm">
          {readOnlyLists.map((list) => (
            <div key={list.label}>
              <dt className="font-medium text-ink">{list.label}</dt>
              <dd className="mt-1 flex flex-wrap gap-1.5">
                {list.values.length === 0 ? (
                  <span className="text-xs text-muted">—</span>
                ) : (
                  list.values.map((value) => (
                    <code
                      key={value}
                      className="rounded border border-line bg-panel px-1.5 py-0.5 font-mono text-[0.7rem] text-muted"
                    >
                      {value}
                    </code>
                  ))
                )}
              </dd>
            </div>
          ))}
        </dl>
      </div>

      <Button type="submit" variant="primary" loading={saving}>
        {saving ? t('admin.settings.saving') : t('admin.settings.save')}
      </Button>
    </form>
  );
}

export function AdminSettings() {
  const { t } = useI18n();
  const query = useQuery({
    queryKey: queryKeys.adminSettings,
    queryFn: () => api.get<SystemSettings>('/admin/settings'),
  });

  return (
    <div className="space-y-3">
      <div>
        <h2 className="text-base font-semibold text-ink">{t('admin.settings.heading')}</h2>
        <p className="mt-0.5 text-sm text-muted">{t('admin.settings.desc')}</p>
      </div>
      {query.isLoading ? (
        <div className="card space-y-3 p-4" role="status" aria-live="polite">
          <span className="sr-only">{t('common.loading')}</span>
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-2/3" />
        </div>
      ) : query.isError || !query.data ? (
        <Alert
          variant="error"
          title={t('admin.settings.loadError')}
          action={
            <Button size="sm" variant="secondary" onClick={() => void query.refetch()}>
              {t('common.retry')}
            </Button>
          }
        >
          {describeError(query.error, t)}
        </Alert>
      ) : (
        <div className="card p-4 sm:p-5">
          <SettingsForm key={query.dataUpdatedAt} settings={query.data} />
        </div>
      )}
    </div>
  );
}