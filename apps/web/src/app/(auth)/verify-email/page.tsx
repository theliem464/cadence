import type { Metadata } from 'next';
import { Suspense } from 'react';
import { VerifyEmailView } from '@/components/auth/verify-email-view';

export const metadata: Metadata = { title: 'Xác thực email' };

function FormFallback() {
  return (
    <div className="flex justify-center py-10" role="status" aria-live="polite">
      <span className="h-6 w-6 animate-spin rounded-full border-2 border-line border-t-accent" aria-hidden="true" />
    </div>
  );
}

export default function VerifyEmailPage() {
  return (
    <Suspense fallback={<FormFallback />}>
      <VerifyEmailView />
    </Suspense>
  );
}
