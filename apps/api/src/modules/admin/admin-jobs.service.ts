import { Injectable } from '@nestjs/common';
import { Queue, type ConnectionOptions } from 'bullmq';
import type { GlobalRole } from '@cadence/shared';
import type { ActorMeta } from '../../common/actor';
import { ApiError } from '../../common/api-error';
import { cfg } from '../../config';
import { AuditService } from '../../infra/audit.service';

const QUEUE_NAMES = ['email', 'maintenance'] as const;
type QueueName = (typeof QUEUE_NAMES)[number];

function isQueueName(value: string): value is QueueName {
  return (QUEUE_NAMES as readonly string[]).includes(value);
}

function redisConnection(): ConnectionOptions {
  const u = new URL(cfg.redisUrl);
  const db = u.pathname && u.pathname.length > 1 ? Number(u.pathname.slice(1)) : 0;
  return {
    host: u.hostname,
    port: Number(u.port || 6379),
    ...(u.username ? { username: decodeURIComponent(u.username) } : {}),
    ...(u.password ? { password: decodeURIComponent(u.password) } : {}),
    ...(Number.isFinite(db) && db > 0 ? { db } : {}),
  };
}

/**
 * Quản trị hàng đợi BullMQ (Phase 3): xem số lượng job theo trạng thái + danh sách job lỗi + thử lại.
 * Chỉ đọc metadata job (không trả dữ liệu job để tránh lộ nội dung email/PII).
 */
@Injectable()
export class AdminJobsService {
  constructor(private readonly audit: AuditService) {}

  private async withQueue<T>(name: QueueName, fn: (queue: Queue) => Promise<T>): Promise<T> {
    const queue = new Queue(name, { connection: redisConnection() });
    try {
      return await fn(queue);
    } finally {
      await queue.close().catch(() => undefined);
    }
  }

  async overview() {
    const queues = [];
    for (const name of QUEUE_NAMES) {
      const data = await this.withQueue(name, async (q) => {
        const counts = await q.getJobCounts('waiting', 'active', 'completed', 'failed', 'delayed', 'paused');
        const failed = await q.getFailed(0, 19);
        return {
          counts: {
            waiting: counts.waiting ?? 0,
            active: counts.active ?? 0,
            completed: counts.completed ?? 0,
            failed: counts.failed ?? 0,
            delayed: counts.delayed ?? 0,
            paused: counts.paused ?? 0,
          },
          failedJobs: failed.map((job) => ({
            id: String(job.id),
            name: job.name,
            attemptsMade: job.attemptsMade,
            failedReason: job.failedReason ?? null,
            timestamp: job.timestamp ? new Date(job.timestamp).toISOString() : null,
            finishedOn: job.finishedOn ? new Date(job.finishedOn).toISOString() : null,
          })),
        };
      });
      queues.push({ name, ...data });
    }
    return { queues };
  }

  async retry(queueName: string, jobId: string, actor: { id: string; role: GlobalRole }, meta: ActorMeta) {
    if (!isQueueName(queueName)) throw ApiError.notFound();
    if (!/^[A-Za-z0-9:_-]{1,120}$/.test(jobId)) throw ApiError.notFound();
    return this.withQueue(queueName, async (q) => {
      const job = await q.getJob(jobId);
      if (!job) throw ApiError.notFound();
      const state = await job.getState();
      if (state !== 'failed') throw ApiError.conflict('JOB_NOT_FAILED');
      await job.retry('failed');
      await this.audit.log({
        actorId: actor.id,
        actorRole: actor.role,
        action: 'admin.job_retry',
        resourceType: 'job',
        resourceId: null,
        changes: { queue: queueName, jobId, name: job.name },
        ip: meta.ip,
        userAgent: meta.userAgent,
        requestId: meta.requestId,
      });
      return { ok: true as const, queue: queueName, jobId, name: job.name, state: 'waiting' as const };
    });
  }
}
