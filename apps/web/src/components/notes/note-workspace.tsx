'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { EditorContent, useEditor } from '@tiptap/react';
import type { Content } from '@tiptap/core';
import { StarterKit } from '@tiptap/starter-kit';
import { Underline } from '@tiptap/extension-underline';
import { TextStyle } from '@tiptap/extension-text-style';
import { Color } from '@tiptap/extension-color';
import { Highlight } from '@tiptap/extension-highlight';
import { TextAlign } from '@tiptap/extension-text-align';
import { Table } from '@tiptap/extension-table';
import { TableRow } from '@tiptap/extension-table-row';
import { TableHeader } from '@tiptap/extension-table-header';
import { TableCell } from '@tiptap/extension-table-cell';
import { TaskList } from '@tiptap/extension-task-list';
import { TaskItem } from '@tiptap/extension-task-item';
import { CodeBlockLowlight } from '@tiptap/extension-code-block-lowlight';
import { Link as TiptapLink } from '@tiptap/extension-link';
import { Placeholder } from '@tiptap/extension-placeholder';
import { Collaboration } from '@tiptap/extension-collaboration';
import { HocuspocusProvider } from '@hocuspocus/provider';
import * as Y from 'yjs';
import { prosemirrorJSONToYXmlFragment } from 'y-prosemirror';
import { api, ApiError, describeError } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { canEditContent, folderName } from '@/lib/folders';
import { preferencesOf, useFolders, useMe, useNote } from '@/lib/hooks';
import { useI18n } from '@/lib/i18n';
import { lowlight } from '@/lib/lowlight';
import { queryKeys } from '@/lib/query';
import type { AccessVia, NoteFull, NoteState, NoteTag, ResourceRole } from '@/lib/types';
import {
  AlertTriangleIcon,
  ArchiveIcon,
  ArrowLeftIcon,
  CheckIcon,
  FolderIcon,
  LockIcon,
  MoveIcon,
  PinIcon,
  RestoreIcon,
  StarIcon,
  TagIcon,
  TrashIcon,
} from '@/components/icons';
import { useToast } from '@/components/toast';
import {
  Alert,
  Badge,
  Button,
  ConfirmDialog,
  PageSpinner,
  Spinner,
  buttonClasses,
  cn,
} from '@/components/ui';
import { EditorToolbar } from './editor-toolbar';
import { ShareModal } from '@/components/share-modal';
import { CommentsPanel, type CommentAnchorInput } from '@/components/comments-panel';
import { VersionsPanel } from '@/components/versions-panel';
import { LinkDialog, MoveDialog, TagsDialog } from './note-dialogs';
import { ExportNoteDialog, LockNoteDialog, NoteLockedPanel } from './note-phase3-dialogs';
import { NoteAttachmentsPanel } from './note-attachments';

const AUTOSAVE_DELAY_MS = 1000;
const DRAFT_KEY_PREFIX = 'cadence.note-draft.';

type SaveStatus = 'idle' | 'dirty' | 'saving' | 'saved' | 'error' | 'conflict';

interface SaveState {
  version: number;
  title: string;
  contentJson: unknown;
  /** Số thứ tự thay đổi cục bộ gần nhất. */
  seq: number;
  /** Số thứ tự đã được máy chủ xác nhận. */
  savedSeq: number;
  saving: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  conflict: boolean;
  /** Tạm dừng tự lưu (khi xóa / khôi phục / xóa vĩnh viễn). */
  paused: boolean;
}

interface AccessState {
  role: ResourceRole;
  via: AccessVia;
}

// ------------------------------------------------------------------ Các màn hình lỗi
function NoteMessagePanel({
  icon,
  title,
  description,
  children,
}: {
  icon: React.ReactNode;
  title: string;
  description: string;
  children?: React.ReactNode;
}) {
  const { t } = useI18n();
  return (
    <div className="mx-auto flex max-w-lg flex-col items-center px-2 py-14 text-center">
      <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-accent-soft text-accent">{icon}</div>
      <h1 className="text-xl font-bold text-ink">{title}</h1>
      <p className="mt-2 text-sm leading-relaxed text-muted">{description}</p>
      <div className="mt-5 flex flex-wrap justify-center gap-2">
        {children}
        <Link href="/notes" className={buttonClasses('secondary', 'md')}>
          <ArrowLeftIcon className="h-4 w-4" />
          {t('note.back')}
        </Link>
      </div>
    </div>
  );
}

/** Trang /notes/[id]: tải ghi chú, xử lý trạng thái khóa / không tồn tại / lỗi. */
export function NoteWorkspace({ noteId }: { noteId: string }) {
  const { t } = useI18n();
  const noteQuery = useNote(noteId);

  if (noteQuery.isLoading) {
    return <PageSpinner label={t('note.loading')} />;
  }

  if (noteQuery.isError || !noteQuery.data) {
    const error = noteQuery.error;
    if (error instanceof ApiError && error.code === 'NOTE_LOCKED') {
      return (
        <div className="space-y-4">
          <NoteLockedPanel noteId={noteId} onUnlocked={() => void noteQuery.refetch()} />
          <div className="flex justify-center">
            <Link href="/notes" className={buttonClasses('ghost', 'sm')}>
              <ArrowLeftIcon className="h-4 w-4" />
              {t('note.back')}
            </Link>
          </div>
        </div>
      );
    }
    if (error instanceof ApiError && error.status === 404) {
      return (
        <NoteMessagePanel
          icon={<AlertTriangleIcon className="h-7 w-7" />}
          title={t('note.notFoundTitle')}
          description={t('note.notFoundDesc')}
        />
      );
    }
    return (
      <div className="mx-auto max-w-lg py-12">
        <Alert
          variant="error"
          title={t('note.loadError')}
          action={
            <Button size="sm" variant="secondary" onClick={() => void noteQuery.refetch()}>
              {t('common.retry')}
            </Button>
          }
        >
          {describeError(error, t)}
        </Alert>
        <div className="mt-4 flex justify-center">
          <Link href="/notes" className={buttonClasses('ghost', 'sm')}>
            <ArrowLeftIcon className="h-4 w-4" />
            {t('note.back')}
          </Link>
        </div>
      </div>
    );
  }

  return <NoteEditorView key={noteQuery.data.id} noteId={noteId} initialNote={noteQuery.data} />;
}

// ------------------------------------------------------------------ Trình soạn thảo
function NoteEditorView({ noteId, initialNote }: { noteId: string; initialNote: NoteFull }) {
  const { t, locale } = useI18n();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const meQuery = useMe();
  const prefs = preferencesOf(meQuery.data);
  const foldersQuery = useFolders(false);
  const folders = foldersQuery.data ?? [];

  const draftKey = `${DRAFT_KEY_PREFIX}${noteId}`;

  // ----- siêu dữ liệu ghi chú (đồng bộ với các thao tác người dùng)
  const [noteState, setNoteState] = useState<NoteState>(initialNote.state);
  const [noteTags, setNoteTags] = useState<NoteTag[]>(initialNote.tags);
  const [folderIdState, setFolderIdState] = useState<string | null>(initialNote.folderId);
  const [accessState, setAccessState] = useState<AccessState>({ role: initialNote.role, via: initialNote.via });
  const [isDeleted, setIsDeleted] = useState(initialNote.isDeleted);
  const [purgeAt, setPurgeAt] = useState<string | null>(initialNote.purgeAt);
  const [version, setVersion] = useState(initialNote.version);
  const [statePending, setStatePending] = useState(false);

  const canEdit = canEditContent(accessState.role) && !isDeleted;
  const canSoftDelete =
    !isDeleted &&
    (accessState.role === 'OWNER' ||
      (accessState.role === 'EDITOR' && accessState.via === 'folder_inherited' && folderIdState !== null));

  // ----- trạng thái lưu
  const [title, setTitle] = useState(initialNote.title ?? '');
  const [status, setStatus] = useState<SaveStatus>('idle');
  const [saveError, setSaveError] = useState<string | null>(null);
  const [draftRestored, setDraftRestored] = useState(false);
  const [reloading, setReloading] = useState(false);

  const saveRef = useRef<SaveState>({
    version: initialNote.version,
    title: initialNote.title ?? '',
    contentJson: initialNote.contentJson,
    seq: 0,
    savedSeq: 0,
    saving: false,
    timer: null,
    conflict: false,
    paused: false,
  });
  const unmountedRef = useRef(false);
  const tRef = useRef(t);
  tRef.current = t;
  const saveNowRef = useRef<(opts?: { keepalive?: boolean }) => Promise<void>>(async () => {});
  const scheduleSaveRef = useRef<() => void>(() => {});

  // ----- hộp thoại / xác nhận
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkInitial, setLinkInitial] = useState('');
  const [tagsOpen, setTagsOpen] = useState(false);
  const [moveOpen, setMoveOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [lockOpen, setLockOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [lockBusy, setLockBusy] = useState(false);
  const [templateBusy, setTemplateBusy] = useState(false);
  const [sidePanel, setSidePanel] = useState<'comments' | 'versions' | 'files' | null>(null);
  const [commentAnchor, setCommentAnchor] = useState<CommentAnchorInput | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmPermanent, setConfirmPermanent] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  // ----- đồng soạn thảo realtime (Hocuspocus + Yjs): bật/tắt theo phiên làm việc
  const [editorSeed, setEditorSeed] = useState<unknown>(initialNote.contentJson);
  const [collab, setCollab] = useState<{ ydoc: Y.Doc; provider: HocuspocusProvider; readOnly: boolean } | null>(null);
  const [collabBusy, setCollabBusy] = useState(false);
  const [collabSynced, setCollabSynced] = useState(false);
  const [collabError, setCollabError] = useState<string | null>(null);
  const collabRef = useRef<{ ydoc: Y.Doc; provider: HocuspocusProvider } | null>(null);
  const collabReadOnlyRef = useRef(false);
  collabReadOnlyRef.current = collab?.readOnly ?? false;
  const collabYdoc = collab?.ydoc ?? null;

  // ----- trình soạn thảo TipTap
  const editor = useEditor(
    {
    immediatelyRender: false,
    editable: canEditContent(initialNote.role) && !initialNote.isDeleted,
    extensions: [
      StarterKit.configure(collabYdoc ? { codeBlock: false, history: false } : { codeBlock: false }),
      Underline,
      TextStyle,
      Color,
      Highlight.configure({ multicolor: true }),
      TextAlign.configure({ types: ['heading', 'paragraph'] }),
      Table.configure({ resizable: false }),
      TableRow,
      TableHeader,
      TableCell,
      TaskList,
      TaskItem.configure({ nested: true }),
      CodeBlockLowlight.configure({ lowlight }),
      TiptapLink.configure({
        openOnClick: false,
        autolink: true,
        protocols: ['http', 'https', 'mailto'],
        HTMLAttributes: { rel: 'noopener noreferrer nofollow', target: '_blank' },
      }),
      Placeholder.configure({ placeholder: () => tRef.current('note.bodyPlaceholder') }),
      ...(collabYdoc ? [Collaboration.configure({ document: collabYdoc, field: 'default' })] : []),
    ],
    content: collabYdoc ? undefined : (editorSeed as Content),
    editorProps: {
      attributes: {
        class: 'tiptap',
        'aria-label': t('note.bodyLabel'),
      },
    },
    onUpdate: ({ editor: current }) => {
      // Người xem chỉ đọc trong phiên đồng soạn không được tự động lưu (server sẽ từ chối)
      if (collabReadOnlyRef.current) return;
      markChanged({ contentJson: current.getJSON() });
    },
    },
    [collabYdoc, editorSeed],
  );

  // Bật/tắt chỉnh sửa theo quyền & trạng thái thùng rác.
  useEffect(() => {
    if (!editor) return;
    editor.setEditable(canEdit, false);
  }, [editor, canEdit]);

  const scheduleSave = useCallback(() => {
    const s = saveRef.current;
    if (s.timer) clearTimeout(s.timer);
    s.timer = setTimeout(() => {
      s.timer = null;
      void saveNowRef.current();
    }, AUTOSAVE_DELAY_MS);
  }, []);

  const saveNow = useCallback(
    async (opts: { keepalive?: boolean } = {}) => {
      const s = saveRef.current;
      if (s.timer) {
        clearTimeout(s.timer);
        s.timer = null;
      }
      if (s.paused || s.conflict || s.saving || s.seq === s.savedSeq) return;

      const seqAtStart = s.seq;
      const payload = { version: s.version, title: s.title, contentJson: s.contentJson };
      s.saving = true;
      if (!unmountedRef.current) {
        setStatus('saving');
        setSaveError(null);
      }
      try {
        const updated = await api.patch<NoteFull>(`/notes/${noteId}`, payload, { keepalive: opts.keepalive });
        s.version = updated.version;
        s.savedSeq = seqAtStart;
        s.saving = false;
        queryClient.setQueryData(queryKeys.note(noteId), updated);
        if (unmountedRef.current) {
          // Rời trang khi đang lưu mà vẫn còn thay đổi mới → gửi nốt bằng keepalive.
          if (s.seq > s.savedSeq && !s.conflict && !s.paused) void saveNowRef.current({ keepalive: true });
          return;
        }
        setVersion(updated.version);
        void queryClient.invalidateQueries({ queryKey: ['notes', 'list'] });
        if (s.seq > s.savedSeq && !s.conflict) {
          setStatus('dirty');
          scheduleSaveRef.current();
        } else if (!s.conflict) {
          setStatus('saved');
        }
      } catch (err) {
        s.saving = false;
        if (err instanceof ApiError && err.code === 'VERSION_CONFLICT') {
          s.conflict = true;
          if (!unmountedRef.current) {
            setStatus('conflict');
            setDraftRestored(false);
          }
          // Giữ bản nháp trong sessionStorage để không mất khi người dùng rời trang.
          try {
            sessionStorage.setItem(draftKey, JSON.stringify({ title: s.title, contentJson: s.contentJson }));
          } catch {
            /* bỏ qua */
          }
          return;
        }
        if (unmountedRef.current) return;
        setStatus('error');
        setSaveError(err instanceof ApiError && err.status === 0 ? null : describeError(err, tRef.current));
      }
    },
    [noteId, queryClient, draftKey],
  );

  saveNowRef.current = saveNow;
  scheduleSaveRef.current = scheduleSave;

  const markChanged = useCallback(
    (patch: { title?: string; contentJson?: unknown }) => {
      const s = saveRef.current;
      if (patch.title !== undefined) s.title = patch.title;
      if (patch.contentJson !== undefined) s.contentJson = patch.contentJson;
      s.seq += 1;
      if (s.paused) return;
      if (s.conflict) {
        // Vẫn cập nhật bản nháp đã lưu tạm trong lúc chờ người dùng xử lý xung đột.
        try {
          sessionStorage.setItem(draftKey, JSON.stringify({ title: s.title, contentJson: s.contentJson }));
        } catch {
          /* bỏ qua */
        }
        return;
      }
      if (!s.saving) setStatus('dirty');
      scheduleSaveRef.current();
    },
    [draftKey],
  );

  // Khôi phục bản nháp xung đột còn sót từ lần truy cập trước (nếu có).
  const restoredRef = useRef(false);
  useEffect(() => {
    if (!editor || restoredRef.current) return;
    restoredRef.current = true;
    if (!canEditContent(initialNote.role) || initialNote.isDeleted) return;
    try {
      const raw = sessionStorage.getItem(draftKey);
      if (!raw) return;
      const draft = JSON.parse(raw) as { title?: unknown; contentJson?: unknown };
      if (typeof draft.title !== 'string' || !draft.contentJson || typeof draft.contentJson !== 'object') return;
      const s = saveRef.current;
      s.title = draft.title;
      s.contentJson = draft.contentJson;
      s.conflict = true;
      s.seq = 1;
      s.savedSeq = 0;
      setTitle(draft.title);
      editor.commands.setContent(draft.contentJson as unknown as Content, false);
      setStatus('conflict');
      setDraftRestored(true);
      setSaveError(null);
    } catch {
      /* bản nháp hỏng — bỏ qua */
    }
    // Chỉ chạy một lần khi trình soạn thảo sẵn sàng.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor, draftKey]);

  // Flush thay đổi còn treo khi rời trang.
  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      const s = saveRef.current;
      if (s.timer) {
        clearTimeout(s.timer);
        s.timer = null;
      }
      if (!s.paused && !s.conflict && !s.saving && s.seq > s.savedSeq) {
        void saveNowRef.current({ keepalive: true });
      }
    };
  }, []);

  // ----- handlers
  function handleTitleChange(value: string) {
    if (!canEdit) return;
    setTitle(value);
    markChanged({ title: value });
  }

  function openLinkDialog() {
    const href = (editor?.getAttributes('link').href as string | undefined) ?? '';
    setLinkInitial(href);
    setLinkOpen(true);
  }

  function applyLink(href: string, text?: string) {
    if (!editor) return;
    if (editor.state.selection.empty && text) {
      // Không có đoạn chọn: chèn liên kết với tiêu đề lấy từ xem trước
      editor.chain().focus().insertContent({ type: 'text', text, marks: [{ type: 'link', attrs: { href } }] }).run();
    } else {
      editor.chain().focus().extendMarkRange('link').setLink({ href }).run();
    }
    setLinkOpen(false);
  }

  function removeLink() {
    if (!editor) return;
    editor.chain().focus().extendMarkRange('link').unsetLink().run();
    setLinkOpen(false);
  }

  function retrySave() {
    const s = saveRef.current;
    if (s.timer) {
      clearTimeout(s.timer);
      s.timer = null;
    }
    void saveNowRef.current();
  }

  async function reloadFromServer() {
    setReloading(true);
    try {
      const fresh = await api.get<NoteFull>(`/notes/${noteId}`);
      const s = saveRef.current;
      if (s.timer) {
        clearTimeout(s.timer);
        s.timer = null;
      }
      s.version = fresh.version;
      s.title = fresh.title ?? '';
      s.contentJson = fresh.contentJson;
      s.seq = 0;
      s.savedSeq = 0;
      s.conflict = false;
      s.saving = false;
      s.paused = false;
      setTitle(s.title);
      editor?.commands.setContent(fresh.contentJson as unknown as Content, false);
      setVersion(fresh.version);
      setNoteState(fresh.state);
      setNoteTags(fresh.tags);
      setFolderIdState(fresh.folderId);
      setAccessState({ role: fresh.role, via: fresh.via });
      setIsDeleted(fresh.isDeleted);
      setPurgeAt(fresh.purgeAt);
      queryClient.setQueryData(queryKeys.note(noteId), fresh);
      try {
        sessionStorage.removeItem(draftKey);
      } catch {
        /* bỏ qua */
      }
      setDraftRestored(false);
      setSaveError(null);
      setStatus('saved');
    } catch (err) {
      showToast(describeError(err, t), 'error');
    } finally {
      setReloading(false);
    }
  }

  // ----- đồng soạn thảo realtime
  async function startCollab() {
    setCollabBusy(true);
    setCollabError(null);
    try {
      // Lưu nốt thay đổi đang chờ để tài liệu cộng tác khởi tạo từ nội dung mới nhất
      try {
        await saveNowRef.current();
      } catch {
        /* bỏ qua */
      }
      if (editor && !editor.isDestroyed) setEditorSeed(editor.getJSON());
      const ticket = await api.post<{ token: string; documentName: string; url: string; readOnly: boolean }>(
        `/notes/${noteId}/collab-token`,
      );
      const ydoc = new Y.Doc();
      const isEn = locale === 'en';
      const provider = new HocuspocusProvider({
        url: ticket.url,
        name: ticket.documentName,
        token: ticket.token,
        document: ydoc,
        onSynced: (data: { state: boolean }) => {
          if (data.state) setCollabSynced(true);
        },
        onDisconnect: () => setCollabSynced(false),
        onAuthenticationFailed: () => {
          setCollabSynced(false);
          setCollabError(
            isEn
              ? 'Live collaboration authentication failed. Your session or access may have changed — reload the page.'
              : 'Xác thực đồng soạn thảo thất bại. Phiên đăng nhập hoặc quyền truy cập có thể đã thay đổi — hãy tải lại trang.',
          );
        },
      });
      collabRef.current = { ydoc, provider };
      setCollabSynced(false);
      setCollab({ ydoc, provider, readOnly: ticket.readOnly });
    } catch (err) {
      setCollabError(describeError(err, t));
    } finally {
      setCollabBusy(false);
    }
  }

  async function stopCollab() {
    setCollabBusy(true);
    const cur = collabRef.current;
    collabRef.current = null;
    if (cur) {
      try {
        cur.provider.destroy();
      } catch {
        /* ignore */
      }
      try {
        cur.ydoc.destroy();
      } catch {
        /* ignore */
      }
    }
    try {
      const fresh = await api.get<NoteFull>(`/notes/${noteId}`);
      const s = saveRef.current;
      if (s.timer) {
        clearTimeout(s.timer);
        s.timer = null;
      }
      s.version = fresh.version;
      s.title = fresh.title ?? '';
      s.contentJson = fresh.contentJson;
      s.seq = 0;
      s.savedSeq = 0;
      s.conflict = false;
      s.saving = false;
      s.paused = false;
      setTitle(s.title);
      setVersion(fresh.version);
      setEditorSeed(fresh.contentJson);
      queryClient.setQueryData(queryKeys.note(noteId), fresh);
      setStatus('saved');
    } catch {
      /* giữ nguyên nội dung hiện có */
    }
    setCollab(null);
    setCollabSynced(false);
    setCollabError(null);
    setCollabBusy(false);
  }

  // Khi tài liệu Yjs đã sync: nếu tài liệu trống (lần đầu) thì khởi tạo từ nội dung note hiện tại
  useEffect(() => {
    if (!collab || !editor || !collabSynced) return;
    const frag = collab.ydoc.getXmlFragment('default');
    if (frag.length === 0) {
      const seedDoc = editorSeed as { content?: unknown[] } | null;
      if (seedDoc && typeof seedDoc === 'object' && Array.isArray(seedDoc.content) && seedDoc.content.length > 0) {
        try {
          prosemirrorJSONToYXmlFragment(editor.schema, editorSeed as never, frag);
          window.setTimeout(() => {
            if (!unmountedRef.current && editor && !editor.isDestroyed && !collabReadOnlyRef.current) {
              markChanged({ contentJson: editor.getJSON() });
            }
          }, 250);
        } catch {
          setCollabError(
            locale === 'en'
              ? 'Could not seed the collaboration document from the current note content.'
              : 'Không thể khởi tạo tài liệu cộng tác từ nội dung ghi chú hiện tại.',
          );
        }
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [collab, editor, collabSynced]);

  // Dọn provider/Y.Doc khi rời trang
  useEffect(
    () => () => {
      const cur = collabRef.current;
      collabRef.current = null;
      if (cur) {
        try {
          cur.provider.destroy();
        } catch {
          /* ignore */
        }
        try {
          cur.ydoc.destroy();
        } catch {
          /* ignore */
        }
      }
    },
    [],
  );

  async function toggleState(patch: Partial<NoteState>) {
    if (statePending) return;
    const previous = noteState;
    setNoteState({ ...noteState, ...patch });
    setStatePending(true);
    try {
      const res = await api.put<NoteState>(`/notes/${noteId}/state`, patch);
      setNoteState(res);
      queryClient.setQueryData<NoteFull>(queryKeys.note(noteId), (old) => (old ? { ...old, state: res } : old));
      void queryClient.invalidateQueries({ queryKey: ['notes', 'list'] });
    } catch (err) {
      setNoteState(previous);
      showToast(describeError(err, t), 'error');
    } finally {
      setStatePending(false);
    }
  }

  async function softDelete() {
    setDeleting(true);
    setActionError(null);
    const s = saveRef.current;
    // Lưu nốt thay đổi đang chờ trước khi chuyển vào thùng rác.
    if (!s.conflict && !s.paused && s.seq > s.savedSeq) {
      await saveNowRef.current();
    }
    if (s.timer) {
      clearTimeout(s.timer);
      s.timer = null;
    }
    s.paused = true;
    try {
      await api.del(`/notes/${noteId}`);
      showToast(t('note.movedToTrash'));
      setConfirmDelete(false);
      queryClient.removeQueries({ queryKey: queryKeys.note(noteId) });
      void queryClient.invalidateQueries({ queryKey: ['notes', 'list'] });
      router.push('/notes');
    } catch (err) {
      s.paused = false;
      setActionError(describeError(err, t));
    } finally {
      setDeleting(false);
    }
  }

  async function restoreNote() {
    setDeleting(true);
    setActionError(null);
    try {
      await api.post(`/notes/${noteId}/restore`);
      const s = saveRef.current;
      s.paused = false;
      setIsDeleted(false);
      setPurgeAt(null);
      queryClient.setQueryData<NoteFull>(queryKeys.note(noteId), (old) =>
        old ? { ...old, isDeleted: false, deletedAt: null, purgeAt: null } : old,
      );
      void queryClient.invalidateQueries({ queryKey: ['notes', 'list'] });
      showToast(t('note.restored'));
    } catch (err) {
      showToast(describeError(err, t), 'error');
    } finally {
      setDeleting(false);
    }
  }

  async function deleteForever() {
    setDeleting(true);
    setActionError(null);
    const s = saveRef.current;
    if (s.timer) {
      clearTimeout(s.timer);
      s.timer = null;
    }
    s.paused = true;
    try {
      await api.del(`/notes/${noteId}/permanent`);
      setConfirmPermanent(false);
      try {
        sessionStorage.removeItem(draftKey);
      } catch {
        /* bỏ qua */
      }
      showToast(t('note.deletedForever'));
      queryClient.removeQueries({ queryKey: queryKeys.note(noteId) });
      void queryClient.invalidateQueries({ queryKey: ['notes', 'list'] });
      router.push('/notes');
    } catch (err) {
      setActionError(describeError(err, t));
    } finally {
      setDeleting(false);
    }
  }

  const dateOptions = {
    timezone: prefs.timezone,
    dateFormat: prefs.dateFormat,
    timeFormat: prefs.timeFormat,
    locale,
  };
  const folderLabel = folderIdState ? (folderName(folders, folderIdState) ?? '…') : t('note.rootFolder');
  const showFolderChip = folderIdState !== null;

  return (
    <div className="mx-auto w-full max-w-4xl space-y-3">
      {/* Thanh trên: quay lại, ngữ cảnh, thao tác */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <Link href="/notes" className={buttonClasses('ghost', 'sm', '-ml-2')} aria-label={t('note.back')}>
            <ArrowLeftIcon className="h-4 w-4" />
            <span className="hidden sm:inline">{t('notes.title')}</span>
          </Link>
          <span className="hidden h-5 w-px bg-line sm:inline-block" aria-hidden="true" />
          <span className="inline-flex min-w-0 items-center gap-1 text-xs text-muted" title={folderLabel}>
            <FolderIcon className="h-3.5 w-3.5 shrink-0" />
            <span className="max-w-[11rem] truncate">{showFolderChip ? folderLabel : t('note.rootFolder')}</span>
          </span>
          {initialNote.isLocked ? (
            <Badge variant="warn">
              <LockIcon className="h-3 w-3" />
              {t('note.lockedBadge')}
            </Badge>
          ) : null}
          {!canEdit && !isDeleted ? <Badge variant="info">{t(accessState.role === 'COMMENTER' ? 'role.COMMENTER' : 'role.VIEWER')}</Badge> : null}
          {collab ? (
            <Badge variant={collabSynced ? 'success' : 'warn'}>
              {collab.readOnly
                ? collabSynced
                  ? locale === 'en'
                    ? 'Live view (read-only)'
                    : 'Đang xem trực tiếp (chỉ đọc)'
                  : locale === 'en'
                    ? 'Connecting…'
                    : 'Đang kết nối…'
                : collabSynced
                  ? locale === 'en'
                    ? 'Live co-editing'
                    : 'Đang đồng soạn thảo'
                  : locale === 'en'
                    ? 'Connecting…'
                    : 'Đang kết nối…'}
            </Badge>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-1" role="group" aria-label={t('note.actions')}>
          {!isDeleted ? (
            <>
              <Button
                variant="ghost"
                size="icon"
                onClick={() => void toggleState({ isPinned: !noteState.isPinned })}
                disabled={statePending}
                aria-label={noteState.isPinned ? t('note.stateUnpin') : t('note.statePin')}
                aria-pressed={noteState.isPinned}
                title={noteState.isPinned ? t('note.stateUnpin') : t('note.statePin')}
                className={noteState.isPinned ? 'text-accent' : 'text-muted'}
              >
                <PinIcon className={cn('h-[1.15rem] w-[1.15rem]', noteState.isPinned && 'fill-current')} />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                onClick={() => void toggleState({ isFavorite: !noteState.isFavorite })}
                disabled={statePending}
                aria-label={noteState.isFavorite ? t('note.stateUnfavorite') : t('note.stateFavorite')}
                aria-pressed={noteState.isFavorite}
                title={noteState.isFavorite ? t('note.stateUnfavorite') : t('note.stateFavorite')}
                className={noteState.isFavorite ? 'text-amber-500' : 'text-muted'}
              >
                <StarIcon className={cn('h-[1.15rem] w-[1.15rem]', noteState.isFavorite && 'fill-current')} />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                onClick={() => void toggleState({ isArchived: !noteState.isArchived })}
                disabled={statePending}
                aria-label={noteState.isArchived ? t('note.stateUnarchive') : t('note.stateArchive')}
                aria-pressed={noteState.isArchived}
                title={noteState.isArchived ? t('note.stateUnarchive') : t('note.stateArchive')}
                className={noteState.isArchived ? 'text-accent' : 'text-muted'}
              >
                <ArchiveIcon className="h-[1.15rem] w-[1.15rem]" />
              </Button>
              <span className="mx-0.5 hidden h-5 w-px bg-line sm:inline-block" aria-hidden="true" />
              {accessState.role === 'OWNER' ? (
                <>
                  <Button variant="secondary" size="sm" onClick={() => setShareOpen(true)}>
                    {locale === 'en' ? 'Share' : 'Chia sẻ'}
                  </Button>
                  <Button variant="secondary" size="sm" onClick={() => setExportOpen(true)}>
                    {locale === 'en' ? 'Export' : 'Xuất'}
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    loading={templateBusy}
                    onClick={() => {
                      setTemplateBusy(true);
                      api
                        .post(`/notes/${noteId}/convert-to-template`, { name: (title || (locale === 'en' ? 'Template' : 'Mẫu')).slice(0, 160) })
                        .then(() => showToast(locale === 'en' ? 'Saved as a template.' : 'Đã lưu thành mẫu ghi chú.', 'success'))
                        .catch((err) => showToast(describeError(err, t), 'error'))
                        .finally(() => setTemplateBusy(false));
                    }}
                  >
                    {locale === 'en' ? 'Save as template' : 'Lưu thành mẫu'}
                  </Button>
                  {initialNote.isLocked ? (
                    <Button
                      variant="secondary"
                      size="sm"
                      loading={lockBusy}
                      onClick={() => {
                        setLockBusy(true);
                        api
                          .del(`/notes/${noteId}/lock`)
                          .then(() => {
                            void queryClient.invalidateQueries({ queryKey: queryKeys.note(noteId) });
                            window.location.reload();
                          })
                          .catch((err) => {
                            showToast(describeError(err, t), 'error');
                            setLockBusy(false);
                          });
                      }}
                    >
                      <LockIcon className="h-4 w-4" />
                      {locale === 'en' ? 'Remove lock' : 'Gỡ khóa'}
                    </Button>
                  ) : (
                    <Button variant="secondary" size="sm" onClick={() => setLockOpen(true)}>
                      <LockIcon className="h-4 w-4" />
                      {locale === 'en' ? 'Lock' : 'Khóa'}
                    </Button>
                  )}
                </>
              ) : null}
              <Button variant={collab ? 'primary' : 'secondary'} size="sm" loading={collabBusy} onClick={() => (collab ? void stopCollab() : void startCollab())}>
                {collab
                  ? collab.readOnly
                    ? locale === 'en'
                      ? 'Stop live view'
                      : 'Dừng xem trực tiếp'
                    : locale === 'en'
                      ? 'Stop co-editing'
                      : 'Dừng đồng soạn'
                  : locale === 'en'
                    ? 'Co-edit live'
                    : 'Đồng soạn thảo'}
              </Button>
              <Button variant={sidePanel === 'comments' ? 'primary' : 'secondary'} size="sm" onClick={() => setSidePanel(sidePanel === 'comments' ? null : 'comments')}>
                {locale === 'en' ? 'Comments' : 'Bình luận'}
              </Button>
              <Button variant={sidePanel === 'versions' ? 'primary' : 'secondary'} size="sm" onClick={() => setSidePanel(sidePanel === 'versions' ? null : 'versions')}>
                {locale === 'en' ? 'History' : 'Lịch sử'}
              </Button>
              <Button variant={sidePanel === 'files' ? 'primary' : 'secondary'} size="sm" onClick={() => setSidePanel(sidePanel === 'files' ? null : 'files')}>
                {locale === 'en' ? 'Files' : 'Tệp'}
              </Button>
              {canEdit && editor ? (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    const { from, to } = editor.state.selection;
                    if (from === to) {
                      showToast(locale === 'en' ? 'Select some text in the note first.' : 'Hãy bôi chọn một đoạn văn bản trong ghi chú trước.', 'info');
                      return;
                    }
                    const text = editor.state.doc.textBetween(from, to, ' ').slice(0, 2000);
                    setCommentAnchor({ from, to, text });
                    setSidePanel('comments');
                  }}
                >
                  {locale === 'en' ? 'Comment on selection' : 'Bình luận đoạn chọn'}
                </Button>
              ) : null}
              <Button variant="secondary" size="sm" onClick={() => setTagsOpen(true)}>
                <TagIcon className="h-4 w-4" />
                <span>{t('note.tags')}</span>
                {noteTags.length > 0 ? (
                  <span className="rounded-full bg-accent-soft px-1.5 text-[0.7rem] font-semibold text-accent">
                    {noteTags.length}
                  </span>
                ) : null}
              </Button>
              {canEdit ? (
                <Button variant="secondary" size="sm" onClick={() => setMoveOpen(true)}>
                  <MoveIcon className="h-4 w-4" />
                  <span className="hidden sm:inline">{t('note.move')}</span>
                </Button>
              ) : null}
              {canSoftDelete ? (
                <Button
                  variant="dangerSoft"
                  size="sm"
                  onClick={() => {
                    setActionError(null);
                    setConfirmDelete(true);
                  }}
                >
                  <TrashIcon className="h-4 w-4" />
                  <span className="hidden sm:inline">{t('note.delete')}</span>
                </Button>
              ) : null}
            </>
          ) : null}
        </div>
      </div>

      {collabError ? <Alert variant="error">{collabError}</Alert> : null}

      {/* Thẻ đang gắn */}
      {noteTags.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          {noteTags.map((tag) => (
            <span
              key={tag.id}
              className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-line bg-panel px-2.5 py-0.5 text-xs font-medium text-ink"
            >
              <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: tag.color }} aria-hidden="true" />
              <span className="max-w-[10rem] truncate">{tag.name}</span>
            </span>
          ))}
        </div>
      ) : null}

      {/* Thông báo trạng thái */}
      {isDeleted ? (
        <Alert
          variant="warning"
          title={t('note.trashBanner')}
          action={
            <div className="flex flex-wrap gap-2">
              <Button variant="primary" size="sm" onClick={() => void restoreNote()} loading={deleting && confirmPermanent === false}>
                <RestoreIcon className="h-4 w-4" />
                {t('notes.restore')}
              </Button>
              {accessState.role === 'OWNER' ? (
                <Button
                  variant="danger"
                  size="sm"
                  onClick={() => {
                    setActionError(null);
                    setConfirmPermanent(true);
                  }}
                  disabled={deleting}
                >
                  <TrashIcon className="h-4 w-4" />
                  {t('note.deleteForever')}
                </Button>
              ) : null}
            </div>
          }
        >
          {purgeAt ? <p>{t('note.purgeAt', { date: formatDateTime(purgeAt, dateOptions) })}</p> : null}
        </Alert>
      ) : null}

      {!canEdit && !isDeleted ? <Alert variant="info">{t('note.readOnly')}</Alert> : null}

      {status === 'conflict' ? (
        <Alert
          variant="warning"
          title={t('note.conflict')}
          action={
            <Button variant="primary" size="sm" onClick={() => void reloadFromServer()} loading={reloading}>
              {reloading ? t('note.reloading') : t('note.reloadServer')}
            </Button>
          }
        >
          <p>{t('note.conflictDesc')}</p>
          {draftRestored ? <p className="mt-1 font-medium">{t('note.conflictDraftRestored')}</p> : null}
        </Alert>
      ) : null}

      {status === 'error' ? (
        <Alert
          variant="error"
          title={t('note.saveError')}
          action={
            <Button variant="secondary" size="sm" onClick={retrySave}>
              {t('note.retry')}
            </Button>
          }
        >
          {saveError ?? t('note.saveErrorDesc')}
        </Alert>
      ) : null}

      {/* Thẻ soạn thảo */}
      <div className="card p-3 sm:p-5">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <label htmlFor="note-title" className="sr-only">
            {t('note.titleLabel')}
          </label>
          <input
            id="note-title"
            value={title}
            onChange={(event) => handleTitleChange(event.target.value)}
            readOnly={!canEdit}
            placeholder={t('note.titlePlaceholder')}
            maxLength={500}
            autoComplete="off"
            className="min-w-0 flex-1 rounded-md border-0 bg-transparent px-0.5 py-1 text-xl font-bold tracking-tight text-ink placeholder:text-muted/60 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 sm:text-2xl"
          />
          <div className="flex shrink-0 items-center gap-2 text-xs" aria-live="polite">
            {status === 'dirty' || status === 'saving' ? (
              <span className="inline-flex items-center gap-1.5 font-medium text-muted" role="status">
                <Spinner className="h-3.5 w-3.5" />
                {t('note.saving')}
              </span>
            ) : status === 'saved' ? (
              <span className="inline-flex items-center gap-1.5 font-medium text-emerald-600 dark:text-emerald-400" role="status">
                <CheckIcon className="h-3.5 w-3.5" />
                {t('note.saved')}
              </span>
            ) : status === 'error' ? (
              <span className="inline-flex items-center gap-1.5 font-medium text-red-600 dark:text-red-400" role="status">
                <AlertTriangleIcon className="h-3.5 w-3.5" />
                {t('note.saveError')}
              </span>
            ) : status === 'conflict' ? (
              <span className="inline-flex items-center gap-1.5 font-medium text-amber-600 dark:text-amber-400" role="status">
                <AlertTriangleIcon className="h-3.5 w-3.5" />
                {t('note.conflict')}
              </span>
            ) : canEdit ? (
              <span className="text-muted" aria-hidden="true">
                v{version}
              </span>
            ) : null}
          </div>
        </div>

        <div className="mt-2 border-t border-line pt-2">
          {canEdit ? <EditorToolbar editor={editor} onOpenLink={openLinkDialog} /> : null}
          <EditorContent editor={editor} className="mt-2 px-0.5 sm:px-1" />
        </div>
      </div>

      {/* Bảng phụ Phase 2: bình luận (+ @mention, anchor đoạn chọn) & lịch sử phiên bản */}
      {!isDeleted && sidePanel ? (
        <div className="rounded-xl border border-line bg-panel p-4 sm:p-5">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-ink">
              {sidePanel === 'comments'
                ? locale === 'en'
                  ? 'Comments'
                  : 'Bình luận'
                : sidePanel === 'versions'
                  ? locale === 'en'
                    ? 'Version history'
                    : 'Lịch sử phiên bản'
                  : locale === 'en'
                    ? 'Attachments'
                    : 'Tệp đính kèm'}
            </h2>
            <Button variant="ghost" size="sm" onClick={() => setSidePanel(null)}>
              {locale === 'en' ? 'Close' : 'Đóng'}
            </Button>
          </div>
          {sidePanel === 'comments' ? (
            <CommentsPanel
              resourceType="NOTE"
              resourceId={noteId}
              mentionResource={{ type: 'notes', id: noteId }}
              anchor={commentAnchor}
              onAnchorConsumed={() => setCommentAnchor(null)}
            />
          ) : sidePanel === 'versions' ? (
            <VersionsPanel noteId={noteId} canEdit={canEdit} onRestored={() => void reloadFromServer()} />
          ) : (
            <NoteAttachmentsPanel noteId={noteId} canEdit={canEdit} />
          )}
        </div>
      ) : null}

      {shareOpen ? (
        <ShareModal
          open={shareOpen}
          onClose={() => setShareOpen(false)}
          type="notes"
          resourceId={noteId}
          resourceName={title || (locale === 'en' ? '(Untitled)' : '(Không tiêu đề)')}
          onChanged={() => {
            void queryClient.invalidateQueries({ queryKey: queryKeys.note(noteId) });
            void reloadFromServer();
          }}
        />
      ) : null}

      <LockNoteDialog
        open={lockOpen}
        noteId={noteId}
        onClose={() => setLockOpen(false)}
        onLocked={() => {
          setLockOpen(false);
          // Khóa xong: phiên hiện tại cũng phải mở khóa lại → tải lại để hiện màn hình mở khóa.
          void queryClient.invalidateQueries({ queryKey: queryKeys.note(noteId) });
          void queryClient.invalidateQueries({ queryKey: ['notes', 'list'] });
          window.location.reload();
        }}
      />

      <ExportNoteDialog open={exportOpen} noteId={noteId} onClose={() => setExportOpen(false)} />

      {/* Hộp thoại */}
      {linkOpen && editor ? (
        <LinkDialog
          initialUrl={linkInitial}
          onApply={applyLink}
          onRemove={removeLink}
          onClose={() => setLinkOpen(false)}
        />
      ) : null}

      {tagsOpen ? (
        <TagsDialog
          noteId={noteId}
          initialTagIds={noteTags.map((tag) => tag.id)}
          onClose={() => setTagsOpen(false)}
          onSaved={(tags) => setNoteTags(tags)}
        />
      ) : null}

      {moveOpen ? (
        <MoveDialog
          noteId={noteId}
          currentFolderId={folderIdState}
          folders={folders}
          onClose={() => setMoveOpen(false)}
          onMoved={(moved) => {
            setFolderIdState(moved.folderId);
            setAccessState({ role: moved.role, via: moved.via });
          }}
        />
      ) : null}

      <ConfirmDialog
        open={confirmDelete}
        title={t('notes.deleteTitle')}
        message={t('note.deleteConfirm')}
        confirmLabel={t('note.delete')}
        danger
        loading={deleting}
        error={actionError}
        onConfirm={() => void softDelete()}
        onCancel={() => {
          if (!deleting) {
            setConfirmDelete(false);
            setActionError(null);
          }
        }}
      />

      <ConfirmDialog
        open={confirmPermanent}
        title={t('notes.deleteForeverTitle')}
        message={t('note.deleteForeverConfirm')}
        confirmLabel={t('common.deleteForever')}
        danger
        loading={deleting}
        error={actionError}
        onConfirm={() => void deleteForever()}
        onCancel={() => {
          if (!deleting) {
            setConfirmPermanent(false);
            setActionError(null);
          }
        }}
      />
    </div>
  );
}