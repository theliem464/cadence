import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Queue } from 'bullmq';
import Redis from 'ioredis';
import { cfg } from '../config';
import { RedisService } from './redis.service';

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
  dedupeKey?: string;
}

/**
 * Gửi email:
 *  - MAIL_INLINE=true hoặc chưa cấu hình MAIL_HOST (dev/test): ghi vào Redis list `mail:outbox` (xem trước, test đọc được).
 *  - Có MAIL_HOST + MAIL_INLINE=false: đẩy job BullMQ `email` cho worker gửi qua SMTP.
 */
@Injectable()
export class MailService implements OnModuleDestroy {
  private readonly logger = new Logger('Mail');
  private queue: Queue | null = null;
  private queueConn: Redis | null = null;

  constructor(private readonly redis: RedisService) {}

  async send(msg: MailMessage): Promise<void> {
    if (cfg.mail.inline || !cfg.mail.host) {
      const record = {
        to: msg.to,
        from: cfg.mail.from,
        subject: msg.subject,
        text: msg.text,
        html: msg.html,
        at: new Date().toISOString(),
      };
      await this.redis.client.lpush('mail:outbox', JSON.stringify(record));
      await this.redis.client.ltrim('mail:outbox', 0, 99);
      this.logger.log(`mail → outbox to=${maskEmail(msg.to)} subject="${msg.subject}"`);
      return;
    }

    const queue = this.getQueue();
    await queue.add(
      'send',
      { to: msg.to, subject: msg.subject, text: msg.text, html: msg.html },
      {
        jobId: msg.dedupeKey,
        attempts: 5,
        backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: 500,
        removeOnFail: 500,
      },
    );
    this.logger.log(`mail → queue to=${maskEmail(msg.to)} subject="${msg.subject}"`);
  }

  private getQueue(): Queue {
    if (!this.queue) {
      this.queueConn = new Redis(cfg.redisUrl, { maxRetriesPerRequest: null });
      this.queue = new Queue('email', { connection: this.queueConn });
    }
    return this.queue;
  }

  async onModuleDestroy(): Promise<void> {
    try {
      if (this.queue) await this.queue.close();
      if (this.queueConn) this.queueConn.disconnect();
    } catch {
      /* ignore */
    }
  }
}

export function maskEmail(email: string): string {
  const [local, domain] = email.split('@');
  if (!domain) return '***';
  const head = local.slice(0, 1);
  return `${head}***@${domain}`;
}