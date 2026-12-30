'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { api, describeError } from '@/lib/api';
import { useI18n } from '@/lib/i18n';
import { useL } from '@/lib/p2';
import type { NoteFull } from '@/lib/types';
import { NoteIcon } from '@/components/icons';
import { useToast } from '@/components/toast';
import { TiptapViewer } from '@/components/tiptap-viewer';
import { Alert, Badge, Button, ConfirmDialog, EmptyState, Field, Input, Modal, Select, Skeleton, Textarea } from '@/components/ui';

type Category = 'MEETING_MINUTES' | 'DAILY_PLAN' | 'JOURNAL' | 'TASK_CHECKLIST' | 'CUSTOM';

interface TemplateItem {
  id: string;
  ownerId: string | null;
  name: string;
  description: string | null;
  category: Category;
  isSystem: boolean;
  preview?: string;
  contentJson?: unknown;
  contentText?: string;
  createdAt: string;
  updatedAt: string;
}

const CATEGORY_LABEL: Record<Category, { vi: string; en: string }> = {
  MEETING_MINUTES: { vi: 'Biên bản họp', en: 'Meeting minutes' },
  DAILY_PLAN: { vi: 'Kế hoạch ngày', en: 'Daily plan' },
  JOURNAL: { vi: 'Nhật ký', en: 'Journal' },
  TASK_CHECKLIST: { vi: 'Checklist công việc', en: 'Task checklist' },
  CUSTOM: { vi: 'Tùy chỉnh', en: 'Custom' },
};

const CATEGORIES: Category[] = ['CUSTOM', 'MEETING_MINUTES', 'DAILY_PLAN', 'JOURNAL', 'TASK_CHECKLIST'];

/** Chuyển văn bản thuần (mỗi dòng là 1 đoạn) thành tài liệu TipTap đơn giản. */
function textToDoc(text: string): unknown {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  return {
    type: 'doc',
    content: lines.map((line) => (line.trim() ? { type: 'paragraph', content: [{ type: 'text', text: line }] } : { type: 'paragraph' })),
  };
}

function docToText(contentJson: unknown): string {
  const doc = contentJson as { content?: Array<{ content?: Array<{ text?: string }> }> } | null;
  if (!doc || !Array.isArray(doc.content)) return '';
  return doc.content
    .map((block) => (Array.isArray(block.content) ? block.content.map((c) => c.text ?? '').join('') : ''))
    .join('\n');
}

export function TemplatesView() {
  const { t, locale } = useI18n();
  const L = useL();
  const router = useRouter();
  const qc = useQueryClient();
  const { showToast } = useToast();

  const [category, setCategory] = useState<'' | Category>('');
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [preview, setPreview] = useState<TemplateItem | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [editing, setEditing] = useState<TemplateItem | 'new' | null>(null);
  const [deleting, setDeleting] = useState<TemplateItem | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  const query = useInfiniteQuery({
    queryKey: ['templates', category],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api.get<{ items: TemplateItem[]; nextCursor: string | null }>('/templates', {
        query: { category: category || undefined, limit: 30, cursor: pageParam },
      }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const items = useMemo(() => query.data?.pages.flatMap((p) => p.items) ?? [], [query.data]);

  async function openPreview(item: TemplateItem) {
    setPreview({ ...item });
    setPreviewLoading(true);
    try {
      const full = await api.get<TemplateItem>(`/templates/${item.id}`);
      setPreview(full);
    } catch (err) {
      setActionError(describeError(err, t));
      setPreview(null);
    } finally {
      setPreviewLoading(false);
    }
  }

  async function useTemplate(item: TemplateItem) {
    setBusyId(item.id);
    setActionError(null);
    try {
      const note = await api.post<NoteFull>(`/templates/${item.id}/use`, {});
      void qc.invalidateQueries({ queryKey: ['notes'] });
      showToast(L('Đã tạo ghi chú từ mẫu.', 'Note created from template.'), 'success');
      router.push(`/notes/${note.id}`);
    } catch (err) {
      setActionError(describeError(err, t));
      setBusyId(null);
    }
  }

  async function confirmDelete() {
    if (!deleting) return;
    setDeleteBusy(true);
    setActionError(null);
    try {
      await api.del(`/templates/${deleting.id}`);
      showToast(L('Đã xóa mẫu.', 'Template deleted.'), 'success');
      setDeleting(null);
      void qc.invalidateQueries({ queryKey: ['templates'] });
    } catch (err) {
      setActionError(describeError(err, t));
    } finally {
      setDeleteBusy(false);
    }
  }

  return (
    <div className="mx-auto w-full max-w-4xl space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-ink">{L('Mẫu ghi chú', 'Note templates')}</h1>
          <p className="mt-1 text-sm text-muted">
            {L(
              'Mẫu hệ thống có sẵn và mẫu cá nhân của bạn. Tạo ghi chú mới từ mẫu hoặc lưu ghi chú hiện có thành mẫu (nút "Lưu thành mẫu" trong ghi chú).',
              'Built-in system templates and your own templates. Create a new note from a template, or save an existing note as a template ("Save as template" inside a note).',
            )}
          </p>
        </div>
        <Button variant="primary" onClick={() => setEditing('new')}>
          {L('Tạo mẫu mới', 'New template')}
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor="tpl-category" className="text-sm font-medium text-ink">
          {L('Danh mục', 'Category')}
        </label>
        <Select
          id="tpl-category"
          value={category}
          onChange={(e) => setCategory(e.target.value as '' | Category)}
          className="w-auto min-w-[12rem]"
        >
          <option value="">{L('Tất cả danh mục', 'All categories')}</option>
          {CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {L(CATEGORY_LABEL[c].vi, CATEGORY_LABEL[c].en)}
            </option>
          ))}
        </Select>
      </div>

      {actionError ? <Alert variant="error">{actionError}</Alert> : null}

      {query.isError ? (
        <Alert
          variant="error"
          action={
            <Button size="sm" variant="secondary" onClick={() => void query.refetch()}>
              {t('common.retry')}
            </Button>
          }
        >
          {describeError(query.error, t)}
        </Alert>
      ) : query.isLoading ? (
        <div className="grid gap-3 sm:grid-cols-2" role="status" aria-live="polite">
          <span className="sr-only">{t('common.loading')}</span>
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-32 w-full" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <EmptyState
          icon={<NoteIcon className="h-6 w-6" />}
          title={L('Chưa có mẫu nào', 'No templates yet')}
          description={L('Tạo mẫu đầu tiên của bạn để tái sử dụng cấu trúc ghi chú.', 'Create your first template to reuse note structures.')}
        />
      ) : (
        <>
          <ul className="grid gap-3 sm:grid-cols-2">
            {items.map((item) => (
              <li key={item.id}>
                <article className="card flex h-full flex-col gap-2 p-4">
                  <div className="flex items-start justify-between gap-2">
                    <h2 className="min-w-0 flex-1 break-words text-sm font-semibold text-ink">{item.name}</h2>
                    <Badge variant={item.isSystem ? 'info' : 'accent'}>
                      {item.isSystem ? L('Hệ thống', 'System') : L('Của tôi', 'Mine')}
                    </Badge>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge variant="neutral">{L(CATEGORY_LABEL[item.category].vi, CATEGORY_LABEL[item.category].en)}</Badge>
                  </div>
                  {item.description ? <p className="text-xs leading-relaxed text-muted">{item.description}</p> : null}
                  {item.preview ? <p className="line-clamp-3 whitespace-pre-line text-sm text-muted">{item.preview}</p> : null}
                  <div className="mt-auto flex flex-wrap gap-1.5 pt-2">
                    <Button size="sm" variant="primary" loading={busyId === item.id} onClick={() => void useTemplate(item)}>
                      {L('Dùng mẫu', 'Use template')}
                    </Button>
                    <Button size="sm" variant="secondary" onClick={() => void openPreview(item)}>
                      {L('Xem trước', 'Preview')}
                    </Button>
                    {!item.isSystem ? (
                      <>
                        <Button size="sm" variant="ghost" onClick={() => setEditing(item)}>
                          {L('Sửa', 'Edit')}
                        </Button>
                        <Button size="sm" variant="dangerSoft" onClick={() => setDeleting(item)}>
                          {L('Xóa', 'Delete')}
                        </Button>
                      </>
                    ) : null}
                  </div>
                </article>
              </li>
            ))}
          </ul>
          {query.hasNextPage ? (
            <div className="flex justify-center">
              <Button variant="secondary" loading={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
                {L('Tải thêm', 'Load more')}
              </Button>
            </div>
          ) : null}
        </>
      )}

      {/* Xem trước */}
      <Modal
        open={preview !== null}
        onClose={() => setPreview(null)}
        title={preview?.name ?? ''}
        description={preview ? L(CATEGORY_LABEL[preview.category].vi, CATEGORY_LABEL[preview.category].en) : undefined}
        size="lg"
        footer={
          preview ? (
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setPreview(null)}>
                {L('Đóng', 'Close')}
              </Button>
              <Button variant="primary" loading={busyId === preview.id} onClick={() => void useTemplate(preview)}>
                {L('Dùng mẫu', 'Use template')}
              </Button>
            </div>
          ) : null
        }
      >
        {previewLoading || !preview?.contentJson ? (
          <Skeleton className="h-40 w-full" />
        ) : (
          <div className="tiptap scroll-thin max-h-[60vh] overflow-y-auto rounded-lg border border-line bg-panel p-4">
            <TiptapViewer doc={preview.contentJson} />
          </div>
        )}
      </Modal>

      {editing ? (
        <TemplateEditorDialog
          key={editing === 'new' ? 'new' : editing.id}
          template={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void qc.invalidateQueries({ queryKey: ['templates'] });
          }}
        />
      ) : null}

      <ConfirmDialog
        open={deleting !== null}
        title={L('Xóa mẫu ghi chú?', 'Delete template?')}
        message={
          deleting
            ? L('Mẫu "{name}" sẽ bị xóa vĩnh viễn. Các ghi chú đã tạo từ mẫu không bị ảnh hưởng.', 'The template "{name}" will be permanently deleted. Notes created from it are not affected.', { name: deleting.name })
            : ''
        }
        confirmLabel={L('Xóa', 'Delete')}
        danger
        loading={deleteBusy}
        error={actionError}
        onConfirm={() => void confirmDelete()}
        onCancel={() => {
          if (!deleteBusy) {
            setDeleting(null);
            setActionError(null);
          }
        }}
      />
    </div>
  );
}

function TemplateEditorDialog({
  template,
  onClose,
  onSaved,
}: {
  template: TemplateItem | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useI18n();
  const L = useL();
  const isNew = template === null;
  const [name, setName] = useState(template?.name ?? '');
  const [description, setDescription] = useState(template?.description ?? '');
  const [category, setCategory] = useState<Category>(template?.category ?? 'CUSTOM');
  const [text, setText] = useState(template ? docToText(template.contentJson) : '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loadingBody, setLoadingBody] = useState(!isNew && template?.contentJson === undefined);

  // Nếu item trong danh sách chưa có contentJson (chỉ có preview) → tải chi tiết để nạp nội dung
  useEffect(() => {
    if (!template || template.contentJson !== undefined) return;
    api
      .get<TemplateItem>(`/templates/${template.id}`)
      .then((full) => {
        setDescription(full.description ?? '');
        setText(docToText(full.contentJson));
      })
      .catch((err) => setError(describeError(err, t)))
      .finally(() => setLoadingBody(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    if (!name.trim()) {
      setError(L('Vui lòng nhập tên mẫu.', 'Please enter a template name.'));
      return;
    }
    setBusy(true);
    const payload = {
      name: name.trim(),
      description: description.trim() ? description.trim() : null,
      category,
      contentJson: textToDoc(text),
    };
    try {
      if (isNew) await api.post('/templates', payload);
      else await api.patch(`/templates/${template.id}`, payload);
      onSaved();
    } catch (err) {
      setError(describeError(err, t));
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      onClose={() => {
        if (!busy) onClose();
      }}
      title={isNew ? L('Tạo mẫu ghi chú', 'New note template') : L('Sửa mẫu ghi chú', 'Edit template')}
      description={L('Nội dung mẫu soạn dạng văn bản thuần (mỗi dòng là một đoạn); có thể định dạng chi tiết hơn sau khi tạo ghi chú từ mẫu.', 'Template body is plain text (one line per paragraph); you can format it further after creating a note from the template.')}
      size="lg"
    >
      <form onSubmit={submit} noValidate className="space-y-4">
        {error ? <Alert variant="error">{error}</Alert> : null}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field id="tpl-name" label={L('Tên mẫu', 'Template name')} required>
            <Input id="tpl-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={160} disabled={busy} autoFocus />
          </Field>
          <Field id="tpl-cat" label={L('Danh mục', 'Category')}>
            <Select id="tpl-cat" value={category} onChange={(e) => setCategory(e.target.value as Category)} disabled={busy}>
              {CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {L(CATEGORY_LABEL[c].vi, CATEGORY_LABEL[c].en)}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <Field id="tpl-desc" label={L('Mô tả', 'Description')}>
          <Input id="tpl-desc" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={2000} disabled={busy} />
        </Field>
        <Field id="tpl-body" label={L('Nội dung mẫu', 'Template body')} required>
          {loadingBody ? (
            <Skeleton className="h-40 w-full" />
          ) : (
            <Textarea
              id="tpl-body"
              value={text}
              onChange={(e) => setText(e.target.value)}
              className="min-h-[180px] font-mono text-[13px]"
              disabled={busy}
            />
          )}
        </Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose} disabled={busy}>
            {L('Hủy', 'Cancel')}
          </Button>
          <Button type="submit" variant="primary" loading={busy}>
            {isNew ? L('Tạo mẫu', 'Create template') : L('Lưu thay đổi', 'Save changes')}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
