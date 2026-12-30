'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { LIMITS } from '@cadence/shared';
import { api, describeError } from '@/lib/api';
import { fieldErrorMap } from '@/lib/form-errors';
import { useI18n } from '@/lib/i18n';
import { Alert, Button, buttonClasses } from '@/components/ui';
import { AuthHeader, PasswordField } from './parts';

export function ResetPasswordForm() {
  const { t } = useI18n();
  const searchParams = useSearchParams();
  const token = searchParams.get('token') ?? '';

  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [errors, setErrors] = useState<{ newPassword?: string; confirmPassword?: string }>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState(false);

  if (!token) {
    return (
      <div>
        <AuthHeader title={t('auth.reset.title')} />
        <Alert variant="error" className="mb-4">
          {t('auth.reset.missingToken')}
        </Alert>
        <Link href="/forgot-password" className={buttonClasses('primary', 'md', 'w-full')}>
          {t('auth.reset.requestNew')}
        </Link>
        <p className="mt-5 text-center text-sm">
          <Link href="/login" className="font-medium text-accent hover:underline">
            {t('auth.forgot.backToLogin')}
          </Link>
        </p>
      </div>
    );
  }

  if (done) {
    return (
      <div>
        <AuthHeader title={t('auth.reset.title')} />
        <Alert variant="success" title={t('auth.reset.successTitle')} className="mb-4">
          {t('auth.reset.successDesc')}
        </Alert>
        <Link href="/login" className={buttonClasses('primary', 'md', 'w-full')}>
          {t('auth.login.submit')}
        </Link>
      </div>
    );
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const nextErrors: { newPassword?: string; confirmPassword?: string } = {};
    if (!newPassword) nextErrors.newPassword = t('auth.error.passwordRequired');
    else if (newPassword.length < LIMITS.PASSWORD_MIN_LENGTH) nextErrors.newPassword = t('auth.error.passwordMin');
    else if (newPassword.length > LIMITS.PASSWORD_MAX_LENGTH) nextErrors.newPassword = t('auth.error.passwordMax');
    if (!confirmPassword) nextErrors.confirmPassword = t('auth.error.passwordRequired');
    else if (confirmPassword !== newPassword) nextErrors.confirmPassword = t('auth.error.passwordMismatch');
    setErrors(nextErrors);
    setFormError(null);
    if (nextErrors.newPassword || nextErrors.confirmPassword) return;

    setSubmitting(true);
    try {
      await api.post('/auth/password/reset', { token, newPassword }, { auth: 'none' });
      setDone(true);
    } catch (err) {
      const mapped = fieldErrorMap(err, t, ['newPassword']) as { newPassword?: string };
      setErrors(mapped);
      setFormError(Object.keys(mapped).length > 0 ? null : describeError(err, t));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div>
      <AuthHeader title={t('auth.reset.title')} subtitle={t('auth.reset.subtitle')} />
      {formError ? (
        <Alert variant="error" className="mb-4">
          {formError}
        </Alert>
      ) : null}
      <form onSubmit={onSubmit} noValidate className="space-y-4">
        <PasswordField
          label={t('auth.reset.newPassword')}
          value={newPassword}
          onChange={setNewPassword}
          error={errors.newPassword}
          hint={t('auth.register.passwordHint')}
          autoComplete="new-password"
          placeholder={t('auth.passwordPlaceholder')}
          disabled={submitting}
        />
        <PasswordField
          label={t('auth.reset.confirm')}
          value={confirmPassword}
          onChange={setConfirmPassword}
          error={errors.confirmPassword}
          autoComplete="new-password"
          placeholder={t('auth.passwordPlaceholder')}
          disabled={submitting}
        />
        <Button type="submit" variant="primary" size="lg" className="w-full" loading={submitting}>
          {submitting ? t('auth.reset.submitting') : t('auth.reset.submit')}
        </Button>
      </form>
      <p className="mt-5 text-center text-sm">
        <Link href="/login" className="font-medium text-accent hover:underline">
          {t('auth.forgot.backToLogin')}
        </Link>
      </p>
    </div>
  );
}
