'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, describeError } from '@/lib/api';
import { formatDateTime, useL } from '@/lib/p2';
import { Badge, Button, cn } from './ui';

interface NotificationItem {
  id: string;
  type: string;
  title: string;
  body: string;
  data: { url?: string } & Record<string, unknown>;
  isSecurity: boolean;
  isRead: boolean;
  createdAt: string;
}

/** Chuông thông báo in-app: badge chưa đọc + dropdown, đọc 1/tất cả, xoá. */
export function NotificationBell() {
  const L = useL();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [count, setCount] = useState(0);
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  const loadCount = useCallback(async () => {
    try {
      const res = await api.get<{ count: number }>('/notifications/unread-count');
      setCount(res.count);
    } catch {
      /* bỏ qua lỗi mạng định kỳ */
    }
  }, []);

  const loadItems = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.get<{ items: NotificationItem[] }>('/notifications', { query: { limit: 20 } });
      setItems(res.items);
    } catch (err) {
      setError(describeError(err, (k) => k));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadCount();
    const timer = window.setInterval(() => void loadCount(), 30_000);
    return () => window.clearInterval(timer);
  }, [loadCount]);

  useEffect(() => {
    if (!open) return;
    void loadItems();
    void loadCount();
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, loadItems, loadCount]);

  const openItem = async (n: NotificationItem) => {
    if (!n.isRead) {
      try {
        await api.post(`/notifications/${n.id}/read`);
        setItems((prev) => prev.map((x) => (x.id === n.id ? { ...x, isRead: true } : x)));
        setCount((c) => Math.max(0, c - 1));
      } catch {
        /* ignore */
      }
    }
    setOpen(false);
    if (typeof n.data?.url === 'string' && n.data.url.startsWith('/')) router.push(n.data.url);
  };

  const readAll = async () => {
    try {
      await api.post('/notifications/read-all');
      setItems((prev) => prev.map((x) => ({ ...x, isRead: true })));
      setCount(0);
    } catch (err) {
      setError(describeError(err, (k) => k));
    }
  };

  const remove = async (id: string) => {
    try {
      await api.del(`/notifications/${id}`);
      setItems((prev) => prev.filter((x) => x.id !== id));
      void loadCount();
    } catch (err) {
      setError(describeError(err, (k) => k));
    }
  };

  return (
    <div className="relative" ref={rootRef}>
      <button
        type="button"
        aria-label={count > 0 ? L('Thông báo ({n} chưa đọc)', 'Notifications ({n} unread)', { n: count }) : L('Thông báo', 'Notifications')}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="relative flex h-9 w-9 items-center justify-center rounded-lg border border-line bg-panel text-ink hover:bg-panel-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="h-[1.15rem] w-[1.15rem]" aria-hidden="true">
          <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
          <path d="M13.73 21a2 2 0 0 1-3.46 0" />
        </svg>
        {count > 0 ? (
          <span className="absolute -right-1 -top-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-red-600 px-1 text-[10px] font-bold text-white" aria-hidden="true">
            {count > 99 ? '99+' : count}
          </span>
        ) : null}
      </button>
      {open ? (
        <div className="absolute right-0 z-40 mt-2 w-[min(22rem,calc(100vw-2rem))] overflow-hidden rounded-xl border border-line bg-panel shadow-xl">
          <div className="flex items-center justify-between gap-2 border-b border-line px-3 py-2">
            <span className="text-sm font-semibold text-ink">{L('Thông báo', 'Notifications')}</span>
            <div className="flex items-center gap-1">
              <Button variant="ghost" size="sm" onClick={() => void readAll()} disabled={count === 0}>
                {L('Đọc tất cả', 'Read all')}
              </Button>
            </div>
          </div>
          {error ? <p className="px-3 py-2 text-xs text-red-600">{error}</p> : null}
          <div className="max-h-96 overflow-y-auto">
            {loading && items.length === 0 ? (
              <p className="px-3 py-4 text-center text-sm text-muted">{L('Đang tải…', 'Loading…')}</p>
            ) : items.length === 0 ? (
              <p className="px-3 py-6 text-center text-sm text-muted">{L('Chưa có thông báo nào.', 'No notifications yet.')}</p>
            ) : (
              <ul className="divide-y divide-line">
                {items.map((n) => (
                  <li key={n.id} className={cn('flex items-start gap-2 px-3 py-2', !n.isRead && 'bg-accent-soft/40')}>
                    <button type="button" onClick={() => void openItem(n)} className="min-w-0 flex-1 text-left">
                      <p className="flex items-center gap-1.5 text-sm font-medium text-ink">
                        {!n.isRead ? <span className="h-2 w-2 shrink-0 rounded-full bg-accent" aria-hidden="true" /> : null}
                        <span className="truncate">{n.title}</span>
                        {n.isSecurity ? <Badge variant="danger">{L('Bảo mật', 'Security')}</Badge> : null}
                      </p>
                      <p className="line-clamp-2 text-xs text-muted">{n.body}</p>
                      <p className="mt-0.5 text-[11px] text-muted">{formatDateTime(n.createdAt)}</p>
                    </button>
                    <button
                      type="button"
                      aria-label={L('Xoá thông báo', 'Delete notification')}
                      onClick={() => void remove(n.id)}
                      className="rounded p-1 text-muted hover:bg-panel-2 hover:text-ink"
                    >
                      ×
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="border-t border-line px-3 py-2 text-center">
            <Link href="/settings#notifications" onClick={() => setOpen(false)} className="text-xs font-medium text-accent hover:underline">
              {L('Tuỳ chọn thông báo', 'Notification preferences')}
            </Link>
          </div>
        </div>
      ) : null}
    </div>
  );
}