import type { Metadata } from 'next';
import { CalendarPageClient } from '@/components/calendar/calendar-page-client';

export const metadata: Metadata = { title: 'Lịch' };

export default function CalendarPage() {
  return <CalendarPageClient />;
}