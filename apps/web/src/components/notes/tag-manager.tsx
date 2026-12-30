'use client';

import { useMemo, useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { LIMITS } from '@cadence/shared';
import { api, describeError } from '@/lib/api';
import { fieldErrorMap } from '@/lib/form-errors';
import { useTags } from '@/lib/hooks';
import { useI18n } from '@/lib/i18n';
import { queryKeys } from '@/lib/query';
import type { Tag } from '@/lib/types';
import { PencilIcon, PlusIcon, TagIcon, TrashIcon } from '@/components/icons';
import { useToast } from '@/components/toast';
import { Alert, Button, ConfirmDialog, Field, IconButton, Input, Modal, Skeleton } from '@/components/ui';

const TAG_COLOR_PRESETS = ['#64748b', '#4f46e5', '#0ea5e9', '#10b981', '#f59e0b', '#ef4444', '#ec4899', '#8b5cf6'];

/**
 * Hộp thoại quản lý thẻ: tạo (tên + màu), đổi tên/màu, xóa.
 * Chỉ mount khi mở để form luôn bắt đầu sạch.
 */
export function TagManagerDialog({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const tagsQuery = useTags();
  const tags = useMemo(() => tagsQuery.data ?? [], [tagsQuery.data]);

  const [newName, setNewName] = useState('');
  const [newColor, setNewColor] = useState<string>(LIMITS.TAG_COLOR_DEFAULT);
  const [nameError, setNameError] = useState<string | null>(null);
  const [createError, setCreateError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editColor, setEditColor] = useState<string>(LIMITS.TAG_COLOR_DEFAULT);
  const [editNameError, setEditNameError] = useState<string | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<Tag | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const refreshTags = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.tags }),
      queryClient.invalidateQueries({ queryKey: queryKeys.notes }),
      queryClient.invalidateQueries({ queryKey: ['note'] }),
    ]);
  };

  async function createTag(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = newName.trim();
    if (!trimmed) {
      setNameError(t('tags.nameRequired'));
      return;
    }
    if (trimmed.length > LIMITS.TAG_NAME_MAX) {
      setNameError(t('tags.nameRequired'));
      return;
    }
    setNameError(null);
    setCreateError(null);
    setCreating(true);
    try {
      await api.post<Tag>('/tags', { name: trimmed, color: newColor });
      await queryClient.invalidateQueries({ queryKey: queryKeys.tags });
      showToast(t('tags.createdToast'));
      setNewName('');
    } catch (err) {
      const mapped = fieldErrorMap(err, t, ['name', 'color']);
      setNameError(mapped.name ?? mapped.color ?? null);
      setCreateError(mapped.name || mapped.color ? null : describeError(err, t));
    } finally {
      setCreating(false);
    }
  }

  function startEdit(tag: Tag) {
    setEditingId(tag.id);
    setEditName(tag.name);
    setEditColor(tag.color);
    setEditNameError(null);
    setEditError(null);
  }

  async function saveEdit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editingId) return;
    const trimmed = editName.trim();
    if (!trimmed) {
      setEditNameError(t('tags.nameRequired'));
      return;
    }
    setEditNameError(null);
    setEditError(null);
    setSavingEdit(true);
    try {
      await api.patch<Tag>(`/tags/${editingId}`, { name: trimmed, color: editColor });
      await refreshTags();
      showToast(t('tags.updatedToast'));
      setEditingId(null);
    } catch (err) {
      const mapped = fieldErrorMap(err, t, ['name', 'color']);
      setEditNameError(mapped.name ?? mapped.color ?? null);
      setEditError(mapped.name || mapped.color ? null : describeError(err, t));
    } finally {
      setSavingEdit(false);
    }
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await api.del(`/tags/${deleteTarget.id}`);
      await refreshTags();
      showToast(t('tags.deletedToast'));
      setDeleteTarget(null);
      if (editingId === deleteTarget.id) setEditingId(null);
    } catch (err) {
      setDeleteError(describeError(err, t));
    } finally {
      setDeleting(false);
    }
  }

  return (
    <>
      <Modal open onClose={onClose} title={t('tags.manageTitle')} size="lg">
        <div className="space-y-4">
          <form onSubmit={createTag} noValidate className="rounded-xl border border-line bg-panel-2/60 p-3 sm:p-4">
            {createError ? (
              <Alert variant="error" className="mb-3">
                {createError}
              </Alert>
            ) : null}
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
              <Field id="tag-new-name" label={t('tags.new')} error={nameError} className="min-w-0 flex-1">
                <Input
                  id="tag-new-name"
                  value={newName}
                  onChange={(event) => setNewName(event.target.value)}
                  placeholder={t('tags.namePlaceholder')}
                  maxLength={LIMITS.TAG_NAME_MAX}
                  error={Boolean(nameError)}
                  aria-invalid={Boolean(nameError) || undefined}
                  aria-describedby={nameError ? 'tag-new-name-error' : undefined}
                  disabled={creating}
                />
              </Field>
              <div className="flex items-end gap-2">
                <div>
                  <label htmlFor="tag-new-color" className="block text-sm font-medium text-ink">
                    {t('tags.color')}
                  </label>
                  <input
                    id="tag-new-color"
                    type="color"
                    value={newColor}
                    onChange={(event) => setNewColor(event.target.value)}
                    className="mt-1.5 block h-9 w-12 rounded-md"
                    disabled={creating}
                  />
                </div>
                <Button type="submit" variant="primary" loading={creating}>
                  {creating ? null : <PlusIcon className="h-4 w-4" />}
                  {t('tags.create')}
                </Button>
              </div>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-1.5" role="group" aria-label={t('tags.color')}>
              {TAG_COLOR_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => setNewColor(preset)}
                  className="h-5 w-5 rounded-full border-2 border-transparent transition hover:border-ink aria-pressed:border-ink"
                  style={{ backgroundColor: preset }}
                  aria-label={`${t('tags.color')} ${preset}`}
                  aria-pressed={newColor.toLowerCase() === preset}
                />
              ))}
            </div>
          </form>

          <div>
            {tagsQuery.isLoading ? (
              <div className="space-y-2" role="status" aria-live="polite">
                <span className="sr-only">{t('common.loading')}</span>
                {[0, 1, 2].map((i) => (
                  <Skeleton key={i} className="h-10 w-full" />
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
              <p className="rounded-lg border border-dashed border-line px-4 py-6 text-center text-sm text-muted">
                {t('tags.empty')}
              </p>
            ) : (
              <ul className="divide-y divide-line rounded-xl border border-line">
                {tags.map((tag) => {
                  const isEditing = editingId === tag.id;
                  return (
                    <li key={tag.id} className="px-3 py-2.5">
                      {isEditing ? (
                        <form onSubmit={saveEdit} noValidate className="space-y-2">
                          {editError ? <Alert variant="error">{editError}</Alert> : null}
                          <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
                            <Field id={`tag-edit-name-${tag.id}`} label={t('tags.name')} error={editNameError} className="min-w-0 flex-1">
                              <Input
                                id={`tag-edit-name-${tag.id}`}
                                value={editName}
                                onChange={(event) => setEditName(event.target.value)}
                                maxLength={LIMITS.TAG_NAME_MAX}
                                error={Boolean(editNameError)}
                                aria-invalid={Boolean(editNameError) || undefined}
                                aria-describedby={editNameError ? `tag-edit-name-${tag.id}-error` : undefined}
                                disabled={savingEdit}
                              />
                            </Field>
                            <div>
                              <label htmlFor={`tag-edit-color-${tag.id}`} className="block text-sm font-medium text-ink">
                                {t('tags.color')}
                              </label>
                              <input
                                id={`tag-edit-color-${tag.id}`}
                                type="color"
                                value={editColor}
                                onChange={(event) => setEditColor(event.target.value)}
                                className="mt-1.5 block h-9 w-12 rounded-md"
                                disabled={savingEdit}
                              />
                            </div>
                            <div className="flex gap-2 sm:mt-6">
                              <Button type="submit" variant="primary" size="sm" loading={savingEdit}>
                                {t('tags.saveEdit')}
                              </Button>
                              <Button variant="secondary" size="sm" onClick={() => setEditingId(null)} disabled={savingEdit}>
                                {t('common.cancel')}
                              </Button>
                            </div>
                          </div>
                        </form>
                      ) : (
                        <div className="flex items-center gap-2.5">
                          <span
                            className="h-3.5 w-3.5 shrink-0 rounded-full border border-line"
                            style={{ backgroundColor: tag.color }}
                            aria-hidden="true"
                          />
                          <TagIcon className="h-4 w-4 shrink-0 text-muted" />
                          <span className="min-w-0 flex-1 truncate text-sm font-medium text-ink" title={tag.name}>
                            {tag.name}
                          </span>
                          <IconButton label={t('tags.edit', { name: tag.name })} onClick={() => startEdit(tag)}>
                            <PencilIcon className="h-3.5 w-3.5" />
                          </IconButton>
                          <IconButton
                            label={t('tags.delete', { name: tag.name })}
                            onClick={() => {
                              setDeleteError(null);
                              setDeleteTarget(tag);
                            }}
                            className="hover:text-red-600 dark:hover:text-red-400"
                          >
                            <TrashIcon className="h-3.5 w-3.5" />
                          </IconButton>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      </Modal>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title={t('tags.deleteTitle')}
        message={deleteTarget ? t('tags.deleteConfirm', { name: deleteTarget.name }) : undefined}
        confirmLabel={t('common.delete')}
        danger
        loading={deleting}
        error={deleteError}
        onConfirm={() => void confirmDelete()}
        onCancel={() => {
          if (!deleting) {
            setDeleteTarget(null);
            setDeleteError(null);
          }
        }}
      />
    </>
  );
}