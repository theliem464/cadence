'use client';

import { useEffect } from 'react';
import { useI18n } from '@/lib/i18n';
import { Alert, Button } from '@/components/ui';

export default function RootError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const { t } = useI18n();

  useEffect(() => {
    // Ghi log phía client để tiện chẩn đoán (không hiển thị stack cho người dùng).
    console.error('[Cadence] Unhandled UI error:', error);
  }, [error]);

  return (
    <div className="flex min-h-dvh items-center justify-center p-6">
      <main id="main-content" className="w-full max-w-md">
        <Alert variant="error" title={t('common.errorTitle')}>
          <p>{t('common.errorDesc')}</p>
          {error.digest ? <p className="mt-1 text-xs opacity-80">ID: {error.digest}</p> : null}
        </Alert>
        <div className="mt-4 flex justify-center">
          <Button variant="primary" onClick={reset}>
            {t('common.tryAgain')}
          </Button>
        </div>
      </main>
    </div>
  );
}
