import { Injectable, Logger } from '@nestjs/common';
import webpush from 'web-push';
import type { CreatePushSubscriptionInput } from '@cadence/shared';
import { ApiError } from '../../common/api-error';
import { cfg } from '../../config';
import { encryptGcm } from '../../common/crypto';
import { PrismaService } from '../../infra/prisma.service';
import { RedisService } from '../../infra/redis.service';

export interface PushPayload {
  title: string;
  body: string;
  data?: Record<string, unknown>;
}

export interface PushSubscriptionTarget {
  endpoint: string;
  p256dh: string;
  authSecret: Buffer;
}

/** Interface nhà cung cấp push (Web Push thật / mock cho dev-test). */
export interface PushProvider {
  readonly kind: 'webpush' | 'mock';
  send(sub: PushSubscriptionTarget, payload: PushPayload): Promise<void>;
}

/** Web Push thật qua VAPID (web-push → FCM/APNs/Mozilla autopush). */
export class WebPushProvider implements PushProvider {
  readonly kind = 'webpush' as const;
  private readonly sender: typeof webpush.sendNotification;
  private readonly vapid: { subject: string; publicKey: string; privateKey: string };

  constructor(
    vapid: { subject: string; publicKey: string; privateKey: string },
    sender: typeof webpush.sendNotification = webpush.sendNotification.bind(webpush),
  ) {
    this.vapid = vapid;
    this.sender = sender;
  }

  async send(sub: PushSubscriptionTarget, payload: PushPayload): Promise<void> {
    const body = JSON.stringify({
      title: payload.title,
      body: payload.body,
      data: payload.data ?? {},
      ...(typeof payload.data?.url === 'string' ? { url: payload.data.url } : {}),
    });
    await this.sender(
      { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.authSecret.toString('base64url') } },
      body,
      {
        vapidDetails: this.vapid,
        TTL: 3600,
        urgency: 'normal',
      },
    );
  }
}

/**
 * Provider dev/test: ghi payload vào Redis list `push:outbox` (không gửi ra mạng).
 * Dùng khi thiếu VAPID key hoặc PUSH_PROVIDER=mock.
 */
@Injectable()
export class MockPushProvider implements PushProvider {
  readonly kind = 'mock' as const;
  private readonly logger = new Logger('PushProvider');
  constructor(private readonly redis: RedisService) {}
  async send(sub: PushSubscriptionTarget, payload: PushPayload): Promise<void> {
    await this.redis.client.lpush('push:outbox', JSON.stringify({ endpoint: sub.endpoint, ...payload, at: new Date().toISOString() }));
    await this.redis.client.ltrim('push:outbox', 0, 99);
    this.logger.log(`push (mock) → ${sub.endpoint.slice(0, 40)}… title="${payload.title}"`);
  }
}

interface PushSubscriptionRow {
  id: string;
  endpoint: string;
  p256dh: string;
  auth_secret: Buffer;
  failure_count: number;
}

@Injectable()
export class PushService {
  private readonly logger = new Logger('Push');
  private provider: PushProvider;

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {
    const p = cfg.push;
    if (p.provider === 'mock' || !p.vapidPublicKey || !p.vapidPrivateKey) {
      this.provider = new MockPushProvider(redis);
    } else {
      webpush.setVapidDetails(p.vapidSubject, p.vapidPublicKey, p.vapidPrivateKey);
      this.provider = new WebPushProvider({ subject: p.vapidSubject, publicKey: p.vapidPublicKey, privateKey: p.vapidPrivateKey });
    }
  }

  /** Cho phép test thay transport (ví dụ giả lập lỗi 410 Gone). */
  useProvider(provider: PushProvider): void {
    this.provider = provider;
  }

  getVapidPublicKey(): { publicKey: string; enabled: boolean; transport: 'webpush' | 'mock' } {
    const p = cfg.push;
    return { publicKey: p.vapidPublicKey, enabled: Boolean(p.vapidPublicKey && p.vapidPrivateKey), transport: this.provider.kind };
  }

  async list(userId: string) {
    const rows = await this.prisma.$queryRaw<Array<{ id: string; endpoint: string; platform: string; device_name: string | null; is_active: boolean; failure_count: number; created_at: Date }>>`
      SELECT id, endpoint, platform, device_name, is_active, failure_count, created_at FROM push_subscriptions WHERE user_id = ${userId}::uuid ORDER BY created_at DESC LIMIT 50`;
    return { items: rows.map((r) => ({ id: r.id, endpoint: r.endpoint, platform: r.platform, deviceName: r.device_name, isActive: r.is_active, failureCount: r.failure_count, createdAt: r.created_at.toISOString() })) };
  }

  async subscribe(userId: string, input: CreatePushSubscriptionInput) {
    // Mã hoá auth secret (AES-256-GCM) trước khi lưu
    const enc = encryptGcm(input.keys.auth, cfg.encryptionKey);
    const packed = Buffer.concat([enc.iv, enc.tag, enc.ciphertext]);
    const rows = await this.prisma.$queryRaw<Array<{ id: string }>>`
      INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth_secret, platform, device_name, is_active)
      VALUES (${userId}::uuid, ${input.endpoint}, ${input.keys.p256dh}, ${packed}, 'WEB', ${input.deviceName ?? null}, true)
      ON CONFLICT (endpoint) DO UPDATE SET user_id = EXCLUDED.user_id, p256dh = EXCLUDED.p256dh, auth_secret = EXCLUDED.auth_secret,
        device_name = EXCLUDED.device_name, is_active = true, failure_count = 0, updated_at = now()
      RETURNING id`;
    return { ok: true as const, id: rows[0].id };
  }

  async remove(userId: string, id: string) {
    const n = await this.prisma.$executeRaw`DELETE FROM push_subscriptions WHERE id = ${id}::uuid AND user_id = ${userId}::uuid`;
    if (n === 0) throw ApiError.notFound();
    return { ok: true as const };
  }

  /**
   * Gửi push tới mọi thiết bị đang hoạt động của user.
   * Lỗi 404/410 (subscription hết hạn) → tắt ngay; lỗi khác → tăng failure_count và tự tắt sau 5 lần.
   */
  async sendToUser(userId: string, payload: PushPayload): Promise<number> {
    const subs = await this.prisma.$queryRaw<PushSubscriptionRow[]>`
      SELECT id, endpoint, p256dh, auth_secret, failure_count FROM push_subscriptions WHERE user_id = ${userId}::uuid AND is_active = true LIMIT 20`;
    let sent = 0;
    for (const sub of subs) {
      try {
        await this.provider.send({ endpoint: sub.endpoint, p256dh: sub.p256dh, authSecret: sub.auth_secret }, payload);
        await this.prisma.$executeRaw`UPDATE push_subscriptions SET last_success_at = now(), failure_count = 0 WHERE id = ${sub.id}::uuid`;
        sent += 1;
      } catch (err) {
        const statusCode = (err as { statusCode?: number }).statusCode;
        const gone = statusCode === 404 || statusCode === 410;
        this.logger.warn(`push lỗi (${statusCode ?? 'network'}) tới ${sub.endpoint.slice(0, 40)}…: ${(err as Error).message.slice(0, 120)}`);
        await this.prisma.$executeRaw`
          UPDATE push_subscriptions SET failure_count = failure_count + 1,
            is_active = CASE WHEN ${gone} OR failure_count + 1 >= 5 THEN false ELSE is_active END, updated_at = now()
          WHERE id = ${sub.id}::uuid`;
      }
    }
    return sent;
  }
}
