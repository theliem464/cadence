'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useInfiniteQuery, useMutation, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import type { TranslationKey } from '@/i18n/vi';
import { api, describeError } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { folderName } from '@/lib/folders';
import { preferencesOf, useFolders, useMe, useTags } from '@/lib/hooks';
import { useI18n } from '@/lib/i18n';
import { ROLE_BADGE, ROLE_KEY } from '@/lib/labels';
import { queryKeys } from '@/lib/query';
import type { NoteFull, NoteListItem, NoteScope, NoteState, Paged } from '@/lib/types';
import {
  ArchiveIcon,
  FolderIcon,
  InboxIcon,
  LockIcon,
  PinIcon,
  PlusIcon,
  RestoreIcon,
  StarIcon,
  TagIcon,
  TrashIcon,
  XIcon,
} from '@/components/icons';
import { useToast } from '@/components/toast';
import {
  Alert,
  Badge,
  Button,
  ConfirmDialog,
  EmptyState,
  IconButton,
  Skeleton,
  cn,
} from '@/components/ui';
import { FolderPanel } from './folder-panel';
import { TagManagerDialog } from './tag-manager';

const SCOPES: NoteScope[] = ['all', 'pinned', 'favorite', 'archived', 'trash'];
const PAGE_SIZE = 30;

const SCOPE_LABEL: Record<NoteScope, TranslationKey> = {
  all: 'notes.scope.all',
  pinned: 'notes.scope.pinned',
  favorite: 'notes.scope.favorite',
  archived: 'notes.scope.archived',
  trash: 'notes.scope.trash',
};

const SCOPE_EMPTY: Record<NoteScope, { title: TranslationKey; desc: TranslationKey }> = {
  all: { title: 'notes.empty.all', desc: 'notes.empty.allDesc' },
  pinned: { title: 'notes.empty.pinned', desc: 'notes.empty.pinnedDesc' },
  favorite: { title: 'notes.empty.favorite', desc: 'notes.empty.favoriteDesc' },
  archived: { title: 'notes.empty.archived', desc: 'notes.empty.archivedDesc' },
  trash: { title: 'notes.empty.trash', desc: 'notes.empty.trashDesc' },
};

function NoteCard({
  note,
  timeLabel,
  folderLabel,
  onToggleState,
  onRestore,
  onDeleteForever,
  pending,
}: {
  note: NoteListItem;
  timeLabel: string;
  folderLabel: string | null;
  onToggleState: (id: string, patch: Partial<NoteState>) => void;
  onRestore: (id: string) => void;
  onDeleteForever: (note: NoteListItem) => void;
  pending: boolean;
}) {
  const { t } = useI18n();
  const displayTitle =
    note.title === null ? t('notes.lockedTitle') : note.title.trim() ? note.title : t('notes.untitled');
  const excerptText = note.excerpt === null ? (note.isLocked ? t('notes.lockedExcerpt') : '') : note.excerpt.trim();
  const showBadges = note.isLocked || note.role !== 'OWNER' || (note.state.isArchived && !note.isDeleted);

  return (
    <article className="card group relative flex flex-col gap-2 p-4 transition hover:border-accent/60 hover:shadow-pop focus-within:border-accent/60">
      <div className="flex items-start justify-between gap-1">
        <h3 className="min-w-0 flex-1 break-words text-sm font-semibold leading-snug text-ink">
          <Link
            href={`/notes/${note.id}`}
            className="line-clamp-2 rounded after:absolute after:inset-0 after:rounded-xl after:content-[''] focus-visible:outline-none"
          >
            {displayTitle}
          </Link>
        </h3>
        {!note.isDeleted ? (
          <div className="relative z-10 -mr-1 -mt-1 flex shrink-0 items-center">
            <IconButton
              label={note.state.isPinned ? t('notes.unpin') : t('notes.pin')}
              aria-pressed={note.state.isPinned}
              onClick={() => onToggleState(note.id, { isPinned: !note.state.isPinned })}
              disabled={pending}
              className={note.state.isPinned ? 'text-accent' : 'text-muted'}
            >
              <PinIcon className={cn('h-4 w-4', note.state.isPinned && 'fill-current')} />
            </IconButton>
            <IconButton
              label={note.state.isFavorite ? t('notes.unfavorite') : t('notes.favorite')}
              aria-pressed={note.state.isFavorite}
              onClick={() => onToggleState(note.id, { isFavorite: !note.state.isFavorite })}
              disabled={pending}
              className={note.state.isFavorite ? 'text-amber-500' : 'text-muted'}
            >
              <StarIcon className={cn('h-4 w-4', note.state.isFavorite && 'fill-current')} />
            </IconButton>
            <IconButton
              label={note.state.isArchived ? t('notes.unarchive') : t('notes.archive')}
              aria-pressed={note.state.isArchived}
              onClick={() => onToggleState(note.id, { isArchived: !note.state.isArchived })}
              disabled={pending}
              className={note.state.isArchived ? 'text-accent' : 'text-muted'}
            >
              <ArchiveIcon className="h-4 w-4" />
            </IconButton>
          </div>
        ) : null}
      </div>

      {showBadges ? (
        <div className="flex flex-wrap items-center gap-1.5">
          {note.isLocked ? (
            <Badge variant="warn">
              <LockIcon className="h-3 w-3" />
              {t('notes.lockedBadge')}
            </Badge>
          ) : null}
          {note.role !== 'OWNER' ? (
            <Badge variant={ROLE_BADGE[note.role]}>{t(ROLE_KEY[note.role])}</Badge>
          ) : null}
          {note.state.isArchived && !note.isDeleted ? (
            <Badge variant="neutral">{t('notes.scope.archived')}</Badge>
          ) : null}
        </div>
      ) : null}

      <p
        className={cn(
          'line-clamp-3 min-h-[2.5rem] break-words text-sm leading-relaxed text-muted',
          !excerptText && 'italic opacity-70',
        )}
      >
        {excerptText || t('note.bodyPlaceholder')}
      </p>

      <div className="mt-auto flex flex-wrap items-center justify-between gap-x-2 gap-y-1 pt-1 text-xs text-muted">
        <time dateTime={note.updatedAt}>{timeLabel}</time>
        {folderLabel ? (
          <span className="inline-flex min-w-0 items-center gap-1" title={folderLabel}>
            <FolderIcon className="h-3.5 w-3.5 shrink-0" />
            <span className="max-w-[9rem] truncate">{folderLabel}</span>
          </span>
        ) : null}
      </div>

      {note.isDeleted ? (
        <div className="relative z-10 mt-1 flex flex-wrap gap-2 border-t border-line pt-2.5">
          <Button variant="secondary" size="sm" onClick={() => onRestore(note.id)} disabled={pending}>
            <RestoreIcon className="h-3.5 w-3.5" />
            {t('notes.restore')}
          </Button>
          {note.role === 'OWNER' ? (
            <Button variant="dangerSoft" size="sm" onClick={() => onDeleteForever(note)} disabled={pending}>
              <TrashIcon className="h-3.5 w-3.5" />
              {t('notes.deleteForever')}
            </Button>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}

export function NotesBrowser() {
  const { t, locale } = useI18n();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const meQuery = useMe();
  const prefs = preferencesOf(meQuery.data);

  const [scope, setScope] = useState<NoteScope>('all');
  const [folderId, setFolderId] = useState<string | null>(null);
  const [tagId, setTagId] = useState<string | null>(null);
  const [tagManagerOpen, setTagManagerOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<NoteListItem | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  const foldersQuery = useFolders(false);
  const trashedFoldersQuery = useFolders(true);
  const tagsQuery = useTags();
  const folders = useMemo(() => foldersQuery.data ?? [], [foldersQuery.data]);
  const trashedFolders = useMemo(() => trashedFoldersQuery.data ?? [], [trashedFoldersQuery.data]);
  const tags = useMemo(() => tagsQuery.data ?? [], [tagsQuery.data]);

  // Bỏ lựa chọn thư mục / thẻ nếu chúng không còn tồn tại sau khi tải lại.
  useEffect(() => {
    if (folderId && foldersQuery.data && !foldersQuery.data.some((f) => f.id === folderId)) setFolderId(null);
  }, [folderId, foldersQuery.data]);
  useEffect(() => {
    if (tagId && tagsQuery.data && !tagsQuery.data.some((tag) => tag.id === tagId)) setTagId(null);
  }, [tagId, tagsQuery.data]);

  const listQuery = useInfiniteQuery({
    queryKey: queryKeys.noteLists({ scope, folderId, tagId }),
    queryFn: ({ pageParam }) =>
      api.get<Paged<NoteListItem>>('/notes', {
        query: {
          scope,
          folderId: folderId ?? undefined,
          tagId: tagId ?? undefined,
          limit: PAGE_SIZE,
          cursor: pageParam,
        },
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });

  const notes = useMemo(() => listQuery.data?.pages.flatMap((page) => page.items) ?? [], [listQuery.data]);

  const createNote = useMutation({
    mutationFn: () => api.post<NoteFull>('/notes', folderId ? { folderId } : {}),
    onSuccess: (note) => {
      queryClient.setQueryData(queryKeys.note(note.id), note);
      void queryClient.invalidateQueries({ queryKey: queryKeys.notes });
      router.push(`/notes/${note.id}`);
    },
    onError: (err) => showToast(describeError(err, t), 'error'),
  });

  const stateMutation = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: Partial<NoteState> }) =>
      api.put<NoteState>(`/notes/${id}/state`, patch),
    onMutate: async ({ id, patch }) => {
      await queryClient.cancelQueries({ queryKey: queryKeys.notes });
      const previous = queryClient.getQueriesData<InfiniteData<Paged<NoteListItem>>>({
        queryKey: ['notes', 'list'],
      });
      queryClient.setQueriesData<InfiniteData<Paged<NoteListItem>>>({ queryKey: ['notes', 'list'] }, (old) =>
        old
          ? {
              ...old,
              pages: old.pages.map((page) => ({
                ...page,
                items: page.items.map((item) =>
                  item.id === id ? { ...item, state: { ...item.state, ...patch } } : item,
                ),
              })),
            }
          : old,
      );
      return { previous };
    },
    onError: (err, _vars, context) => {
      if (context?.previous) {
        for (const [key, data] of context.previous) queryClient.setQueryData(key, data);
      }
      showToast(describeError(err, t), 'error');
    },
    onSuccess: (state, { id }) => {
      queryClient.setQueryData<NoteFull>(queryKeys.note(id), (old) => (old ? { ...old, state } : old));
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.notes });
    },
  });

  const restoreNote = useMutation({
    mutationFn: (id: string) => api.post(`/notes/${id}/restore`),
    onSuccess: (_data, id) => {
      showToast(t('notes.restoredToast'));
      void queryClient.invalidateQueries({ queryKey: queryKeys.notes });
      void queryClient.invalidateQueries({ queryKey: queryKeys.note(id) });
    },
    onError: (err) => showToast(describeError(err, t), 'error'),
  });

  const permanentDelete = useMutation({
    mutationFn: (id: string) => api.del(`/notes/${id}/permanent`),
    onSuccess: (_data, id) => {
      showToast(t('notes.permanentDeletedToast'));
      setDeleteTarget(null);
      queryClient.removeQueries({ queryKey: queryKeys.note(id) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.notes });
    },
    onError: (err) => setDeleteError(describeError(err, t)),
  });

  function onTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % SCOPES.length;
    else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + SCOPES.length) % SCOPES.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = SCOPES.length - 1;
    if (nextIndex === null) return;
    event.preventDefault();
    const nextScope = SCOPES[nextIndex];
    setScope(nextScope);
    window.requestAnimationFrame(() => tabRefs.current[nextScope]?.focus());
  }

  const selectedFolder = folderId ? folders.find((f) => f.id === folderId) : undefined;
  const selectedTag = tagId ? tags.find((tag) => tag.id === tagId) : undefined;
  const hasFilters = Boolean(folderId || tagId);
  const dateOptions = {
    timezone: prefs.timezone,
    dateFormat: prefs.dateFormat,
    timeFormat: prefs.timeFormat,
    locale,
  };

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl font-bold tracking-tight text-ink sm:text-2xl">{t('notes.title')}</h1>
        </div>
        <Button
          variant="primary"
          onClick={() => createNote.mutate()}
          loading={createNote.isPending}
          aria-label={t('notes.new')}
        >
          {createNote.isPending ? null : <PlusIcon className="h-4 w-4" />}
          {createNote.isPending ? t('notes.creating') : t('notes.new')}
        </Button>
      </header>

      <div className="grid items-start gap-5 lg:grid-cols-[17rem_minmax(0,1fr)]">
        {/* Cột trái: thư mục + thẻ */}
        <div className="min-w-0 space-y-4">
          <FolderPanel
            folders={folders}
            trashedFolders={trashedFolders}
            isLoading={foldersQuery.isLoading}
            error={foldersQuery.error}
            trashLoading={trashedFoldersQuery.isLoading}
            trashError={trashedFoldersQuery.error}
            selectedFolderId={folderId}
            onSelectFolder={setFolderId}
            onRetry={() => void foldersQuery.refetch()}
            onRetryTrash={() => void trashedFoldersQuery.refetch()}
          />

          <section className="card p-3" aria-labelledby="tags-panel-heading">
            <div className="mb-2 flex items-center justify-between gap-2 px-1">
              <h2 id="tags-panel-heading" className="text-sm font-semibold text-ink">
                {t('tags.heading')}
              </h2>
              <Button variant="secondary" size="sm" onClick={() => setTagManagerOpen(true)}>
                <TagIcon className="h-3.5 w-3.5" />
                {t('tags.manage')}
              </Button>
            </div>
            {tagsQuery.isLoading ? (
              <div className="flex flex-wrap gap-1.5 p-1" role="status" aria-live="polite">
                <span className="sr-only">{t('common.loading')}</span>
                {[0, 1, 2].map((i) => (
                  <Skeleton key={i} className="h-7 w-20 rounded-full" />
                ))}
              </div>
            ) : tagsQuery.isError ? (
              <Alert
                variant="error"
                action={
                  <Button size="sm" variant="secondary" onClick={() => void tagsQuery.refetch()}>
                    {t('common.retry')}
                  </Button>
                }
              >
                {t('tags.loadError')}
              </Alert>
            ) : tags.length === 0 ? (
              <p className="px-1 py-1.5 text-xs leading-relaxed text-muted">{t('tags.empty')}</p>
            ) : (
              <div className="flex flex-wrap gap-1.5 px-0.5" role="group" aria-label={t('tags.filterHint')}>
                {tags.map((tag) => {
                  const active = tagId === tag.id;
                  return (
                    <button
                      key={tag.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setTagId(active ? null : tag.id)}
                      title={active ? t('tags.clearFilter') : tag.name}
                      className={cn(
                        'inline-flex max-w-full items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors',
                        active
                          ? 'border-accent bg-accent-soft text-accent'
                          : 'border-line bg-panel text-muted hover:border-accent/50 hover:text-ink',
                      )}
                    >
                      <span
                        className="h-2.5 w-2.5 shrink-0 rounded-full"
                        style={{ backgroundColor: tag.color }}
                        aria-hidden="true"
                      />
                      <span className="max-w-[9rem] truncate">{tag.name}</span>
                      {active ? <XIcon className="h-3 w-3 shrink-0" /> : null}
                    </button>
                  );
                })}
              </div>
            )}
          </section>
        </div>

        {/* Cột phải: tabs + danh sách ghi chú */}
        <section className="min-w-0 space-y-3">
          <div
            role="tablist"
            aria-label={t('notes.scopesLabel')}
            className="scroll-thin -mx-1 flex gap-1 overflow-x-auto px-1 pb-1"
          >
            {SCOPES.map((item, index) => {
              const active = scope === item;
              return (
                <button
                  key={item}
                  ref={(el) => {
                    tabRefs.current[item] = el;
                  }}
                  type="button"
                  role="tab"
                  id={`scope-tab-${item}`}
                  aria-selected={active}
                  aria-controls="notes-panel"
                  tabIndex={active ? 0 : -1}
                  onClick={() => setScope(item)}
                  onKeyDown={(event) => onTabKeyDown(event, index)}
                  className={cn(
                    'shrink-0 whitespace-nowrap rounded-lg px-3 py-1.5 text-sm font-medium transition-colors',
                    active
                      ? 'bg-accent text-accent-fg shadow-sm'
                      : 'text-muted hover:bg-panel-2 hover:text-ink',
                  )}
                >
                  {t(SCOPE_LABEL[item])}
                </button>
              );
            })}
          </div>

          {hasFilters ? (
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
              {selectedFolder ? (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-panel px-2.5 py-1">
                  <FolderIcon className="h-3.5 w-3.5" />
                  {t('notes.filterFolder')}: <strong className="font-semibold text-ink">{selectedFolder.name}</strong>
                  <button
                    type="button"
                    onClick={() => setFolderId(null)}
                    aria-label={`${t('notes.clearFilters')} (${selectedFolder.name})`}
                    className="rounded p-0.5 hover:text-ink"
                  >
                    <XIcon className="h-3 w-3" />
                  </button>
                </span>
              ) : null}
              {selectedTag ? (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-panel px-2.5 py-1">
                  <span
                    className="h-2.5 w-2.5 rounded-full"
                    style={{ backgroundColor: selectedTag.color }}
                    aria-hidden="true"
                  />
                  {t('notes.filterTag')}: <strong className="font-semibold text-ink">{selectedTag.name}</strong>
                  <button
                    type="button"
                    onClick={() => setTagId(null)}
                    aria-label={`${t('tags.clearFilter')} (${selectedTag.name})`}
                    className="rounded p-0.5 hover:text-ink"
                  >
                    <XIcon className="h-3 w-3" />
                  </button>
                </span>
              ) : null}
              <button
                type="button"
                onClick={() => {
                  setFolderId(null);
                  setTagId(null);
                }}
                className="rounded px-1.5 py-1 font-medium text-accent hover:underline"
              >
                {t('notes.clearFilters')}
              </button>
            </div>
          ) : null}

          <div
            role="tabpanel"
            id="notes-panel"
            aria-labelledby={`scope-tab-${scope}`}
            className="space-y-3"
          >
            {scope === 'trash' ? (
              <Alert variant="info" className="text-xs">
                {t('notes.trashNoteHint')}
              </Alert>
            ) : null}

            {listQuery.isLoading ? (
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3" role="status" aria-live="polite">
                <span className="sr-only">{t('notes.loading')}</span>
                {[0, 1, 2, 3, 4, 5].map((i) => (
                  <div key={i} className="card space-y-3 p-4">
                    <Skeleton className="h-4 w-3/4" />
                    <Skeleton className="h-3 w-full" />
                    <Skeleton className="h-3 w-5/6" />
                    <Skeleton className="h-3 w-1/3" />
                  </div>
                ))}
              </div>
            ) : listQuery.isError ? (
              <Alert
                variant="error"
                title={t('notes.loadError')}
                action={
                  <Button size="sm" variant="secondary" onClick={() => void listQuery.refetch()}>
                    {t('common.retry')}
                  </Button>
                }
              >
                {describeError(listQuery.error, t)}
              </Alert>
            ) : notes.length === 0 ? (
              hasFilters ? (
                <EmptyState
                  icon={<InboxIcon className="h-6 w-6" />}
                  title={t('notes.empty.filtered')}
                  description={t('notes.empty.filteredDesc')}
                  action={
                    <Button
                      variant="secondary"
                      onClick={() => {
                        setFolderId(null);
                        setTagId(null);
                      }}
                    >
                      {t('notes.clearFilters')}
                    </Button>
                  }
                />
              ) : (
                <EmptyState
                  icon={<InboxIcon className="h-6 w-6" />}
                  title={t(SCOPE_EMPTY[scope].title)}
                  description={t(SCOPE_EMPTY[scope].desc)}
                  action={
                    scope === 'all' ? (
                      <Button variant="primary" onClick={() => createNote.mutate()} loading={createNote.isPending}>
                        {createNote.isPending ? null : <PlusIcon className="h-4 w-4" />}
                        {t('notes.new')}
                      </Button>
                    ) : undefined
                  }
                />
              )
            ) : (
              <>
                <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                  {notes.map((note) => (
                    <NoteCard
                      key={note.id}
                      note={note}
                      timeLabel={formatDateTime(note.updatedAt, dateOptions)}
                      folderLabel={folderName(folders, note.folderId)}
                      onToggleState={(id, patch) => stateMutation.mutate({ id, patch })}
                      onRestore={(id) => restoreNote.mutate(id)}
                      onDeleteForever={(target) => {
                        setDeleteError(null);
                        setDeleteTarget(target);
                      }}
                      pending={
                        (stateMutation.isPending && stateMutation.variables?.id === note.id) ||
                        (restoreNote.isPending && restoreNote.variables === note.id) ||
                        (permanentDelete.isPending && permanentDelete.variables === note.id)
                      }
                    />
                  ))}
                </div>
                {listQuery.hasNextPage ? (
                  <div className="flex justify-center pt-1">
                    <Button
                      variant="secondary"
                      onClick={() => void listQuery.fetchNextPage()}
                      loading={listQuery.isFetchingNextPage}
                    >
                      {listQuery.isFetchingNextPage ? t('common.loadingMore') : t('common.loadMore')}
                    </Button>
                  </div>
                ) : null}
              </>
            )}
          </div>
        </section>
      </div>

      {tagManagerOpen ? <TagManagerDialog onClose={() => setTagManagerOpen(false)} /> : null}

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title={t('notes.deleteForeverTitle')}
        message={deleteTarget ? t('notes.deleteForeverConfirm') : undefined}
        confirmLabel={t('common.deleteForever')}
        danger
        loading={permanentDelete.isPending}
        error={deleteError}
        onConfirm={() => {
          if (deleteTarget) permanentDelete.mutate(deleteTarget.id);
        }}
        onCancel={() => {
          if (!permanentDelete.isPending) {
            setDeleteTarget(null);
            setDeleteError(null);
          }
        }}
      />
    </div>
  );
}