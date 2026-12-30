'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { api, describeError } from '@/lib/api';
import { formatDateTime, useL } from '@/lib/p2';
import { useToast } from './toast';
import { Alert, Badge, Button, Spinner, Textarea, cn } from './ui';

export interface CommentAnchorInput {
  from: number;
  to: number;
  text: string;
}

interface CommentAuthor {
  id: string;
  displayName: string;
  avatarKey: string | null;
}
export interface CommentItem {
  id: string;
  parentId: string | null;
  body: string;
  author: CommentAuthor | null;
  guestName: string | null;
  anchor: { from: number; to: number; text: string } | null;
  isResolved: boolean;
  editedAt: string | null;
  isHidden: boolean;
  createdAt: string;
  canEdit: boolean;
  canDelete: boolean;
  canResolve: boolean;
  canHide: boolean;
  replies?: CommentItem[];
}

const MENTION_RE = /@\[([^\]\n]{1,80})\]\(user:([0-9a-fA-F-]{36})\)/g;

/** Hiển thị nội dung bình luận: token @[Tên](user:id) → @Tên được tô màu. */
export function CommentBody({ body }: { body: string }) {
  const nodes: ReactNode[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  const re = new RegExp(MENTION_RE.source, 'g');
  while ((m = re.exec(body)) !== null) {
    if (m.index > last) nodes.push(body.slice(last, m.index));
    nodes.push(
      <span key={`${m.index}`} className="rounded bg-accent-soft px-1 font-medium text-accent">
        @{m[1]}
      </span>,
    );
    last = m.index + m[0].length;
  }
  if (last < body.length) nodes.push(body.slice(last));
  return <p className="whitespace-pre-wrap break-words text-sm text-ink">{nodes}</p>;
}

interface MentionUser {
  id: string;
  displayName: string;
  email: string | null;
}

function MentionTextarea({
  value,
  onChange,
  mentionResource,
  placeholder,
  rows = 2,
  id,
}: {
  value: string;
  onChange: (v: string) => void;
  mentionResource?: { type: 'notes' | 'calendars'; id: string };
  placeholder?: string;
  rows?: number;
  id: string;
}) {
  const L = useL();
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [users, setUsers] = useState<MentionUser[]>([]);

  useEffect(() => {
    if (!mentionResource || !open) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      api
        .get<{ items: MentionUser[] }>(`/resources/${mentionResource.type}/${mentionResource.id}/mentionable-users`, { query: { q, limit: 8 } })
        .then((res) => {
          if (!cancelled) setUsers(res.items);
        })
        .catch(() => {
          if (!cancelled) setUsers([]);
        });
    }, 200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [mentionResource, q, open]);

  const pick = (u: MentionUser) => {
    const insert = `@[${u.displayName}](user:${u.id}) `;
    onChange(`${value}${value && !value.endsWith(' ') && !value.endsWith('\n') ? ' ' : ''}${insert}`);
    setOpen(false);
    setQ('');
  };

  return (
    <div className="relative">
      <Textarea
        id={id}
        rows={rows}
        value={value}
        placeholder={placeholder}
        onChange={(e) => {
          const next = e.target.value;
          onChange(next);
          // Mở gợi ý mention khi gõ '@' ở cuối
          const tail = /(?:^|\s)@([^\s@\[\]]{0,30})$/.exec(next);
          if (tail && mentionResource) {
            setQ(tail[1] ?? '');
            setOpen(true);
          } else if (open) {
            setOpen(false);
          }
        }}
        aria-label={placeholder}
      />
      {open && mentionResource ? (
        <div className="absolute z-20 mt-1 w-full max-w-sm overflow-hidden rounded-lg border border-line bg-panel shadow-lg">
          {users.length === 0 ? (
            <p className="px-3 py-2 text-xs text-muted">{L('Không có người dùng phù hợp (chỉ gợi ý người có quyền xem).', 'No matching users (only people with access are suggested).')}</p>
          ) : (
            <ul>
              {users.map((u) => (
                <li key={u.id}>
                  <button type="button" className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-sm hover:bg-panel-2" onClick={() => pick(u)}>
                    <span className="truncate text-ink">{u.displayName}</span>
                    <span className="truncate text-xs text-muted">{u.email}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </div>
  );
}

export function CommentsPanel({
  resourceType,
  resourceId,
  mentionResource,
  anchor,
  onAnchorConsumed,
  title,
}: {
  resourceType: 'NOTE' | 'EVENT';
  resourceId: string;
  mentionResource?: { type: 'notes' | 'calendars'; id: string };
  anchor?: CommentAnchorInput | null;
  onAnchorConsumed?: () => void;
  title?: string;
}) {
  const L = useL();
  const { showToast } = useToast();
  const [items, setItems] = useState<CommentItem[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [replyTo, setReplyTo] = useState<string | null>(null);
  const [replyBody, setReplyBody] = useState('');
  const [editId, setEditId] = useState<string | null>(null);
  const [editBody, setEditBody] = useState('');
  const pendingAnchor = useRef<CommentAnchorInput | null>(null);

  useEffect(() => {
    if (anchor) pendingAnchor.current = anchor;
  }, [anchor]);

  const load = useCallback(
    async (nextCursor?: string | null) => {
      if (nextCursor) setLoadingMore(true);
      else setLoading(true);
      setError(null);
      try {
        const res = await api.get<{ items: CommentItem[]; nextCursor: string | null }>('/comments', {
          query: { resourceType, resourceId, includeResolved: 'true', limit: 20, cursor: nextCursor ?? undefined },
        });
        setItems((prev) => (nextCursor ? [...prev, ...res.items] : res.items));
        setCursor(res.nextCursor);
      } catch (err) {
        setError(describeError(err, (k) => k));
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [resourceType, resourceId],
  );

  useEffect(() => {
    void load(null);
  }, [load]);

  const refresh = useCallback(() => load(null), [load]);

  const post = async () => {
    const text = body.trim();
    if (!text || busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.post('/comments', {
        resourceType,
        resourceId,
        body: text,
        ...(pendingAnchor.current ? { anchor: pendingAnchor.current } : {}),
      });
      setBody('');
      pendingAnchor.current = null;
      onAnchorConsumed?.();
      await refresh();
    } catch (err) {
      setError(describeError(err, (k) => k));
    } finally {
      setBusy(false);
    }
  };

  const postReply = async (parentId: string) => {
    const text = replyBody.trim();
    if (!text || busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.post('/comments', { resourceType, resourceId, body: text, parentId });
      setReplyBody('');
      setReplyTo(null);
      await refresh();
    } catch (err) {
      setError(describeError(err, (k) => k));
    } finally {
      setBusy(false);
    }
  };

  const act = async (fn: () => Promise<unknown>, okMsg?: string) => {
    setError(null);
    try {
      await fn();
      if (okMsg) showToast(okMsg, 'success');
      await refresh();
    } catch (err) {
      setError(describeError(err, (k) => k));
    }
  };

  const actions = (c: CommentItem, rootId: string | null) => (
    <div className="mt-1 flex flex-wrap items-center gap-1">
      {rootId === null && c.canResolve ? (
        <Button variant="ghost" size="sm" onClick={() => void act(() => api.post(`/comments/${c.id}/${c.isResolved ? 'reopen' : 'resolve'}`), c.isResolved ? L('Đã mở lại', 'Reopened') : L('Đã giải quyết', 'Resolved'))}>
          {c.isResolved ? L('Mở lại', 'Reopen') : L('Giải quyết', 'Resolve')}
        </Button>
      ) : null}
      {c.canHide ? (
        <Button variant="ghost" size="sm" onClick={() => void act(() => api.post(`/comments/${c.id}/${c.isHidden ? 'unhide' : 'hide'}`), c.isHidden ? L('Đã bỏ ẩn', 'Unhidden') : L('Đã ẩn', 'Hidden'))}>
          {c.isHidden ? L('Bỏ ẩn', 'Unhide') : L('Ẩn', 'Hide')}
        </Button>
      ) : null}
      {c.canEdit ? (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            setEditId(c.id);
            setEditBody(c.body);
          }}
        >
          {L('Sửa', 'Edit')}
        </Button>
      ) : null}
      {c.canDelete ? (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            if (window.confirm(L('Xoá bình luận này?', 'Delete this comment?'))) void act(() => api.del(`/comments/${c.id}`), L('Đã xoá bình luận', 'Comment deleted'));
          }}
        >
          {L('Xoá', 'Delete')}
        </Button>
      ) : null}
      {rootId === null ? (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            setReplyTo(replyTo === c.id ? null : c.id);
            setReplyBody('');
          }}
        >
          {L('Trả lời', 'Reply')}
        </Button>
      ) : null}
    </div>
  );

  const card = (c: CommentItem, rootId: string | null) => (
    <div key={c.id} className={cn('rounded-lg border border-line bg-panel p-3', c.isHidden && 'opacity-70')}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-semibold text-ink">{c.author?.displayName ?? L('Khách', 'Guest')}</span>
        {c.isResolved ? <Badge variant="success">{L('Đã giải quyết', 'Resolved')}</Badge> : null}
        {c.isHidden ? <Badge variant="warn">{L('Đã ẩn', 'Hidden')}</Badge> : null}
        {c.editedAt ? <span className="text-xs text-muted">{L('đã chỉnh sửa', 'edited')}</span> : null}
        <span className="text-xs text-muted">{formatDateTime(c.createdAt)}</span>
      </div>
      {c.anchor ? (
        <blockquote className="mt-1 border-l-2 border-accent/50 pl-2 text-xs italic text-muted">“{c.anchor.text}”</blockquote>
      ) : null}
      {editId === c.id ? (
        <div className="mt-2 space-y-2">
          <Textarea aria-label={L('Sửa bình luận', 'Edit comment')} value={editBody} onChange={(e) => setEditBody(e.target.value)} rows={2} />
          <div className="flex gap-2">
            <Button
              variant="primary"
              size="sm"
              loading={busy}
              onClick={() =>
                void (async () => {
                  const text = editBody.trim();
                  if (!text) return;
                  setBusy(true);
                  setError(null);
                  try {
                    await api.patch(`/comments/${c.id}`, { body: text });
                    setEditId(null);
                    await refresh();
                  } catch (err) {
                    setError(describeError(err, (k) => k));
                  } finally {
                    setBusy(false);
                  }
                })()
              }
            >
              {L('Lưu', 'Save')}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setEditId(null)}>
              {L('Huỷ', 'Cancel')}
            </Button>
          </div>
        </div>
      ) : (
        <div className="mt-1">
          <CommentBody body={c.body} />
        </div>
      )}
      {editId !== c.id ? actions(c, rootId) : null}
    </div>
  );

  return (
    <section aria-label={title ?? L('Bình luận', 'Comments')} className="space-y-3">
      <h3 className="text-sm font-semibold text-ink">{title ?? L('Bình luận', 'Comments')}</h3>
      {error ? <Alert variant="error">{error}</Alert> : null}
      {loading ? (
        <Spinner label={L('Đang tải bình luận…', 'Loading comments…')} />
      ) : items.length === 0 ? (
        <p className="text-sm text-muted">{L('Chưa có bình luận nào.', 'No comments yet.')}</p>
      ) : (
        <div className="space-y-3">
          {items.map((c) => (
            <div key={c.id} className="space-y-2">
              {card(c, null)}
              {c.replies && c.replies.length > 0 ? <div className="ml-4 space-y-2 border-l-2 border-line pl-3">{c.replies.map((r) => card(r, c.id))}</div> : null}
              {replyTo === c.id ? (
                <div className="ml-4 space-y-2 border-l-2 border-line pl-3">
                  <MentionTextarea id={`reply-${c.id}`} value={replyBody} onChange={setReplyBody} mentionResource={mentionResource} placeholder={L('Viết trả lời…', 'Write a reply…')} rows={2} />
                  <div className="flex gap-2">
                    <Button variant="primary" size="sm" loading={busy} onClick={() => void postReply(c.id)}>
                      {L('Gửi trả lời', 'Send reply')}
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => setReplyTo(null)}>
                      {L('Huỷ', 'Cancel')}
                    </Button>
                  </div>
                </div>
              ) : null}
            </div>
          ))}
          {cursor ? (
            <Button variant="outline" size="sm" loading={loadingMore} onClick={() => void load(cursor)}>
              {L('Tải thêm bình luận', 'Load more comments')}
            </Button>
          ) : null}
        </div>
      )}

      <div className="space-y-2 rounded-lg border border-line p-3">
        {anchor ? (
          <p className="rounded bg-accent-soft px-2 py-1 text-xs text-accent">
            {L('Bình luận cho đoạn đã chọn:', 'Commenting on selected text:')} “{anchor.text.slice(0, 140)}”
          </p>
        ) : null}
        <MentionTextarea id="new-comment" value={body} onChange={setBody} mentionResource={mentionResource} placeholder={L('Viết bình luận… gõ @ để nhắc tên', 'Write a comment… type @ to mention')} rows={2} />
        <div className="flex justify-end">
          <Button variant="primary" size="sm" loading={busy} disabled={!body.trim()} onClick={() => void post()}>
            {L('Gửi bình luận', 'Post comment')}
          </Button>
        </div>
      </div>
    </section>
  );
}