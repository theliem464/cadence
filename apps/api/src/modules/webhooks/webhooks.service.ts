import { Injectable, Logger } from '@nestjs/common';
import type { CreateWebhookInput, NotificationType, UpdateWebhookInput } from '@cadence/shared';
import { ApiError } from '../../common/api-error';
import type { ActorMeta } from '../../common/actor';
import { cfg } from '../../config';
import { decryptGcm, encryptGcm } from '../../common/crypto';
import { PrismaService } from '../../infra/prisma.service';
import { RedisService } from '../../infra/redis.service';
import { SettingsService } from '../../infra/settings.service';
import { AuditService } from '../../infra/audit.service';

/** Provider webhook cố định theo nhà cung cấp (không nhận URL tùy ý → chống SSRF). */
const WEBHOOK_HOST: Record<'TELEGRAM' | 'ZALO', string> = {
  TELEGRAM: 'api.telegram.org',
  ZALO: 'openapi.zalo.me',
};

interface WebhookRow {
  id: string;
  provider: 'TELEGRAM' | 'ZALO';
  config_ciphertext: Buffer;
  config_iv: Buffer;
  config_tag: Buffer;
  target_host: string;
  events: string[];
  is_active: boolean;
  last_error: string | null;
  last_delivery_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

type TelegramConfig = { botToken: string; chatId: string };
type ZaloConfig = { accessToken: string; userId: string };

function validateConfig(provider: 'TELEGRAM' | 'ZALO', config: Record<string, string>): TelegramConfig | ZaloConfig {
  if (provider === 'TELEGRAM') {
    const botToken = config.botToken?.trim() ?? '';
    const chatId = config.chatId?.trim() ?? '';
    if (!/^\d{5,20}:[A-Za-z0-9_-]{20,120}$/.test(botToken) || !/^-?\d{5,20}$/.test(chatId)) {
      throw ApiError.unprocessable('URL_NOT_ALLOWED', { issues: [{ path: 'config', message: 'Telegram cần botToken hợp lệ và chatId dạng số' }] });
    }
    return { botToken, chatId };
  }
  const accessToken = config.accessToken?.trim() ?? '';
  const userId = config.userId?.trim() ?? '';
  if (accessToken.length < 10 || userId.length < 3) {
    throw ApiError.unprocessable('URL_NOT_ALLOWED', { issues: [{ path: 'config', message: 'Zalo cần accessToken và userId hợp lệ' }] });
  }
  return { accessToken, userId };
}

function toDto(r: WebhookRow) {
  return {
    id: r.id,
    provider: r.provider,
    targetHost: r.target_host,
    events: r.events,
    isActive: r.is_active,
    lastError: r.last_error,
    lastDeliveryAt: r.last_delivery_at ? r.last_delivery_at.toISOString() : null,
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
  };
}

/**
 * Webhook Telegram/Zalo (adapter pattern). Cấu hình (bot token/access token) mã hoá AES-256-GCM.
 * Host đích cố định theo provider + allowlist `webhook_allowed_hosts` → không có SSRF qua URL người dùng.
 * Ở dev/test (NODE_ENV != production) payload được ghi ra Redis `webhook:outbox`; production gọi API nhà cung cấp qua HTTPS với timeout 5s.
 */
@Injectable()
export class WebhooksService {
  private readonly logger = new Logger('Webhooks');

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
    private readonly redis: RedisService,
  ) {}

  private async assertHostAllowed(host: string): Promise<void> {
    const allowed = (await this.settings.get<string[]>('webhook_allowed_hosts')) ?? [];
    if (!allowed.includes(host)) throw ApiError.unprocessable('URL_NOT_ALLOWED', { issues: [{ path: 'provider', message: `Host ${host} không nằm trong allowlist webhook` }] });
  }

  private encryptConfig(config: Record<string, string>) {
    const enc = encryptGcm(JSON.stringify(config), cfg.encryptionKey);
    return enc;
  }

  async list(userId: string) {
    const rows = await this.prisma.$queryRaw<WebhookRow[]>`SELECT * FROM webhooks WHERE user_id = ${userId}::uuid ORDER BY created_at DESC LIMIT 20`;
    return { items: rows.map(toDto) };
  }

  async create(userId: string, input: CreateWebhookInput, meta: ActorMeta & { actorId: string; actorRole: 'USER' | 'ADMIN' | 'SUPER_ADMIN' }) {
    const host = WEBHOOK_HOST[input.provider];
    await this.assertHostAllowed(host);
    validateConfig(input.provider, input.config);
    const enc = this.encryptConfig(input.config);
    const rows = await this.prisma.$queryRaw<WebhookRow[]>`
      INSERT INTO webhooks (user_id, provider, config_ciphertext, config_iv, config_tag, target_host, events, is_active)
      VALUES (${userId}::uuid, ${input.provider}::webhook_provider, ${enc.ciphertext}, ${enc.iv}, ${enc.tag}, ${host}, ${input.events}::text[], true)
      RETURNING *`;
    await this.audit.log({ actorId: meta.actorId, actorRole: meta.actorRole, action: 'webhook.create', resourceType: 'webhook', resourceId: rows[0].id, changes: { provider: input.provider, events: input.events }, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId });
    return toDto(rows[0]);
  }

  private async loadOwn(userId: string, id: string): Promise<WebhookRow> {
    const rows = await this.prisma.$queryRaw<WebhookRow[]>`SELECT * FROM webhooks WHERE id = ${id}::uuid AND user_id = ${userId}::uuid LIMIT 1`;
    if (rows.length === 0) throw ApiError.notFound();
    return rows[0];
  }

  async update(userId: string, id: string, input: UpdateWebhookInput) {
    const existing = await this.loadOwn(userId, id);
    const events = input.events ?? existing.events;
    const isActive = input.isActive ?? existing.is_active;
    if (input.config) {
      validateConfig(existing.provider, input.config);
      const enc = this.encryptConfig(input.config);
      await this.prisma.$executeRaw`
        UPDATE webhooks SET events = ${events}::text[], is_active = ${isActive}, config_ciphertext = ${enc.ciphertext}, config_iv = ${enc.iv}, config_tag = ${enc.tag}, updated_at = now()
        WHERE id = ${id}::uuid`;
    } else {
      await this.prisma.$executeRaw`UPDATE webhooks SET events = ${events}::text[], is_active = ${isActive}, updated_at = now() WHERE id = ${id}::uuid`;
    }
    return toDto(await this.loadOwn(userId, id));
  }

  async remove(userId: string, id: string) {
    const n = await this.prisma.$executeRaw`DELETE FROM webhooks WHERE id = ${id}::uuid AND user_id = ${userId}::uuid`;
    if (n === 0) throw ApiError.notFound();
    return { ok: true as const };
  }

  async test(userId: string, id: string) {
    const row = await this.loadOwn(userId, id);
    const text = '[Cadence] Tin nhắn thử nghiệm webhook. Nếu bạn nhận được tin này, cấu hình đã hoạt động.';
    try {
      await this.deliver(row, text);
      await this.prisma.$executeRaw`UPDATE webhooks SET last_delivery_at = now(), last_error = NULL, updated_at = now() WHERE id = ${id}::uuid`;
      return { ok: true as const, delivered: true };
    } catch (err) {
      const msg = (err as Error).message.slice(0, 500);
      await this.prisma.$executeRaw`UPDATE webhooks SET last_error = ${msg}, updated_at = now() WHERE id = ${id}::uuid`;
      throw ApiError.unprocessable('URL_NOT_ALLOWED', { reason: msg });
    }
  }

  private async deliver(row: WebhookRow, text: string): Promise<void> {
    if (row.target_host !== WEBHOOK_HOST[row.provider]) throw new Error('Webhook host không hợp lệ');
    const config = JSON.parse(decryptGcm({ ciphertext: row.config_ciphertext, iv: row.config_iv, tag: row.config_tag }, cfg.encryptionKey)) as Record<string, string>;
    if (process.env.NODE_ENV !== 'production') {
      // Dev/test: ghi ra Redis outbox thay vì gọi mạng thật
      await this.redis.client.lpush('webhook:outbox', JSON.stringify({ provider: row.provider, webhookId: row.id, targetHost: row.target_host, text, at: new Date().toISOString() }));
      await this.redis.client.ltrim('webhook:outbox', 0, 99);
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      let res: Response;
      if (row.provider === 'TELEGRAM') {
        const c = config as unknown as TelegramConfig;
        res = await fetch(`https://api.telegram.org/bot${c.botToken}/sendMessage`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chat_id: c.chatId, text }), signal: controller.signal, redirect: 'error',
        });
      } else {
        const c = config as unknown as ZaloConfig;
        res = await fetch('https://openapi.zalo.me/v3.0/oa/message/cs', {
          method: 'POST', headers: { 'Content-Type': 'application/json', access_token: c.accessToken },
          body: JSON.stringify({ recipient: { user_id: c.userId }, message: { text } }), signal: controller.signal, redirect: 'error',
        });
      }
      if (!res.ok) throw new Error(`Webhook provider trả về HTTP ${res.status}`);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Gửi thông báo tới các webhook đang bật của user có đăng ký loại thông báo này (best-effort). */
  async dispatchForUser(userId: string, type: NotificationType, text: string): Promise<void> {
    try {
      const rows = await this.prisma.$queryRaw<WebhookRow[]>`
        SELECT * FROM webhooks WHERE user_id = ${userId}::uuid AND is_active = true AND ${type} = ANY(events) LIMIT 10`;
      for (const row of rows) {
        try {
          await this.deliver(row, text);
          await this.prisma.$executeRaw`UPDATE webhooks SET last_delivery_at = now(), last_error = NULL WHERE id = ${row.id}::uuid`;
        } catch (err) {
          await this.prisma.$executeRaw`UPDATE webhooks SET last_error = ${(err as Error).message.slice(0, 500)} WHERE id = ${row.id}::uuid`;
        }
      }
    } catch (err) {
      this.logger.warn(`dispatch webhook lỗi: ${(err as Error).message}`);
    }
  }
}