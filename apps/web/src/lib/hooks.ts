'use client';

import { useQuery } from '@tanstack/react-query';
import { api } from './api';
import { queryKeys } from './query';
import { resolvePreferences } from './preferences';
import type { Folder, MeResponse, NoteFull, Paged, Preferences, Tag } from './types';

/** GET /me — nguồn dữ liệu người dùng hiện tại + preferences + auth. */
export function useMe() {
  return useQuery({
    queryKey: queryKeys.me,
    queryFn: () => api.get<MeResponse>('/me'),
    staleTime: 60_000,
  });
}

/** Tiện ích: lấy preferences đã điền mặc định từ kết quả useMe. */
export function preferencesOf(me: MeResponse | undefined): Preferences {
  return resolvePreferences(me?.preferences ?? null);
}

async function fetchAllPages<T>(path: string, baseQuery: Record<string, string | number | undefined>, maxPages = 20): Promise<T[]> {
  const items: T[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < maxPages; page += 1) {
    const res = await api.get<Paged<T>>(path, { query: { ...baseQuery, cursor } });
    items.push(...res.items);
    if (!res.nextCursor) break;
    cursor = res.nextCursor;
  }
  return items;
}

export function fetchAllFolders(trashed: boolean): Promise<Folder[]> {
  return fetchAllPages<Folder>('/folders', { limit: 100, trashed: trashed ? 'true' : 'false' });
}

export function useFolders(trashed = false) {
  return useQuery({
    queryKey: queryKeys.folders(trashed),
    queryFn: () => fetchAllFolders(trashed),
  });
}

export function fetchAllTags(): Promise<Tag[]> {
  return fetchAllPages<Tag>('/tags', { limit: 100 });
}

export function useTags() {
  return useQuery({
    queryKey: queryKeys.tags,
    queryFn: fetchAllTags,
  });
}

export function useNote(id: string | null | undefined) {
  return useQuery({
    queryKey: queryKeys.note(id ?? ''),
    queryFn: () => api.get<NoteFull>(`/notes/${id}`),
    enabled: Boolean(id),
  });
}
