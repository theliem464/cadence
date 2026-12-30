import type { Metadata } from 'next';
import { TemplatesView } from '@/components/notes/templates-view';

export const metadata: Metadata = { title: 'Mẫu ghi chú' };

export default function TemplatesPage() {
  return <TemplatesView />;
}
