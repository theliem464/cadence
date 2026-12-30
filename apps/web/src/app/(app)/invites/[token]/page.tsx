'use client';

import { useParams, useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, describeError } from '@/lib/api';
import { formatDateTime, useL } from '@/lib/p2';
import { useMe } from '@/lib/hooks';
import { Alert, Badge, Button, Spinner } from '@/components/ui';

interface InvitePreview {
  resourceType: 'note' | 'folder' | 'calendar';
  resourceName: string;
  role: string;
  email: string;
  invitedBy: string | null;
  expiresAt: string;
  status: string;
}

export default function InvitePage() {
  const L = useL();
  const router = useRouter();
  const params = useParams<{ token: string }>();
  const token = decodeURIComponent(params.token);
  const meQuery = useMe();
  const [preview, setPreview] = useState<InvitePreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [resent, setResent] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    setErrorCode(null);
    try {
      const res = await api.get<InvitePreview>(`/invites/${encodeURIComponent(token)}`);
      setPreview(res);
    } catch (err) {
      setErrorCode(err instanceof ApiError ? err.code : null);
      setError(describeError(err, (k) => k));
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  const accept = async () => {
    setBusy(true);
    setError(null);
    setErrorCode(null);
    try {
      const res = await api.post<{ ok: boolean; resourceType: 'note' | 'folder' | 'calendar'; resourceId: string; role: string }>(`/invites/${encodeURIComponent(token)}/accept`);
      if (res.resourceType === 'note') router.push(`/notes/${res.resourceId}`);
      else if (res.resourceType === 'calendar') router.push('/calendar');
      else router.push('/shared');
    } catch (err) {
      setErrorCode(err instanceof ApiError ? err.code : null);
      setError(describeError(err, (k) => k));
    } finally {
      setBusy(false);
    }
  };

  const resend = async () => {
    const email = meQuery.data?.user.email;
    if (!email) return;
    setBusy(true);
    try {
      await api.post('/auth/verify-email/resend', { email });
      setResent(true);
    } catch (err) {
      setError(describeError(err, (k) => k));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto w-full max-w-lg space-y-4">
      <div className="rounded-xl border border-line bg-panel p-6">
        <h1 className="text-lg font-bold text-ink">{L('Lời mời tham gia', 'Invitation')}</h1>
        {loading ? (
          <div className="py-8"><Spinner label={L('Đang tải lời mời…', 'Loading invitation…')} /></div>
        ) : !preview ? (
          <div className="mt-3 space-y-2">
            <Alert variant="error">{error ?? L('Lời mời không tồn tại, đã hết hạn hoặc đã bị thu hồi.', 'This invitation does not exist, has expired, or was revoked.')}</Alert>
          </div>
        ) : (
          <div className="mt-3 space-y-3 text-sm">
            <p className="text-ink">
              <strong>{preview.invitedBy ?? L('Chủ tài nguyên', 'The owner')}</strong> {L('mời bạn tham gia', 'invited you to join')}{' '}
              <strong>
                {preview.resourceType === 'note' ? L('ghi chú', 'note') : preview.resourceType === 'folder' ? L('thư mục', 'folder') : L('lịch', 'calendar')} “{preview.resourceName}”
              </strong>
            </p>
            <div className="flex flex-wrap gap-2">
              <Badge variant="accent">{preview.role}</Badge>
              <Badge variant="neutral">{L('Gửi tới', 'Sent to')} {preview.email}</Badge>
              <Badge variant="neutral">{L('Hết hạn', 'Expires')} {formatDateTime(preview.expiresAt)}</Badge>
            </div>
            <p className="text-xs text-muted">
              {L('Bạn đang đăng nhập bằng', 'Signed in as')} <strong>{meQuery.data?.user.email ?? '—'}</strong>.{' '}
              {meQuery.data && !meQuery.data.user.emailVerified ? L('Email cần được xác thực trước khi chấp nhận.', 'Your email must be verified before accepting.') : null}
            </p>
            {error ? <Alert variant="error">{error}</Alert> : null}
            {resent ? <Alert variant="success">{L('Đã gửi lại email xác thực. Vui lòng kiểm tra hộp thư.', 'Verification email resent. Please check your inbox.')}</Alert> : null}
            {errorCode === 'EMAIL_NOT_VERIFIED' ? (
              <Button variant="outline" loading={busy} onClick={() => void resend()}>{L('Gửi lại email xác thực', 'Resend verification email')}</Button>
            ) : null}
            {errorCode === 'EMAIL_MISMATCH' ? (
              <p className="text-xs text-muted">{L('Lời mời này dành cho một địa chỉ email khác. Hãy đăng xuất và đăng nhập bằng đúng tài khoản được mời.', 'This invitation is for a different email address. Sign out and sign in with the invited account.')}</p>
            ) : null}
            <Button variant="primary" loading={busy} onClick={() => void accept()}>{L('Chấp nhận lời mời', 'Accept invitation')}</Button>
          </div>
        )}
      </div>
    </div>
  );
}