'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { api, describeError } from '@/lib/api';
import { fieldErrorMap } from '@/lib/form-errors';
import { useI18n } from '@/lib/i18n';
import { Alert, Button, Field, Input } from '@/components/ui';
import { AuthHeader } from './parts';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function ForgotPasswordForm() {
  const { t } = useI18n();
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = email.trim();
    if (!trimmed) {
      setError(t('auth.error.emailRequired'));
      return;
    }
    if (!EMAIL_PATTERN.test(trimmed)) {
      setError(t('auth.error.emailInvalid'));
      return;
    }
    setError(null);
    setFormError(null);
    setSubmitting(true);
    try {
      await api.post('/auth/password/forgot', { email: trimmed }, { auth: 'none' });
      setSent(true);
    } catch (err) {
      const mapped = fieldErrorMap(err, t, ['email']);
      setError(mapped.email ?? null);
      setFormError(mapped.email ? null : describeError(err, t));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div>
      <AuthHeader title={t('auth.forgot.title')} subtitle={t('auth.forgot.subtitle')} />
      {sent ? (
        <Alert variant="success" className="mb-4">
          {t('auth.forgot.sent')}
        </Alert>
      ) : null}
      {formError ? (
        <Alert variant="error" className="mb-4">
          {formError}
        </Alert>
      ) : null}
      <form onSubmit={onSubmit} noValidate className="space-y-4">
        <Field id="forgot-email" label={t('auth.email')} error={error}>
          <Input
            id="forgot-email"
            name="email"
            type="email"
            inputMode="email"
            autoComplete="email"
            placeholder={t('auth.emailPlaceholder')}
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            error={Boolean(error)}
            aria-invalid={Boolean(error) || undefined}
            aria-describedby={error ? 'forgot-email-error' : undefined}
            disabled={submitting}
            autoFocus
            required
          />
        </Field>
        <Button type="submit" variant="primary" size="lg" className="w-full" loading={submitting}>
          {submitting ? t('auth.forgot.submitting') : t('auth.forgot.submit')}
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
