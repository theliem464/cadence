'use client';

import { useMemo, useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { LIMITS } from '@cadence/shared';
import { api, describeError } from '@/lib/api';
import { buildFolderTree, canCreateChild, canDeleteFolder, type FolderTreeNode } from '@/lib/folders';
import { fieldErrorMap } from '@/lib/form-errors';
import { useI18n } from '@/lib/i18n';
import { queryKeys } from '@/lib/query';
import type { Folder } from '@/lib/types';
import {
  ChevronDownIcon,
  ChevronRightIcon,
  FolderIcon,
  FolderPlusIcon,
  PencilIcon,
  PlusIcon,
  RestoreIcon,
  TrashIcon,
  UsersIcon,
} from '@/components/icons';
import { useToast } from '@/components/toast';
import { Alert, Button, ConfirmDialog, Field, IconButton, Input, Modal, cn } from '@/components/ui';
import { ShareModal } from '@/components/share-modal';
import { useL } from '@/lib/p2';

export interface FolderPanelProps {
  folders: Folder[];
  trashedFolders: Folder[];
  isLoading: boolean;
  error: unknown;
  trashLoading: boolean;
  trashError: unknown;
  selectedFolderId: string | null;
  onSelectFolder: (id: string | null) => void;
  onRetry: () => void;
  onRetryTrash: () => void;
}

type FolderDialogState =
  | { kind: 'create'; parent: Folder | null }
  | { kind: 'rename'; folder: Folder }
  | { kind: 'delete'; folder: Folder }
  | { kind: 'deleteForever'; folder: Folder }
  | { kind: 'share'; folder: Folder }
  | null;

const COLOR_PRESETS = ['#4f46e5', '#0ea5e9', '#10b981', '#f59e0b', '#ef4444', '#ec4899', '#8b5cf6', '#64748b'];

function ColorChoice({
  id,
  value,
  onChange,
  presets = true,
}: {
  id: string;
  value: string | null;
  onChange: (value: string | null) => void;
  presets?: boolean;
}) {
  const { t } = useI18n();
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <input
          id={id}
          type="color"
          value={value ?? '#4f46e5'}
          onChange={(event) => onChange(event.target.value)}
          className="h-9 w-12 rounded-md"
          aria-label={t('folders.color')}
        />
        {presets ? (
          <div className="flex flex-wrap gap-1.5" role="group" aria-label={t('folders.color')}>
            {COLOR_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => onChange(preset)}
                className={cn(
                  'h-6 w-6 rounded-full border-2 transition',
                  value?.toLowerCase() === preset ? 'border-ink' : 'border-transparent hover:border-line',
                )}
                style={{ backgroundColor: preset }}
                aria-label={`${t('folders.color')} ${preset}`}
                aria-pressed={value?.toLowerCase() === preset}
              />
            ))}
          </div>
        ) : null}
        {value ? (
          <button
            type="button"
            onClick={() => onChange(null)}
            className="rounded px-1.5 py-1 text-xs font-medium text-muted underline-offset-2 hover:text-ink hover:underline"
          >
            {t('folders.colorNone')}
          </button>
        ) : null}
      </div>
      {value ? null : <p className="text-xs text-muted">{t('folders.colorNone')}</p>}
    </div>
  );
}

function FolderNameDialog({
  mode,
  parent,
  folder,
  onClose,
}: {
  mode: 'create' | 'rename';
  parent: Folder | null;
  folder: Folder | null;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [name, setName] = useState(folder?.name ?? '');
  const [color, setColor] = useState<string | null>(folder?.color ?? null);
  const [nameError, setNameError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const title = mode === 'create' ? (parent ? t('folders.createTitleChild') : t('folders.createTitleRoot')) : t('folders.renameTitle');

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setNameError(t('folders.nameRequired'));
      return;
    }
    if (trimmed.length > LIMITS.FOLDER_NAME_MAX) {
      setNameError(t('folders.nameMax'));
      return;
    }
    setNameError(null);
    setFormError(null);
    setSaving(true);
    try {
      if (mode === 'create') {
        await api.post('/folders', { name: trimmed, parentId: parent?.id ?? null, color });
        showToast(t('folders.createdToast'));
      } else if (folder) {
        await api.patch(`/folders/${folder.id}`, { name: trimmed, color });
        showToast(t('folders.renamedToast'));
      }
      await queryClient.invalidateQueries({ queryKey: queryKeys.folders(false) });
      onClose();
    } catch (err) {
      const mapped = fieldErrorMap(err, t, ['name']);
      setNameError(mapped.name ?? null);
      setFormError(mapped.name ? null : describeError(err, t));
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
      title={title}
      description={mode === 'create' && parent ? t('folders.createIn', { name: parent.name }) : undefined}
      size="sm"
      footer={
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" type="submit" form="folder-name-form" loading={saving}>
            {mode === 'create' ? t('common.create') : t('common.save')}
          </Button>
        </div>
      }
    >
      <form id="folder-name-form" onSubmit={onSubmit} noValidate className="space-y-4">
        {formError ? <Alert variant="error">{formError}</Alert> : null}
        <Field id="folder-name" label={t('folders.name')} error={nameError} required>
          <Input
            id="folder-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder={t('folders.namePlaceholder')}
            maxLength={LIMITS.FOLDER_NAME_MAX}
            error={Boolean(nameError)}
            aria-invalid={Boolean(nameError) || undefined}
            aria-describedby={nameError ? 'folder-name-error' : undefined}
            disabled={saving}
            required
          />
        </Field>
        <div className="space-y-1.5">
          <label htmlFor="folder-color" className="block text-sm font-medium text-ink">
            {t('folders.color')} <span className="font-normal text-muted">({t('common.optional')})</span>
          </label>
          <ColorChoice id="folder-color" value={color} onChange={setColor} />
        </div>
      </form>
    </Modal>
  );
}

function FolderNode({
  node,
  depth,
  selectedFolderId,
  collapsed,
  onToggleCollapse,
  onSelect,
  onAction,
}: {
  node: FolderTreeNode<Folder>;
  depth: number;
  selectedFolderId: string | null;
  collapsed: Set<string>;
  onToggleCollapse: (id: string) => void;
  onSelect: (id: string | null) => void;
  onAction: (state: FolderDialogState) => void;
}) {
  const { t } = useI18n();
  const L = useL();
  const { folder, children } = node;
  const hasChildren = children.length > 0;
  const isCollapsed = collapsed.has(folder.id);
  const selected = selectedFolderId === folder.id;
  const canAdd = canCreateChild(folder);
  const canRename = folder.role === 'OWNER' || folder.role === 'EDITOR';
  const canDelete = canDeleteFolder(folder);
  const canShare = folder.role === 'OWNER';

  return (
    <li>
      <div
        className={cn('flex items-center gap-0.5 rounded-lg pr-1 transition-colors', selected ? 'bg-accent-soft' : 'hover:bg-panel-2')}
        style={{ paddingLeft: depth * 12 }}
      >
        {hasChildren ? (
          <button
            type="button"
            onClick={() => onToggleCollapse(folder.id)}
            aria-label={t(isCollapsed ? 'folders.expand' : 'folders.collapse', { name: folder.name })}
            aria-expanded={!isCollapsed}
            className="flex h-7 w-6 shrink-0 items-center justify-center rounded text-muted transition-colors hover:text-ink"
          >
            {isCollapsed ? <ChevronRightIcon className="h-3.5 w-3.5" /> : <ChevronDownIcon className="h-3.5 w-3.5" />}
          </button>
        ) : (
          <span className="h-7 w-6 shrink-0" aria-hidden="true" />
        )}
        <button
          type="button"
          onClick={() => onSelect(selected ? null : folder.id)}
          aria-pressed={selected}
          className={cn(
            'flex min-w-0 flex-1 items-center gap-1.5 py-1.5 text-left text-sm transition-colors',
            selected ? 'font-semibold text-accent' : 'font-medium text-ink',
          )}
          title={folder.name}
        >
          <span
            className="h-2.5 w-2.5 shrink-0 rounded-full border border-line"
            style={{ backgroundColor: folder.color ?? 'transparent' }}
            aria-hidden="true"
          />
          <span className="truncate">{folder.name}</span>
        </button>
        <span className="flex shrink-0 items-center">
          {canAdd ? (
            <IconButton label={t('folders.newChild', { name: folder.name })} onClick={() => onAction({ kind: 'create', parent: folder })}>
              <FolderPlusIcon className="h-3.5 w-3.5" />
            </IconButton>
          ) : null}
          {canShare ? (
            <IconButton label={L('Chia sẻ thư mục', 'Share folder')} onClick={() => onAction({ kind: 'share', folder })}>
              <UsersIcon className="h-3.5 w-3.5" />
            </IconButton>
          ) : null}
          {canRename ? (
            <IconButton label={t('folders.rename', { name: folder.name })} onClick={() => onAction({ kind: 'rename', folder })}>
              <PencilIcon className="h-3.5 w-3.5" />
            </IconButton>
          ) : null}
          {canDelete ? (
            <IconButton
              label={t('folders.delete', { name: folder.name })}
              onClick={() => onAction({ kind: 'delete', folder })}
              className="hover:text-red-600 dark:hover:text-red-400"
            >
              <TrashIcon className="h-3.5 w-3.5" />
            </IconButton>
          ) : null}
        </span>
      </div>
      {hasChildren && !isCollapsed ? (
        <ul className="mt-0.5 space-y-0.5">
          {children.map((child) => (
            <FolderNode
              key={child.folder.id}
              node={child}
              depth={depth + 1}
              selectedFolderId={selectedFolderId}
              collapsed={collapsed}
              onToggleCollapse={onToggleCollapse}
              onSelect={onSelect}
              onAction={onAction}
            />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

export function FolderPanel({
  folders,
  trashedFolders,
  isLoading,
  error,
  trashLoading,
  trashError,
  selectedFolderId,
  onSelectFolder,
  onRetry,
  onRetryTrash,
}: FolderPanelProps) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const tree = useMemo(() => buildFolderTree(folders), [folders]);
  const sortedTrash = useMemo(
    () => trashedFolders.slice().sort((a, b) => a.name.localeCompare(b.name, 'vi', { sensitivity: 'base' })),
    [trashedFolders],
  );
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [showTrash, setShowTrash] = useState(false);
  const [dialog, setDialog] = useState<FolderDialogState>(null);
  const [busyFolderId, setBusyFolderId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [acting, setActing] = useState(false);

  const toggleCollapse = (id: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const invalidateFolders = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.folders(false) }),
      queryClient.invalidateQueries({ queryKey: queryKeys.folders(true) }),
      queryClient.invalidateQueries({ queryKey: queryKeys.notes }),
    ]);
  };

  const restoreFolder = async (folder: Folder) => {
    setBusyFolderId(folder.id);
    setActionError(null);
    try {
      await api.post(`/folders/${folder.id}/restore`);
      showToast(t('folders.restoredToast'));
      await invalidateFolders();
    } catch (err) {
      setActionError(describeError(err, t));
    } finally {
      setBusyFolderId(null);
    }
  };

  const confirmDelete = async () => {
    if (!dialog) return;
    if (dialog.kind !== 'delete' && dialog.kind !== 'deleteForever') return;
    setActing(true);
    setActionError(null);
    try {
      if (dialog.kind === 'delete') {
        await api.del(`/folders/${dialog.folder.id}`);
        showToast(t('folders.deletedToast'));
        if (selectedFolderId === dialog.folder.id) onSelectFolder(null);
      } else {
        await api.del(`/folders/${dialog.folder.id}/permanent`);
        showToast(t('folders.permanentDeletedToast'));
      }
      setDialog(null);
      await invalidateFolders();
    } catch (err) {
      setActionError(describeError(err, t));
    } finally {
      setActing(false);
    }
  };

  const selectAll = () => onSelectFolder(null);

  return (
    <section className="card p-3" aria-labelledby="folders-heading">
      <div className="mb-2 flex items-center justify-between gap-2 px-1">
        <h2 id="folders-heading" className="text-sm font-semibold text-ink">
          {t('folders.heading')}
        </h2>
        <Button variant="secondary" size="sm" onClick={() => setDialog({ kind: 'create', parent: null })}>
          <PlusIcon className="h-3.5 w-3.5" />
          {t('folders.new')}
        </Button>
      </div>

      {actionError && !dialog ? (
        <Alert variant="error" className="mb-2">
          {actionError}
        </Alert>
      ) : null}

      {isLoading ? (
        <div className="space-y-1.5 p-1" role="status" aria-live="polite">
          <span className="sr-only">{t('common.loading')}</span>
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-8 animate-pulse rounded-lg bg-panel-2" />
          ))}
        </div>
      ) : error ? (
        <Alert
          variant="error"
          action={
            <Button size="sm" variant="secondary" onClick={onRetry}>
              {t('common.retry')}
            </Button>
          }
        >
          {t('folders.loadError')}
        </Alert>
      ) : (
        <>
          <button
            type="button"
            onClick={selectAll}
            aria-pressed={selectedFolderId === null}
            className={cn(
              'flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm font-medium transition-colors',
              selectedFolderId === null ? 'bg-accent-soft text-accent' : 'text-ink hover:bg-panel-2',
            )}
          >
            <FolderIcon className="h-4 w-4 shrink-0" />
            <span className="truncate">{t('folders.all')}</span>
          </button>

          {tree.length === 0 ? (
            <div className="mt-2 rounded-lg border border-dashed border-line px-3 py-4 text-center">
              <p className="text-sm font-medium text-ink">{t('folders.empty')}</p>
              <p className="mt-1 text-xs text-muted">{t('folders.emptyDesc')}</p>
            </div>
          ) : (
            <ul className="scroll-thin mt-1 max-h-64 space-y-0.5 overflow-y-auto pr-0.5 lg:max-h-[46vh]">
              {tree.map((node) => (
                <FolderNode
                  key={node.folder.id}
                  node={node}
                  depth={0}
                  selectedFolderId={selectedFolderId}
                  collapsed={collapsed}
                  onToggleCollapse={toggleCollapse}
                  onSelect={onSelectFolder}
                  onAction={(state) => {
                    setActionError(null);
                    setDialog(state);
                  }}
                />
              ))}
            </ul>
          )}
        </>
      )}

      {/* Thùng rác thư mục */}
      <div className="mt-3 border-t border-line pt-2">
        <button
          type="button"
          onClick={() => setShowTrash((v) => !v)}
          aria-expanded={showTrash}
          aria-controls="folder-trash-list"
          className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-sm font-medium text-muted transition-colors hover:bg-panel-2 hover:text-ink"
        >
          <span className="inline-flex items-center gap-2">
            <TrashIcon className="h-4 w-4" />
            {t('folders.trashHeading')}
            {trashedFolders.length > 0 ? (
              <span className="rounded-full bg-panel-2 px-1.5 text-xs font-semibold text-muted">{trashedFolders.length}</span>
            ) : null}
          </span>
          <ChevronDownIcon className={cn('h-4 w-4 transition-transform', showTrash && 'rotate-180')} />
        </button>
        {showTrash ? (
          <div id="folder-trash-list" className="mt-1">
            {trashLoading ? (
              <div className="space-y-1.5 p-1" role="status" aria-live="polite">
                <span className="sr-only">{t('common.loading')}</span>
                <div className="h-8 animate-pulse rounded-lg bg-panel-2" />
                <div className="h-8 animate-pulse rounded-lg bg-panel-2" />
              </div>
            ) : trashError ? (
              <Alert
                variant="error"
                action={
                  <Button size="sm" variant="secondary" onClick={onRetryTrash}>
                    {t('common.retry')}
                  </Button>
                }
              >
                {t('folders.loadError')}
              </Alert>
            ) : sortedTrash.length === 0 ? (
              <p className="px-2.5 py-3 text-xs text-muted">{t('folders.trashEmpty')}</p>
            ) : (
              <ul className="scroll-thin max-h-56 space-y-1 overflow-y-auto px-0.5">
                {sortedTrash.map((folder) => {
                  const isOwner = folder.role === 'OWNER';
                  const busy = busyFolderId === folder.id;
                  return (
                    <li key={folder.id} className="flex items-center gap-2 rounded-lg bg-panel-2/70 px-2.5 py-1.5">
                      <span
                        className="h-2.5 w-2.5 shrink-0 rounded-full border border-line"
                        style={{ backgroundColor: folder.color ?? 'transparent' }}
                        aria-hidden="true"
                      />
                      <span className="min-w-0 flex-1 truncate text-sm text-muted" title={folder.name}>
                        {folder.name}
                      </span>
                      {isOwner ? (
                        <span className="flex shrink-0 items-center">
                          <IconButton
                            label={t('folders.restore', { name: folder.name })}
                            onClick={() => void restoreFolder(folder)}
                            loading={busy}
                            disabled={acting}
                          >
                            <RestoreIcon className="h-3.5 w-3.5" />
                          </IconButton>
                          <IconButton
                            label={t('folders.deleteForever', { name: folder.name })}
                            onClick={() => {
                              setActionError(null);
                              setDialog({ kind: 'deleteForever', folder });
                            }}
                            disabled={acting || busy}
                            className="hover:text-red-600 dark:hover:text-red-400"
                          >
                            <TrashIcon className="h-3.5 w-3.5" />
                          </IconButton>
                        </span>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        ) : null}
      </div>

      {/* Hộp thoại tạo / đổi tên */}
      {dialog?.kind === 'create' ? (
        <FolderNameDialog
          key={`create-${dialog.parent?.id ?? 'root'}`}
          mode="create"
          parent={dialog.parent}
          folder={null}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog?.kind === 'rename' ? (
        <FolderNameDialog
          key={`rename-${dialog.folder.id}`}
          mode="rename"
          parent={null}
          folder={dialog.folder}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog?.kind === 'share' ? (
        <ShareModal
          open
          onClose={() => setDialog(null)}
          type="folders"
          resourceId={dialog.folder.id}
          resourceName={dialog.folder.name}
          onChanged={() => void invalidateFolders()}
        />
      ) : null}

      {/* Hộp thoại xác nhận xóa */}
      <ConfirmDialog
        open={dialog?.kind === 'delete' || dialog?.kind === 'deleteForever'}
        title={
          dialog?.kind === 'deleteForever'
            ? t('folders.deleteForeverTitle')
            : dialog?.kind === 'delete'
              ? t('folders.deleteTitle')
              : ''
        }
        message={
          dialog?.kind === 'delete'
            ? t('folders.deleteConfirm', { name: dialog.folder.name })
            : dialog?.kind === 'deleteForever'
              ? t('folders.deleteForeverConfirm', { name: dialog.folder.name })
              : undefined
        }
        confirmLabel={dialog?.kind === 'deleteForever' ? t('common.deleteForever') : t('common.delete')}
        danger
        loading={acting}
        error={actionError}
        onConfirm={() => void confirmDelete()}
        onCancel={() => {
          if (!acting) {
            setDialog(null);
            setActionError(null);
          }
        }}
      />
    </section>
  );
}