import { Injectable, Logger } from '@nestjs/common';
import type { GlobalRole } from '@cadence/shared';
import { normalizeIp } from '../common/crypto';
import { PrismaService } from './prisma.service';

export interface AuditInput {
  actorId?: string | null;
  actorRole?: GlobalRole | null;
  action: string;
  resourceType?: string | null;
  resourceId?: string | null;
  targetUserId?: string | null;
  changes?: unknown;
  ip?: string | null;
  userAgent?: string | null;
  requestId?: string | null;
}

const SECRET_KEY = /(password|passwd|token|secret|hash|otp|pin|authorization|cookie|csrf|credential)/i;

export function redactSecrets(value: unknown, depth = 0): unknown {
  if (depth > 6) return '***';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return value.length > 1000 ? `${value.slice(0, 1000)}…` : value;
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) return value.slice(0, 200).map((v) => redactSecrets(v, depth + 1));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SECRET_KEY.test(k) ? '***' : redactSecrets(v, depth + 1);
    }
    return out;
  }
  return String(value);
}

@Injectable()
export class AuditService {
  private readonly logger = new Logger('Audit');

  constructor(private readonly prisma: PrismaService) {}

  /** Ghi audit log append-only; best-effort để không làm hỏng luồng nghiệp vụ nếu ghi log lỗi. */
  async log(input: AuditInput): Promise<void> {
    try {
      await this.prisma.auditLog.create({
        data: {
          actor_id: input.actorId ?? null,
          actor_role: input.actorRole ?? null,
          action: input.action,
          resource_type: input.resourceType ?? null,
          resource_id: input.resourceId ?? null,
          target_user_id: input.targetUserId ?? null,
          changes: redactSecrets(input.changes ?? {}) as object,
          ip_address: normalizeIp(input.ip),
          user_agent: input.userAgent ? input.userAgent.slice(0, 500) : null,
          request_id: input.requestId ?? null,
        },
      });
    } catch (err) {
      this.logger.error(`audit write failed action=${input.action}: ${(err as Error).message}`);
    }
  }
}