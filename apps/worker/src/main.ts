import 'dotenv/config';
import { config as loadEnv } from 'dotenv';
import { resolve } from 'path';
import { PrismaClient } from '@cadence/db';
import { Queue, Worker, type Job } from 'bullmq';
import Redis from 'ioredis';
import nodemailer, { type Transporter } from 'nodemailer';
import { purgeAccounts, purgeTrash } from './purge';
import { dispatchReminders } from './reminders';

for (const candidate of [resolve(process.cwd(), '.env'), resolve(process.cwd(), '../../.env'), resolve(__dirname, '../../../.env')]) {
  loadEnv({ path: candidate, override: false });
}

function log(level: 'info' | 'warn' | 'error', msg: string, extra: Record<string, unknown> = {}): void {
  // Structured log 1 dòng JSON — không bao giờ ghi nội dung email/token
  process.stdout.write(`${JSON.stringify({ ts: new Date().toISOString(), service: 'worker', level, msg, ...extra })}\n`);
}

const REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:6379';
const DATABASE_URL = process.env.DATABASE_URL ?? '';
const MAIL_HOST = process.env.MAIL_HOST ?? '';
const MAIL_PORT = Number(process.env.MAIL_PORT ?? 1025);
const MAIL_USER = process.env.MAIL_USER ?? '';
const MAIL_PASS = process.env.MAIL_PASS ?? '';
const MAIL_FROM = process.env.MAIL_FROM ?? 'Cadence <no-reply@cadence.local>';
const ACCOUNT_PURGE_DAYS = Number(process.env.ACCOUNT_PURGE_DAYS ?? 30);

interface EmailJob {
  to: string;
  subject: string;
  text: string;
  html: string;
}

function buildTransport(): Transporter {
  if (!MAIL_HOST) {
    // Không cấu hình SMTP → JSON transport (ghi log, không gửi thật)
    return nodemailer.createTransport({ jsonTransport: true });
  }
  return nodemailer.createTransport({
    host: MAIL_HOST,
    port: MAIL_PORT,
    secure: MAIL_PORT === 465,
    ...(MAIL_USER ? { auth: { user: MAIL_USER, pass: MAIL_PASS } } : {}),
  });
}

/** Hết hạn booking PENDING quá expires_at → EXPIRED (nhả slot vì EXCLUDE chỉ áp cho PENDING/ACCEPTED). */
async function expirePendingBookings(prisma: PrismaClient): Promise<number> {
  return prisma.$executeRaw`
    UPDATE bookings SET status = 'EXPIRED'::booking_status, status_reason = 'expired', updated_at = now()
    WHERE status = 'PENDING'::booking_status AND expires_at IS NOT NULL AND expires_at <= now()`;
}

/** Lời mời quá hạn 7 ngày → EXPIRED. */
async function expireInvites(prisma: PrismaClient): Promise<number> {
  return prisma.$executeRaw`
    UPDATE invites SET status = 'EXPIRED'::invite_status, updated_at = now()
    WHERE status = 'PENDING'::invite_status AND expires_at <= now()`;
}

async function main(): Promise<void> {
  if (!DATABASE_URL) throw new Error('DATABASE_URL is required');
  const runOnce = process.argv.includes('--once');
  const prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
  const transport = buildTransport();
  const connection = new Redis(REDIS_URL, { maxRetriesPerRequest: null });

  if (runOnce) {
    // Chạy bảo trì một lần (kiểm chứng thủ công / cron ngoài)
    const trash = await purgeTrash(prisma);
    const accounts = await purgeAccounts(prisma, ACCOUNT_PURGE_DAYS);
    const bookings = await expirePendingBookings(prisma);
    const invites = await expireInvites(prisma);
    log('info', 'maintenance.once', { ...trash, purgedAccounts: accounts, expiredBookings: bookings, expiredInvites: invites });
    await prisma.$disconnect();
    connection.disconnect();
    return;
  }

  const emailQueue = new Queue<EmailJob>('email', { connection });

  // 1) Worker gửi email qua SMTP (job do API/reminder đẩy vào queue `email`)
  const emailWorker = new Worker<EmailJob>(
    'email',
    async (job: Job<EmailJob>) => {
      const { to, subject, text, html } = job.data;
      const info = await transport.sendMail({ from: MAIL_FROM, to, subject, text, html });
      log('info', 'email.sent', { jobId: job.id, to: to.replace(/(.).+(@.*)/, '$1***$2'), accepted: Array.isArray(info.accepted) ? info.accepted.length : 0 });
      return { ok: true };
    },
    { connection, concurrency: 5 },
  );
  emailWorker.on('failed', (job, err) => log('error', 'email.failed', { jobId: job?.id, attemptsMade: job?.attemptsMade, error: err.message }));
  emailWorker.on('error', (err) => log('error', 'email.worker_error', { error: err.message }));

  // 2) Worker bảo trì định kỳ: dọn thùng rác + token hết hạn + tài khoản chờ xóa + booking/invite hết hạn + nhắc nhở
  const maintenanceWorker = new Worker(
    'maintenance',
    async (job: Job) => {
      if (job.name === 'trash-purge') {
        const result = await purgeTrash(prisma);
        log('info', 'maintenance.trash_purge', { jobId: job.id, ...result });
        return result;
      }
      if (job.name === 'account-purge') {
        const purged = await purgeAccounts(prisma, ACCOUNT_PURGE_DAYS);
        log('info', 'maintenance.account_purge', { jobId: job.id, purgedAccounts: purged });
        return { purgedAccounts: purged };
      }
      if (job.name === 'booking-expire') {
        const expired = await expirePendingBookings(prisma);
        if (expired > 0) log('info', 'maintenance.booking_expire', { jobId: job.id, expired });
        return { expired };
      }
      if (job.name === 'invite-expire') {
        const expired = await expireInvites(prisma);
        if (expired > 0) log('info', 'maintenance.invite_expire', { jobId: job.id, expired });
        return { expired };
      }
      if (job.name === 'reminder-dispatch') {
        const result = await dispatchReminders(prisma, {
          deps: {
            sendEmail: async (msg) => {
              await emailQueue.add('send', { to: msg.to, subject: msg.subject, text: msg.text, html: msg.html }, {
                jobId: msg.dedupeKey,
                attempts: 5,
                backoff: { type: 'exponential', delay: 5000 },
                removeOnComplete: 500,
                removeOnFail: 500,
              });
            },
          },
        });
        if (result.materialized || result.sent || result.skipped || result.failed) {
          log('info', 'maintenance.reminder_dispatch', { jobId: job.id, ...result });
        }
        return result;
      }
      log('warn', 'maintenance.unknown_job', { name: job.name });
      return null;
    },
    { connection, concurrency: 1 },
  );
  maintenanceWorker.on('failed', (job, err) => log('error', 'maintenance.failed', { jobId: job?.id, name: job?.name, error: err.message }));

  const maintenanceQueue = new Queue('maintenance', { connection });
  const schedules: Array<{ name: string; pattern: string }> = [
    { name: 'trash-purge', pattern: '0 * * * *' },
    { name: 'account-purge', pattern: '30 2 * * *' },
    { name: 'booking-expire', pattern: '* * * * *' },
    { name: 'invite-expire', pattern: '*/10 * * * *' },
    { name: 'reminder-dispatch', pattern: '* * * * *' },
  ];
  for (const s of schedules) {
    await maintenanceQueue.add(s.name, {}, { jobId: `${s.name}-repeat`, repeat: { pattern: s.pattern }, removeOnComplete: 50, removeOnFail: 50 });
  }

  log('info', 'worker.started', { queues: ['email', 'maintenance'], schedules: schedules.map((s) => `${s.name} (${s.pattern})`) });

  const shutdown = async (signal: string) => {
    log('info', 'worker.shutdown', { signal });
    await emailWorker.close().catch(() => undefined);
    await maintenanceWorker.close().catch(() => undefined);
    await maintenanceQueue.close().catch(() => undefined);
    await emailQueue.close().catch(() => undefined);
    connection.disconnect();
    await prisma.$disconnect().catch(() => undefined);
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  log('error', 'worker.fatal', { error: (err as Error).message });
  process.exit(1);
});