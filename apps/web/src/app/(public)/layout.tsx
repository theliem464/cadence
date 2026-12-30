import type { Metadata } from 'next';
import type { ReactNode } from 'react';

/** Mọi trang công khai (share link, đặt lịch) đều noindex + no-referrer theo yêu cầu bảo mật. */
export const metadata: Metadata = {
  robots: { index: false, follow: false, nocache: true },
};

export default function PublicLayout({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-dvh bg-canvas px-3 py-6 text-ink sm:px-6 sm:py-10">
      <div className="mx-auto w-full max-w-3xl">{children}</div>
    </div>
  );
}