import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import './globals.css';
import { Providers } from '@/components/providers';
import { SkipLink } from '@/components/skip-link';

export const metadata: Metadata = {
  title: {
    default: 'Cadence',
    template: '%s · Cadence',
  },
  description: 'Cadence — ứng dụng ghi chú và đặt lịch.',
  applicationName: 'Cadence',
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#f4f6fb' },
    { media: '(prefers-color-scheme: dark)', color: '#080b14' },
  ],
};

/**
 * Script tĩnh (không chứa dữ liệu người dùng) chạy trước khi React hydrate để áp dụng
 * giao diện sáng/tối đã lưu, tránh nháy màn hình. Giá trị mặc định trùng với ThemeProvider.
 */
const THEME_INIT_SCRIPT = [
  '(function(){try{',
  "var t=localStorage.getItem('cadence.theme');",
  "var d=t==='dark'||((t===null||t==='system')&&window.matchMedia('(prefers-color-scheme: dark)').matches);",
  "if(d){document.documentElement.classList.add('dark');}",
  '}catch(e){}})();',
].join('');

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="vi" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className="min-h-dvh bg-canvas font-sans text-ink antialiased">
        <Providers>
          <SkipLink />
          {children}
        </Providers>
      </body>
    </html>
  );
}
