'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { api, describeError } from '@/lib/api';
import { useI18n } from '@/lib/i18n';
import { AlertTriangleIcon, CheckCircleIcon } from '@/components/icons';
import { Alert, Spinner, buttonClasses } from '@/components/ui';
import { AuthHeader } from './parts';

type VerifyState = 'missing' | 'verifying' | 'success' | 'error';

export function VerifyEmailView() {
  const { t } = useI18n();
  const searchParams = useSearchParams();
  const token = searchParams.get('token') ?? '';
  const [state, setState] = useState<VerifyState>(token ? 'verifying' : 'missing');
  const [message, setMessage] = useState<string | null>(null);
  const startedRef = useRef(false);

  useEffect(() => {
    if (!token) {
      setState('missing');
      return;
    }
    if (startedRef.current) return;
    startedRef.current = true;
    (async () => {
      setState('verifying');
      try {
        await api.post('/auth/verify-email', { token }, { auth: 'none' });
        setState('success');
      } catch (err) {
        setMessage(describeError(err, t));
        setState('error');
      }
    })();
    // Chỉ chạy một lần cho token hiện tại (StrictMode không gọi API hai lần nhờ startedRef).
  }, [token, t]);

  return (
    <div>
      <AuthHeader title={t('auth.verify.title')} />
      {state === 'verifying' ? (
        <div className="flex flex-col items-center gap-3 py-6 text-center" role="status" aria-live="polite">
          <Spinner className="h-8 w-8 text-accent" />
          <p className="text-sm text-muted">{t('auth.verify.verifying')}</p>
        </div>
      ) : null}

      {state === 'success' ? (
        <div className="space-y-4">
          <div className="flex flex-col items-center gap-2 py-2 text-center">
            <span className="flex h-12 w-12 items-center justify-center rounded-full bg-emerald-100 text-emerald-600 dark:bg-emerald-950 dark:text-emerald-300">
              <CheckCircleIcon className="h-7 w-7" />
            </span>
            <h2 className="text-lg font-semibold text-ink">{t('auth.verify.successTitle')}</h2>
            <p className="text-sm leading-relaxed text-muted">{t('auth.verify.successDesc')}</p>
          </div>
          <div className="flex flex-col gap-2 sm:flex-row">
            <Link href="/notes" className={buttonClasses('primary', 'md', 'flex-1')}>
              {t('auth.verify.goNotes')}
            </Link>
            <Link href="/login" className={buttonClasses('secondary', 'md', 'flex-1')}>
              {t('auth.verify.goLogin')}
            </Link>
          </div>
        </div>
      ) : null}

      {state === 'error' || state === 'missing' ? (
        <div className="space-y-4">
          <div className="flex flex-col items-center gap-2 py-2 text-center">
            <span className="flex h-12 w-12 items-center justify-center rounded-full bg-red-100 text-red-600 dark:bg-red-950 dark:text-red-300">
              <AlertTriangleIcon className="h-7 w-7" />
            </span>
            <h2 className="text-lg font-semibold text-ink">{t('auth.verify.failedTitle')}</h2>
          </div>
          <Alert variant="error">{state === 'missing' ? t('auth.verify.missingToken') : (message ?? t('auth.verify.missingToken'))}</Alert>
          <div className="flex flex-col gap-2 sm:flex-row">
            <Link href="/login" className={buttonClasses('primary', 'md', 'flex-1')}>
              {t('auth.verify.goLogin')}
            </Link>
            <Link href="/notes" className={buttonClasses('secondary', 'md', 'flex-1')}>
              {t('auth.verify.goNotes')}
            </Link>
          </div>
        </div>
      ) : null}
    </div>
  );
}
