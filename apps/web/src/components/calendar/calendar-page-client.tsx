'use client';

import dynamic from 'next/dynamic';
import { useI18n } from '@/lib/i18n';
import { PageSpinner } from '@/components/ui';

// FullCalendar chỉ render phía client (tránh lệch thủy hóa do phụ thuộc kích thước / múi giờ trình duyệt).
const CalendarView = dynamic(() => import('./calendar-view').then((mod) => mod.CalendarView), {
  ssr: false,
  loading: () => <CalendarLoading />,
});

function CalendarLoading() {
  const { t } = useI18n();
  return <PageSpinner label={t('common.loading')} />;
}

export function CalendarPageClient() {
  return <CalendarView />;
}