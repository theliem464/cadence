import type { Metadata } from 'next';
import { NoteWorkspace } from '@/components/notes/note-workspace';

export const metadata: Metadata = { title: 'Ghi chú' };

export default async function NoteDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <NoteWorkspace noteId={id} />;
}
