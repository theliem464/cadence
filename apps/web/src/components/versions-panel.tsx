'use client';

import { useCallback, useEffect, useState } from 'react';
import { api, describeError } from '@/lib/api';
import { formatDateTime, useL } from '@/lib/p2';
import type { NoteFull } from '@/lib/types';
import { useToast } from './toast';
import { TiptapViewer } from './tiptap-viewer';
import { Alert, Badge, Button, Spinner, cn } from './ui';

interface VersionMeta {
  id: string;
  versionNumber: number;
  title: string;
  kind: 'AUTO' | 'MANUAL' | 'ROLLBACK';
  sourceVersion: number | null;
  createdBy: { id: string; displayName: string | null };
  createdAt: string;
  textLength?: number;
}
interface VersionDiff {
  from: { id: string; versionNumber: number; title: string };
  to: { id: string; versionNumber: number; title: string };
  titleChanged: { changed: boolean; from: string; to: string };
  stats: { added: number; removed: number; unchanged: number };
  hunks: Array<{ type: 'equal' | 'add' | 'remove'; lines: string[] }>;
}

export function VersionsPanel({
  noteId,
  canEdit,
  onRestored,
}: {
  noteId: string;
  canEdit: boolean;
  onRestored: (note: NoteFull) => void;
}) {
  const L = useL();
  const { showToast } = useToast();
  const [items, setItems] = useState<VersionMeta[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [viewing, setViewing] = useState<{ meta: VersionMeta; contentJson: unknown; contentText: string } | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [diff, setDiff] = useState<VersionDiff | null>(null);

  const load = useCallback(
    async (nextCursor?: string | null) => {
      if (nextCursor) setBusy(true);
      else setLoading(true);
      setError(null);
      try {
        const res = await api.get<{ items: VersionMeta[]; nextCursor: string | null }>(`/notes/${noteId}/versions`, {
          query: { limit: 20, cursor: nextCursor ?? undefined },
        });
        setItems((prev) => (nextCursor ? [...prev, ...res.items] : res.items));
        setCursor(res.nextCursor);
      } catch (err) {
        setError(describeError(err, (k) => k));
      } finally {
        setLoading(false);
        setBusy(false);
      }
    },
    [noteId],
  );

  useEffect(() => {
    void load(null);
  }, [load]);

  const snapshot = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.post(`/notes/${noteId}/versions`, {});
      showToast(L('Đã lưu mốc phiên bản', 'Snapshot saved'), 'success');
      await load(null);
    } catch (err) {
      setError(describeError(err, (k) => k));
    } finally {
      setBusy(false);
    }
  };

  const view = async (meta: VersionMeta) => {
    setError(null);
    try {
      const res = await api.get<VersionMeta & { contentJson: unknown; contentText: string }>(`/notes/${noteId}/versions/${meta.id}`);
      setViewing({ meta, contentJson: res.contentJson, contentText: res.contentText });
      setDiff(null);
    } catch (err) {
      setError(describeError(err, (k) => k));
    }
  };

  const togglePick = async (meta: VersionMeta) => {
    setError(null);
    setViewing(null);
    let next = [...picked];
    if (next.includes(meta.id)) next = next.filter((id) => id !== meta.id);
    else {
      next.push(meta.id);
      if (next.length > 2) next = next.slice(-2);
    }
    setPicked(next);
    if (next.length === 2) {
      try {
        const [from, to] = next;
        const res = await api.get<VersionDiff>(`/notes/${noteId}/versions/diff`, { query: { from, to } });
        setDiff(res);
      } catch (err) {
        setDiff(null);
        setError(describeError(err, (k) => k));
      }
    } else {
      setDiff(null);
    }
  };

  const rollback = async (meta: VersionMeta) => {
    if (!window.confirm(L('Khôi phục nội dung từ bản v{version}? Một phiên bản mới sẽ được tạo.', 'Restore content from version {version}? A new version will be created.', { version: meta.versionNumber }))) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.post<{ ok: boolean; note: NoteFull }>(`/notes/${noteId}/versions/${meta.id}/rollback`);
      onRestored(res.note);
      showToast(L('Đã khôi phục phiên bản', 'Version restored'), 'success');
      setViewing(null);
      setDiff(null);
      setPicked([]);
      await load(null);
    } catch (err) {
      setError(describeError(err, (k) => k));
    } finally {
      setBusy(false);
    }
  };

  const kindBadge = (kind: VersionMeta['kind']) =>
    kind === 'MANUAL' ? (
      <Badge variant="accent">{L('Lưu mốc', 'Manual')}</Badge>
    ) : kind === 'ROLLBACK' ? (
      <Badge variant="warn">{L('Khôi phục', 'Rollback')}</Badge>
    ) : (
      <Badge variant="neutral">{L('Tự động', 'Auto')}</Badge>
    );

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted">{L('Chọn 2 phiên bản để so sánh. Tự động lưu tối đa 1 bản/10 phút khi đang sửa.', 'Pick two versions to compare. Auto snapshots at most once per 10 minutes while editing.')}</p>
        {canEdit ? (
          <Button variant="secondary" size="sm" loading={busy} onClick={() => void snapshot()}>
            {L('Lưu mốc hiện tại', 'Save snapshot')}
          </Button>
        ) : null}
      </div>
      {error ? <Alert variant="error">{error}</Alert> : null}
      {loading ? (
        <Spinner label={L('Đang tải lịch sử…', 'Loading history…')} />
      ) : items.length === 0 ? (
        <p className="text-sm text-muted">{L('Chưa có phiên bản nào. Phiên bản sẽ được tạo khi bạn sửa hoặc bấm “Lưu mốc”.', 'No versions yet. Versions appear when you edit or click “Save snapshot”.')}</p>
      ) : (
        <ul className="divide-y divide-line rounded-lg border border-line">
          {items.map((v) => {
            const order = picked.indexOf(v.id);
            return (
              <li key={v.id} className={cn('flex flex-wrap items-center gap-2 px-3 py-2', order > -1 && 'bg-accent-soft/40')}>
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-1.5 text-sm font-medium text-ink">
                    v{v.versionNumber} {kindBadge(v.kind)}
                    {order > -1 ? <Badge variant="info">{order === 0 ? L('Bản cũ (A)', 'From (A)') : L('Bản mới (B)', 'To (B)')}</Badge> : null}
                  </p>
                  <p className="truncate text-xs text-muted">
                    {v.title || L('(Không tiêu đề)', '(Untitled)')} · {v.createdBy.displayName ?? '—'} · {formatDateTime(v.createdAt)}
                    {v.sourceVersion ? ` · ${L('từ v', 'from v')}${v.sourceVersion}` : ''}
                  </p>
                </div>
                <Button variant="ghost" size="sm" onClick={() => void view(v)}>
                  {L('Xem', 'View')}
                </Button>
                <Button variant={order > -1 ? 'primary' : 'outline'} size="sm" onClick={() => void togglePick(v)}>
                  {order > -1 ? L('Bỏ chọn', 'Unpick') : L('So sánh', 'Compare')}
                </Button>
                {canEdit ? (
                  <Button variant="ghost" size="sm" onClick={() => void rollback(v)}>
                    {L('Khôi phục', 'Restore')}
                  </Button>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      {cursor ? (
        <Button variant="outline" size="sm" loading={busy} onClick={() => void load(cursor)}>
          {L('Tải thêm phiên bản', 'Load more versions')}
        </Button>
      ) : null}

      {diff ? (
        <div className="rounded-lg border border-line">
          <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2 text-sm">
            <span className="font-semibold text-ink">
              {L('So sánh v{from} → v{to}', 'Diff v{from} → v{to}', { from: diff.from.versionNumber, to: diff.to.versionNumber })}
            </span>
            <Badge variant="success">+{diff.stats.added}</Badge>
            <Badge variant="danger">−{diff.stats.removed}</Badge>
          </div>
          {diff.titleChanged.changed ? (
            <p className="border-b border-line px-3 py-2 text-xs text-muted">
              {L('Tiêu đề:', 'Title:')} <span className="line-through">{diff.titleChanged.from || '—'}</span> → <span className="font-medium text-ink">{diff.titleChanged.to || '—'}</span>
            </p>
          ) : null}
          <div className="max-h-80 overflow-auto p-2 font-mono text-xs">
            {diff.hunks.map((h, i) => (
              <div
                key={i}
                className={cn(
                  'whitespace-pre-wrap break-words rounded px-2 py-0.5',
                  h.type === 'add' && 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
                  h.type === 'remove' && 'bg-red-500/15 text-red-700 line-through dark:text-red-300',
                  h.type === 'equal' && 'text-muted',
                )}
              >
                {h.lines.map((line, j) => (
                  <div key={j}>
                    {h.type === 'add' ? '+ ' : h.type === 'remove' ? '− ' : '  '}
                    {line || ' '}
                  </div>
                ))}
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {viewing ? (
        <div className="rounded-lg border border-line">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-3 py-2">
            <span className="text-sm font-semibold text-ink">
              {L('Bản v{n}', 'Version v{n}', { n: viewing.meta.versionNumber })} · {viewing.meta.title || L('(Không tiêu đề)', '(Untitled)')}
            </span>
            <div className="flex gap-2">
              {canEdit ? (
                <Button variant="secondary" size="sm" onClick={() => void rollback(viewing.meta)}>
                  {L('Khôi phục bản này', 'Restore this version')}
                </Button>
              ) : null}
              <Button variant="ghost" size="sm" onClick={() => setViewing(null)}>
                {L('Đóng', 'Close')}
              </Button>
            </div>
          </div>
          <div className="max-h-96 overflow-auto p-3">
            <TiptapViewer doc={viewing.contentJson} />
          </div>
        </div>
      ) : null}
    </div>
  );
}