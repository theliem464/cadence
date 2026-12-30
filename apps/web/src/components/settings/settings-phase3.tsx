'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, describeError } from '@/lib/api';
import { useL } from '@/lib/p2';
import { disableWebPushOnThisDevice, enableWebPush, pushSupported } from '@/lib/push';
import { Alert, Badge, Button, Field, Input, Select } from '@/components/ui';

const EVENT_TYPES: Array<{ id: string; vi: string; en: string }> = [
  { id: 'EVENT_REMINDER', vi: 'Nhắc sắp đến giờ hẹn', en: 'Event reminder' },
  { id: 'INVITED_TO_EVENT', vi: 'Được mời vào sự kiện', en: 'Invited to event' },
  { id: 'BOOKING_PENDING', vi: 'Có yêu cầu đặt lịch mới', en: 'New booking request' },
  { id: 'BOOKING_ACCEPTED', vi: 'Booking được xác nhận', en: 'Booking accepted' },
  { id: 'BOOKING_DECLINED', vi: 'Booking bị từ chối', en: 'Booking declined' },
  { id: 'BOOKING_PROPOSED', vi: 'Đề xuất giờ hẹn mới', en: 'New time proposed' },
  { id: 'BOOKING_CANCELLED', vi: 'Booking bị hủy', en: 'Booking cancelled' },
  { id: 'ACCESS_CHANGED', vi: 'Quyền truy cập thay đổi', en: 'Access changed' },
  { id: 'NEW_COMMENT', vi: 'Bình luận mới', en: 'New comment' },
  { id: 'MENTION', vi: 'Được nhắc tên (@mention)', en: 'Mentioned' },
  { id: 'SECURITY_ALERT', vi: 'Cảnh báo bảo mật', en: 'Security alert' },
];

interface Webhook {
  id: string;
  provider: 'TELEGRAM' | 'ZALO';
  targetHost: string;
  events: string[];
  isActive: boolean;
  lastError: string | null;
  lastDeliveryAt: string | null;
  createdAt: string;
  updatedAt: string;
}

interface PushSub {
  id: string;
  endpoint: string;
  platform: string;
  deviceName: string | null;
  isActive: boolean;
  failureCount: number;
  createdAt: string;
}

function Section({ title, description, children }: { title: string; description?: string; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-line bg-panel p-4 sm:p-5">
      <h2 className="text-base font-semibold text-ink">{title}</h2>
      {description ? <p className="mt-1 text-sm leading-relaxed text-muted">{description}</p> : null}
      <div className="mt-3">{children}</div>
    </section>
  );
}

export function SettingsPhase3() {
  const L = useL();

  // ---------- Web Push devices
  const [subs, setSubs] = useState<PushSub[]>([]);
  const [subsLoading, setSubsLoading] = useState(true);
  const [subsError, setSubsError] = useState<string | null>(null);
  const [subsNotice, setSubsNotice] = useState<string | null>(null);
  const [vapidKey, setVapidKey] = useState('');
  const [vapidEnabled, setVapidEnabled] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const [canPush, setCanPush] = useState(false);

  useEffect(() => {
    setCanPush(pushSupported());
    api
      .get<{ publicKey: string; enabled: boolean }>('/me/push-subscriptions/vapid-public-key')
      .then((res) => {
        setVapidKey(res.publicKey);
        setVapidEnabled(res.enabled && Boolean(res.publicKey));
      })
      .catch(() => setVapidEnabled(false));
  }, []);

  async function enablePush() {
    setPushBusy(true);
    setSubsError(null);
    setSubsNotice(null);
    try {
      const label = typeof navigator !== 'undefined' ? navigator.userAgent.split(') ')[0].slice(-40) : undefined;
      await enableWebPush(vapidKey, label);
      setSubsNotice(L('Đã bật thông báo đẩy trên trình duyệt này.', 'Push notifications enabled in this browser.'));
      loadSubs();
    } catch (err) {
      const code = (err as Error).message;
      if (code === 'PERMISSION_DENIED') {
        setSubsError(L('Trình duyệt đã từ chối quyền thông báo. Hãy bật lại quyền thông báo cho trang này trong cài đặt trình duyệt.', 'Notification permission was denied. Re-enable notifications for this site in your browser settings.'));
      } else if (code === 'UNSUPPORTED') {
        setSubsError(L('Trình duyệt này không hỗ trợ Web Push.', 'This browser does not support Web Push.'));
      } else if (code === 'NO_VAPID_KEY') {
        setSubsError(L('Máy chủ chưa cấu hình khóa VAPID cho Web Push.', 'The server has not configured VAPID keys for Web Push.'));
      } else {
        setSubsError(describeError(err, (k) => k));
      }
    } finally {
      setPushBusy(false);
    }
  }

  async function disablePushHere() {
    setPushBusy(true);
    setSubsError(null);
    setSubsNotice(null);
    try {
      await disableWebPushOnThisDevice();
      setSubsNotice(L('Đã tắt thông báo đẩy trên trình duyệt này.', 'Push notifications disabled in this browser.'));
      loadSubs();
    } catch (err) {
      setSubsError(describeError(err, (k) => k));
    } finally {
      setPushBusy(false);
    }
  }

  const loadSubs = useCallback(() => {
    setSubsLoading(true);
    api
      .get<{ items: PushSub[] }>('/me/push-subscriptions')
      .then((res) => {
        setSubs(res.items);
        setSubsError(null);
      })
      .catch((err) => setSubsError(describeError(err, (k) => k)))
      .finally(() => setSubsLoading(false));
  }, []);

  // ---------- Webhooks
  const [hooks, setHooks] = useState<Webhook[]>([]);
  const [hooksLoading, setHooksLoading] = useState(true);
  const [hooksError, setHooksError] = useState<string | null>(null);
  const [hooksNotice, setHooksNotice] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const loadHooks = useCallback(() => {
    setHooksLoading(true);
    api
      .get<{ items: Webhook[] }>('/me/webhooks')
      .then((res) => {
        setHooks(res.items);
        setHooksError(null);
      })
      .catch((err) => setHooksError(describeError(err, (k) => k)))
      .finally(() => setHooksLoading(false));
  }, []);

  useEffect(() => {
    loadSubs();
    loadHooks();
  }, [loadSubs, loadHooks]);

  async function removeSub(id: string) {
    setBusyId(id);
    setSubsError(null);
    try {
      await api.del(`/me/push-subscriptions/${id}`);
      setSubs((prev) => prev.filter((s) => s.id !== id));
    } catch (err) {
      setSubsError(describeError(err, (k) => k));
    } finally {
      setBusyId(null);
    }
  }

  // form tạo webhook
  const [provider, setProvider] = useState<'TELEGRAM' | 'ZALO'>('TELEGRAM');
  const [events, setEvents] = useState<string[]>(['NEW_COMMENT', 'MENTION']);
  const [botToken, setBotToken] = useState('');
  const [chatId, setChatId] = useState('');
  const [accessToken, setAccessToken] = useState('');
  const [zaloUserId, setZaloUserId] = useState('');
  const [createError, setCreateError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  function toggleEvent(id: string) {
    setEvents((prev) => (prev.includes(id) ? prev.filter((e) => e !== id) : [...prev, id]));
  }

  async function createHook(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setCreateError(null);
    setHooksNotice(null);
    if (events.length === 0) {
      setCreateError(L('Chọn ít nhất một loại thông báo.', 'Select at least one notification type.'));
      return;
    }
    const config =
      provider === 'TELEGRAM'
        ? { botToken: botToken.trim(), chatId: chatId.trim() }
        : { accessToken: accessToken.trim(), userId: zaloUserId.trim() };
    if (provider === 'TELEGRAM' && (!config.botToken || !config.chatId)) {
      setCreateError(L('Nhập đầy đủ bot token và chat id.', 'Enter both bot token and chat id.'));
      return;
    }
    if (provider === 'ZALO' && (!config.accessToken || !config.userId)) {
      setCreateError(L('Nhập đầy đủ access token và user id.', 'Enter both access token and user id.'));
      return;
    }
    setCreating(true);
    try {
      const created = await api.post<Webhook>('/me/webhooks', { provider, events, config });
      setHooks((prev) => [created, ...prev]);
      setBotToken('');
      setChatId('');
      setAccessToken('');
      setZaloUserId('');
      setHooksNotice(L('Đã thêm webhook. Token được mã hóa khi lưu và không hiển thị lại.', 'Webhook added. Tokens are encrypted at rest and never shown again.'));
    } catch (err) {
      setCreateError(describeError(err, (k) => k));
    } finally {
      setCreating(false);
    }
  }

  async function toggleActive(hook: Webhook) {
    setBusyId(hook.id);
    setHooksError(null);
    setHooksNotice(null);
    try {
      const updated = await api.patch<Webhook>(`/me/webhooks/${hook.id}`, { isActive: !hook.isActive });
      setHooks((prev) => prev.map((h) => (h.id === hook.id ? updated : h)));
    } catch (err) {
      setHooksError(describeError(err, (k) => k));
    } finally {
      setBusyId(null);
    }
  }

  async function testHook(hook: Webhook) {
    setBusyId(hook.id);
    setHooksError(null);
    setHooksNotice(null);
    try {
      await api.post(`/me/webhooks/${hook.id}/test`);
      setHooksNotice(L('Đã gửi tin nhắn thử nghiệm tới webhook.', 'Test message dispatched to the webhook.'));
      loadHooks();
    } catch (err) {
      setHooksError(describeError(err, (k) => k));
    } finally {
      setBusyId(null);
    }
  }

  async function removeHook(hook: Webhook) {
    setBusyId(hook.id);
    setHooksError(null);
    setHooksNotice(null);
    try {
      await api.del(`/me/webhooks/${hook.id}`);
      setHooks((prev) => prev.filter((h) => h.id !== hook.id));
    } catch (err) {
      setHooksError(describeError(err, (k) => k));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <>
      <Section
        title={L('Thiết bị nhận thông báo đẩy (Web Push)', 'Push notification devices (Web Push)')}
        description={L(
          'Thiết bị đăng ký nhận Web Push sẽ hiển thị tại đây. Bật kênh "Đẩy (Push)" cho từng loại thông báo ở ma trận phía trên để nhận thông báo trên thiết bị đã đăng ký.',
          'Registered Web Push devices appear here. Enable the "Push" channel for each notification type in the matrix above to receive notifications on registered devices.',
        )}
      >
        {subsError ? <Alert variant="error" className="mb-2">{subsError}</Alert> : null}
        {subsNotice ? <Alert variant="success" className="mb-2">{subsNotice}</Alert> : null}
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <Button variant="primary" size="sm" loading={pushBusy} disabled={!canPush || !vapidEnabled} onClick={() => void enablePush()}>
            {L('Bật thông báo đẩy trên trình duyệt này', 'Enable push notifications in this browser')}
          </Button>
          <Button variant="ghost" size="sm" loading={pushBusy} disabled={!canPush} onClick={() => void disablePushHere()}>
            {L('Tắt trên trình duyệt này', 'Disable in this browser')}
          </Button>
          {!canPush ? (
            <span className="text-xs text-muted">{L('Trình duyệt không hỗ trợ Web Push / Service Worker.', 'This browser does not support Web Push / Service Worker.')}</span>
          ) : !vapidEnabled ? (
            <span className="text-xs text-muted">{L('Máy chủ chưa cấu hình VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY.', 'The server has not configured VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY.')}</span>
          ) : null}
        </div>
        {subsLoading ? (
          <p className="text-sm text-muted">{L('Đang tải…', 'Loading…')}</p>
        ) : subs.length === 0 ? (
          <p className="text-sm text-muted">
            {L('Chưa có thiết bị nào được đăng ký.', 'No devices have been registered yet.')}
          </p>
        ) : (
          <ul className="space-y-2">
            {subs.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-panel-2 px-3 py-2">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-ink">{s.deviceName || s.platform}</p>
                  <p className="break-all text-xs text-muted">{s.endpoint}</p>
                </div>
                <div className="flex items-center gap-2">
                  <Badge variant={s.isActive ? 'success' : 'neutral'}>{s.isActive ? L('Đang hoạt động', 'Active') : L('Đã tắt', 'Inactive')}</Badge>
                  <Button size="sm" variant="dangerSoft" loading={busyId === s.id} onClick={() => void removeSub(s.id)}>
                    {L('Gỡ', 'Remove')}
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section
        title={L('Webhook Telegram / Zalo', 'Telegram / Zalo webhooks')}
        description={L(
          'Gửi thông báo tới Telegram hoặc Zalo OA khi có sự kiện được chọn. Token được mã hóa AES-256-GCM khi lưu và không bao giờ hiển thị lại; hệ thống chỉ gọi host chính thức của nhà cung cấp (chống SSRF).',
          'Send notifications to Telegram or Zalo OA when selected events happen. Tokens are encrypted with AES-256-GCM at rest and never shown again; only official provider hosts are called (SSRF-safe).',
        )}
      >
        {hooksError ? <Alert variant="error" className="mb-2">{hooksError}</Alert> : null}
        {hooksNotice ? <Alert variant="success" className="mb-2">{hooksNotice}</Alert> : null}

        {hooksLoading ? (
          <p className="text-sm text-muted">{L('Đang tải…', 'Loading…')}</p>
        ) : hooks.length === 0 ? (
          <p className="text-sm text-muted">{L('Chưa có webhook nào.', 'No webhooks yet.')}</p>
        ) : (
          <ul className="space-y-2">
            {hooks.map((h) => (
              <li key={h.id} className="rounded-lg border border-line bg-panel-2 px-3 py-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant={h.provider === 'TELEGRAM' ? 'info' : 'accent'}>{h.provider === 'TELEGRAM' ? 'Telegram' : 'Zalo'}</Badge>
                    <Badge variant={h.isActive ? 'success' : 'neutral'}>{h.isActive ? L('Đang bật', 'Active') : L('Đang tắt', 'Paused')}</Badge>
                    <span className="text-xs text-muted">{h.targetHost}</span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <Button size="sm" variant="secondary" loading={busyId === h.id} onClick={() => void testHook(h)}>
                      {L('Gửi thử', 'Test')}
                    </Button>
                    <Button size="sm" variant="secondary" loading={busyId === h.id} onClick={() => void toggleActive(h)}>
                      {h.isActive ? L('Tắt', 'Pause') : L('Bật', 'Enable')}
                    </Button>
                    <Button size="sm" variant="dangerSoft" loading={busyId === h.id} onClick={() => void removeHook(h)}>
                      {L('Xóa', 'Delete')}
                    </Button>
                  </div>
                </div>
                <p className="mt-1.5 text-xs text-muted">
                  {L('Sự kiện: ', 'Events: ')}
                  {h.events.map((id) => EVENT_TYPES.find((e) => e.id === id)?.id ?? id).join(', ')}
                </p>
                {h.lastError ? (
                  <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                    {L('Lỗi gần nhất: ', 'Last error: ')}
                    {h.lastError}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        )}

        <form onSubmit={createHook} noValidate className="mt-4 space-y-3 rounded-lg border border-dashed border-line p-3">
          <h3 className="text-sm font-semibold text-ink">{L('Thêm webhook', 'Add a webhook')}</h3>
          {createError ? <Alert variant="error">{createError}</Alert> : null}
          <div className="grid gap-3 sm:grid-cols-2">
            <Field id="wh-provider" label={L('Nhà cung cấp', 'Provider')}>
              <Select id="wh-provider" value={provider} onChange={(e) => setProvider(e.target.value as 'TELEGRAM' | 'ZALO')} disabled={creating}>
                <option value="TELEGRAM">Telegram</option>
                <option value="ZALO">Zalo OA</option>
              </Select>
            </Field>
            {provider === 'TELEGRAM' ? (
              <>
                <Field id="wh-chat" label={L('Chat ID', 'Chat ID')} hint={L('ID cuộc trò chuyện/nhóm Telegram (dạng số).', 'Telegram chat/group id (numeric).')} required>
                  <Input id="wh-chat" value={chatId} onChange={(e) => setChatId(e.target.value)} disabled={creating} inputMode="numeric" autoComplete="off" />
                </Field>
                <Field id="wh-token" label={L('Bot token', 'Bot token')} className="sm:col-span-2" required>
                  <Input id="wh-token" type="password" value={botToken} onChange={(e) => setBotToken(e.target.value)} disabled={creating} autoComplete="off" placeholder="123456789:ABC…" />
                </Field>
              </>
            ) : (
              <>
                <Field id="wh-zalo-user" label={L('Zalo user ID', 'Zalo user ID')} required>
                  <Input id="wh-zalo-user" value={zaloUserId} onChange={(e) => setZaloUserId(e.target.value)} disabled={creating} autoComplete="off" />
                </Field>
                <Field id="wh-zalo-token" label={L('Access token', 'Access token')} className="sm:col-span-2" required>
                  <Input id="wh-zalo-token" type="password" value={accessToken} onChange={(e) => setAccessToken(e.target.value)} disabled={creating} autoComplete="off" />
                </Field>
              </>
            )}
          </div>
          <fieldset>
            <legend className="text-sm font-medium text-ink">{L('Sự kiện gửi webhook', 'Events to deliver')}</legend>
            <div className="mt-1.5 grid gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
              {EVENT_TYPES.map((e) => (
                <label key={e.id} className="flex items-center gap-2 text-sm text-ink">
                  <input type="checkbox" className="h-4 w-4 accent-accent" checked={events.includes(e.id)} onChange={() => toggleEvent(e.id)} disabled={creating} />
                  {L(e.vi, e.en)}
                </label>
              ))}
            </div>
          </fieldset>
          <div className="flex justify-end">
            <Button type="submit" variant="primary" size="sm" loading={creating}>
              {L('Thêm webhook', 'Add webhook')}
            </Button>
          </div>
        </form>
      </Section>
    </>
  );
}
