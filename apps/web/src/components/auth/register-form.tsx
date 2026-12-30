'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, describeError } from '@/lib/api';
import { fieldErrorMap } from '@/lib/form-errors';
import { useI18n } from '@/lib/i18n';
import { LIMITS } from '@cadence/shared';
import { Alert, Button, Field, Input } from '@/components/ui';
import { AuthHeader, PasswordField } from './parts';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface RegisterErrors {
  email?: string;
  displayName?: string;
  password?: string;
  confirmPassword?: string;
}

export function RegisterForm() {
  const { t } = useI18n();
  const router = useRouter();
  const queryClient = useQueryClient();
  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [errors, setErrors] = useState<RegisterErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const nextErrors: RegisterErrors = {};
    const trimmedEmail = email.trim();
    const trimmedName = displayName.trim();
    if (!trimmedEmail) nextErrors.email = t('auth.error.emailRequired');
    else if (!EMAIL_PATTERN.test(trimmedEmail)) nextErrors.email = t('auth.error.emailInvalid');
    if (!trimmedName) nextErrors.displayName = t('auth.error.displayNameRequired');
    else if (trimmedName.length > LIMITS.DISPLAY_NAME_MAX) nextErrors.displayName = t('auth.error.displayNameMax');
    if (!password) nextErrors.password = t('auth.error.passwordRequired');
    else if (password.length < LIMITS.PASSWORD_MIN_LENGTH) nextErrors.password = t('auth.error.passwordMin');
    else if (password.length > LIMITS.PASSWORD_MAX_LENGTH) nextErrors.password = t('auth.error.passwordMax');
    if (!confirmPassword) nextErrors.confirmPassword = t('auth.error.passwordRequired');
    else if (confirmPassword !== password) nextErrors.confirmPassword = t('auth.error.passwordMismatch');

    setErrors(nextErrors);
    setFormError(null);
    if (Object.keys(nextErrors).length > 0) return;

    setSubmitting(true);
    try {
      await api.post(
        '/auth/register',
        { email: trimmedEmail, password, displayName: trimmedName },
        { auth: 'none' },
      );
      queryClient.clear();
      router.replace('/notes');
    } catch (err) {
      const mapped = fieldErrorMap(err, t, ['email', 'displayName', 'password']) as RegisterErrors;
      // API có thể trả lỗi mật khẩu yếu dưới dạng mã lỗi toàn cục (WEAK_PASSWORD).
      if (!mapped.password && err && typeof err === 'object' && 'code' in err && String((err as { code: unknown }).code) === 'WEAK_PASSWORD') {
        mapped.password = t('auth.error.passwordWeak');
      }
      setErrors(mapped);
      setFormError(Object.keys(mapped).length > 0 ? null : describeError(err, t));
      setSubmitting(false);
    }
  }

  return (
    <div>
      <AuthHeader title={t('auth.register.title')} subtitle={t('auth.register.subtitle')} />
      {formError ? (
        <Alert variant="error" className="mb-4">
          {formError}
        </Alert>
      ) : null}
      <form onSubmit={onSubmit} noValidate className="space-y-4">
        <Field id="register-email" label={t('auth.email')} error={errors.email}>
          <Input
            id="register-email"
            name="email"
            type="email"
            inputMode="email"
            autoComplete="email"
            placeholder={t('auth.emailPlaceholder')}
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            error={Boolean(errors.email)}
            aria-invalid={Boolean(errors.email) || undefined}
            aria-describedby={errors.email ? 'register-email-error' : undefined}
            disabled={submitting}
            autoFocus
            required
          />
        </Field>
        <Field id="register-display-name" label={t('auth.register.displayName')} error={errors.displayName}>
          <Input
            id="register-display-name"
            name="displayName"
            autoComplete="name"
            placeholder={t('auth.register.displayNamePlaceholder')}
            value={displayName}
            onChange={(event) => setDisplayName(event.target.value)}
            error={Boolean(errors.displayName)}
            aria-invalid={Boolean(errors.displayName) || undefined}
            aria-describedby={errors.displayName ? 'register-display-name-error' : undefined}
            maxLength={LIMITS.DISPLAY_NAME_MAX}
            disabled={submitting}
            required
          />
        </Field>
        <PasswordField
          label={t('auth.password')}
          value={password}
          onChange={setPassword}
          error={errors.password}
          hint={t('auth.register.passwordHint')}
          autoComplete="new-password"
          placeholder={t('auth.passwordPlaceholder')}
          disabled={submitting}
        />
        <PasswordField
          label={t('auth.register.confirmPassword')}
          value={confirmPassword}
          onChange={setConfirmPassword}
          error={errors.confirmPassword}
          autoComplete="new-password"
          placeholder={t('auth.passwordPlaceholder')}
          disabled={submitting}
        />
        <Button type="submit" variant="primary" size="lg" className="w-full" loading={submitting}>
          {submitting ? t('auth.register.submitting') : t('auth.register.submit')}
        </Button>
      </form>
      <p className="mt-5 text-center text-sm text-muted">
        {t('auth.register.hasAccount')}{' '}
        <Link href="/login" className="font-semibold text-accent hover:underline">
          {t('auth.register.loginLink')}
        </Link>
      </p>
    </div>
  );
}
