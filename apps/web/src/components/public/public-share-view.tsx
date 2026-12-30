'use client';

import { useCallback, useEffect, useState } from 'react';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { Underline } from '@tiptap/extension-underline';
import { Highlight } from '@tiptap/extension-highlight';
import { Link as TiptapLink } from '@tiptap/extension-link';
import { Placeholder } from '@tiptap/extension-placeholder';
import { ApiError, describeError } from '@/lib/api';
import { formatDateTime, publicApi, useL } from '@/lib/p2';
import { TiptapViewer } from '@/components/tiptap-viewer';
import { CommentBody } from '@/components/comments-panel';
import { Alert, Badge, Button, Field, Input, Spinner, Textarea } from '@/components/ui';

interface ShareMeta {
  resourceType: 'note' | 'folder' | 'calendar';
  resourceId: string;
  title: string | null;
  locked: boolean;
  permission: 'VIEW' | 'COMMENT' | 'EDIT';
  hasPassword: boolean;
  expiresAt: string | null;
  allowAttachmentDownload: boolean;
  color?: string;
  timezone?: string;
}

interface GuestCalendarEvent {
  busy?: true;
  id?: string;
  isAllDay: boolean;
  startAt?: string | null;
  endAt?: string | null;
  startDate?: string | null;
  endDate?: string | null;
  title?: string;
  description?: string | null;
  locationText?: string | null;
  color?: string | null;
  occurrenceKey?: string | null;
}
interface GuestNote {
  id: string;
  title: string;
  contentJson: unknown;
  contentText: string;
  version: number;
  updatedAt: string;
}
interface FolderItem {
  id: string;
  title: string;
  updatedAt: string;
}
interface GuestComment {
  id: string;
  parentId: string | null;
  body: string;
  guestName: string | null;
  editedAt: string | null;
  createdAt: string;
  canEdit: boolean;
  canDelete: boolean;
  replies?: GuestComment[];
}

const PERM_TEXT: Record<string, { vi: string; en: string }> = {
  VIEW: { vi: 'Chỉ xem', en: 'View only' },
  COMMENT: { vi: 'Được bình luận', en: 'Can comment' },
  EDIT: { vi: 'Được chỉnh sửa', en: 'Can edit' },
};

// ------------------------------------------------------------------ Quick TipTap editor (EDIT link)
function QuickEditor({ initialTitle, initialDoc, saving, error, onCancel, onSave }: { initialTitle: string; initialDoc: unknown; saving: boolean; error: string | null; onCancel: () => void; onSave: (title: string, contentJson: unknown) => void }) {
  const L = useL();
  const [title, setTitle] = useState(initialTitle);
  const editor = useEditor({
    immediatelyRender: false,
    extensions: [
      StarterKit,
      Underline,
      Highlight.configure({ multicolor: true }),
      TiptapLink.configure({ openOnClick: false, autolink: true }),
      Placeholder.configure({ placeholder: L('Nội dung ghi chú…', 'Note content…') }),
    ],
    content: (initialDoc as object) ?? { type: 'doc', content: [] },
    editorProps: { attributes: { class: 'prose-editor min-h-[220px] rounded-lg border border-line bg-panel p-3 text-sm text-ink focus:outline-none' } },
  });
  if (!editor) return <Spinner label={L('Đang tải trình soạn thảo…', 'Loading editor…')} />;
  return (
    <div className="space-y-3">
      {error ? <Alert variant="error">{error}</Alert> : null}
      <Field id="quick-title" label={L('Tiêu đề', 'Title')}>
        <Input id="quick-title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={500} />
      </Field>
      <div className="flex flex-wrap gap-1 rounded-lg border border-line bg-panel-2 p-1">
        <Button size="sm" variant={editor.isActive('bold') ? 'primary' : 'ghost'} onClick={() => editor.chain().focus().toggleBold().run()}><strong>B</strong></Button>
        <Button size="sm" variant={editor.isActive('italic') ? 'primary' : 'ghost'} onClick={() => editor.chain().focus().toggleItalic().run()}><em>I</em></Button>
        <Button size="sm" variant={editor.isActive('underline') ? 'primary' : 'ghost'} onClick={() => editor.chain().focus().toggleUnderline().run()}><u>U</u></Button>
        <Button size="sm" variant={editor.isActive('heading', { level: 2 }) ? 'primary' : 'ghost'} onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}>H2</Button>
        <Button size="sm" variant={editor.isActive('bulletList') ? 'primary' : 'ghost'} onClick={() => editor.chain().focus().toggleBulletList().run()}>•</Button>
        <Button size="sm" variant={editor.isActive('orderedList') ? 'primary' : 'ghost'} onClick={() => editor.chain().focus().toggleOrderedList().run()}>1.</Button>
        <Button size="sm" variant={editor.isActive('blockquote') ? 'primary' : 'ghost'} onClick={() => editor.chain().focus().toggleBlockquote().run()}>❝</Button>
        <Button size="sm" variant={editor.isActive('highlight') ? 'primary' : 'ghost'} onClick={() => editor.chain().focus().toggleHighlight({ color: '#fef08a' }).run()}>{L('Đánh dấu', 'Highlight')}</Button>
        <Button size="sm" variant="ghost" onClick={() => editor.chain().focus().undo().run()}>{L('Hoàn tác', 'Undo')}</Button>
      </div>
      <EditorContent editor={editor} />
      <div className="flex gap-2">
        <Button variant="primary" loading={saving} onClick={() => onSave(title, editor.getJSON())}>{L('Lưu thay đổi', 'Save changes')}</Button>
        <Button variant="ghost" onClick={onCancel}>{L('Huỷ', 'Cancel')}</Button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ Guest comments
function GuestComments({ token, noteId, canComment }: { token: string; noteId: string | null; canComment: boolean }) {
  const L = useL();
  const [items, setItems] = useState<GuestComment[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [guestName, setGuestName] = useState('');
  const [body, setBody] = useState('');
  const [replyTo, setReplyTo] = useState<string | null>(null);
  const [replyBody, setReplyBody] = useState('');
  const [editId, setEditId] = useState<string | null>(null);
  const [editBody, setEditBody] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    try {
      setGuestName(window.localStorage.getItem('cadence.guestName') ?? '');
    } catch {
      /* ignore */
    }
  }, []);

  const q = noteId ? `?noteId=${encodeURIComponent(noteId)}` : '';
  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await publicApi<{ items: GuestComment[] }>(`/public/s/${encodeURIComponent(token)}/comments${q}`);
      setItems(res.items ?? []);
    } catch (err) {
      setError(describeError(err, (k) => k));
    } finally {
      setLoading(false);
    }
  }, [token, q]);

  useEffect(() => {
    void load();
  }, [load]);

  const post = async (parentId?: string) => {
    const text = (parentId ? replyBody : body).trim();
    const name = guestName.trim();
    if (!text || !name || busy || !canComment) return;
    setBusy(true);
    setError(null);
    try {
      try {
        window.localStorage.setItem('cadence.guestName', name);
      } catch {
        /* ignore */
      }
      await publicApi(`/public/s/${encodeURIComponent(token)}/comments${q}`, { method: 'POST', body: { body: text, guestName: name, ...(parentId ? { parentId } : {}) } });
      if (parentId) {
        setReplyBody('');
        setReplyTo(null);
      } else setBody('');
      await load();
    } catch (err) {
      setError(describeError(err, (k) => k));
    } finally {
      setBusy(false);
    }
  };

  const act = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      setEditId(null);
      await load();
    } catch (err) {
      setError(describeError(err, (k) => k));
    }
  };

  const card = (c: GuestComment, root: boolean) => (
    <div key={c.id} className="rounded-lg border border-line bg-panel p-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-semibold text-ink">{c.guestName ?? L('Khách', 'Guest')}</span>
        {c.editedAt ? <span className="text-xs text-muted">{L('đã chỉnh sửa', 'edited')}</span> : null}
        <span className="text-xs text-muted">{formatDateTime(c.createdAt)}</span>
      </div>
      {editId === c.id ? (
        <div className="mt-2 space-y-2">
          <Textarea aria-label={L('Sửa bình luận', 'Edit comment')} value={editBody} onChange={(e) => setEditBody(e.target.value)} rows={2} />
          <div className="flex gap-2">
            <Button size="sm" variant="primary" loading={busy} onClick={() => void (async () => { const t = editBody.trim(); if (!t) return; setBusy(true); await act(() => publicApi(`/public/s/${encodeURIComponent(token)}/comments/${c.id}${q}`, { method: 'PATCH', body: { body: t } })); setBusy(false); })()}>{L('Lưu', 'Save')}</Button>
            <Button size="sm" variant="ghost" onClick={() => setEditId(null)}>{L('Huỷ', 'Cancel')}</Button>
          </div>
        </div>
      ) : (
        <div className="mt-1"><CommentBody body={c.body} /></div>
      )}
      <div className="mt-1 flex flex-wrap gap-1">
        {c.canEdit ? <Button size="sm" variant="ghost" onClick={() => { setEditId(c.id); setEditBody(c.body); }}>{L('Sửa', 'Edit')}</Button> : null}
        {c.canDelete ? <Button size="sm" variant="ghost" onClick={() => { if (window.confirm(L('Xoá bình luận này?', 'Delete this comment?'))) void act(() => publicApi(`/public/s/${encodeURIComponent(token)}/comments/${c.id}${q}`, { method: 'DELETE' })); }}>{L('Xoá', 'Delete')}</Button> : null}
        {root && canComment ? <Button size="sm" variant="ghost" onClick={() => { setReplyTo(replyTo === c.id ? null : c.id); setReplyBody(''); }}>{L('Trả lời', 'Reply')}</Button> : null}
      </div>
      {replyTo === c.id ? (
        <div className="mt-2 space-y-2 pl-3">
          <Textarea aria-label={L('Trả lời', 'Reply')} value={replyBody} onChange={(e) => setReplyBody(e.target.value)} rows={2} placeholder={L('Viết trả lời…', 'Write a reply…')} />
          <Button size="sm" variant="primary" loading={busy} onClick={() => void post(c.id)}>{L('Gửi trả lời', 'Send reply')}</Button>
        </div>
      ) : null}
    </div>
  );

  return (
    <section className="space-y-3 rounded-xl border border-line bg-panel p-4" aria-label={L('Bình luận', 'Comments')}>
      <h3 className="text-base font-semibold text-ink">{L('Bình luận', 'Comments')}</h3>
      {error ? <Alert variant="error">{error}</Alert> : null}
      {loading ? <Spinner label={L('Đang tải bình luận…', 'Loading comments…')} /> : items.length === 0 ? <p className="text-sm text-muted">{L('Chưa có bình luận nào.', 'No comments yet.')}</p> : (
        <div className="space-y-2">
          {items.map((c) => (
            <div key={c.id} className="space-y-2">
              {card(c, true)}
              {c.replies && c.replies.length > 0 ? <div className="ml-4 space-y-2 border-l-2 border-line pl-3">{c.replies.map((r) => card(r, false))}</div> : null}
            </div>
          ))}
        </div>
      )}
      {canComment ? (
        <div className="space-y-2 rounded-lg border border-line p-3">
          <Field id="guest-name" label={L('Tên hiển thị của bạn', 'Your display name')} required>
            <Input id="guest-name" value={guestName} onChange={(e) => setGuestName(e.target.value)} maxLength={120} placeholder={L('VD: Minh An', 'e.g. Alex')} />
          </Field>
          <Textarea aria-label={L('Nội dung bình luận', 'Comment')} value={body} onChange={(e) => setBody(e.target.value)} rows={2} placeholder={L('Viết bình luận…', 'Write a comment…')} maxLength={5000} />
          <Button variant="primary" size="sm" loading={busy} disabled={!body.trim() || !guestName.trim()} onClick={() => void post()}>{L('Gửi bình luận', 'Post comment')}</Button>
        </div>
      ) : (
        <p className="text-xs text-muted">{L('Link ở chế độ chỉ xem — không thể bình luận.', 'This link is view-only — commenting is disabled.')}</p>
      )}
    </section>
  );
}

// ------------------------------------------------------------------ Guest calendar (read-only)
function eventDayKey(ev: GuestCalendarEvent, timeZone: string | undefined): string {
  if (ev.isAllDay && ev.startDate) return ev.startDate.slice(0, 10);
  const raw = ev.startAt ?? (ev.isAllDay ? ev.startDate : null);
  if (!raw) return '';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return '';
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timeZone || undefined, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
  } catch {
    return d.toISOString().slice(0, 10);
  }
}

function eventTimeLabel(ev: GuestCalendarEvent, timeZone: string | undefined): string {
  if (ev.isAllDay) return '';
  const raw = ev.startAt;
  if (!raw) return '';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return '';
  try {
    return new Intl.DateTimeFormat('vi-VN', { timeZone: timeZone || undefined, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);
  } catch {
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }
}

function monthBounds(offset: number): { from: string; to: string; label: string; year: number; month: number } {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth() + offset, 1, 0, 0, 0, 0);
  const end = new Date(now.getFullYear(), now.getMonth() + offset + 1, 1, 0, 0, 0, 0);
  const label = start.toLocaleDateString('vi-VN', { month: 'long', year: 'numeric' });
  return { from: start.toISOString(), to: end.toISOString(), label, year: start.getFullYear(), month: start.getMonth() };
}

function GuestCalendar({ token, meta }: { token: string; meta: ShareMeta }) {
  const L = useL();
  const [offset, setOffset] = useState(0);
  const [events, setEvents] = useState<GuestCalendarEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const bounds = monthBounds(offset);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    publicApi<{ events: GuestCalendarEvent[] }>(
      `/public/s/${encodeURIComponent(token)}/calendar?from=${encodeURIComponent(bounds.from)}&to=${encodeURIComponent(bounds.to)}`,
    )
      .then((res) => {
        if (!cancelled) setEvents(res.events ?? []);
      })
      .catch((err) => {
        if (!cancelled) setError(describeError(err, (k) => k));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, offset]);

  const groups = new Map<string, GuestCalendarEvent[]>();
  for (const ev of events) {
    const key = eventDayKey(ev, meta.timezone);
    if (!key) continue;
    const list = groups.get(key) ?? [];
    list.push(ev);
    groups.set(key, list);
  }
  const days = [...groups.keys()].sort();

  return (
    <section className="rounded-xl border border-line bg-panel p-4 sm:p-5" aria-label={L('Lịch sự kiện', 'Calendar events')}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold capitalize text-ink">{bounds.label}</h2>
        <div className="flex gap-1.5">
          <Button variant="secondary" size="sm" onClick={() => setOffset((v) => v - 1)} aria-label={L('Tháng trước', 'Previous month')}>
            ‹
          </Button>
          <Button variant="secondary" size="sm" onClick={() => setOffset(0)}>
            {L('Tháng này', 'This month')}
          </Button>
          <Button variant="secondary" size="sm" onClick={() => setOffset((v) => v + 1)} aria-label={L('Tháng sau', 'Next month')}>
            ›
          </Button>
        </div>
      </div>
      {error ? <Alert variant="error" className="mb-2">{error}</Alert> : null}
      {loading ? (
        <div className="flex justify-center py-8"><Spinner label={L('Đang tải sự kiện…', 'Loading events…')} /></div>
      ) : days.length === 0 ? (
        <p className="rounded-lg border border-dashed border-line px-3 py-6 text-center text-sm text-muted">
          {L('Không có sự kiện nào trong tháng này.', 'No events this month.')}
        </p>
      ) : (
        <ul className="space-y-4">
          {days.map((day) => {
            const [y, m, d] = day.split('-');
            return (
              <li key={day}>
                <h3 className="mb-1.5 text-sm font-semibold text-accent">
                  {d}/{m}/{y}
                </h3>
                <ul className="space-y-1.5">
                  {(groups.get(day) ?? []).map((ev, idx) => (
                    <li
                      key={`${ev.id ?? 'busy'}-${ev.occurrenceKey ?? ev.startAt ?? idx}`}
                      className="flex gap-3 rounded-lg border border-line bg-panel-2/50 px-3 py-2"
                      style={!ev.busy && (meta.color || ev.color) ? { borderLeft: `4px solid ${ev.color ?? meta.color}` } : undefined}
                    >
                      <span className="w-14 shrink-0 pt-0.5 text-xs font-medium text-muted">
                        {ev.isAllDay ? L('Cả ngày', 'All day') : eventTimeLabel(ev, meta.timezone)}
                      </span>
                      <div className="min-w-0 flex-1">
                        {ev.busy ? (
                          <p className="text-sm font-medium italic text-muted">{L('Bận', 'Busy')}</p>
                        ) : (
                          <>
                            <p className="break-words text-sm font-semibold text-ink">{ev.title || L('(Không tiêu đề)', '(Untitled)')}</p>
                            {ev.locationText ? <p className="text-xs text-muted">{ev.locationText}</p> : null}
                            {ev.description ? <p className="mt-0.5 whitespace-pre-line break-words text-xs text-muted">{ev.description}</p> : null}
                          </>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

// ------------------------------------------------------------------ Main view
export function PublicShareView({ token }: { token: string }) {
  const L = useL();
  const [status, setStatus] = useState<'loading' | 'password' | 'ready' | 'notfound' | 'error'>('loading');
  const [meta, setMeta] = useState<ShareMeta | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [pwdError, setPwdError] = useState<string | null>(null);
  const [unlocking, setUnlocking] = useState(false);
  const [folderName, setFolderName] = useState<string | null>(null);
  const [calendarName, setCalendarName] = useState<string | null>(null);
  const [items, setItems] = useState<FolderItem[]>([]);
  const [active, setActive] = useState<GuestNote | null>(null);
  const [noteLoading, setNoteLoading] = useState(false);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);

  const loadContent = useCallback(
    async (m: ShareMeta) => {
      setError(null);
      try {
        if (m.resourceType === 'note') {
          const res = await publicApi<{ note: GuestNote }>(`/public/s/${encodeURIComponent(token)}/content`);
          setActive(res.note);
        } else if (m.resourceType === 'calendar') {
          const res = await publicApi<{ calendar: { name: string } }>(`/public/s/${encodeURIComponent(token)}/content`);
          setCalendarName(res.calendar.name);
          setActive(null);
        } else {
          const res = await publicApi<{ folder: { name: string }; items: FolderItem[] }>(`/public/s/${encodeURIComponent(token)}/content`);
          setFolderName(res.folder.name);
          setItems(res.items ?? []);
          setActive(null);
        }
      } catch (err) {
        if (err instanceof ApiError && err.code === 'NOTE_LOCKED') {
          setMeta({ ...m, locked: true, title: null });
          setActive(null);
        } else if (err instanceof ApiError && err.code === 'SHARE_LINK_PASSWORD_REQUIRED') {
          setStatus('password');
        } else if (err instanceof ApiError && err.status === 404) setStatus('notfound');
        else setError(describeError(err, (k) => k));
      }
    },
    [token],
  );

  const loadMeta = useCallback(async () => {
    setStatus('loading');
    setError(null);
    setPwdError(null);
    try {
      const m = await publicApi<ShareMeta>(`/public/s/${encodeURIComponent(token)}`);
      setMeta(m);
      setStatus('ready');
      await loadContent(m);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'SHARE_LINK_PASSWORD_REQUIRED') {
        setStatus('password');
      } else if (err instanceof ApiError && err.status === 404) {
        setStatus('notfound');
      } else {
        setError(describeError(err, (k) => k));
        setStatus('error');
      }
    }
  }, [token, loadContent]);

  useEffect(() => {
    void loadMeta();
  }, [loadMeta]);

  const unlock = async () => {
    if (!password || unlocking) return;
    setUnlocking(true);
    setPwdError(null);
    try {
      await publicApi(`/public/s/${encodeURIComponent(token)}/unlock`, { method: 'POST', body: { password } });
      setPassword('');
      await loadMeta();
    } catch (err) {
      setPwdError(err instanceof ApiError && err.code === 'INVALID_LINK_PASSWORD' ? L('Mật khẩu không đúng.', 'Incorrect password.') : describeError(err, (k) => k));
    } finally {
      setUnlocking(false);
    }
  };

  const openFolderNote = async (noteId: string) => {
    setNoteLoading(true);
    setError(null);
    setConflict(false);
    try {
      const res = await publicApi<{ note: GuestNote; permission: ShareMeta['permission'] }>(`/public/s/${encodeURIComponent(token)}/notes/${encodeURIComponent(noteId)}`);
      setActive(res.note);
      setEditing(false);
    } catch (err) {
      setError(describeError(err, (k) => k));
    } finally {
      setNoteLoading(false);
    }
  };

  const saveEdit = async (title: string, contentJson: unknown) => {
    if (!active || !meta) return;
    setSaving(true);
    setEditError(null);
    setConflict(false);
    try {
      const res = await publicApi<{ note: GuestNote; permission: ShareMeta['permission'] }>(`/public/s/${encodeURIComponent(token)}/content`, {
        method: 'PATCH',
        body: { version: active.version, title, contentJson },
      });
      setActive(res.note);
      setEditing(false);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'VERSION_CONFLICT') {
        setConflict(true);
        const current = (err.details as { currentVersion?: number } | null)?.currentVersion;
        setEditError(L('Ghi chú đã được cập nhật ở nơi khác (phiên bản hiện tại: {v}). Hãy tải lại để xem bản mới nhất trước khi sửa tiếp.', 'The note was updated elsewhere (current version: {v}). Reload the latest version before editing again.', { v: current ?? '?' }));
      } else {
        setEditError(describeError(err, (k) => k));
      }
    } finally {
      setSaving(false);
    }
  };

  const shell = (children: React.ReactNode) => <div className="mx-auto w-full max-w-3xl space-y-4">{children}</div>;

  if (status === 'loading') return shell(<div className="flex justify-center py-20"><Spinner label={L('Đang tải…', 'Loading…')} /></div>);
  if (status === 'notfound') {
    return shell(
      <div className="rounded-xl border border-line bg-panel p-6 text-center">
        <h1 className="text-lg font-bold text-ink">{L('Liên kết không khả dụng', 'Link unavailable')}</h1>
        <p className="mt-1 text-sm text-muted">{L('Liên kết không tồn tại, đã hết hạn hoặc đã bị thu hồi.', 'This link does not exist, has expired, or was revoked.')}</p>
      </div>,
    );
  }
  if (status === 'error') return shell(<Alert variant="error">{error ?? L('Có lỗi xảy ra.', 'Something went wrong.')}</Alert>);
  if (status === 'password') {
    return shell(
      <div className="mx-auto max-w-md rounded-xl border border-line bg-panel p-6">
        <h1 className="text-lg font-bold text-ink">{L('Liên kết được bảo vệ bằng mật khẩu', 'This link is password protected')}</h1>
        <p className="mt-1 text-sm text-muted">{L('Nhập mật khẩu mà người chia sẻ đã cung cấp để tiếp tục.', 'Enter the password provided by the person who shared it.')}</p>
        {pwdError ? <div className="mt-3"><Alert variant="error">{pwdError}</Alert></div> : null}
        <form className="mt-4 space-y-3" onSubmit={(e) => { e.preventDefault(); void unlock(); }}>
          <Field id="share-pwd" label={L('Mật khẩu', 'Password')} required>
            <Input id="share-pwd" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="off" autoFocus />
          </Field>
          <Button type="submit" variant="primary" loading={unlocking} disabled={!password}>{L('Mở khoá', 'Unlock')}</Button>
        </form>
      </div>,
    );
  }
  if (!meta) return null;

  const canComment = meta.permission === 'COMMENT' || meta.permission === 'EDIT';
  const canEdit = meta.permission === 'EDIT' && meta.resourceType === 'note' && !meta.locked;
  const commentNoteId = active?.id ?? (meta.resourceType === 'note' ? meta.resourceId : null);

  return shell(
    <>
      <header className="rounded-xl border border-line bg-panel p-5">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="accent">{L('Cadence', 'Cadence')}</Badge>
          <Badge variant="info">{L(PERM_TEXT[meta.permission].vi, PERM_TEXT[meta.permission].en)}</Badge>
          {meta.resourceType === 'folder' ? <Badge variant="neutral">{L('Thư mục được chia sẻ', 'Shared folder')}</Badge> : null}
          {meta.resourceType === 'calendar' ? <Badge variant="neutral">{L('Lịch được chia sẻ · chỉ xem', 'Shared calendar · view only')}</Badge> : null}
        </div>
        <h1 className="mt-2 break-words text-2xl font-bold text-ink">
          {meta.resourceType === 'calendar'
            ? calendarName ?? meta.title ?? L('Lịch', 'Calendar')
            : meta.resourceType === 'folder'
              ? folderName ?? meta.title
              : meta.locked
                ? L('Ghi chú đã bị khoá', 'Locked note')
                : active?.title || meta.title || L('(Không tiêu đề)', '(Untitled)')}
        </h1>
        {meta.expiresAt ? <p className="mt-1 text-xs text-muted">{L('Liên kết hết hạn lúc', 'Link expires')} {formatDateTime(meta.expiresAt)}</p> : null}
      </header>

      {error ? <Alert variant="error">{error}</Alert> : null}

      {meta.locked ? (
        <Alert variant="warning">{L('Ghi chú này đang bị khoá bởi chủ sở hữu nên không thể xem nội dung qua liên kết công khai.', 'This note is locked by its owner, so its content is not available through the public link.')}</Alert>
      ) : null}

      {meta.resourceType === 'calendar' ? <GuestCalendar token={token} meta={meta} /> : null}

      {meta.resourceType === 'folder' && !active && !meta.locked ? (
        <section className="rounded-xl border border-line bg-panel p-4">
          <h2 className="mb-2 text-base font-semibold text-ink">{L('Ghi chú trong thư mục', 'Notes in this folder')}</h2>
          {items.length === 0 ? <p className="text-sm text-muted">{L('Thư mục chưa có ghi chú nào được chia sẻ.', 'No shared notes in this folder yet.')}</p> : (
            <ul className="divide-y divide-line">
              {items.map((it) => (
                <li key={it.id}>
                  <button type="button" onClick={() => void openFolderNote(it.id)} className="flex w-full items-center justify-between gap-2 px-1 py-2 text-left hover:text-accent">
                    <span className="truncate text-sm font-medium text-ink">{it.title || L('(Không tiêu đề)', '(Untitled)')}</span>
                    <span className="shrink-0 text-xs text-muted">{formatDateTime(it.updatedAt)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}

      {noteLoading ? <div className="flex justify-center py-6"><Spinner label={L('Đang tải ghi chú…', 'Loading note…')} /></div> : null}

      {active ? (
        <section className="rounded-xl border border-line bg-panel p-5">
          {meta.resourceType === 'folder' ? (
            <button type="button" className="mb-3 text-sm font-medium text-accent underline" onClick={() => { setActive(null); setEditing(false); }}>
              ← {L('Quay lại thư mục', 'Back to folder')}
            </button>
          ) : null}
          {editing ? (
            <QuickEditor initialTitle={active.title} initialDoc={active.contentJson} saving={saving} error={editError} onCancel={() => { setEditing(false); setEditError(null); }} onSave={(title, doc) => void saveEdit(title, doc)} />
          ) : (
            <>
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-muted">{L('Cập nhật', 'Updated')} {formatDateTime(active.updatedAt)} · v{active.version}</p>
                {canEdit ? (
                  <Button variant="secondary" size="sm" onClick={() => { setEditing(true); setEditError(null); setConflict(false); }}>{L('Chỉnh sửa', 'Edit')}</Button>
                ) : null}
              </div>
              {conflict && editError ? (
                <Alert variant="warning">
                  {editError}{' '}
                  <button type="button" className="font-medium underline" onClick={() => void loadContent(meta)}>{L('Tải bản mới nhất', 'Load latest')}</button>
                </Alert>
              ) : null}
              <TiptapViewer doc={active.contentJson} />
            </>
          )}
        </section>
      ) : null}

      {commentNoteId ? <GuestComments token={token} noteId={meta.resourceType === 'folder' ? commentNoteId : null} canComment={canComment} /> : null}

      <footer className="pb-6 text-center text-xs text-muted">
        {L('Trang được chia sẻ công khai qua Cadence · Liên kết không được lập chỉ mục bởi công cụ tìm kiếm.', 'Publicly shared via Cadence · This page is not indexed by search engines.')}
      </footer>
    </>,
  );
}