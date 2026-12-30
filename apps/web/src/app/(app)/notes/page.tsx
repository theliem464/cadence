import type { Metadata } from 'next';
import { NotesBrowser } from '@/components/notes/notes-browser';

export const metadata: Metadata = { title: 'Ghi chú' };

export default function NotesPage() {
  return <NotesBrowser />;
}
