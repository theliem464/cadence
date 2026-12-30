import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@cadence/db';
import {
  NOTIFICATION_CHANNELS,
  NOTIFICATION_TYPES,
  type ListNotificationsQuery,
  type NotificationChannel,
  type NotificationType,
  type UpdateNotificationPrefsInput,
} from '@cadence/shared';
import { PrismaService } from '../../infra/prisma.service';
import { RedisService } from '../../infra/redis.service';
import { MailService } from '../../infra/mail.service';
import { PushService } from './push.service';
import { WebhooksService } from '../webhooks/webhooks.service';
import { notificationEmailTemplate } from '../../infra/mail-templates';
import { ApiError } from '../../common/api-error';
import { decodeCursor, encodeCursor } from '../../common/pagination';
import { cfg } from '../../config';

export interface NotifyInput {
  userId: string;
  type: NotificationType;
  title: string;
  body: string;
  data?: Record<string, unknown>;
  isSecurity?: boolean;
  dedupeKey?: string;
  /** false để chỉ tạo in-app, không gửi email */
  email?: boolean;
  /** đường dẫn web tương đối, ví dụ /notes/<id> — dùng trong email */
  url?: string;
}

const DEFAULT_ENABLED: Record<NotificationChannel, boolean> = {
  IN_APP: true,
  EMAIL: true,
  PUSH: false,
  TELEGRAM: false,
  ZALO: false,
};

/** So sánh 'HH:mm' hiện tại theo timezone user có nằm trong giờ yên tĩnh [start, end) (hỗ trợ khoảng qua nửa đêm). */
export function isInQuietHours(now: Date, tz: string, startHHmm: string | null, endHHmm: string | null): boolean {
  if (!startHHmm || !endHHmm) return false;
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now);
  const hh = Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
  const mm = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
  const cur = hh * 60 + mm;
  const toMin = (s: string) => {
    const [h, m] = s.split(':').map(Number);
    return h * 60 + m;
  };
  const s = toMin(startHHmm);
  const e = toMin(endHHmm);
  if (s === e) return false;
  return s < e ? cur >= s && cur < e : cur >= s || cur < e;
}

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger('Notifications');

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly mail: MailService,
    private readonly push: PushService,
    private readonly webhooks: WebhooksService,
  ) {}

  /** Kênh phụ: Web Push (nếu user bật kênh PUSH & có thiết bị) + Webhook Telegram/Zalo (theo events đã chọn). Best-effort. */
  private async deliverSideChannels(input: NotifyInput, title: string, body: string, data: Record<string, unknown>, security: boolean): Promise<void> {
    try {
      const pushOn = security || (await this.isChannelEnabled(input.userId, input.type, 'PUSH'));
      if (pushOn) await this.push.sendToUser(input.userId, { title, body, data });
    } catch (err) {
      this.logger.warn(`push lỗi: ${(err as Error).message}`);
    }
    try {
      await this.webhooks.dispatchForUser(input.userId, input.type, `${title}\n${body}`);
    } catch (err) {
      this.logger.warn(`webhook lỗi: ${(err as Error).message}`);
    }
  }

  /** Công tắc theo kênh: chưa có bản ghi = mặc định (IN_APP/EMAIL bật, kênh khác tắt). */
  private async isChannelEnabled(userId: string, type: NotificationType, channel: NotificationChannel): Promise<boolean> {
    const rows = await this.prisma.$queryRaw<Array<{ is_enabled: boolean }>>`
      SELECT is_enabled FROM notification_preferences
      WHERE user_id = ${userId}::uuid AND type = ${type}::notification_type AND channel = ${channel}::notification_channel
      LIMIT 1`;
    return rows.length ? rows[0].is_enabled : DEFAULT_ENABLED[channel];
  }

  /**
   * Tạo thông báo in-app (chống trùng bằng dedupe_key) + gửi email theo preference/giờ yên tĩnh.
   * Thông báo bảo mật (isSecurity=true) bỏ qua mọi công tắc & giờ yên tĩnh.
   * Không bao giờ ném lỗi gửi mail ra ngoài (chỉ log) để không làm hỏng nghiệp vụ chính.
   */
  async notify(input: NotifyInput): Promise<void> {
    const title = input.title.slice(0, 300);
    const body = input.body.slice(0, 4000);
    const data = { ...(input.data ?? {}), ...(input.url ? { url: input.url } : {}) };
    const security = input.isSecurity === true;
    try {
      const user = await this.prisma.user.findUnique({
        where: { id: input.userId },
        select: { email: true, status: true, deleted_at: true },
      });
      if (!user || user.deleted_at) return;

      const inAppEnabled = security || (await this.isChannelEnabled(input.userId, input.type, 'IN_APP'));
      const emailPref = !security && input.email !== false && user.email && user.status === 'ACTIVE'
        ? await this.isChannelEnabled(input.userId, input.type, 'EMAIL')
        : security && user.email && user.status === 'ACTIVE';
      let emailEnabled = Boolean(input.email !== false && user.email && user.status === 'ACTIVE' && emailPref);
      if (!inAppEnabled && !emailEnabled) {
        // Chỉ còn kênh phụ (push/webhook): vẫn chống trùng nếu có dedupeKey
        if (input.dedupeKey) {
          const first = await this.redis.client.set(`notif:dedupe:${input.dedupeKey}`, '1', 'EX', 7 * 24 * 3600, 'NX');
          if (first !== 'OK') return;
        }
        await this.deliverSideChannels(input, title, body, data, security);
        return;
      }

      if (inAppEnabled) {
        const inserted = await this.prisma.$queryRaw<Array<{ id: string }>>`
          INSERT INTO notifications (user_id, type, title, body, data, is_security, dedupe_key)
          VALUES (${input.userId}::uuid, ${input.type}::notification_type, ${title}, ${body}, ${JSON.stringify(data)}::jsonb,
                  ${security}, ${input.dedupeKey ?? null})
          ON CONFLICT (dedupe_key) DO NOTHING
          RETURNING id`;
        if (inserted.length === 0) return; // đã gửi trước đó
      } else if (input.dedupeKey) {
        // Chỉ gửi email (IN_APP tắt): vẫn chống gửi trùng bằng khóa Redis
        const first = await this.redis.client.set(`notif:dedupe:${input.dedupeKey}`, '1', 'EX', 7 * 24 * 3600, 'NX');
        if (first !== 'OK') return;
      }

      if (!emailEnabled) {
        await this.deliverSideChannels(input, title, body, data, security);
        return;
      }

      if (!security) {
        const prefs = await this.prisma.$queryRaw<Array<{ timezone: string; quiet_hours_start: string | null; quiet_hours_end: string | null }>>`
          SELECT timezone,
                 to_char(quiet_hours_start, 'HH24:MI') AS quiet_hours_start,
                 to_char(quiet_hours_end, 'HH24:MI') AS quiet_hours_end
          FROM user_preferences WHERE user_id = ${input.userId}::uuid LIMIT 1`;
        if (prefs.length && isInQuietHours(new Date(), prefs[0].timezone, prefs[0].quiet_hours_start, prefs[0].quiet_hours_end)) {
          await this.deliverSideChannels(input, title, body, data, security);
          return; // giờ yên tĩnh: vẫn có in-app/push/webhook, chỉ không gửi email
        }
      }

      const url = typeof data.url === 'string' ? `${cfg.publicWebUrl.replace(/\/+$/, '')}${data.url}` : undefined;
      const tpl = notificationEmailTemplate(title, body, url);
      await this.mail.send({
        to: user.email!,
        subject: tpl.subject,
        text: tpl.text,
        html: tpl.html,
        ...(input.dedupeKey ? { dedupeKey: `notif:${input.dedupeKey}` } : {}),
      });
      await this.deliverSideChannels(input, title, body, data, security);
    } catch (err) {
      this.logger.warn(`Không gửi được thông báo: ${(err as Error).message}`);
    }
  }

  async notifyMany(userIds: string[], input: Omit<NotifyInput, 'userId'> & { dedupeKeyPrefix?: string }): Promise<void> {
    const unique = [...new Set(userIds)];
    for (const userId of unique) {
      await this.notify({
        ...input,
        userId,
        dedupeKey: input.dedupeKeyPrefix ? `${input.dedupeKeyPrefix}:${userId}` : input.dedupeKey,
      });
    }
  }

  async list(userId: string, query: ListNotificationsQuery) {
    const cur = decodeCursor<{ t: string; id: string }>(query.cursor);
    const where: Prisma.NotificationWhereInput = { user_id: userId };
    if (query.unread) where.is_read = false;
    if (cur) {
      where.AND = [
        {
          OR: [
            { created_at: { lt: new Date(cur.t) } },
            { created_at: new Date(cur.t), id: { lt: cur.id } },
          ],
        },
      ];
    }
    const rows = await this.prisma.notification.findMany({
      where,
      orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
    });
    const hasMore = rows.length > query.limit;
    const page = hasMore ? rows.slice(0, query.limit) : rows;
    const last = page[page.length - 1];
    return {
      items: page.map((n) => ({
        id: n.id,
        type: n.type,
        title: n.title,
        body: n.body,
        data: n.data,
        isSecurity: n.is_security,
        isRead: n.is_read,
        readAt: n.read_at ? n.read_at.toISOString() : null,
        createdAt: n.created_at.toISOString(),
      })),
      nextCursor: hasMore && last ? encodeCursor({ t: last.created_at.toISOString(), id: last.id }) : null,
    };
  }

  async unreadCount(userId: string): Promise<{ count: number }> {
    const count = await this.prisma.notification.count({ where: { user_id: userId, is_read: false } });
    return { count };
  }

  async markRead(userId: string, id: string): Promise<{ ok: true }> {
    const existing = await this.prisma.notification.findFirst({ where: { id, user_id: userId } });
    if (!existing) throw ApiError.notFound();
    if (!existing.is_read) {
      await this.prisma.notification.update({ where: { id }, data: { is_read: true, read_at: new Date() } });
    }
    return { ok: true };
  }

  async markAllRead(userId: string): Promise<{ updated: number }> {
    const res = await this.prisma.notification.updateMany({
      where: { user_id: userId, is_read: false },
      data: { is_read: true, read_at: new Date() },
    });
    return { updated: res.count };
  }

  async remove(userId: string, id: string): Promise<{ ok: true }> {
    const res = await this.prisma.notification.deleteMany({ where: { id, user_id: userId } });
    if (res.count === 0) throw ApiError.notFound();
    return { ok: true };
  }

  async getPreferences(userId: string) {
    const rows = await this.prisma.$queryRaw<Array<{ type: NotificationType; channel: NotificationChannel; is_enabled: boolean }>>`
      SELECT type::text AS type, channel::text AS channel, is_enabled FROM notification_preferences WHERE user_id = ${userId}::uuid`;
    const byKey = new Map(rows.map((r) => [`${r.type}:${r.channel}`, r.is_enabled]));
    const items: Array<{ type: NotificationType; channel: NotificationChannel; isEnabled: boolean }> = [];
    for (const type of NOTIFICATION_TYPES) {
      for (const channel of NOTIFICATION_CHANNELS) {
        const key = `${type}:${channel}`;
        const enabled = byKey.has(key) ? byKey.get(key)! : DEFAULT_ENABLED[channel];
        items.push({ type, channel, isEnabled: enabled });
      }
    }
    return { items };
  }

  async updatePreferences(userId: string, input: UpdateNotificationPrefsInput) {
    for (const item of input.items) {
      if (item.type === 'SECURITY_ALERT' && !item.isEnabled && (item.channel === 'IN_APP' || item.channel === 'EMAIL')) {
        throw ApiError.unprocessable('INVALID_STATE', { type: item.type, channel: item.channel }, 'Không thể tắt thông báo bảo mật.');
      }
      await this.prisma.$executeRaw`
        INSERT INTO notification_preferences (user_id, type, channel, is_enabled)
        VALUES (${userId}::uuid, ${item.type}::notification_type, ${item.channel}::notification_channel, ${item.isEnabled})
        ON CONFLICT (user_id, type, channel) DO UPDATE SET is_enabled = EXCLUDED.is_enabled, updated_at = now()`;
    }
    return this.getPreferences(userId);
  }
}