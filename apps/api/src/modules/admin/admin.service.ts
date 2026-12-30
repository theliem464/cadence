import { Injectable } from '@nestjs/common';
import { Prisma } from '@cadence/db';
import type { GlobalRole } from '@cadence/shared';
import { PrismaService } from '../../infra/prisma.service';
import { SessionService } from '../auth/session.service';
import { AuthService } from '../auth/auth.service';
import { AuditService } from '../../infra/audit.service';
import { SettingsService } from '../../infra/settings.service';
import { ApiError } from '../../common/api-error';
import { decodeCursor, encodeCursor } from '../../common/pagination';
import { toCsv } from '../../common/csv';
import type { Actor, ActorMeta } from '../../common/actor';
import { toPublicUser, type UserRow } from '../users/user.mapper';

interface AuditFilters {
  actorId?: string;
  action?: string;
  resourceType?: string;
  resourceId?: string;
  targetUserId?: string;
  from?: string;
  to?: string;
}

function auditWhere(f: AuditFilters): Prisma.AuditLogWhereInput {
  const where: Prisma.AuditLogWhereInput = {};
  if (f.actorId) where.actor_id = f.actorId;
  if (f.action) where.action = { contains: f.action, mode: 'insensitive' };
  if (f.resourceType) where.resource_type = f.resourceType;
  if (f.resourceId) where.resource_id = f.resourceId;
  if (f.targetUserId) where.target_user_id = f.targetUserId;
  if (f.from || f.to) {
    where.created_at = {
      ...(f.from ? { gte: new Date(f.from) } : {}),
      ...(f.to ? { lte: new Date(f.to) } : {}),
    };
  }
  return where;
}

@Injectable()
export class AdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sessions: SessionService,
    private readonly auth: AuthService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
  ) {}

  // ------------------------------------------------------------------ dashboard
  async dashboard() {
    const since = new Date(Date.now() - 30 * 86_400_000);
    const [totalUsers, activeUsers, lockedUsers, newUsers, notes, events, bookingRows, storage, auditToday] = await Promise.all([
      this.prisma.user.count({ where: { deleted_at: null } }),
      this.prisma.user.count({ where: { status: 'ACTIVE', deleted_at: null } }),
      this.prisma.user.count({ where: { status: 'LOCKED', deleted_at: null } }),
      this.prisma.user.count({ where: { created_at: { gte: since }, deleted_at: null } }),
      this.prisma.note.count({ where: { deleted_at: null } }),
      this.prisma.event.count({ where: { deleted_at: null } }),
      this.prisma.$queryRaw<Array<{ count: number }>>`SELECT count(*)::int AS count FROM bookings`,
      this.prisma.user.aggregate({ _sum: { storage_used_bytes: true, storage_quota_bytes: true } }),
      this.prisma.auditLog.count({ where: { created_at: { gte: new Date(Date.now() - 86_400_000) } } }),
    ]);
    return {
      users: { total: totalUsers, active: activeUsers, locked: lockedUsers, newLast30Days: newUsers },
      notes: { total: notes },
      events: { total: events },
      bookings: { total: bookingRows[0]?.count ?? 0 },
      storage: {
        usedBytes: Number(storage._sum.storage_used_bytes ?? 0n),
        quotaBytes: Number(storage._sum.storage_quota_bytes ?? 0n),
      },
      auditEventsLast24h: auditToday,
    };
  }

  // ------------------------------------------------------------------ users
  private assertCanManage(actor: Actor, target: { global_role: GlobalRole }): void {
    if (target.global_role === 'USER') return;
    if (target.global_role === 'ADMIN' && actor.role === 'SUPER_ADMIN') return;
    if (target.global_role === 'SUPER_ADMIN' && actor.role === 'SUPER_ADMIN') return;
    throw ApiError.forbidden();
  }

  async listUsers(query: { q?: string; status?: string; role?: string; cursor?: string; limit: number }) {
    const cur = decodeCursor<{ t: string; id: string }>(query.cursor);
    const where: Prisma.UserWhereInput = { deleted_at: null };
    if (query.q) {
      where.OR = [
        { email: { contains: query.q, mode: 'insensitive' } },
        { display_name: { contains: query.q, mode: 'insensitive' } },
      ];
    }
    if (query.status) where.status = query.status as never;
    if (query.role) where.global_role = query.role as never;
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
    const rows = await this.prisma.user.findMany({
      where,
      orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
    });
    const hasMore = rows.length > query.limit;
    const items = hasMore ? rows.slice(0, query.limit) : rows;
    const last = items[items.length - 1];
    return {
      items: items.map((u) => toPublicUser(u)),
      nextCursor: hasMore && last ? encodeCursor({ t: last.created_at.toISOString(), id: last.id }) : null,
    };
  }

  async getUser(id: string) {
    const user = await this.prisma.user.findFirst({ where: { id, deleted_at: null } });
    if (!user) throw ApiError.notFound();
    const [activeSessions] = await Promise.all([
      this.prisma.session.count({ where: { user_id: id, revoked_at: null, expires_at: { gt: new Date() } } }),
    ]);
    return { user: toPublicUser(user), meta: { activeSessions } };
  }

  async createUser(actor: Actor, input: { email: string; displayName: string; role: GlobalRole }, meta: ActorMeta) {
    if (input.role !== 'USER' && actor.role !== 'SUPER_ADMIN') {
      throw ApiError.forbidden();
    }
    const email = input.email.toLowerCase();
    const existing = await this.prisma.user.findUnique({ where: { email } });
    if (existing) throw ApiError.conflict('EMAIL_TAKEN');
    const quota = await this.settings.get<number>('default_storage_quota_bytes');

    let created: UserRow & { id: string };
    try {
      created = await this.prisma.$transaction(async (tx) => {
        const user = await tx.user.create({
          data: {
            email,
            display_name: input.displayName,
            global_role: input.role,
            storage_quota_bytes: BigInt(quota),
          },
        });
        await tx.userPreference.create({ data: { user_id: user.id } });
        await tx.calendar.create({ data: { owner_id: user.id, name: 'Cá nhân', is_default: true } });
        return user;
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw ApiError.conflict('EMAIL_TAKEN');
      }
      throw err;
    }
    await this.audit.log({
      actorId: actor.id,
      actorRole: actor.role,
      action: 'admin.user_create',
      resourceType: 'user',
      resourceId: created.id,
      targetUserId: created.id,
      changes: { email: created.email, displayName: created.display_name, role: created.global_role },
      ...meta,
    });
    // Gửi email để user tự đặt mật khẩu (không bao giờ trả hay ghi log mật khẩu)
    let emailSent = false;
    if (created.email) {
      try {
        await this.auth.sendAdminPasswordLink(created.id, created.email, created.display_name);
        emailSent = true;
      } catch {
        emailSent = false;
      }
    }
    return { user: toPublicUser(created), emailSent };
  }

  async sendPasswordResetLink(actor: Actor, id: string, meta: ActorMeta) {
    const target = await this.prisma.user.findFirst({ where: { id, deleted_at: null } });
    if (!target) throw ApiError.notFound();
    this.assertCanManage(actor, target);
    if (!target.email || target.status !== 'ACTIVE') throw ApiError.unprocessable('INVALID_STATE');
    await this.auth.createPasswordResetTokenAndSend(target.id, target.email, target.display_name);
    await this.audit.log({
      actorId: actor.id,
      actorRole: actor.role,
      action: 'admin.password_reset_link',
      resourceType: 'user',
      resourceId: id,
      targetUserId: id,
      ...meta,
    });
    return { ok: true as const };
  }

  async updateUser(actor: Actor, id: string, input: { displayName?: string; status?: 'ACTIVE' | 'LOCKED' | 'DISABLED' }, meta: ActorMeta) {
    const target = await this.prisma.user.findFirst({ where: { id, deleted_at: null } });
    if (!target) throw ApiError.notFound();
    this.assertCanManage(actor, target);
    if (id === actor.id && input.status && input.status !== 'ACTIVE') {
      throw ApiError.unprocessable('INVALID_STATE', null, 'Bạn không thể tự khóa hoặc tự vô hiệu hóa tài khoản của mình.');
    }
    const updated = await this.prisma.user.update({
      where: { id },
      data: {
        ...(input.displayName !== undefined ? { display_name: input.displayName } : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
      },
    });
    if (input.status && input.status !== 'ACTIVE') {
      await this.sessions.revokeAllForUser(id, 'admin_status_change');
    }
    await this.audit.log({
      actorId: actor.id,
      actorRole: actor.role,
      action: 'admin.user_update',
      resourceType: 'user',
      resourceId: id,
      targetUserId: id,
      changes: {
        before: { displayName: target.display_name, status: target.status },
        after: { displayName: updated.display_name, status: updated.status },
      },
      ...meta,
    });
    return { user: toPublicUser(updated) };
  }

  async lockUser(actor: Actor, id: string, reason: string | undefined, meta: ActorMeta) {
    const target = await this.prisma.user.findFirst({ where: { id, deleted_at: null } });
    if (!target) throw ApiError.notFound();
    this.assertCanManage(actor, target);
    if (id === actor.id) throw ApiError.unprocessable('INVALID_STATE', null, 'Bạn không thể tự khóa tài khoản của mình.');
    if (target.global_role === 'SUPER_ADMIN') {
      const superAdmins = await this.prisma.user.count({ where: { global_role: 'SUPER_ADMIN', status: 'ACTIVE', deleted_at: null } });
      if (superAdmins <= 1) throw ApiError.unprocessable('LAST_SUPER_ADMIN');
    }
    const updated = await this.prisma.user.update({ where: { id }, data: { status: 'LOCKED' } });
    const revoked = await this.sessions.revokeAllForUser(id, 'admin_lock');
    await this.audit.log({
      actorId: actor.id,
      actorRole: actor.role,
      action: 'admin.user_lock',
      resourceType: 'user',
      resourceId: id,
      targetUserId: id,
      changes: { reason: reason ?? null, revokedSessions: revoked },
      ...meta,
    });
    return { user: toPublicUser(updated), revokedSessions: revoked };
  }

  async unlockUser(actor: Actor, id: string, meta: ActorMeta) {
    const target = await this.prisma.user.findFirst({ where: { id, deleted_at: null } });
    if (!target) throw ApiError.notFound();
    this.assertCanManage(actor, target);
    const updated = await this.prisma.user.update({ where: { id }, data: { status: 'ACTIVE' } });
    await this.audit.log({
      actorId: actor.id,
      actorRole: actor.role,
      action: 'admin.user_unlock',
      resourceType: 'user',
      resourceId: id,
      targetUserId: id,
      ...meta,
    });
    return { user: toPublicUser(updated) };
  }

  async revokeUserSessions(actor: Actor, id: string, meta: ActorMeta) {
    const target = await this.prisma.user.findFirst({ where: { id, deleted_at: null } });
    if (!target) throw ApiError.notFound();
    this.assertCanManage(actor, target);
    const revoked = await this.sessions.revokeAllForUser(id, 'admin_revoke');
    await this.audit.log({
      actorId: actor.id,
      actorRole: actor.role,
      action: 'admin.user_sessions_revoke',
      resourceType: 'user',
      resourceId: id,
      targetUserId: id,
      changes: { revoked },
      ...meta,
    });
    return { revoked };
  }

  async setQuota(actor: Actor, id: string, storageQuotaBytes: number, meta: ActorMeta) {
    const target = await this.prisma.user.findFirst({ where: { id, deleted_at: null } });
    if (!target) throw ApiError.notFound();
    this.assertCanManage(actor, target);
    if (BigInt(storageQuotaBytes) < target.storage_used_bytes) {
      throw ApiError.unprocessable('QUOTA_BELOW_USAGE', { storageUsedBytes: Number(target.storage_used_bytes) });
    }
    const updated = await this.prisma.user.update({
      where: { id },
      data: { storage_quota_bytes: BigInt(storageQuotaBytes) },
    });
    await this.audit.log({
      actorId: actor.id,
      actorRole: actor.role,
      action: 'admin.user_quota_update',
      resourceType: 'user',
      resourceId: id,
      targetUserId: id,
      changes: { before: Number(target.storage_quota_bytes), after: storageQuotaBytes },
      ...meta,
    });
    return { user: toPublicUser(updated) };
  }

  async setRole(actor: Actor, id: string, role: GlobalRole, meta: ActorMeta) {
    if (actor.role !== 'SUPER_ADMIN') throw ApiError.forbidden();
    const target = await this.prisma.user.findFirst({ where: { id, deleted_at: null } });
    if (!target) throw ApiError.notFound();
    if (target.global_role === role) return { user: toPublicUser(target), changed: false };

    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('cadence:super_admin_guard'))`;
      if (target.global_role === 'SUPER_ADMIN' && role !== 'SUPER_ADMIN') {
        const superAdmins = await tx.user.count({ where: { global_role: 'SUPER_ADMIN', status: 'ACTIVE', deleted_at: null } });
        if (superAdmins <= 1) throw ApiError.unprocessable('LAST_SUPER_ADMIN');
      }
      await tx.user.update({ where: { id }, data: { global_role: role } });
    });
    // Đổi role → thu hồi phiên để quyền mới có hiệu lực ngay
    await this.sessions.revokeAllForUser(id, 'admin_role_change');
    const updated = await this.prisma.user.findUniqueOrThrow({ where: { id } });
    await this.audit.log({
      actorId: actor.id,
      actorRole: actor.role,
      action: 'admin.user_role_change',
      resourceType: 'user',
      resourceId: id,
      targetUserId: id,
      changes: { before: { role: target.global_role }, after: { role: updated.global_role } },
      ...meta,
    });
    return { user: toPublicUser(updated), changed: true };
  }

  // ------------------------------------------------------------------ audit logs
  private mapAuditRow(
    row: {
      id: string; actor_id: string | null; actor_role: GlobalRole | null; action: string; resource_type: string | null;
      resource_id: string | null; target_user_id: string | null; changes: unknown; ip_address: string | null;
      user_agent: string | null; request_id: string | null; created_at: Date;
    },
    actors: Map<string, { email: string | null; display_name: string }>,
  ) {
    return {
      id: row.id,
      actorId: row.actor_id,
      actorEmail: row.actor_id ? actors.get(row.actor_id)?.email ?? null : null,
      actorRole: row.actor_role,
      action: row.action,
      resourceType: row.resource_type,
      resourceId: row.resource_id,
      targetUserId: row.target_user_id,
      targetEmail: row.target_user_id ? actors.get(row.target_user_id)?.email ?? null : null,
      changes: row.changes,
      ipAddress: row.ip_address,
      userAgent: row.user_agent,
      requestId: row.request_id,
      createdAt: row.created_at.toISOString(),
    };
  }

  private async actorMap(rows: Array<{ actor_id: string | null; target_user_id: string | null }>) {
    const ids = Array.from(new Set(rows.flatMap((r) => [r.actor_id, r.target_user_id]).filter((v): v is string => Boolean(v))));
    const users = ids.length
      ? await this.prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, email: true, display_name: true } })
      : [];
    return new Map(users.map((u) => [u.id, u]));
  }

  private validateAuditRange(f: AuditFilters): void {
    if (f.from && f.to && new Date(f.from).getTime() >= new Date(f.to).getTime()) {
      throw ApiError.unprocessable('INVALID_RANGE');
    }
  }

  async listAuditLogs(query: AuditFilters & { cursor?: string; limit: number }) {
    this.validateAuditRange(query);
    const cur = decodeCursor<{ t: string; id: string }>(query.cursor);
    const base = auditWhere(query);
    const where: Prisma.AuditLogWhereInput = cur
      ? {
          AND: [
            base,
            {
              OR: [
                { created_at: { lt: new Date(cur.t) } },
                { created_at: new Date(cur.t), id: { lt: cur.id } },
              ],
            },
          ],
        }
      : base;
    const rows = await this.prisma.auditLog.findMany({
      where,
      orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
    });
    const hasMore = rows.length > query.limit;
    const page = hasMore ? rows.slice(0, query.limit) : rows;
    const actors = await this.actorMap(page);
    const last = page[page.length - 1];
    return {
      items: page.map((r) => this.mapAuditRow(r, actors)),
      nextCursor: hasMore && last ? encodeCursor({ t: last.created_at.toISOString(), id: last.id }) : null,
    };
  }

  async logAuditExport(actor: Actor, query: AuditFilters, meta: ActorMeta) {
    await this.audit.log({
      actorId: actor.id,
      actorRole: actor.role,
      action: 'audit.export_csv',
      resourceType: 'audit_log',
      changes: { filters: query, exportedAt: new Date().toISOString() },
      ...meta,
    });
  }

  async exportAuditLogsCsv(query: AuditFilters): Promise<{ csv: string; filename: string }> {
    this.validateAuditRange(query);
    const rows = await this.prisma.auditLog.findMany({
      where: auditWhere(query),
      orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
      take: 10_000,
    });
    const actors = await this.actorMap(rows);
    const header = [
      'created_at', 'actor_email', 'actor_role', 'action', 'resource_type', 'resource_id',
      'target_user_email', 'ip_address', 'request_id', 'changes',
    ];
    const body = rows.map((r) => [
      r.created_at.toISOString(),
      r.actor_id ? actors.get(r.actor_id)?.email ?? '' : '',
      r.actor_role ?? '',
      r.action,
      r.resource_type ?? '',
      r.resource_id ?? '',
      r.target_user_id ? actors.get(r.target_user_id)?.email ?? '' : '',
      r.ip_address ?? '',
      r.request_id ?? '',
      JSON.stringify(r.changes ?? {}),
    ]);
    // toCsv đã chống CSV injection cho từng ô (prefix ' trước = + - @ tab CR + quote đầy đủ)
    return { csv: toCsv(header, body), filename: `audit-logs-${new Date().toISOString().slice(0, 10)}.csv` };
  }
}