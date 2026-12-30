'use client';

import { useMemo, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, describeError } from '@/lib/api';
import { flattenFolderTree, buildFolderTree } from '@/lib/folders';
import { useI18n } from '@/lib/i18n';
import { normalizeLinkUrl } from '@/lib/links';
import { queryKeys } from '@/lib/query';
import type { Folder, NoteFull, NoteMoveImpact, NoteTag } from '@/lib/types';
import { useToast } from '@/components/toast';
import { Alert, Button, Field, Input, Modal, Spinner } from '@/components/ui';

// ------------------------------------------------------------------ Link dialog
export function LinkDialog({
  initialUrl,
  onApply,
  onRemove,
  onClose,
}: {
  initialUrl: string;
  onApply: (href: string, text?: string) => void;
  onRemove: () => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [url, setUrl] = useState(initialUrl);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ title: string | null; description: string | null; image: string | null; siteName: string | null; embedAllowed: boolean } | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const hasExisting = initialUrl.trim().length > 0;

  async function loadPreview() {
    const trimmed = url.trim();
    const href = normalizeLinkUrl(trimmed);
    if (!href) {
      setPreviewError(t('editor.linkInvalid'));
      return;
    }
    setPreviewLoading(true);
    setPreviewError(null);
    try {
      const res = await api.post<{ title: string | null; description: string | null; image: string | null; siteName: string | null; embedAllowed: boolean }>(
        '/link-preview',
        { url: href },
      );
      setPreview(res);
    } catch (err) {
      setPreview(null);
      setPreviewError(describeError(err, t));
    } finally {
      setPreviewLoading(false);
    }
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = url.trim();
    if (!trimmed) {
      if (hasExisting) onRemove();
      else onClose();
      return;
    }
    const href = normalizeLinkUrl(trimmed);
    if (!href) {
      setError(t('editor.linkInvalid'));
      return;
    }
    onApply(href, preview?.title ?? undefined);
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={t('editor.linkTitle')}
      description={t('editor.linkSelectionHint')}
      size="sm"
      footer={
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-between">
          <div>
            {hasExisting ? (
              <Button variant="dangerSoft" onClick={onRemove}>
                {t('editor.linkRemove')}
              </Button>
            ) : null}
          </div>
          <div className="flex flex-col-reverse gap-2 sm:flex-row">
            <Button variant="secondary" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button variant="primary" type="submit" form="link-form">
              {t('editor.linkApply')}
            </Button>
          </div>
        </div>
      }
    >
      <form id="link-form" onSubmit={onSubmit} noValidate className="space-y-3">
        <Field
          id="link-url"
          label={t('editor.linkUrl')}
          error={error}
          hint={t('editor.linkHint')}
        >
          <Input
            id="link-url"
            type="text"
            inputMode="url"
            value={url}
            onChange={(event) => {
              setUrl(event.target.value);
              if (error) setError(null);
              setPreview(null);
              setPreviewError(null);
            }}
            placeholder={t('editor.linkUrlPlaceholder')}
            error={Boolean(error)}
            aria-invalid={Boolean(error) || undefined}
            aria-describedby={error ? 'link-url-error' : 'link-url-hint'}
            autoComplete="off"
            spellCheck={false}
            required
          />
        </Field>
        <div>
          <Button type="button" variant="secondary" size="sm" loading={previewLoading} onClick={() => void loadPreview()}>
            Xem trước liên kết
          </Button>
          {previewError ? (
            <p className="mt-2 text-xs font-medium text-red-600 dark:text-red-400" role="alert">
              {previewError}
            </p>
          ) : null}
          {preview ? (
            <div className="mt-2 overflow-hidden rounded-lg border border-line bg-panel-2/50">
              {preview.image ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={preview.image} alt="" className="max-h-36 w-full object-cover" loading="lazy" referrerPolicy="no-referrer" />
              ) : null}
              <div className="space-y-0.5 p-2.5">
                <p className="text-sm font-semibold text-ink">{preview.title ?? '(Không có tiêu đề)'}</p>
                {preview.description ? <p className="line-clamp-3 text-xs text-muted">{preview.description}</p> : null}
                <p className="text-[0.7rem] text-muted">
                  {preview.siteName ?? ''}
                  {preview.embedAllowed ? `${preview.siteName ? ' · ' : ''}có thể nhúng` : ''}
                </p>
              </div>
            </div>
          ) : null}
        </div>
      </form>
    </Modal>
  );
}

// ------------------------------------------------------------------ Tags dialog
export function TagsDialog({
  noteId,
  initialTagIds,
  onClose,
  onSaved,
}: {
  noteId: string;
  initialTagIds: string[];
  onClose: () => void;
  onSaved: (tags: NoteTag[]) => void;
}) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const tagsQuery = useQuery({
    queryKey: queryKeys.tags,
    queryFn: () => api.get<{ items: NoteTag[] }>('/tags', { query: { limit: 100 } }),
  });
  const allTags = useMemo(() => tagsQuery.data?.items ?? [], [tagsQuery.data]);
  const ownedIds = useMemo(() => new Set(allTags.map((tag) => tag.id)), [allTags]);
  const [selected, setSelected] = useState<Set<string>>(new Set(initialTagIds));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function toggle(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function save() {
    setSaving(true);
    setError(null);
    try {
      // PUT /notes/:id/tags thay thế toàn bộ thẻ của ghi chú bằng các thẻ do người dùng sở hữu.
      const tagIds = Array.from(selected).filter((id) => ownedIds.has(id));
      const res = await api.put<{ tags: NoteTag[] }>(`/notes/${noteId}/tags`, { tagIds });
      const tags = res.tags ?? [];
      queryClient.setQueryData<NoteFull>(queryKeys.note(noteId), (old) => (old ? { ...old, tags } : old));
      await queryClient.invalidateQueries({ queryKey: ['notes', 'list'] });
      showToast(t('note.tagsSaved'));
      onSaved(tags);
      onClose();
    } catch (err) {
      setError(describeError(err, t));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open
      onClose={() => {
        if (!saving) onClose();
      }}
      title={t('note.tagsTitle')}
      size="sm"
      footer={
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" onClick={() => void save()} loading={saving} disabled={tagsQuery.isLoading || tagsQuery.isError}>
            {t('note.saveTags')}
          </Button>
        </div>
      }
    >
      {error ? (
        <Alert variant="error" className="mb-3">
          {error}
        </Alert>
      ) : null}
      {tagsQuery.isLoading ? (
        <div className="flex items-center justify-center gap-2 py-6 text-sm text-muted" role="status">
          <Spinner className="h-4 w-4" />
          {t('common.loading')}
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
      ) : allTags.length === 0 ? (
        <p className="rounded-lg border border-dashed border-line px-4 py-6 text-center text-sm text-muted">
          {t('note.tagsEmpty')}
        </p>
      ) : (
        <ul className="space-y-1">
          {allTags.map((tag) => {
            const checked = selected.has(tag.id);
            return (
              <li key={tag.id}>
                <label className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm transition-colors hover:bg-panel-2">
                  <input
                    type="checkbox"
                    className="h-4 w-4 shrink-0 cursor-pointer rounded accent-accent"
                    checked={checked}
                    onChange={() => toggle(tag.id)}
                    disabled={saving}
                  />
                  <span
                    className="h-3 w-3 shrink-0 rounded-full border border-line"
                    style={{ backgroundColor: tag.color }}
                    aria-hidden="true"
                  />
                  <span className="min-w-0 flex-1 truncate text-ink">{tag.name}</span>
                </label>
              </li>
            );
          })}
        </ul>
      )}
    </Modal>
  );
}

// ------------------------------------------------------------------ Move dialog
export function MoveDialog({
  noteId,
  currentFolderId,
  folders,
  onClose,
  onMoved,
}: {
  noteId: string;
  currentFolderId: string | null;
  folders: Folder[];
  onClose: () => void;
  onMoved: (note: NoteFull) => void;
}) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [target, setTarget] = useState<string>(currentFolderId ?? 'root');
  const [confirming, setConfirming] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);

  const options = useMemo(() => flattenFolderTree(buildFolderTree(folders)), [folders]);
  const currentValue = currentFolderId ?? 'root';
  const isSame = target === currentValue;

  const impactQuery = useQuery({
    queryKey: ['notes', noteId, 'move-impact', target],
    queryFn: () => api.get<NoteMoveImpact>(`/notes/${noteId}/move-impact`, { query: { to: target } }),
    enabled: !isSame,
    staleTime: 0,
    retry: false,
  });

  const impact = impactQuery.data;
  const hasImpactUsers = Boolean(impact && (impact.loses.length > 0 || impact.gains.length > 0));
  const confirmDisabled = isSame || !impactQuery.isSuccess || impactQuery.isFetching;

  async function confirmMove() {
    setConfirming(true);
    setConfirmError(null);
    try {
      const res = await api.post<{ note: NoteFull; impact: NoteMoveImpact }>(`/notes/${noteId}/move`, {
        targetParentId: target === 'root' ? null : target,
      });
      queryClient.setQueryData(queryKeys.note(noteId), res.note);
      await queryClient.invalidateQueries({ queryKey: ['notes', 'list'] });
      showToast(t('note.moved'));
      onMoved(res.note);
      onClose();
    } catch (err) {
      setConfirmError(describeError(err, t));
    } finally {
      setConfirming(false);
    }
  }

  const currentName = currentFolderId ? options.find((o) => o.folder.id === currentFolderId)?.folder.name : null;

  return (
    <Modal
      open
      onClose={() => {
        if (!confirming) onClose();
      }}
      title={t('note.moveTitle')}
      size="md"
      footer={
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={onClose} disabled={confirming}>
            {t('common.cancel')}
          </Button>
          <Button
            variant="primary"
            onClick={() => void confirmMove()}
            loading={confirming}
            disabled={confirmDisabled}
          >
            {confirming ? t('note.moveConfirming') : t('note.moveConfirm')}
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        {confirmError ? <Alert variant="error">{confirmError}</Alert> : null}
        <p className="text-sm text-muted">
          {t('note.currentFolder')}:{' '}
          <strong className="font-medium text-ink">{currentName ?? t('note.rootFolder')}</strong>
        </p>
        <Field id="move-target" label={t('note.moveTarget')}>
          <select
            id="move-target"
            value={target}
            onChange={(event) => {
              setTarget(event.target.value);
              setConfirmError(null);
            }}
            disabled={confirming}
            className="w-full rounded-lg border border-line bg-panel px-3 py-2 text-sm text-ink shadow-sm focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/25 disabled:opacity-60"
          >
            <option value="root">{t('note.rootFolder')}</option>
            {options.map(({ folder, depth }) => (
              <option key={folder.id} value={folder.id}>
                {'\u00A0\u00A0'.repeat(depth)}
                {folder.name}
              </option>
            ))}
          </select>
        </Field>

        <div aria-live="polite" className="space-y-2">
          {isSame ? (
            <Alert variant="info">{t('note.moveSame')}</Alert>
          ) : impactQuery.isLoading || impactQuery.isFetching ? (
            <p className="flex items-center gap-2 text-sm text-muted">
              <Spinner className="h-4 w-4" />
              {t('note.moveImpactLoading')}
            </p>
          ) : impactQuery.isError ? (
            <Alert
              variant="error"
              action={
                <Button size="sm" variant="secondary" onClick={() => void impactQuery.refetch()}>
                  {t('common.retry')}
                </Button>
              }
            >
              {t('note.moveImpactError')} {describeError(impactQuery.error, t)}
            </Alert>
          ) : impact && !hasImpactUsers ? (
            <Alert variant="info">{t('note.moveNoImpact')}</Alert>
          ) : impact ? (
            <div className="space-y-3">
              {impact.loses.length > 0 ? (
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-100">
                  <p className="font-semibold">{t('note.moveLoses')}</p>
                  <ul className="mt-1.5 space-y-0.5">
                    {impact.loses.map((user) => (
                      <li key={user.userId} className="break-words">
                        {user.displayName ?? user.email ?? user.userId}
                        {user.email && user.displayName ? <span className="opacity-75"> ({user.email})</span> : null}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {impact.gains.length > 0 ? (
                <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-100">
                  <p className="font-semibold">{t('note.moveGains')}</p>
                  <ul className="mt-1.5 space-y-0.5">
                    {impact.gains.map((user) => (
                      <li key={user.userId} className="break-words">
                        {user.displayName ?? user.email ?? user.userId}
                        {user.email && user.displayName ? <span className="opacity-75"> ({user.email})</span> : null}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </Modal>
  );
}