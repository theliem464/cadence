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
  // Đăng nhập bằng OTP điện thoại (Phase 3)
  const [otpMode, setOtpMode] = useState(false);
  const [phone, setPhone] = useState('');
  const [otpSent, setOtpSent] = useState(false);
  const [otpCode, setOtpCode] = useState('');
  const [otpError, setOtpError] = useState<string | null>(null);
  const [otpBusy, setOtpBusy] = useState(false);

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

  async function onRequestOtp(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setOtpError(null);
    const trimmedPhone = phone.trim();
    if (!/^\+?[0-9]{8,15}$/.test(trimmedPhone)) {
      setOtpError(L('Số điện thoại không hợp lệ (8–15 chữ số, có thể bắt đầu bằng +).', 'Invalid phone number (8–15 digits, optionally starting with +).'));
      return;
    }
    setOtpBusy(true);
    try {
      await publicApi('/auth/otp/request', { method: 'POST', body: { phone: trimmedPhone } });
      setOtpSent(true);
      setOtpCode('');
    } catch (err) {
      if (err instanceof ApiError && err.status === 429) {
        setOtpError(L('Bạn đã yêu cầu mã quá gần đây. Vui lòng đợi khoảng 1 phút rồi thử lại.', 'You requested a code too recently. Please wait about a minute and try again.'));
      } else {
        setOtpError(describeError(err, t));
      }
    } finally {
      setOtpBusy(false);
    }
  }

  async function onVerifyOtp(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setOtpError(null);
    const trimmedCode = otpCode.trim();
    if (!/^\d{6}$/.test(trimmedCode)) {
      setOtpError(L('Mã OTP gồm 6 chữ số.', 'The OTP is a 6-digit code.'));
      return;
    }
    setOtpBusy(true);
    try {
      const res = await publicApi<LoginResult>('/auth/otp/verify', {
        method: 'POST',
        body: { phone: phone.trim(), code: trimmedCode },
      });
      if (res.twoFactorRequired && res.challengeToken) {
        setChallenge(res.challengeToken);
        setCode('');
        setTwofaError(null);
        setOtpMode(false);
        setOtpBusy(false);
        return;
      }
      finishLogin();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'OTP_INVALID') {
        setOtpError(L('Mã OTP không đúng hoặc đã hết hạn. Vui lòng kiểm tra lại hoặc gửi mã mới.', 'The OTP is incorrect or expired. Check it again or request a new code.'));
      } else if (err instanceof ApiError && err.status === 429) {
        setOtpError(L('Bạn đã nhập sai quá nhiều lần. Vui lòng yêu cầu mã mới sau ít phút.', 'Too many incorrect attempts. Please request a new code in a few minutes.'));
      } else {
        setOtpError(describeError(err, t));
      }
      setOtpBusy(false);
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
      ) : otpMode ? (
        <div className="space-y-4">
          {otpError ? <Alert variant="error">{otpError}</Alert> : null}
          {!otpSent ? (
            <form onSubmit={onRequestOtp} noValidate className="space-y-4">
              <p className="text-sm leading-relaxed text-muted">
                {L('Nhập số điện thoại đã đăng ký (hoặc số mới để tạo tài khoản). Chúng tôi sẽ gửi mã OTP 6 số.', 'Enter your registered phone number (or a new one to create an account). We will send a 6-digit OTP.')}
              </p>
              <Field id="login-otp-phone" label={L('Số điện thoại', 'Phone number')} required>
                <Input
                  id="login-otp-phone"
                  type="tel"
                  inputMode="tel"
                  autoComplete="tel"
                  placeholder="+84901234567"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  disabled={otpBusy}
                  autoFocus
                />
              </Field>
              <Button type="submit" variant="primary" size="lg" className="w-full" loading={otpBusy}>
                {L('Gửi mã OTP', 'Send OTP')}
              </Button>
            </form>
          ) : (
            <form onSubmit={onVerifyOtp} noValidate className="space-y-4">
              <Alert variant="info">
                {L('Nếu số {phone} hợp lệ, mã OTP 6 số đã được gửi (hiệu lực 5 phút).', 'If {phone} is valid, a 6-digit OTP has been sent (valid for 5 minutes).', { phone: phone.trim() })}
              </Alert>
              <Field id="login-otp-code" label={L('Mã OTP', 'OTP code')} required>
                <Input
                  id="login-otp-code"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  placeholder="123456"
                  value={otpCode}
                  onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  disabled={otpBusy}
                  autoFocus
                />
              </Field>
              <Button type="submit" variant="primary" size="lg" className="w-full" loading={otpBusy}>
                {L('Xác nhận và đăng nhập', 'Verify and sign in')}
              </Button>
              <button
                type="button"
                className="w-full text-center text-sm font-medium text-accent hover:underline"
                onClick={() => {
                  setOtpSent(false);
                  setOtpCode('');
                  setOtpError(null);
                }}
                disabled={otpBusy}
              >
                {L('← Đổi số điện thoại', '← Change phone number')}
              </button>
            </form>
          )}
          <button
            type="button"
            className="w-full text-center text-sm font-medium text-muted hover:text-accent hover:underline"
            onClick={() => {
              setOtpMode(false);
              setOtpError(null);
              setOtpSent(false);
            }}
          >
            {L('← Đăng nhập bằng email và mật khẩu', '← Sign in with email and password')}
          </button>
        </div>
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
          <button
            type="button"
            className="w-full text-center text-sm font-medium text-accent hover:underline"
            onClick={() => {
              setOtpMode(true);
              setFormError(null);
              setOtpError(null);
            }}
          >
            {L('Đăng nhập bằng mã OTP điện thoại', 'Sign in with a phone OTP')}
          </button>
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