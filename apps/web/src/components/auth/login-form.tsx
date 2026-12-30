'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useMemo, useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, describeError } from '@/lib/api';
import { fieldErrorMap } from '@/lib/form-errors';
import { useI18n } from '@/lib/i18n';
import type { LoginResponse } from '@/lib/types';
import { Alert, Button, Field, Input } from '@/components/ui';
import { AuthHeader, PasswordField } from './parts';

export function LoginForm() {
  const { t } = useI18n();
  const router = useRouter();
  const queryClient = useQueryClient();
  const searchParams = useSearchParams();
  const nextPath = useMemo(() => {
    const next = searchParams.get('next');
    return next && next.startsWith('/') && !next.startsWith('//') ? next : '/notes';
  }, [searchParams]);

  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<{ identifier?: string; password?: string }>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = identifier.trim();
    const nextErrors: { identifier?: string; password?: string } = {};
    if (!trimmed) nextErrors.identifier = t('auth.error.emailRequired');
    if (!password) nextErrors.password = t('auth.error.passwordRequired');
    setErrors(nextErrors);
    setFormError(null);
    if (nextErrors.identifier || nextErrors.password) return;

    setSubmitting(true);
    try {
      await api.post<LoginResponse>('/auth/login', { identifier: trimmed, password }, { auth: 'none' });
      queryClient.clear();
      router.replace(nextPath);
    } catch (err) {
      const mapped = fieldErrorMap(err, t, ['identifier', 'password']) as { identifier?: string; password?: string };
      setErrors(mapped);
      setFormError(Object.keys(mapped).length > 0 ? null : describeError(err, t));
      setSubmitting(false);
    }
  }

  return (
    <div>
      <AuthHeader title={t('auth.login.title')} subtitle={t('auth.login.subtitle')} />
      {formError ? (
        <Alert variant="error" className="mb-4">
          {formError}
        </Alert>
      ) : null}
      <form onSubmit={onSubmit} noValidate className="space-y-4">
        <Field id="login-identifier" label={t('auth.email')} error={errors.identifier}>
          <Input
            id="login-identifier"
            name="identifier"
            type="email"
            inputMode="email"
            autoComplete="username"
            placeholder={t('auth.emailPlaceholder')}
            value={identifier}
            onChange={(event) => setIdentifier(event.target.value)}
            error={Boolean(errors.identifier)}
            aria-invalid={Boolean(errors.identifier) || undefined}
            aria-describedby={errors.identifier ? 'login-identifier-error' : undefined}
            disabled={submitting}
            autoFocus
            required
          />
        </Field>
        <PasswordField
          label={t('auth.password')}
          value={password}
          onChange={setPassword}
          error={errors.password}
          autoComplete="current-password"
          placeholder={t('auth.passwordPlaceholder')}
          disabled={submitting}
        />
        <div className="flex justify-end">
          <Link href="/forgot-password" className="rounded text-sm font-medium text-accent hover:underline">
            {t('auth.login.forgotLink')}
          </Link>
        </div>
        <Button type="submit" variant="primary" size="lg" className="w-full" loading={submitting}>
          {submitting ? t('auth.login.submitting') : t('auth.login.submit')}
        </Button>
      </form>
      <p className="mt-5 text-center text-sm text-muted">
        {t('auth.login.noAccount')}{' '}
        <Link href="/register" className="font-semibold text-accent hover:underline">
          {t('auth.login.registerLink')}
        </Link>
      </p>
    </div>
  );
}
