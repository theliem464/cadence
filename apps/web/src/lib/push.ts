import { api } from './api';

/** Chuyển khóa VAPID công khai (base64url) thành Uint8Array cho PushManager.subscribe. */
export function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const output = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) output[i] = raw.charCodeAt(i);
  return output;
}

export function pushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

export interface EnablePushResult {
  endpoint: string;
}

/**
 * Đăng ký service worker `/sw.js`, xin quyền thông báo, subscribe PushManager bằng VAPID public key
 * và gửi subscription lên API (`POST /me/push-subscriptions`).
 */
export async function enableWebPush(publicKey: string, deviceName?: string): Promise<EnablePushResult> {
  if (!pushSupported()) throw new Error('UNSUPPORTED');
  if (!publicKey) throw new Error('NO_VAPID_KEY');
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new Error('PERMISSION_DENIED');
  const registration = await navigator.serviceWorker.register('/sw.js');
  await navigator.serviceWorker.ready;
  const existing = await registration.pushManager.getSubscription();
  const subscription =
    existing ??
    (await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(publicKey) as unknown as BufferSource,
    }));
  const json = subscription.toJSON();
  const keys = json.keys ?? {};
  if (!json.endpoint || !keys.p256dh || !keys.auth) throw new Error('SUBSCRIPTION_INVALID');
  await api.post('/me/push-subscriptions', {
    endpoint: json.endpoint,
    keys: { p256dh: keys.p256dh, auth: keys.auth },
    ...(deviceName ? { deviceName } : {}),
  });
  return { endpoint: json.endpoint };
}

/** Hủy subscription trên trình duyệt này (gỡ khỏi server + unsubscribe PushManager). */
export async function disableWebPushOnThisDevice(): Promise<void> {
  if (!pushSupported()) return;
  const registration = (await navigator.serviceWorker.getRegistration('/sw.js')) ?? (await navigator.serviceWorker.getRegistration());
  const subscription = await registration?.pushManager.getSubscription();
  if (!subscription) return;
  try {
    const list = await api.get<{ items: Array<{ id: string; endpoint: string }> }>('/me/push-subscriptions');
    const match = list.items.find((item) => item.endpoint === subscription.endpoint);
    if (match) await api.del(`/me/push-subscriptions/${match.id}`);
  } finally {
    await subscription.unsubscribe().catch(() => undefined);
  }
}
