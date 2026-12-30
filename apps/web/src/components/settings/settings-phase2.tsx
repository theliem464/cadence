'use client';

import { useCallback, useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, ApiError, describeError } from '@/lib/api';
import { useMe } from '@/lib/hooks';
import { useL } from '@/lib/p2';
import { queryKeys } from '@/lib/query';
import { Alert, Badge, Button, Field, Input, Select, Spinner } from '@/components/ui';

const OAUTH_PROVIDERS: Array<{ id: 'google' | 'github' | 'microsoft'; label: string; code: string }> = [
  { id: 'google', label: 'Google', code: 'GOOGLE' },
  { id: 'github', label: 'GitHub', code: 'GITHUB' },
  { id: 'microsoft', label: 'Microsoft', code: 'MICROSOFT' },
];

const NOTIF_TYPES: Array<{ id: string; vi: string; en: string }> = [
  { id: 'EVENT_REMINDER', vi: 'Nhắc sắp đến giờ hẹn', en: 'Event reminders' },
  { id: 'INVITED_TO_EVENT', vi: 'Được mời vào sự kiện', en: 'Invited to an event' },
  { id: 'INVITED_TO_NOTE', vi: 'Được mời vào ghi chú', en: 'Invited to a note' },
  { id: 'BOOKING_PENDING', vi: 'Có yêu cầu đặt lịch mới', en: 'New booking request' },
  { id: 'BOOKING_ACCEPTED', vi: 'Booking được xác nhận', en: 'Booking accepted' },
  { id: 'BOOKING_DECLINED', vi: 'Booking bị từ chối', en: 'Booking declined' },
  { id: 'BOOKING_PROPOSED', vi: 'Đề xuất giờ hẹn mới', en: 'New time proposed' },
  { id: 'BOOKING_CANCELLED', vi: 'Booking bị huỷ', en: 'Booking cancelled' },
  { id: 'ACCESS_CHANGED', vi: 'Quyền truy cập thay đổi', en: 'Access changed' },
  { id: 'NEW_COMMENT', vi: 'Bình luận mới', en: 'New comment' },
  { id: 'MENTION', vi: 'Được nhắc tên (@mention)', en: 'Mentioned (@mention)' },
  { id: 'SECURITY_ALERT', vi: 'Cảnh báo bảo mật (luôn gửi)', en: 'Security alerts (always on)' },
];

const OAUTH_ERROR_TEXT: Record<string, { vi: string; en: string }> = {
  IDENTITY_ALREADY_LINKED: { vi: 'Tài khoản nhà cung cấp này đã được liên kết ở nơi khác.', en: 'This provider account is already linked.' },
  LAST_LOGIN_METHOD: { vi: 'Không thể huỷ phương thức đăng nhập cuối cùng.', en: 'The last sign-in method cannot be removed.' },
  OAUTH_STATE_INVALID: { vi: 'Phiên liên kết đã hết hạn. Vui lòng thử lại.', en: 'The linking session expired. Please try again.' },
  OAUTH_FAILED: { vi: 'Liên kết nhà cung cấp không thành công.', en: 'Provider linking failed.' },
  EMAIL_NOT_VERIFIED: { vi: 'Nhà cung cấp chưa xác thực email này.', en: 'The provider has not verified this email.' },
};

function Section({ id, title, description, children }: { id?: string; title: string; description?: string; children: React.ReactNode }) {
  return (
    <section id={id} className="rounded-xl border border-line bg-panel p-4 sm:p-5">
      <h2 className="text-base font-semibold text-ink">{title}</h2>
      {description ? <p className="mt-1 text-sm text-muted">{description}</p> : null}
      <div className="mt-3">{children}</div>
    </section>
  );
}

function RecoveryCodes({ codes }: { codes: string[] }) {
  const L = useL();
  const [copied, setCopied] = useState(false);
  if (codes.length === 0) return null;
  return (
    <Alert variant="warning">
      <p className="font-medium">{L('Lưu 10 mã khôi phục sau ở nơi an toàn — chúng chỉ hiển thị một lần và mỗi mã dùng được 1 lần:', 'Save these 10 recovery codes somewhere safe — they are shown only once and each works once:')}</p>
      <ul className="mt-2 grid grid-cols-2 gap-1 font-mono text-sm sm:grid-cols-3">
        {codes.map((c) => (
          <li key={c} className="rounded bg-panel px-2 py-1 text-center text-ink">{c}</li>
        ))}
      </ul>
      <div className="mt-2">
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            void navigator.clipboard?.writeText(codes.join('\n')).then(() => setCopied(true)).catch(() => undefined);
          }}
        >
          {copied ? L('Đã sao chép', 'Copied') : L('Sao chép tất cả mã', 'Copy all codes')}
        </Button>
      </div>
    </Alert>
  );
}

export function SettingsPhase2() {
  const L = useL();
  const qc = useQueryClient();
  const meQuery = useMe();
  const me = meQuery.data;
  const twoFaEnabled = me?.auth.twoFactorEnabled === true;
  const hasPassword = me?.auth.hasPassword === true;
  const linked = me?.auth.linkedProviders ?? [];

  // ---------- OAuth query result banner
  const [banner, setBanner] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  useEffect(() => {
    const sp = new URLSearchParams(window.location.search);
    const okLinked = sp.get('oauthLinked');
    const err = sp.get('oauthError');
    if (okLinked) setBanner({ kind: 'success', text: L('Đã liên kết {p} thành công.', 'Linked {p} successfully.', { p: okLinked }) });
    else if (err) {
      const m = OAUTH_ERROR_TEXT[err.toUpperCase()];
      setBanner({ kind: 'error', text: m ? L(m.vi, m.en) : err });
    }
    if (okLinked || err) window.history.replaceState({}, '', window.location.pathname + window.location.hash);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---------- OAuth providers
  const [providers, setProviders] = useState<Array<{ provider: string; enabled: boolean }>>([]);
  useEffect(() => {
    api
      .get<{ providers: Array<{ provider: string; enabled: boolean }> }>('/auth/oauth/providers')
      .then((res) => setProviders(res.providers))
      .catch(() => setProviders([]));
  }, []);

  const [oauthBusy, setOauthBusy] = useState<string | null>(null);
  const linkProvider = async (provider: string) => {
    setOauthBusy(provider);
    setBanner(null);
    try {
      const res = await api.post<{ authorizeUrl: string }>(`/auth/oauth/${provider}/link`);
      window.location.href = res.authorizeUrl;
    } catch (err) {
      setBanner({ kind: 'error', text: describeError(err, (k) => k) });
      setOauthBusy(null);
    }
  };
  const unlinkProvider = async (provider: string, code: string) => {
    if (!window.confirm(L('Huỷ liên kết {p}?', 'Unlink {p}?', { p: provider }))) return;
    setOauthBusy(provider);
    setBanner(null);
    try {
      await api.del(`/auth/oauth/${provider}`);
      await qc.invalidateQueries({ queryKey: queryKeys.me });
      setBanner({ kind: 'success', text: L('Đã huỷ liên kết {p}.', 'Unlinked {p}.', { p: provider }) });
    } catch (err) {
      const m = err instanceof ApiError ? OAUTH_ERROR_TEXT[err.code] : null;
      setBanner({ kind: 'error', text: m ? L(m.vi, m.en) : describeError(err, (k) => k) });
    } finally {
      setOauthBusy(null);
    }
  };

  // ---------- 2FA setup
  const [setupData, setSetupData] = useState<{ secret: string; otpauthUrl: string; qrDataUrl: string } | null>(null);
  const [setupCode, setSetupCode] = useState('');
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reauthMethod, setReauthMethod] = useState<'password' | 'totp'>('password');
  const [reauthPassword, setReauthPassword] = useState('');
  const [reauthCode, setReauthCode] = useState('');

  const startSetup = async () => {
    setBusy(true);
    setError(null);
    setRecoveryCodes([]);
    try {
      const res = await api.post<{ secret: string; otpauthUrl: string; qrDataUrl: string }>('/auth/2fa/setup');
      setSetupData(res);
      setSetupCode('');
    } catch (err) {
      setError(describeError(err, (k) => k));
    } finally {
      setBusy(false);
    }
  };

  const enable2fa = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.post<{ enabled: boolean; recoveryCodes: string[] }>('/auth/2fa/enable', { code: setupCode.trim() });
      setRecoveryCodes(res.recoveryCodes);
      setSetupData(null);
      setSetupCode('');
      await qc.invalidateQueries({ queryKey: queryKeys.me });
    } catch (err) {
      setError(describeError(err, (k) => k));
    } finally {
      setBusy(false);
    }
  };

  const reauthBody = useCallback(() => {
    return reauthMethod === 'password' ? { method: 'password' as const, password: reauthPassword } : { method: 'totp' as const, code: reauthCode.trim() };
  }, [reauthMethod, reauthPassword, reauthCode]);

  const disable2fa = async () => {
    if (!window.confirm(L('Tắt xác thực 2 lớp?', 'Disable two-factor authentication?'))) return;
    setBusy(true);
    setError(null);
    try {
      await api.post('/auth/2fa/disable', reauthBody());
      setReauthPassword('');
      setReauthCode('');
      setRecoveryCodes([]);
      await qc.invalidateQueries({ queryKey: queryKeys.me });
      setBanner({ kind: 'success', text: L('Đã tắt xác thực 2 lớp.', 'Two-factor authentication disabled.') });
    } catch (err) {
      setError(describeError(err, (k) => k));
    } finally {
      setBusy(false);
    }
  };

  const regenerate = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.post<{ recoveryCodes: string[] }>('/auth/2fa/recovery-codes/regenerate', reauthBody());
      setRecoveryCodes(res.recoveryCodes);
      setReauthPassword('');
      setReauthCode('');
    } catch (err) {
      setError(describeError(err, (k) => k));
    } finally {
      setBusy(false);
    }
  };

  // ---------- Notification preferences
  const [prefItems, setPrefItems] = useState<Array<{ type: string; channel: string; isEnabled: boolean }>>([]);
  const [prefLoading, setPrefLoading] = useState(false);
  const [prefError, setPrefError] = useState<string | null>(null);
  const [prefBusy, setPrefBusy] = useState<string | null>(null);

  const loadPrefs = useCallback(async () => {
    setPrefLoading(true);
    setPrefError(null);
    try {
      const res = await api.get<{ items: Array<{ type: string; channel: string; isEnabled: boolean }> }>('/me/notification-preferences');
      setPrefItems(res.items);
    } catch (err) {
      setPrefError(describeError(err, (k) => k));
    } finally {
      setPrefLoading(false);
    }
  }, []);
  useEffect(() => {
    void loadPrefs();
  }, [loadPrefs]);

  const prefValue = (type: string, channel: string) => prefItems.find((p) => p.type === type && p.channel === channel)?.isEnabled ?? false;
  const togglePref = async (type: string, channel: 'IN_APP' | 'EMAIL', next: boolean) => {
    setPrefBusy(`${type}:${channel}`);
    setPrefError(null);
    try {
      const res = await api.patch<{ items: Array<{ type: string; channel: string; isEnabled: boolean }> }>('/me/notification-preferences', { items: [{ type, channel, isEnabled: next }] });
      setPrefItems(res.items);
    } catch (err) {
      setPrefError(describeError(err, (k) => k));
    } finally {
      setPrefBusy(null);
    }
  };

  const availableProviders = OAUTH_PROVIDERS.filter((p) => providers.some((x) => x.provider === p.id && x.enabled));

  return (
    <>
      <Section id="notifications" title={L('Thông báo', 'Notifications')} description={L('Bật/tắt theo từng loại và kênh. Giờ yên tĩnh (trong Cài đặt phía trên) chỉ tạm hoãn email; thông báo bảo mật luôn được gửi.', 'Turn notifications on/off per type and channel. Quiet hours (above) only delay emails; security alerts are always sent.')}>
        {prefError ? <Alert variant="error" className="mb-2">{prefError}</Alert> : null}
        {prefLoading ? (
          <Spinner label={L('Đang tải tuỳ chọn thông báo…', 'Loading notification preferences…')} />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[420px] text-sm">
              <thead>
                <tr className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
                  <th className="py-2 pr-3 font-medium">{L('Loại thông báo', 'Type')}</th>
                  <th className="w-24 py-2 text-center font-medium">{L('Trong ứng dụng', 'In-app')}</th>
                  <th className="w-24 py-2 text-center font-medium">Email</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {NOTIF_TYPES.map((nt) => {
                  const security = nt.id === 'SECURITY_ALERT';
                  return (
                    <tr key={nt.id}>
                      <td className="py-2 pr-3 text-ink">
                        {L(nt.vi, nt.en)} {security ? <Badge variant="danger">{L('Luôn bật', 'Always on')}</Badge> : null}
                      </td>
                      {(['IN_APP', 'EMAIL'] as const).map((ch) => (
                        <td key={ch} className="py-2 text-center">
                          <input
                            type="checkbox"
                            aria-label={`${L(nt.vi, nt.en)} — ${ch === 'IN_APP' ? L('trong ứng dụng', 'in-app') : 'Email'}`}
                            checked={prefValue(nt.id, ch)}
                            disabled={security || prefBusy === `${nt.id}:${ch}`}
                            onChange={(e) => void togglePref(nt.id, ch, e.target.checked)}
                          />
                        </td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      <Section id="login-methods" title={L('Phương thức đăng nhập', 'Sign-in methods')} description={L('Liên kết hoặc huỷ liên kết tài khoản Google / GitHub / Microsoft. Không thể huỷ phương thức đăng nhập cuối cùng.', 'Link or unlink Google / GitHub / Microsoft accounts. The last sign-in method cannot be removed.')}>
        {banner ? <Alert variant={banner.kind} className="mb-3">{banner.text}</Alert> : null}
        <ul className="space-y-2">
          {OAUTH_PROVIDERS.map((p) => {
            const linkedRow = linked.find((x) => x.provider === p.code);
            const enabled = availableProviders.some((x) => x.id === p.id);
            return (
              <li key={p.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-line px-3 py-2">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-ink">{p.label}</p>
                  <p className="truncate text-xs text-muted">
                    {linkedRow ? L('Đã liên kết: {email}', 'Linked: {email}', { email: linkedRow.email ?? '—' }) : L('Chưa liên kết', 'Not linked')}
                  </p>
                </div>
                {linkedRow ? (
                  <Button size="sm" variant="ghost" loading={oauthBusy === p.id} onClick={() => void unlinkProvider(p.id, p.code)}>
                    {L('Huỷ liên kết', 'Unlink')}
                  </Button>
                ) : enabled ? (
                  <Button size="sm" variant="outline" loading={oauthBusy === p.id} onClick={() => void linkProvider(p.id)}>
                    {L('Liên kết', 'Link')}
                  </Button>
                ) : (
                  <Badge variant="neutral">{L('Chưa cấu hình', 'Not configured')}</Badge>
                )}
              </li>
            );
          })}
        </ul>
        <p className="mt-2 text-xs text-muted">{hasPassword ? L('Bạn đang có mật khẩu làm phương thức đăng nhập.', 'You have a password as a sign-in method.') : L('Tài khoản chưa có mật khẩu — hãy đặt mật khẩu trước khi huỷ nhà cung cấp cuối cùng.', 'No password set — set one before unlinking your last provider.')}</p>
      </Section>

      <Section id="two-factor" title={L('Xác thực 2 lớp (2FA)', 'Two-factor authentication (2FA)')} description={L('Dùng ứng dụng TOTP (Google Authenticator, Authy, 1Password…). 2FA áp dụng cho mọi cách đăng nhập: mật khẩu, OAuth và OTP.', 'Use a TOTP app (Google Authenticator, Authy, 1Password…). 2FA applies to every sign-in method: password, OAuth and OTP.')}>
        {error ? <Alert variant="error" className="mb-3">{error}</Alert> : null}
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <Badge variant={twoFaEnabled ? 'success' : 'neutral'}>{twoFaEnabled ? L('Đang bật', 'Enabled') : L('Đang tắt', 'Disabled')}</Badge>
        </div>
        <RecoveryCodes codes={recoveryCodes} />

        {!twoFaEnabled && !setupData ? (
          <Button variant="primary" loading={busy} onClick={() => void startSetup()} className="mt-2">
            {L('Bật xác thực 2 lớp', 'Enable 2FA')}
          </Button>
        ) : null}

        {!twoFaEnabled && setupData ? (
          <div className="mt-2 space-y-3 rounded-lg border border-line p-3">
            <ol className="list-decimal space-y-1 pl-5 text-sm text-ink">
              <li>{L('Mở ứng dụng xác thực và quét mã QR (hoặc nhập khoá thủ công).', 'Open your authenticator app and scan the QR code (or enter the key manually).')}</li>
              <li>{L('Nhập mã 6 số ứng dụng hiển thị để xác nhận.', 'Enter the 6-digit code shown in the app to confirm.')}</li>
            </ol>
            <div className="flex flex-col items-start gap-3 sm:flex-row">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={setupData.qrDataUrl} alt={L('Mã QR TOTP', 'TOTP QR code')} className="h-44 w-44 rounded-lg border border-line bg-white p-2" />
              <div className="min-w-0 space-y-2 text-sm">
                <p className="break-all text-muted">{L('Khoá thủ công:', 'Manual key:')} <code className="select-all rounded bg-panel-2 px-1.5 py-0.5 font-mono text-ink">{setupData.secret}</code></p>
                <Field id="totp-setup-code" label={L('Mã xác nhận 6 số', '6-digit confirmation code')}>
                  <Input id="totp-setup-code" inputMode="numeric" value={setupCode} onChange={(e) => setSetupCode(e.target.value)} maxLength={6} placeholder="123456" autoComplete="one-time-code" className="max-w-[10rem]" />
                </Field>
                <div className="flex gap-2">
                  <Button variant="primary" loading={busy} disabled={!/^\d{6}$/.test(setupCode.trim())} onClick={() => void enable2fa()}>
                    {L('Xác nhận & bật', 'Confirm & enable')}
                  </Button>
                  <Button variant="ghost" onClick={() => { setSetupData(null); setSetupCode(''); setError(null); }}>
                    {L('Huỷ', 'Cancel')}
                  </Button>
                </div>
                <p className="text-xs text-muted">{L('Bí mật TOTP được lưu mã hoá AES-256-GCM phía máy chủ.', 'The TOTP secret is stored AES-256-GCM encrypted on the server.')}</p>
              </div>
            </div>
          </div>
        ) : null}

        {twoFaEnabled ? (
          <div className="mt-2 space-y-3 rounded-lg border border-line p-3">
            <p className="text-sm text-ink">{L('Để tắt 2FA hoặc tạo lại mã khôi phục, hãy xác thực lại bằng mật khẩu hoặc mã TOTP hiện tại.', 'To disable 2FA or regenerate recovery codes, re-authenticate with your password or a current TOTP code.')}</p>
            <div className="grid gap-3 sm:grid-cols-3">
              <Field id="reauth-method" label={L('Cách xác thực lại', 'Re-auth method')}>
                <Select id="reauth-method" value={reauthMethod} onChange={(e) => setReauthMethod(e.target.value as 'password' | 'totp')}>
                  {hasPassword ? <option value="password">{L('Mật khẩu', 'Password')}</option> : null}
                  <option value="totp">{L('Mã TOTP', 'TOTP code')}</option>
                </Select>
              </Field>
              {reauthMethod === 'password' ? (
                <Field id="reauth-password" label={L('Mật khẩu hiện tại', 'Current password')}>
                  <Input id="reauth-password" type="password" value={reauthPassword} onChange={(e) => setReauthPassword(e.target.value)} autoComplete="current-password" />
                </Field>
              ) : (
                <Field id="reauth-code" label={L('Mã TOTP (6 số)', 'TOTP code (6 digits)')}>
                  <Input id="reauth-code" inputMode="numeric" value={reauthCode} onChange={(e) => setReauthCode(e.target.value)} maxLength={6} autoComplete="one-time-code" />
                </Field>
              )}
              <div className="flex flex-wrap items-end gap-2">
                <Button variant="outline" loading={busy} disabled={reauthMethod === 'password' ? !reauthPassword : !reauthCode.trim()} onClick={() => void regenerate()}>
                  {L('Tạo lại mã khôi phục', 'Regenerate recovery codes')}
                </Button>
                <Button variant="dangerSoft" loading={busy} disabled={reauthMethod === 'password' ? !reauthPassword : !reauthCode.trim()} onClick={() => void disable2fa()}>
                  {L('Tắt 2FA', 'Disable 2FA')}
                </Button>
              </div>
            </div>
          </div>
        ) : null}
      </Section>
    </>
  );
}