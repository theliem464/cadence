import { ERROR_MESSAGES, localizeError, type ErrorCode } from '@cadence/shared';
import type { TranslateFn } from './i18n';

export const API_BASE = '/api/v1';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
export type QueryValue = string | number | boolean | null | undefined;
export type QueryParams = Record<string, QueryValue>;

export interface ValidationIssue {
  path: string;
  code?: string;
  message: string;
}

/** Lỗi API chuẩn hóa: { error: { code, message, details, requestId } }. status = 0 nghĩa là lỗi mạng. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: unknown;
  readonly requestId: string;

  constructor(status: number, code: string, message: string, details: unknown = null, requestId = '') {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.requestId = requestId;
  }

  get isNetworkError(): boolean {
    return this.status === 0;
  }

  /** Danh sách lỗi trường (details.issues) nếu có. */
  get issues(): ValidationIssue[] {
    if (!this.details || typeof this.details !== 'object') return [];
    const raw = (this.details as { issues?: unknown }).issues;
    if (!Array.isArray(raw)) return [];
    const out: ValidationIssue[] = [];
    for (const item of raw) {
      if (item && typeof item === 'object') {
        const rec = item as Record<string, unknown>;
        if (typeof rec.message === 'string') {
          out.push({
            path: typeof rec.path === 'string' ? rec.path : '',
            code: typeof rec.code === 'string' ? rec.code : undefined,
            message: rec.message,
          });
        }
      }
    }
    return out;
  }

  /** details.resources (dùng cho OWNERSHIP_TRANSFER_REQUIRED). */
  get resources(): Array<{ type: string; id: string; name: string | null }> {
    if (!this.details || typeof this.details !== 'object') return [];
    const raw = (this.details as { resources?: unknown }).resources;
    if (!Array.isArray(raw)) return [];
    const out: Array<{ type: string; id: string; name: string | null }> = [];
    for (const item of raw) {
      if (item && typeof item === 'object') {
        const rec = item as Record<string, unknown>;
        if (typeof rec.type === 'string' && typeof rec.id === 'string') {
          out.push({ type: rec.type, id: rec.id, name: typeof rec.name === 'string' ? rec.name : null });
        }
      }
    }
    return out;
  }
}

export interface RequestOptions {
  method?: HttpMethod;
  body?: unknown;
  query?: QueryParams;
  /**
   * 'auto' (mặc định): khi gặp 401 sẽ thử POST /auth/refresh một lần rồi gọi lại request gốc;
   * nếu phiên hết hạn hẳn sẽ chuyển hướng về /login.
   * 'none': không tự refresh (dùng cho các API công khai như login/register/quên mật khẩu).
   */
  auth?: 'auto' | 'none';
  keepalive?: boolean;
  signal?: AbortSignal;
  /** Header bổ sung (ví dụ Idempotency-Key cho public booking) */
  headers?: Record<string, string>;
}

function currentLocale(): 'vi' | 'en' {
  try {
    if (typeof window !== 'undefined') {
      return window.localStorage.getItem('cadence.locale') === 'en' ? 'en' : 'vi';
    }
  } catch {
    /* bỏ qua */
  }
  return 'vi';
}

export function readCookie(name: string): string | null {
  if (typeof document === 'undefined') return null;
  const parts = document.cookie ? document.cookie.split('; ') : [];
  for (const part of parts) {
    const eq = part.indexOf('=');
    if (eq > -1 && part.slice(0, eq) === name) {
      try {
        return decodeURIComponent(part.slice(eq + 1));
      } catch {
        return part.slice(eq + 1);
      }
    }
  }
  return null;
}

export function buildQueryString(query?: QueryParams): string {
  if (!query) return '';
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === '') continue;
    params.set(key, String(value));
  }
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

function buildUrl(path: string, query?: QueryParams): string {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  return `${API_BASE}${normalized}${buildQueryString(query)}`;
}

function buildHeaders(method: HttpMethod, hasBody: boolean): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Accept-Language': currentLocale(),
  };
  if (hasBody) headers['Content-Type'] = 'application/json';
  if (method !== 'GET') {
    const csrf = readCookie('csrf_token');
    if (csrf) headers['X-CSRF-Token'] = csrf;
  }
  return headers;
}

// ------------------------------------------------------------------ phiên hết hạn
let unauthorizedHandler: (() => void) | null = null;

/** Đăng ký hàm xử lý khi phiên hết hạn (AppShell dùng để chuyển về /login). */
export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

const PUBLIC_AUTH_PATHS = [
  '/login',
  '/register',
  '/forgot-password',
  '/reset-password',
  '/verify-email',
];

function notifyUnauthorized(): void {
  if (unauthorizedHandler) {
    unauthorizedHandler();
    return;
  }
  if (typeof window !== 'undefined') {
    const path = window.location.pathname;
    if (!PUBLIC_AUTH_PATHS.some((p) => path.startsWith(p))) {
      window.location.assign('/login');
    }
  }
}

/** Các API có thể thử refresh phiên khi nhận 401. */
function canAutoRefresh(path: string): boolean {
  if (!path.startsWith('/auth/')) return true;
  return path === '/auth/password/change' || path === '/auth/logout';
}

let refreshInFlight: Promise<boolean> | null = null;

async function refreshSession(): Promise<boolean> {
  if (!refreshInFlight) {
    refreshInFlight = (async () => {
      try {
        const res = await fetch(buildUrl('/auth/refresh'), {
          method: 'POST',
          credentials: 'include',
          headers: buildHeaders('POST', false),
          cache: 'no-store',
        });
        return res.ok;
      } catch {
        return false;
      }
    })();
  }
  const pending = refreshInFlight;
  try {
    return await pending;
  } finally {
    if (refreshInFlight === pending) refreshInFlight = null;
  }
}

async function parseError(res: Response): Promise<ApiError> {
  let code = '';
  let message = '';
  let details: unknown = null;
  let requestId = '';
  try {
    const data: unknown = await res.json();
    const err = (data as { error?: unknown } | null)?.error;
    if (err && typeof err === 'object') {
      const rec = err as Record<string, unknown>;
      if (typeof rec.code === 'string') code = rec.code;
      if (typeof rec.message === 'string') message = rec.message;
      if (rec.details !== undefined) details = rec.details;
      if (typeof rec.requestId === 'string') requestId = rec.requestId;
    }
  } catch {
    /* body không phải JSON (ví dụ trang lỗi của proxy) */
  }
  if (!code) {
    code = res.status === 401 ? 'UNAUTHENTICATED' : res.status >= 500 ? 'INTERNAL_ERROR' : 'REQUEST_FAILED';
  }
  return new ApiError(res.status, code, message, details, requestId);
}

async function parseBody<T>(res: Response): Promise<T> {
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  if (!text) return undefined as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    return undefined as T;
  }
}

/** Gọi API trung tâm: tự gắn cookie, CSRF header, Accept-Language và xử lý refresh phiên. */
export async function apiFetch<T = unknown>(path: string, opts: RequestOptions = {}): Promise<T> {
  const method: HttpMethod = opts.method ?? 'GET';
  const authMode = opts.auth ?? 'auto';
  const url = buildUrl(path, opts.query);
  const hasBody = opts.body !== undefined;
  const serialized = hasBody ? JSON.stringify(opts.body) : undefined;

  const attempt = (): Promise<Response> =>
    fetch(url, {
      method,
      credentials: 'include',
      headers: { ...buildHeaders(method, hasBody), ...(opts.headers ?? {}) },
      body: serialized,
      keepalive: opts.keepalive,
      signal: opts.signal,
      cache: 'no-store',
    });

  let res: Response;
  try {
    res = await attempt();
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') throw err;
    throw new ApiError(0, 'NETWORK_ERROR', '', null, '');
  }

  if (res.status === 401 && authMode === 'auto' && canAutoRefresh(path)) {
    const refreshed = await refreshSession();
    if (refreshed) {
      try {
        res = await attempt();
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') throw err;
        throw new ApiError(0, 'NETWORK_ERROR', '', null, '');
      }
      if (res.status === 401) {
        const error = await parseError(res);
        if (error.code === 'UNAUTHENTICATED' || error.code === 'TOKEN_EXPIRED') notifyUnauthorized();
        throw error;
      }
    } else {
      const error = await parseError(res);
      notifyUnauthorized();
      throw new ApiError(401, 'UNAUTHENTICATED', error.message, error.details, error.requestId);
    }
  }

  if (!res.ok) throw await parseError(res);
  return parseBody<T>(res);
}

export const api = {
  get: <T>(path: string, opts: Omit<RequestOptions, 'method' | 'body'> = {}) =>
    apiFetch<T>(path, { ...opts, method: 'GET' }),
  post: <T>(path: string, body: unknown = {}, opts: Omit<RequestOptions, 'method' | 'body'> = {}) =>
    apiFetch<T>(path, { ...opts, method: 'POST', body }),
  put: <T>(path: string, body: unknown = {}, opts: Omit<RequestOptions, 'method' | 'body'> = {}) =>
    apiFetch<T>(path, { ...opts, method: 'PUT', body }),
  patch: <T>(path: string, body: unknown = {}, opts: Omit<RequestOptions, 'method' | 'body'> = {}) =>
    apiFetch<T>(path, { ...opts, method: 'PATCH', body }),
  del: <T>(path: string, body?: unknown, opts: Omit<RequestOptions, 'method' | 'body'> = {}) =>
    apiFetch<T>(path, { ...opts, method: 'DELETE', body }),
};

// ------------------------------------------------------------------ tải tệp (CSV)
function filenameFromDisposition(header: string | null): string | null {
  if (!header) return null;
  const utf8 = /filename\*=UTF-8''([^;]+)/i.exec(header);
  if (utf8?.[1]) {
    try {
      return decodeURIComponent(utf8[1]);
    } catch {
      /* thử tiếp */
    }
  }
  const plain = /filename="?([^";]+)"?/i.exec(header);
  return plain?.[1] ?? null;
}

/** Tải tệp nhị phân (ví dụ CSV xuất nhật ký) kèm cookie phiên + refresh 401, rồi kích hoạt tải xuống. */
export async function downloadFile(
  path: string,
  query: QueryParams | undefined,
  fallbackFilename: string,
): Promise<void> {
  const url = buildUrl(path, query);
  const attempt = () =>
    fetch(url, {
      method: 'GET',
      credentials: 'include',
      headers: buildHeaders('GET', false),
      cache: 'no-store',
    });

  let res: Response;
  try {
    res = await attempt();
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', '', null, '');
  }
  if (res.status === 401) {
    const refreshed = await refreshSession();
    if (refreshed) {
      try {
        res = await attempt();
      } catch {
        throw new ApiError(0, 'NETWORK_ERROR', '', null, '');
      }
    }
    if (res.status === 401) {
      notifyUnauthorized();
      throw new ApiError(401, 'UNAUTHENTICATED', '', null, '');
    }
  }
  if (!res.ok) throw await parseError(res);

  const blob = await res.blob();
  const filename = filenameFromDisposition(res.headers.get('Content-Disposition')) ?? fallbackFilename;
  const objectUrl = URL.createObjectURL(blob);
  try {
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = filename;
    link.rel = 'noopener';
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 2000);
  }
}

// ------------------------------------------------------------------ hiển thị lỗi
/** Thông điệp lỗi thân thiện (ưu tiên message API đã bản địa hóa, sau đó tới bảng mã lỗi). */
export function describeError(err: unknown, t?: TranslateFn): string {
  if (err instanceof ApiError) {
    if (err.status === 0) {
      return t ? t('common.networkError') : localizeError('SERVICE_UNAVAILABLE', currentLocale());
    }
    if (err.message) return err.message;
    if (err.code in ERROR_MESSAGES) return localizeError(err.code as ErrorCode, currentLocale());
    return t ? t('common.requestFailed') : localizeError('INTERNAL_ERROR', currentLocale());
  }
  if (err instanceof Error && err.message) return err.message;
  return t ? t('common.somethingWrong') : localizeError('INTERNAL_ERROR', currentLocale());
}

/** Gom lỗi theo từng trường từ details.issues (path -> message). */
export function fieldErrorsFrom(err: unknown): Record<string, string> {
  if (!(err instanceof ApiError)) return {};
  const out: Record<string, string> = {};
  for (const issue of err.issues) {
    if (issue.path && !(issue.path in out)) out[issue.path] = issue.message;
  }
  return out;
}

/** Một số message lỗi Zod từ API là mã (WEAK_PASSWORD) hoặc tiếng Anh — bản địa hóa khi nhận diện được. */
export function localizeIssueMessage(message: string, t: TranslateFn): string {
  if (message === 'WEAK_PASSWORD') return t('auth.error.passwordWeak');
  if (/at least 10 character/i.test(message)) return t('auth.error.passwordMin');
  if (/Invalid email/i.test(message)) return t('auth.error.emailInvalid');
  return message;
}
