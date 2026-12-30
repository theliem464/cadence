'use client';

import { useI18n } from '@/lib/i18n';
import { PageSpinner } from '@/components/ui';

export default function RootLoading() {
  const { t } = useI18n();
  return (
    <div className="flex min-h-dvh items-center justify-center">
      <PageSpinner label={t('common.loading')} />
    </div>
  );
}
