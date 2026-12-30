'use client';

import Link from 'next/link';
import { useMemo, useState, type FormEvent } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { api, describeError } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { folderName } from '@/lib/folders';
import { preferencesOf, useFolders, useMe, useTags } from '@/lib/hooks';
import { useI18n } from '@/lib/i18n';
import { useL } from '@/lib/p2';
import { ROLE_BADGE, ROLE_KEY } from '@/lib/labels';
import type { NoteState, ResourceRole } from '@/lib/types';
import { LockIcon, SearchIcon } from '@/components/icons';
import { Alert, Badge, Button, EmptyState, Field, Input, Select, Skeleton } from '@/components/ui';

interface SearchItem {
  id: string;
  ownerId: string;
  folderId: string | null;
  title: string | null;
  excerpt: string | null;
  version: number;
  isLocked: boolean;
  role: ResourceRole;
  state: NoteState;
  createdAt: string;
  updatedAt: string;
}

interface SearchPage {
  items: SearchItem[];
  nextCursor: string | null;
}

interface SearchParams {
  q: string;
  folderId: string;
  tagId: string;
  archived: '' | 'true' | 'false';
  locked: '' | 'true' | 'false';
  createdFrom: string;
  createdTo: string;
}

const EMPTY: SearchParams = { q: '', folderId: '', tagId: '', archived: '', locked: '', createdFrom: '', createdTo: '' };
const PAGE_SIZE = 20;

function toIsoStart(dateStr: string): string | undefined {
  if (!dateStr) return undefined;
  const d = new Date(`${dateStr}T00:00:00`);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}
function toIsoEnd(dateStr: string): string | undefined {
  if (!dateStr) return undefined;
  const d = new Date(`${dateStr}T23:59:59.999`);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

export function SearchView() {
  const { t, locale } = useI18n();
  const L = useL();
  const meQuery = useMe();
  const prefs = preferencesOf(meQuery.data);
  const folders = useFolders().data ?? [];
  const tags = useTags().data ?? [];

  const [draft, setDraft] = useState<SearchParams>(EMPTY);
  const [applied, setApplied] = useState<SearchParams>(EMPTY);
  const dateOptions = useMemo(
    () => ({ timezone: prefs.timezone, dateFormat: prefs.dateFormat, timeFormat: prefs.timeFormat, locale }),
    [prefs.timezone, prefs.dateFormat, prefs.timeFormat, locale],
  );

  const query = useInfiniteQuery({
    queryKey: ['search', applied],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api.get<SearchPage>('/search', {
        query: {
          q: applied.q || undefined,
          folderId: applied.folderId || undefined,
          tagId: applied.tagId || undefined,
          archived: applied.archived || undefined,
          locked: applied.locked || undefined,
          createdFrom: toIsoStart(applied.createdFrom),
          createdTo: toIsoEnd(applied.createdTo),
          limit: PAGE_SIZE,
          cursor: pageParam,
        },
      }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });

  const items = query.data?.pages.flatMap((p) => p.items) ?? [];
  const hasFilter = Object.values(applied).some((v) => v !== '');

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setApplied({ ...draft, q: draft.q.trim() });
  }

  return (
    <div className="mx-auto w-full max-w-4xl space-y-4">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-ink">{L('Tìm kiếm nâng cao', 'Advanced search')}</h1>
        <p className="mt-1 text-sm text-muted">
          {L(
            'Tìm theo tiêu đề/nội dung (không phân biệt dấu), lọc theo thư mục, thẻ, trạng thái và ngày tạo. Ghi chú đang khóa không khớp theo nội dung và bị ẩn tiêu đề.',
            'Search title/content (accent-insensitive) and filter by folder, tag, state and creation date. Locked notes never match by content and their titles are hidden.',
          )}
        </p>
      </div>

      <form onSubmit={submit} className="card space-y-3 p-4 sm:p-5" role="search">
        <div className="flex flex-col gap-2 sm:flex-row">
          <div className="relative flex-1">
            <SearchIcon className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
            <Input
              aria-label={L('Từ khóa', 'Keywords')}
              placeholder={L('Nhập từ khóa… (ví dụ: hop, doanh thu)', 'Type keywords… (e.g. meeting, revenue)')}
              value={draft.q}
              onChange={(e) => setDraft({ ...draft, q: e.target.value })}
              maxLength={200}
              className="pl-9"
            />
          </div>
          <div className="flex gap-2">
            <Button type="submit" variant="primary" loading={query.isFetching && query.isFetchingNextPage === false}>
              {L('Tìm', 'Search')}
            </Button>
            {hasFilter ? (
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  setDraft(EMPTY);
                  setApplied(EMPTY);
                }}
              >
                {L('Xóa bộ lọc', 'Clear filters')}
              </Button>
            ) : null}
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field id="search-folder" label={L('Thư mục', 'Folder')}>
            <Select id="search-folder" value={draft.folderId} onChange={(e) => setDraft({ ...draft, folderId: e.target.value })}>
              <option value="">{L('Tất cả', 'All')}</option>
              {folders.map((f) => (
                <option key={f.id} value={f.id}>
                  {folderName(folders, f.id) || f.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field id="search-tag" label={L('Thẻ', 'Tag')}>
            <Select id="search-tag" value={draft.tagId} onChange={(e) => setDraft({ ...draft, tagId: e.target.value })}>
              <option value="">{L('Tất cả', 'All')}</option>
              {tags.map((tg) => (
                <option key={tg.id} value={tg.id}>
                  {tg.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field id="search-archived" label={L('Lưu trữ', 'Archived')}>
            <Select
              id="search-archived"
              value={draft.archived}
              onChange={(e) => setDraft({ ...draft, archived: e.target.value as SearchParams['archived'] })}
            >
              <option value="">{L('Tất cả', 'All')}</option>
              <option value="false">{L('Chưa lưu trữ', 'Not archived')}</option>
              <option value="true">{L('Đã lưu trữ', 'Archived')}</option>
            </Select>
          </Field>
          <Field id="search-locked" label={L('Khóa', 'Lock')}>
            <Select id="search-locked" value={draft.locked} onChange={(e) => setDraft({ ...draft, locked: e.target.value as SearchParams['locked'] })}>
              <option value="">{L('Tất cả', 'All')}</option>
              <option value="false">{L('Chưa khóa', 'Unlocked')}</option>
              <option value="true">{L('Đã khóa', 'Locked')}</option>
            </Select>
          </Field>
          <Field id="search-from" label={L('Tạo từ ngày', 'Created from')}>
            <Input id="search-from" type="date" value={draft.createdFrom} onChange={(e) => setDraft({ ...draft, createdFrom: e.target.value })} />
          </Field>
          <Field id="search-to" label={L('Đến ngày', 'To')}>
            <Input id="search-to" type="date" value={draft.createdTo} onChange={(e) => setDraft({ ...draft, createdTo: e.target.value })} />
          </Field>
        </div>
      </form>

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
        <div className="space-y-2" role="status" aria-live="polite">
          <span className="sr-only">{t('common.loading')}</span>
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-20 w-full" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <EmptyState
          icon={<SearchIcon className="h-6 w-6" />}
          title={hasFilter ? L('Không tìm thấy ghi chú phù hợp', 'No matching notes') : L('Bắt đầu tìm kiếm', 'Start searching')}
          description={
            hasFilter
              ? L('Thử từ khóa khác hoặc bỏ bớt bộ lọc. Ghi chú đang khóa chỉ được ẩn tiêu đề và không khớp theo nội dung.', 'Try different keywords or fewer filters. Locked notes have their titles hidden and do not match by content.')
              : L('Nhập từ khóa hoặc chọn bộ lọc rồi bấm Tìm.', 'Enter keywords or choose filters, then press Search.')
          }
        />
      ) : (
        <>
          <ul className="space-y-2">
            {items.map((item) => {
              const displayTitle =
                item.title === null
                  ? L('Ghi chú đã khóa', 'Locked note')
                  : item.title.trim()
                    ? item.title
                    : L('(Không tiêu đề)', '(Untitled)');
              const folderLabel = folderName(folders, item.folderId);
              return (
                <li key={item.id}>
                  <article className="card relative flex flex-col gap-1.5 p-4 transition hover:border-accent/60 hover:shadow-pop">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <h2 className="min-w-0 flex-1 break-words text-sm font-semibold leading-snug text-ink">
                        <Link href={`/notes/${item.id}`} className="rounded after:absolute after:inset-0 after:rounded-xl after:content-[''] focus-visible:outline-none">
                          {displayTitle}
                        </Link>
                      </h2>
                      <div className="relative z-10 flex shrink-0 flex-wrap items-center gap-1.5">
                        {item.isLocked ? (
                          <Badge variant="warn">
                            <LockIcon className="h-3 w-3" />
                            {L('Đã khóa', 'Locked')}
                          </Badge>
                        ) : null}
                        {item.state.isArchived ? <Badge variant="neutral">{L('Lưu trữ', 'Archived')}</Badge> : null}
                        {item.role !== 'OWNER' ? <Badge variant={ROLE_BADGE[item.role]}>{t(ROLE_KEY[item.role])}</Badge> : null}
                      </div>
                    </div>
                    {item.excerpt ? (
                      <p className="line-clamp-2 text-sm leading-relaxed text-muted">{item.excerpt}</p>
                    ) : (
                      <p className="text-sm italic text-muted">{L('Nội dung được ẩn cho đến khi mở khóa.', 'Content is hidden until unlocked.')}</p>
                    )}
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
                      {folderLabel ? <span>{folderLabel}</span> : null}
                      <span>{formatDateTime(item.updatedAt, dateOptions)}</span>
                    </div>
                  </article>
                </li>
              );
            })}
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
    </div>
  );
}
