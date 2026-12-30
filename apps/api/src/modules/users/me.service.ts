import { Injectable } from '@nestjs/common';
import argon2 from 'argon2';
import type { UpdateMeInput, UpdatePreferencesInput } from '@cadence/shared';
import { PrismaService } from '../../infra/prisma.service';
import { AuditService } from '../../infra/audit.service';
import { ApiError } from '../../common/api-error';
import { decodeCursor, pageFromRows } from '../../common/pagination';
import { SessionService, type ClientMeta } from '../auth/session.service';
import { AttachmentsService } from '../attachments/attachments.service';
import { toPublicUser } from './user.mapper';

export interface PreferencesDto {
  timezone: string;
  locale: 'vi' | 'en';
  timeFormat: '12h' | '24h';
  dateFormat: 'DD/MM/YYYY' | 'YYYY-MM-DD';
  weekStart: 'Mon' | 'Sun';
  theme: 'light' | 'dark' | 'system';
  quietHoursStart: string | null;
  quietHoursEnd: string | null;
  defaultReminderOffsets: number[];
}

interface PreferenceRow {
  timezone: string;
  locale: string;
  time_format: string;
  date_format: string;
  week_start: string;
  theme: string;
  quiet_hours_start: Date | null;
  quiet_hours_end: Date | null;
  default_reminder_offsets: unknown;
}

function timeToHHmm(d: Date | null): string | null {
  if (!d) return null;
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}

function toPreferences(p: PreferenceRow): PreferencesDto {
  return {
    timezone: p.timezone,
    locale: (p.locale === 'en' ? 'en' : 'vi'),
    timeFormat: (p.time_format === '12h' ? '12h' : '24h'),
    dateFormat: (p.date_format === 'YYYY-MM-DD' ? 'YYYY-MM-DD' : 'DD/MM/YYYY'),
    weekStart: (p.week_start === 'Sun' ? 'Sun' : 'Mon'),
    theme: (p.theme === 'dark' ? 'dark' : p.theme === 'light' ? 'light' : 'system'),
    quietHoursStart: timeToHHmm(p.quiet_hours_start),
    quietHoursEnd: timeToHHmm(p.quiet_hours_end),
    defaultReminderOffsets: Array.isArray(p.default_reminder_offsets)
      ? (p.default_reminder_offsets as number[])
      : [1440, 60, 15],
  };
}

export interface AuthUserRef {
  id: string;
  role: 'SUPER_ADMIN' | 'ADMIN' | 'USER';
  sessionId: string;
}

@Injectable()
export class MeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
    private readonly attachments: AttachmentsService,
  ) {}

  async getMe(userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user || user.deleted_at) throw ApiError.unauthenticated();
    const prefs = await this.prisma.userPreference.findUnique({ where: { user_id: userId } });
    const totp = await this.prisma.$queryRaw<Array<{ enabled_at: Date | null }>>`
      SELECT enabled_at FROM totp_secrets WHERE user_id = ${userId}::uuid LIMIT 1`;
    const identities = await this.prisma.$queryRaw<
      Array<{ provider: 'GOOGLE' | 'GITHUB' | 'MICROSOFT'; email: string | null; linked_at: Date }>
    >`
      SELECT provider::text AS provider, email::text AS email, linked_at
      FROM auth_identities WHERE user_id = ${userId}::uuid ORDER BY linked_at ASC`;
    const avatarUrl = await this.attachments.avatarUrl(user.avatar_key);
    return {
      user: { ...toPublicUser(user), avatarUrl },
      preferences: prefs ? toPreferences(prefs) : null,
      auth: {
        hasPassword: user.password_hash !== null,
        twoFactorEnabled: Boolean(totp[0]?.enabled_at),
        linkedProviders: identities.map((i) => ({
          provider: i.provider,
          email: i.email,
          linkedAt: new Date(i.linked_at).toISOString(),
        })),
      },
    };
  }

  async updateMe(user: AuthUserRef, input: UpdateMeInput, meta: ClientMeta) {
    const before = await this.prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    if (input.displayName === undefined) return { user: toPublicUser(before) };
    const updated = await this.prisma.user.update({
      where: { id: user.id },
      data: { display_name: input.displayName },
    });
    await this.audit.log({
      actorId: user.id,
      actorRole: user.role,
      action: 'me.update',
      resourceType: 'user',
      resourceId: user.id,
      changes: { displayName: { before: before.display_name, after: updated.display_name } },
      ...meta,
    });
    return { user: toPublicUser(updated) };
  }

  async getPreferences(userId: string): Promise<PreferencesDto> {
    const prefs = await this.prisma.userPreference.findUnique({ where: { user_id: userId } });
    if (!prefs) throw ApiError.notFound();
    return toPreferences(prefs);
  }

  async updatePreferences(user: AuthUserRef, input: UpdatePreferencesInput, meta: ClientMeta): Promise<PreferencesDto> {
    const before = await this.getPreferences(user.id);
    const sets: string[] = [];
    const values: unknown[] = [];
    const add = (column: string, value: unknown, cast = '') => {
      values.push(value);
      sets.push(`${column} = $${values.length}${cast}`);
    };
    if (input.timezone !== undefined) add('timezone', input.timezone);
    if (input.locale !== undefined) add('locale', input.locale);
    if (input.timeFormat !== undefined) add('time_format', input.timeFormat);
    if (input.dateFormat !== undefined) add('date_format', input.dateFormat);
    if (input.weekStart !== undefined) add('week_start', input.weekStart);
    if (input.theme !== undefined) add('theme', input.theme);
    if (input.quietHoursStart !== undefined) add('quiet_hours_start', input.quietHoursStart, '::time');
    if (input.quietHoursEnd !== undefined) add('quiet_hours_end', input.quietHoursEnd, '::time');
    if (input.defaultReminderOffsets !== undefined) {
      values.push(JSON.stringify(input.defaultReminderOffsets));
      sets.push(`default_reminder_offsets = $${values.length}::jsonb`);
    }
    if (sets.length > 0) {
      values.push(user.id);
      const sql = `UPDATE user_preferences SET ${sets.join(', ')}, updated_at = now() WHERE user_id = $${values.length}::uuid`;
      await this.prisma.$executeRawUnsafe(sql, ...values);
      await this.audit.log({
        actorId: user.id,
        actorRole: user.role,
        action: 'me.preferences_update',
        resourceType: 'user_preference',
        resourceId: user.id,
        changes: { before, after: input },
        ...meta,
      });
    }
    return this.getPreferences(user.id);
  }

  async listSessions(userId: string, currentSessionId: string, query: { cursor?: string; limit: number }) {
    const cur = decodeCursor<{ t: string; id: string }>(query.cursor);
    const where: Record<string, unknown> = {
      user_id: userId,
      revoked_at: null,
      expires_at: { gt: new Date() },
      ...(cur
        ? {
            OR: [
              { last_active_at: { lt: new Date(cur.t) } },
              { last_active_at: new Date(cur.t), id: { lt: cur.id } },
            ],
          }
        : {}),
    };
    const rows = await this.prisma.session.findMany({
      where: where as never,
      orderBy: [{ last_active_at: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
    });
    const page = pageFromRows(rows, query.limit, (r) => ({ t: r.last_active_at.toISOString(), id: r.id }));
    return {
      items: page.items.map((s) => ({
        id: s.id,
        deviceName: s.device_name,
        browser: s.browser,
        os: s.os,
        ipAddress: s.ip_address,
        lastActiveAt: s.last_active_at.toISOString(),
        createdAt: s.created_at.toISOString(),
        expiresAt: s.expires_at.toISOString(),
        isCurrent: s.id === currentSessionId,
      })),
      nextCursor: page.nextCursor,
    };
  }

  async revokeSession(user: AuthUserRef, sessionId: string, meta: ClientMeta): Promise<{ ok: true }> {
    const session = await this.prisma.session.findFirst({ where: { id: sessionId, user_id: user.id } });
    if (!session) throw ApiError.notFound();
    if (!session.revoked_at) {
      await this.sessions.revokeSession(session.id, 'user_revoked');
      await this.audit.log({
        actorId: user.id,
        actorRole: user.role,
        action: 'session.revoke',
        resourceType: 'session',
        resourceId: session.id,
        ...meta,
      });
    }
    return { ok: true };
  }

  async revokeOtherSessions(user: AuthUserRef, meta: ClientMeta): Promise<{ revoked: number }> {
    const revoked = await this.sessions.revokeAllForUser(user.id, 'user_revoked_others', user.sessionId);
    await this.audit.log({
      actorId: user.id,
      actorRole: user.role,
      action: 'session.revoke_others',
      resourceType: 'user',
      resourceId: user.id,
      changes: { revoked },
      ...meta,
    });
    return { revoked };
  }

  async listLoginLogs(userId: string, query: { cursor?: string; limit: number }) {
    const cur = decodeCursor<{ t: string; id: string }>(query.cursor);
    const rows = await this.prisma.loginLog.findMany({
      where: {
        user_id: userId,
        ...(cur
          ? {
              OR: [
                { created_at: { lt: new Date(cur.t) } },
                { created_at: new Date(cur.t), id: { lt: cur.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
    });
    const page = pageFromRows(rows, query.limit, (r) => ({ t: r.created_at.toISOString(), id: r.id }));
    return {
      items: page.items.map((l) => ({
        id: l.id,
        method: l.method,
        success: l.success,
        ipAddress: l.ip_address,
        deviceName: l.device_name,
        browser: l.browser,
        os: l.os,
        failureReason: l.failure_reason,
        isNewIp: l.is_new_ip,
        isNewDevice: l.is_new_device,
        createdAt: l.created_at.toISOString(),
      })),
      nextCursor: page.nextCursor,
    };
  }

  /**
   * Xóa tài khoản: bắt buộc chuyển quyền sở hữu tài nguyên đang chia sẻ trước.
   * Nếu còn tài nguyên chia sẻ → 422 OWNERSHIP_TRANSFER_REQUIRED kèm danh sách.
   */
  async deleteAccount(user: AuthUserRef, password: string | undefined, meta: ClientMeta): Promise<{ ok: true }> {
    const dbUser = await this.prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    if (dbUser.password_hash) {
      if (!password) throw ApiError.unauthenticated('REAUTH_REQUIRED');
      const ok = await argon2.verify(dbUser.password_hash, password).catch(() => false);
      if (!ok) throw ApiError.unauthenticated('INVALID_CREDENTIALS');
    }

    const shared = await this.prisma.$queryRaw<Array<{ type: string; id: string; name: string }>>`
      SELECT 'folder' AS type, f.id, f.name FROM folders f
      WHERE f.owner_id = ${user.id}::uuid AND f.deleted_at IS NULL AND (
        EXISTS (SELECT 1 FROM resource_members m WHERE m.folder_id = f.id AND m.user_id <> ${user.id}::uuid)
        OR EXISTS (SELECT 1 FROM share_links sl WHERE sl.folder_id = f.id AND sl.is_revoked = false)
        OR EXISTS (SELECT 1 FROM invites i WHERE i.folder_id = f.id AND i.status = 'PENDING')
        OR EXISTS (SELECT 1 FROM resource_members m JOIN notes n ON n.id = m.note_id WHERE n.folder_id = f.id AND m.user_id <> ${user.id}::uuid)
        OR EXISTS (SELECT 1 FROM share_links sl JOIN notes n ON n.id = sl.note_id WHERE n.folder_id = f.id AND sl.is_revoked = false)
        OR EXISTS (SELECT 1 FROM invites i JOIN notes n ON n.id = i.note_id WHERE n.folder_id = f.id AND i.status = 'PENDING')
      )
      UNION ALL
      SELECT 'note' AS type, n.id, n.title FROM notes n
      WHERE n.owner_id = ${user.id}::uuid AND n.deleted_at IS NULL AND (
        EXISTS (SELECT 1 FROM resource_members m WHERE m.note_id = n.id AND m.user_id <> ${user.id}::uuid)
        OR EXISTS (SELECT 1 FROM share_links sl WHERE sl.note_id = n.id AND sl.is_revoked = false)
        OR EXISTS (SELECT 1 FROM invites i WHERE i.note_id = n.id AND i.status = 'PENDING')
      )
      UNION ALL
      SELECT 'calendar' AS type, c.id, c.name FROM calendars c
      WHERE c.owner_id = ${user.id}::uuid AND c.deleted_at IS NULL AND (
        EXISTS (SELECT 1 FROM resource_members m WHERE m.calendar_id = c.id AND m.user_id <> ${user.id}::uuid)
        OR EXISTS (SELECT 1 FROM share_links sl WHERE sl.calendar_id = c.id AND sl.is_revoked = false)
        OR EXISTS (SELECT 1 FROM invites i WHERE i.calendar_id = c.id AND i.status = 'PENDING')
      )
      LIMIT 100
    `;
    if (shared.length > 0) {
      throw ApiError.unprocessable('OWNERSHIP_TRANSFER_REQUIRED', {
        resources: shared.map((r) => ({ type: r.type, id: r.id, name: r.name })),
      });
    }

    await this.prisma.user.update({
      where: { id: user.id },
      data: {
        status: 'PENDING_DELETION',
        deleted_at: new Date(),
        email: `deleted-${user.id}@deleted.invalid`,
        phone: null,
        password_hash: null,
        display_name: 'Người dùng đã xóa',
        avatar_key: null,
      },
    });
    await this.sessions.revokeAllForUser(user.id, 'account_deleted');
    await this.audit.log({
      actorId: user.id,
      actorRole: user.role,
      action: 'account.delete',
      resourceType: 'user',
      resourceId: user.id,
      targetUserId: user.id,
      ...meta,
    });
    return { ok: true };
  }
}

