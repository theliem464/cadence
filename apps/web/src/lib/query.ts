import { QueryClient } from '@tanstack/react-query';
import { ApiError } from './api';

/** Cấu hình TanStack Query dùng chung. */
export function makeQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 15_000,
        refetchOnWindowFocus: false,
        retry: (failureCount, error) => {
          if (error instanceof ApiError) {
            if (error.status >= 400 && error.status < 500) return false;
            if (error.status === 0) return failureCount < 1;
          }
          return failureCount < 1;
        },
      },
      mutations: {
        retry: false,
      },
    },
  });
}

/** Khóa query tập trung để tránh gõ sai chuỗi. */
export const queryKeys = {
  me: ['me'] as const,
  folders: (trashed: boolean) => ['folders', trashed ? 'trash' : 'active'] as const,
  tags: ['tags'] as const,
  notes: ['notes'] as const,
  noteLists: (params: { scope: string; folderId: string | null; tagId: string | null }) =>
    ['notes', 'list', params.scope, params.folderId, params.tagId] as const,
  note: (id: string) => ['note', id] as const,
  calendars: ['calendars'] as const,
  events: ['events'] as const,
  eventRange: (from: string, to: string, calendarIds: string) => ['events', from, to, calendarIds] as const,
  sessions: ['me', 'sessions'] as const,
  loginLogs: ['me', 'login-logs'] as const,
  adminDashboard: ['admin', 'dashboard'] as const,
  adminUsers: (filters: { q: string; status: string; role: string }) =>
    ['admin', 'users', filters.q, filters.status, filters.role] as const,
  adminAudit: (filters: { action: string; from: string; to: string }) =>
    ['admin', 'audit', filters.action, filters.from, filters.to] as const,
  adminSettings: ['admin', 'settings'] as const,
};
