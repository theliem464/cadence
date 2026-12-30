'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { api, describeError } from '@/lib/api';
import { ROLE_LABEL, formatDateTime, useL } from '@/lib/p2';
import { Alert, Badge, Button, Spinner } from '@/components/ui';

interface SharedItem {
  memberId: string;
  type: 'note' | 'folder' | 'calendar';
  id: string;
  name: string | null;
  role: string;
  owner: { id: string; displayName: string | null };
  sharedAt: string;
  updatedAt: string;
}

function hrefOf(it: SharedItem): string {
  if (it.type === 'note') return `/notes/${it.id}`;
  if (it.type === 'calendar') return '/calendar';
  return '/notes';
}

export default function SharedWithMePage() {
  const L = useL();
  const [items, setItems] = useState<SharedItem[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (nextCursor?: string | null) => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.get<{ items: SharedItem[]; nextCursor: string | null }>('/me/shared-with-me', {
        query: { limit: 20, cursor: nextCursor ?? undefined },
      });
      setItems((prev) => (nextCursor ? [...prev, ...res.items] : res.items));
      setCursor(res.nextCursor);
    } catch (err) {
      setError(describeError(err, (k) => k));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(null);
  }, [load]);

  return (
    <div className="mx-auto w-full max-w-4xl space-y-4">
      <header>
        <h1 className="text-xl font-bold text-ink sm:text-2xl">{L('Được chia sẻ với tôi', 'Shared with me')}</h1>
        <p className="mt-1 text-sm text-muted">{L('Thư mục, ghi chú và lịch mà người khác đã chia sẻ trực tiếp cho bạn.', 'Folders, notes and calendars other people shared directly with you.')}</p>
      </header>
      {error ? <Alert variant="error">{error}</Alert> : null}
      {loading && items.length === 0 ? (
        <Spinner label={L('Đang tải…', 'Loading…')} />
      ) : items.length === 0 ? (
        <div className="rounded-xl border border-dashed border-line bg-panel p-8 text-center text-sm text-muted">
          {L('Chưa có tài nguyên nào được chia sẻ với bạn.', 'Nothing has been shared with you yet.')}
        </div>
      ) : (
        <ul className="divide-y divide-line rounded-xl border border-line bg-panel">
          {items.map((it) => (
            <li key={it.memberId} className="flex flex-wrap items-center gap-3 px-4 py-3">
              <div className="min-w-0 flex-1">
                <Link href={hrefOf(it)} className="truncate text-sm font-semibold text-ink hover:text-accent">
                  {it.name ?? L('(Ghi chú bị khoá)', '(Locked note)')}
                </Link>
                <p className="text-xs text-muted">
                  {it.type === 'note' ? L('Ghi chú', 'Note') : it.type === 'folder' ? L('Thư mục', 'Folder') : L('Lịch', 'Calendar')} · {L('chia sẻ bởi', 'shared by')} {it.owner.displayName ?? '—'} · {formatDateTime(it.sharedAt)}
                </p>
              </div>
              <Badge variant={it.role === 'EDITOR' ? 'accent' : it.role === 'COMMENTER' ? 'info' : 'neutral'}>
                {L(ROLE_LABEL[it.role]?.vi ?? it.role, ROLE_LABEL[it.role]?.en ?? it.role)}
              </Badge>
              <Link href={hrefOf(it)} className="rounded-lg border border-line px-3 py-1.5 text-sm font-medium text-ink hover:border-accent hover:text-accent">
                {L('Mở', 'Open')}
              </Link>
            </li>
          ))}
        </ul>
      )}
      {cursor ? (
        <Button variant="outline" loading={loading} onClick={() => void load(cursor)}>
          {L('Tải thêm', 'Load more')}
        </Button>
      ) : null}
    </div>
  );
}