import type { Metadata } from 'next';
import { SearchView } from '@/components/notes/search-view';

export const metadata: Metadata = { title: 'Tìm kiếm' };

export default function SearchPage() {
  return <SearchView />;
}
