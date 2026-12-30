'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, ApiError, describeError, setUnauthorizedHandler } from '@/lib/api';
import { preferencesOf, useMe } from '@/lib/hooks';
import { hasStoredLocale, useI18n } from '@/lib/i18n';
import { hasStoredTheme, useTheme } from '@/lib/theme';
import type { MeResponse } from '@/lib/types';
import {
  CalendarIcon,
  LogOutIcon,
  MenuIcon,
  NoteIcon,
  SearchIcon,
  SettingsIcon,
  ShieldIcon,
  SparklesIcon,
  XIcon,
} from './icons';
import { useToast } from './toast';
import { NotificationBell } from './notification-bell';
import { LangToggle, ThemeToggle } from './toggles';
import { Alert, Button, PageSpinner, buttonClasses, cn } from './ui';

interface NavItem {
  href: string;
  labelKey?: 'nav.notes' | 'nav.calendar' | 'nav.settings' | 'nav.admin';
  label?: { vi: string; en: string };
  icon: typeof NoteIcon;
}

function useNavItems(me: MeResponse | undefined): NavItem[] {
  const isAdmin = me?.user.globalRole === 'ADMIN' || me?.user.globalRole === 'SUPER_ADMIN';
  const items: NavItem[] = [
    { href: '/notes', labelKey: 'nav.notes', icon: NoteIcon },
    { href: '/search', label: { vi: 'Tìm kiếm', en: 'Search' }, icon: SearchIcon },
    { href: '/templates', label: { vi: 'Mẫu ghi chú', en: 'Templates' }, icon: SparklesIcon },
    { href: '/calendar', labelKey: 'nav.calendar', icon: CalendarIcon },
    { href: '/bookings', label: { vi: 'Đặt lịch', en: 'Bookings' }, icon: CalendarIcon },
    { href: '/shared', label: { vi: 'Được chia sẻ', en: 'Shared with me' }, icon: NoteIcon },
    { href: '/settings', labelKey: 'nav.settings', icon: SettingsIcon },
  ];
  if (isAdmin) items.push({ href: '/admin', labelKey: 'nav.admin', icon: ShieldIcon });
  return items;
}

function SidebarContent({
  items,
  pathname,
  me,
  onNavigate,
}: {
  items: NavItem[];
  pathname: string;
  me: MeResponse;
  onNavigate?: () => void;
}) {
  const { t } = useI18n();
  const { locale } = useI18n();
  const role = me.user.globalRole;
  const roleLabel = t(role === 'SUPER_ADMIN' ? 'role.SUPER_ADMIN' : role === 'ADMIN' ? 'role.ADMIN' : 'role.USER');
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-14 items-center gap-2 border-b border-line px-4">
        <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent text-accent-fg">
          <SparklesIcon className="h-4 w-4" />
        </span>
        <span className="text-base font-bold tracking-tight text-ink">Cadence</span>
      </div>
      <nav aria-label={t('nav.primary')} className="scroll-thin flex-1 overflow-y-auto p-3">
        <ul className="space-y-1">
          {items.map((item) => {
            const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
            const Icon = item.icon;
            return (
              <li key={item.href}>
                <Link
                  href={item.href}
                  onClick={onNavigate}
                  aria-current={active ? 'page' : undefined}
                  className={cn(
                    'flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition-colors',
                    active
                      ? 'bg-accent-soft text-accent'
                      : 'text-muted hover:bg-panel-2 hover:text-ink',
                  )}
                >
                  <Icon className="h-[1.15rem] w-[1.15rem] shrink-0" />
                  <span>{item.labelKey ? t(item.labelKey) : item.label ? (locale === 'en' ? item.label.en : item.label.vi) : item.href}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
      <div className="border-t border-line p-3">
        <div className="flex items-center gap-2.5 rounded-lg bg-panel-2 px-3 py-2">
          <span
            aria-hidden="true"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent text-xs font-bold uppercase text-accent-fg"
          >
            {(me.user.displayName || me.user.email || '?').slice(0, 1)}
          </span>
          <div className="min-w-0">
            <p className="truncate text-sm font-medium text-ink" title={me.user.displayName}>
              {me.user.displayName}
            </p>
            <p className="truncate text-xs text-muted" title={roleLabel}>
              {roleLabel}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}

function ShellFrame({ me, children }: { me: MeResponse; children: ReactNode }) {
  const { t } = useI18n();
  const pathname = usePathname() || '';
  const router = useRouter();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const items = useNavItems(me);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);

  // Đóng drawer khi đổi trang.
  useEffect(() => {
    setMobileOpen(false);
  }, [pathname]);

  // Esc để đóng drawer + khóa cuộn nền khi drawer mở.
  useEffect(() => {
    if (!mobileOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMobileOpen(false);
        menuButtonRef.current?.focus();
      }
    };
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    document.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener('keydown', onKey);
    };
  }, [mobileOpen]);

  const logout = useCallback(async () => {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await api.post('/auth/logout');
    } catch (err) {
      // Phiên đã hết hạn coi như đăng xuất thành công; lỗi mạng thì giữ nguyên phiên.
      if (!(err instanceof ApiError && err.status === 401)) {
        showToast(describeError(err, t), 'error');
        setLoggingOut(false);
        return;
      }
    }
    queryClient.clear();
    router.replace('/login');
  }, [loggingOut, queryClient, router, showToast, t]);

  return (
    <div className="flex min-h-dvh">
      {/* Sidebar cố định trên màn hình lớn */}
      <aside className="sticky top-0 hidden h-dvh w-60 shrink-0 border-r border-line bg-panel lg:block">
        <SidebarContent items={items} pathname={pathname} me={me} />
      </aside>

      {/* Drawer trên màn hình nhỏ */}
      {mobileOpen ? (
        <div className="fixed inset-0 z-[70] lg:hidden" role="dialog" aria-modal="true" aria-label={t('nav.primary')}>
          <button
            type="button"
            className="animate-fade-in absolute inset-0 h-full w-full cursor-default bg-slate-950/60"
            aria-label={t('nav.closeMenu')}
            tabIndex={-1}
            onClick={() => setMobileOpen(false)}
          />
          <div className="animate-fade-in absolute inset-y-0 left-0 w-64 max-w-[82vw] border-r border-line bg-panel shadow-pop">
            <div className="absolute right-3 top-3 z-10">
              <button
                type="button"
                onClick={() => {
                  setMobileOpen(false);
                  menuButtonRef.current?.focus();
                }}
                className={buttonClasses('ghost', 'icon')}
                aria-label={t('nav.closeMenu')}
              >
                <XIcon className="h-5 w-5" />
              </button>
            </div>
            <SidebarContent items={items} pathname={pathname} me={me} onNavigate={() => setMobileOpen(false)} />
          </div>
        </div>
      ) : null}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 border-b border-line bg-panel/85 backdrop-blur">
          <div className="flex h-14 items-center gap-2 px-3 sm:px-4 lg:px-6">
            <button
              ref={menuButtonRef}
              type="button"
              onClick={() => setMobileOpen(true)}
              className={buttonClasses('ghost', 'icon', 'lg:hidden')}
              aria-label={t('nav.openMenu')}
              aria-expanded={mobileOpen}
            >
              <MenuIcon className="h-5 w-5" />
            </button>
            <span className="text-sm font-semibold text-ink lg:hidden">Cadence</span>
            <div className="ml-auto flex min-w-0 items-center gap-1.5 sm:gap-2">
              <NotificationBell />
              <LangToggle compact />
              <ThemeToggle compact persist />
              <span
                className="hidden max-w-[10rem] truncate rounded-lg bg-panel-2 px-2.5 py-1.5 text-sm font-medium text-ink md:inline-block"
                title={me.user.email ?? me.user.displayName}
              >
                {me.user.displayName}
              </span>
              <Button variant="secondary" size="sm" onClick={logout} loading={loggingOut} aria-label={t('nav.logout')}>
                {loggingOut ? null : <LogOutIcon className="h-4 w-4" />}
                <span className="hidden sm:inline">{loggingOut ? t('nav.loggingOut') : t('nav.logout')}</span>
              </Button>
            </div>
          </div>
        </header>
        <main id="main-content" tabIndex={-1} className="min-w-0 flex-1 px-4 py-5 outline-none sm:px-6 lg:px-8 lg:py-6">
          {children}
        </main>
      </div>
    </div>
  );
}

/**
 * Vỏ ứng dụng cho các trang cần đăng nhập: gọi GET /me, chuyển hướng /login khi 401,
 * đồng bộ giao diện/ngôn ngữ theo preferences khi người dùng chưa tự chọn.
 */
export function AppShell({ children }: { children: ReactNode }) {
  const { t, locale, setLocale } = useI18n();
  const { theme, setTheme } = useTheme();
  const router = useRouter();
  const queryClient = useQueryClient();
  const meQuery = useMe();
  const syncedRef = useRef(false);

  // Phiên hết hạn (sau khi refresh thất bại) → xóa cache và về /login.
  useEffect(() => {
    setUnauthorizedHandler(() => {
      queryClient.clear();
      router.replace('/login');
    });
    return () => setUnauthorizedHandler(null);
  }, [queryClient, router]);

  const meError = meQuery.error;
  useEffect(() => {
    if (meError instanceof ApiError && meError.status === 401) {
      queryClient.clear();
      router.replace('/login');
    }
  }, [meError, queryClient, router]);

  const me = meQuery.data;
  useEffect(() => {
    if (!me || syncedRef.current) return;
    syncedRef.current = true;
    const prefs = preferencesOf(me);
    if (!hasStoredLocale() && prefs.locale !== locale) setLocale(prefs.locale);
    if (!hasStoredTheme() && prefs.theme !== theme) setTheme(prefs.theme);
  }, [me, locale, setLocale, theme, setTheme]);

  if (meQuery.isLoading) {
    return (
      <div className="flex min-h-dvh items-center justify-center">
        <PageSpinner label={t('common.loading')} />
      </div>
    );
  }

  if (meQuery.isError || !me) {
    if (meError instanceof ApiError && meError.status === 401) {
      return (
        <div className="flex min-h-dvh items-center justify-center">
          <PageSpinner label={t('common.loading')} />
        </div>
      );
    }
    return (
      <div className="flex min-h-dvh items-center justify-center p-6">
        <div className="w-full max-w-md">
          <Alert variant="error" title={t('common.errorTitle')}>
            {describeError(meError, t)}
          </Alert>
          <Button className="mt-3" variant="primary" onClick={() => void meQuery.refetch()}>
            {t('common.retry')}
          </Button>
        </div>
      </div>
    );
  }

  return <ShellFrame me={me}>{children}</ShellFrame>;
}
