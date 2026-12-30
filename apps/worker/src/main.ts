import 'dotenv/config';
import { config as loadEnv } from 'dotenv';
import { resolve } from 'path';
import { PrismaClient } from '@cadence/db';
import { Queue, Worker, type Job } from 'bullmq';
import Redis from 'ioredis';
import nodemailer, { type Transporter } from 'nodemailer';
import { purgeAccounts, purgeTrash } from './purge';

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

async function main(): Promise<void> {
  if (!DATABASE_URL) throw new Error('DATABASE_URL is required');
  const runOnce = process.argv.includes('--once');
  const prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
  const transport = buildTransport();
  const connection = new Redis(REDIS_URL, { maxRetriesPerRequest: null });

  if (runOnce) {
    // Chạy Maintenance một lần (dùng để kiểm chứng purge thủ công / cron ngoài)
    const trash = await purgeTrash(prisma);
    const accounts = await purgeAccounts(prisma, ACCOUNT_PURGE_DAYS);
    log('info', 'maintenance.once', { ...trash, purgedAccounts: accounts });
    await prisma.$disconnect();
    connection.disconnect();
    return;
  }

  // 1) Worker gửi email qua SMTP (job do API đẩy vào queue `email`)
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

  // 2) Worker bảo trì định kỳ: dọn thùng rác + token hết hạn + tài khoản chờ xóa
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
      log('warn', 'maintenance.unknown_job', { name: job.name });
      return null;
    },
    { connection, concurrency: 1 },
  );
  maintenanceWorker.on('failed', (job, err) => log('error', 'maintenance.failed', { jobId: job?.id, name: job?.name, error: err.message }));

  const maintenanceQueue = new Queue('maintenance', { connection });
  await maintenanceQueue.add('trash-purge', {}, { jobId: 'trash-purge-repeat', repeat: { pattern: '0 * * * *' }, removeOnComplete: 50, removeOnFail: 50 });
  await maintenanceQueue.add('account-purge', {}, { jobId: 'account-purge-repeat', repeat: { pattern: '30 2 * * *' }, removeOnComplete: 50, removeOnFail: 50 });

  log('info', 'worker.started', { queues: ['email', 'maintenance'], schedules: ['trash-purge hourly', 'account-purge daily 02:30'] });

  const shutdown = async (signal: string) => {
    log('info', 'worker.shutdown', { signal });
    await emailWorker.close().catch(() => undefined);
    await maintenanceWorker.close().catch(() => undefined);
    await maintenanceQueue.close().catch(() => undefined);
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