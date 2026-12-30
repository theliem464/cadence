'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, ApiError, describeError } from '@/lib/api';
import { fieldErrorMap } from '@/lib/form-errors';
import { useI18n } from '@/lib/i18n';
import { clearBrowserCookie, publicApi, readBrowserCookie, useL } from '@/lib/p2';
import type { LoginResponse } from '@/lib/types';
import { Alert, Button, Field, Input, buttonClasses } from '@/components/ui';
import { AuthHeader, PasswordField } from './parts';

type LoginResult = LoginResponse & { twoFactorRequired?: boolean; challengeToken?: string };

const OAUTH_ERROR_TEXT: Record<string, { vi: string; en: string }> = {
  OAUTH_STATE_INVALID: { vi: 'Phiên đăng nhập OAuth không hợp lệ hoặc đã hết hạn. Vui lòng thử lại.', en: 'The OAuth sign-in session is invalid or expired. Please try again.' },
  OAUTH_FAILED: { vi: 'Đăng nhập bằng nhà cung cấp không thành công. Vui lòng thử lại.', en: 'Sign-in with the provider failed. Please try again.' },
  ACCOUNT_LINK_REQUIRED: { vi: 'Email này đã có tài khoản chưa xác thực email (hoặc chưa thể tự liên kết). Hãy đăng nhập bằng mật khẩu, xác thực email rồi liên kết nhà cung cấp trong Cài đặt.', en: 'An account with this email exists but is not verified for auto-linking. Sign in with your password, verify your email, then link the provider in Settings.' },
  EMAIL_NOT_VERIFIED: { vi: 'Nhà cung cấp chưa xác thực email của bạn nên chưa thể đăng nhập. Hãy xác thực email tại nhà cung cấp rồi thử lại.', en: 'The provider has not verified your email address, so sign-in is not possible yet. Verify it with the provider and try again.' },
  IDENTITY_ALREADY_LINKED: { vi: 'Tài khoản nhà cung cấp này đã được liên kết ở nơi khác.', en: 'This provider account is already linked.' },
  ACCOUNT_LOCKED: { vi: 'Tài khoản đang bị khoá.', en: 'This account is locked.' },
  ACCOUNT_DISABLED: { vi: 'Tài khoản đã bị vô hiệu hoá.', en: 'This account has been disabled.' },
};

export function LoginForm() {
  const { t } = useI18n();
  const L = useL();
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
  const [challenge, setChallenge] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [twofaError, setTwofaError] = useState<string | null>(null);
  const [providers, setProviders] = useState<Array<{ provider: string; enabled: boolean }>>([]);

  const oauthErrorCode = searchParams.get('oauthError');
  const oauthError = oauthErrorCode ? OAUTH_ERROR_TEXT[oauthErrorCode.toUpperCase()] : null;

  useEffect(() => {
    // Trở về từ OAuth callback: cần xác thực 2 lớp (challenge nằm trong cookie twofa_challenge)
    const cookie = readBrowserCookie('twofa_challenge');
    if (cookie || searchParams.get('twoFactor') === '1') {
      if (cookie) setChallenge(cookie);
      else setFormError(L('Phiên xác thực 2 lớp đã hết hạn. Vui lòng đăng nhập lại.', 'The two-factor challenge has expired. Please sign in again.'));
    }
    publicApi<{ providers: Array<{ provider: string; enabled: boolean }> }>('/auth/oauth/providers')
      .then((res) => setProviders(res.providers.filter((p) => p.enabled)))
      .catch(() => setProviders([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const finishLogin = () => {
    clearBrowserCookie('twofa_challenge');
    queryClient.clear();
    router.replace(nextPath);
  };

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
      const res = await api.post<LoginResult>('/auth/login', { identifier: trimmed, password }, { auth: 'none' });
      if (res.twoFactorRequired && res.challengeToken) {
        setChallenge(res.challengeToken);
        setCode('');
        setTwofaError(null);
        setSubmitting(false);
        return;
      }
      finishLogin();
    } catch (err) {
      const mapped = fieldErrorMap(err, t, ['identifier', 'password']) as { identifier?: string; password?: string };
      setErrors(mapped);
      setFormError(Object.keys(mapped).length > 0 ? null : describeError(err, t));
      setSubmitting(false);
    }
  }

  async function onVerify2fa(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!challenge) return;
    const trimmed = code.trim();
    if (!trimmed) {
      setTwofaError(L('Vui lòng nhập mã xác thực.', 'Please enter your verification code.'));
      return;
    }
    setSubmitting(true);
    setTwofaError(null);
    setFormError(null);
    try {
      await api.post('/auth/login/2fa', { challengeToken: challenge, code: trimmed }, { auth: 'none' });
      finishLogin();
    } catch (err) {
      setTwofaError(err instanceof ApiError && err.code === 'INVALID_2FA_CODE' ? L('Mã xác thực không đúng. Vui lòng thử lại.', 'Invalid verification code. Please try again.') : describeError(err, t));
      setSubmitting(false);
    }
  }

  return (
    <div>
      <AuthHeader title={t('auth.login.title')} subtitle={t('auth.login.subtitle')} />
      {oauthError ? (
        <Alert variant="error" className="mb-4">
          {L(oauthError.vi, oauthError.en)}
        </Alert>
      ) : null}
      {formError ? (
        <Alert variant="error" className="mb-4">
          {formError}
        </Alert>
      ) : null}

      {challenge ? (
        <form onSubmit={onVerify2fa} noValidate className="space-y-4">
          <Alert variant="info">
            {L('Tài khoản đã bật xác thực 2 lớp. Nhập mã 6 số từ ứng dụng xác thực (hoặc mã khôi phục dạng XXXX-XXXX).', 'Two-factor authentication is enabled. Enter the 6-digit code from your authenticator app (or a recovery code XXXX-XXXX).')}
          </Alert>
          {twofaError ? <Alert variant="error">{twofaError}</Alert> : null}
          <Field id="login-2fa-code" label={L('Mã xác thực', 'Verification code')} required>
            <Input
              id="login-2fa-code"
              inputMode="text"
              autoComplete="one-time-code"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="123456"
              maxLength={32}
              autoFocus
              disabled={submitting}
            />
          </Field>
          <Button type="submit" variant="primary" size="lg" className="w-full" loading={submitting}>
            {L('Xác nhận', 'Verify')}
          </Button>
          <button
            type="button"
            className="w-full text-center text-sm font-medium text-accent hover:underline"
            onClick={() => {
              clearBrowserCookie('twofa_challenge');
              setChallenge(null);
              setCode('');
              setTwofaError(null);
            }}
          >
            {L('← Đăng nhập bằng cách khác', '← Sign in another way')}
          </button>
        </form>
      ) : (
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
      )}

      {providers.length > 0 && !challenge ? (
        <div className="mt-5 space-y-2">
          <div className="flex items-center gap-3 text-xs text-muted">
            <span className="h-px flex-1 bg-line" aria-hidden="true" />
            <span>{L('hoặc tiếp tục với', 'or continue with')}</span>
            <span className="h-px flex-1 bg-line" aria-hidden="true" />
          </div>
          {providers.map((p) => {
            const label = p.provider === 'google' ? 'Google' : p.provider === 'github' ? 'GitHub' : 'Microsoft';
            return (
              <a key={p.provider} href={`/api/v1/auth/oauth/${p.provider}`} className={buttonClasses('outline', 'md', 'w-full')}>
                {L('Đăng nhập với', 'Sign in with')} {label}
              </a>
            );
          })}
        </div>
      ) : null}

      <p className="mt-5 text-center text-sm text-muted">
        {t('auth.login.noAccount')}{' '}
        <Link href="/register" className="font-semibold text-accent hover:underline">
          {t('auth.login.registerLink')}
        </Link>
      </p>
    </div>
  );
}