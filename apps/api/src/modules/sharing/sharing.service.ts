import { Injectable } from '@nestjs/common';
import { Prisma } from '@cadence/db';
import argon2 from 'argon2';
import {
  type AddMemberInput,
  type CreateShareLinkInput,
  type ResourcePathType,
  type TransferOwnershipInput,
  type UpdateMemberInput,
  type UpdateShareLinkInput,
} from '@cadence/shared';
import { PrismaService } from '../../infra/prisma.service';
import { PermissionService } from '../rbac/permission.service';
import { AuditService } from '../../infra/audit.service';
import { MailService, maskEmail } from '../../infra/mail.service';
import { NotificationsService } from '../notifications/notifications.service';
import { CollabService } from '../collab/collab.service';
import { SettingsService } from '../../infra/settings.service';
import { ApiError } from '../../common/api-error';
import { decodeCursor, encodeCursor } from '../../common/pagination';
import type { Actor, ActorMeta } from '../../common/actor';
import { decryptGcm, encryptGcm, randomToken, sha256hex } from '../../common/crypto';
import { hashPassword } from '../auth/auth.service';
import { cfg } from '../../config';

const TYPE_MAP: Record<ResourcePathType, 'folder' | 'note' | 'calendar'> = {
  folders: 'folder',
  notes: 'note',
  calendars: 'calendar',
};
const COL: Record<ResourcePathType, 'folder_id' | 'note_id' | 'calendar_id'> = {
  folders: 'folder_id',
  notes: 'note_id',
  calendars: 'calendar_id',
};

export function internalTypeOf(type: ResourcePathType): 'folder' | 'note' | 'calendar' {
  return TYPE_MAP[type];
}
export function arcColumnOf(type: ResourcePathType): 'folder_id' | 'note_id' | 'calendar_id' {
  return COL[type];
}

function shareLinkDto(r: {
  id: string;
  permission: string;
  password_hash: string | null;
  allow_attachment_download: boolean;
  expires_at: Date | null;
  is_revoked: boolean;
  revoked_at: Date | null;
  access_count: string | number;
  last_accessed_at: Date | null;
  created_by: string;
  created_at: Date;
  updated_at: Date;
}) {
  return {
    id: r.id,
    permission: r.permission,
    hasPassword: r.password_hash !== null,
    allowAttachmentDownload: r.allow_attachment_download,
    expiresAt: r.expires_at ? r.expires_at.toISOString() : null,
    isRevoked: r.is_revoked,
    revokedAt: r.revoked_at ? r.revoked_at.toISOString() : null,
    accessCount: Number(r.access_count),
    lastAccessedAt: r.last_accessed_at ? r.last_accessed_at.toISOString() : null,
    createdBy: r.created_by,
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
  };
}

function inviteDto(r: {
  id: string;
  email: string;
  role: string;
  status: string;
  expires_at: Date;
  resend_count: number;
  last_sent_at: Date | null;
  accepted_at: Date | null;
  created_at: Date;
}) {
  return {
    id: r.id,
    email: r.email,
    role: r.role,
    status: r.status,
    expiresAt: r.expires_at.toISOString(),
    resendCount: r.resend_count,
    lastSentAt: r.last_sent_at ? r.last_sent_at.toISOString() : null,
    acceptedAt: r.accepted_at ? r.accepted_at.toISOString() : null,
    createdAt: r.created_at.toISOString(),
  };
}

@Injectable()
export class SharingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly perms: PermissionService,
    private readonly audit: AuditService,
    private readonly mail: MailService,
    private readonly notifications: NotificationsService,
    private readonly settings: SettingsService,
    private readonly collab: CollabService,
  ) {}

  // ------------------------------------------------------------------ helpers
  private async loadResource(type: ResourcePathType, id: string): Promise<{ owner_id: string; name: string; deleted_at: Date | null } | null> {
    const rows =
      type === 'folders'
        ? await this.prisma.$queryRaw<Array<{ owner_id: string; name: string; deleted_at: Date | null }>>`
            SELECT owner_id, name, deleted_at FROM folders WHERE id = ${id}::uuid LIMIT 1`
        : type === 'notes'
          ? await this.prisma.$queryRaw<Array<{ owner_id: string; name: string; deleted_at: Date | null }>>`
              SELECT owner_id, title AS name, deleted_at FROM notes WHERE id = ${id}::uuid LIMIT 1`
          : await this.prisma.$queryRaw<Array<{ owner_id: string; name: string; deleted_at: Date | null }>>`
              SELECT owner_id, name, deleted_at FROM calendars WHERE id = ${id}::uuid LIMIT 1`;
    return rows[0] ?? null;
  }

  private async requireAccess(actor: Actor, type: ResourcePathType, id: string, action: Parameters<PermissionService['assertAccess']>[3]) {
    return this.perms.assertAccess(actor.id, internalTypeOf(type), id, action, actor.sessionId);
  }

  private resourceUrl(type: ResourcePathType, id: string): string {
    if (type === 'notes') return `/notes/${id}`;
    if (type === 'folders') return `/notes?folder=${id}`;
    return '/calendar';
  }

  private async actorName(userId: string, fallback = 'Ai đó'): Promise<string> {
    const u = await this.prisma.user.findUnique({ where: { id: userId }, select: { display_name: true } });
    return u?.display_name ?? fallback;
  }

  // ------------------------------------------------------------------ members
  async listMembers(actor: Actor, type: ResourcePathType, id: string, query: { cursor?: string; limit: number }) {
    await this.requireAccess(actor, type, id, 'manage_members');
    const resource = await this.loadResource(type, id);
    if (!resource) throw ApiError.notFound();
    const col = Prisma.raw(arcColumnOf(type));
    const cur = decodeCursor<{ t: string; id: string }>(query.cursor);
    const cursorCond = cur
      ? Prisma.sql`AND (m.created_at, m.id) < (${new Date(cur.t)}::timestamptz, ${cur.id}::uuid)`
      : Prisma.empty;
    const rows = await this.prisma.$queryRaw<
      Array<{
        id: string; user_id: string; role: string; created_at: Date; updated_at: Date;
        display_name: string; email: string | null; granted_by_name: string | null;
      }>
    >`
      SELECT m.id, m.user_id, m.role::text AS role, m.created_at, m.updated_at,
             u.display_name, u.email, g.display_name AS granted_by_name
      FROM resource_members m
      JOIN users u ON u.id = m.user_id
      LEFT JOIN users g ON g.id = m.granted_by
      WHERE m.${col} = ${id}::uuid ${cursorCond}
      ORDER BY m.created_at ASC, m.id ASC
      LIMIT ${query.limit + 1}`;
    const hasMore = rows.length > query.limit;
    const page = hasMore ? rows.slice(0, query.limit) : rows;
    const items: Array<Record<string, unknown>> = [];
    if (!cur) {
      const owner = await this.prisma.user.findUnique({
        where: { id: resource.owner_id },
        select: { id: true, display_name: true, email: true },
      });
      const ownerHasRow = page.some((r) => r.user_id === resource.owner_id && r.role === 'OWNER');
      if (owner && !ownerHasRow) {
        items.push({
          id: null,
          userId: owner.id,
          displayName: owner.display_name,
          email: owner.email,
          role: 'OWNER',
          isOwner: true,
          isDirectOwner: true,
          grantedBy: null,
          createdAt: null,
          updatedAt: null,
        });
      }
    }
    for (const r of page) {
      items.push({
        id: r.id,
        userId: r.user_id,
        displayName: r.display_name,
        email: r.email,
        role: r.role,
        isOwner: r.role === 'OWNER',
        isDirectOwner: false,
        grantedBy: r.granted_by_name,
        createdAt: r.created_at.toISOString(),
        updatedAt: r.updated_at.toISOString(),
      });
    }
    const last = page[page.length - 1];
    return { items, nextCursor: hasMore && last ? encodeCursor({ t: last.created_at.toISOString(), id: last.id }) : null };
  }

  async addMember(actor: Actor, type: ResourcePathType, id: string, input: AddMemberInput, meta: ActorMeta) {
    await this.requireAccess(actor, type, id, 'manage_members');
    const resource = await this.loadResource(type, id);
    if (!resource) throw ApiError.notFound();
    if (resource.deleted_at) throw ApiError.conflict('INVALID_STATE');
    const col = arcColumnOf(type);
    const colRaw = Prisma.raw(col);
    const email = input.email.toLowerCase();
    const target = await this.prisma.user.findFirst({
      where: { email, deleted_at: null },
      select: { id: true, display_name: true, email: true },
    });

    if (target) {
      if (target.id === resource.owner_id) throw ApiError.conflict('ALREADY_MEMBER');
      const existing = await this.prisma.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM resource_members WHERE ${colRaw} = ${id}::uuid AND user_id = ${target.id}::uuid LIMIT 1`;
      if (existing.length > 0) throw ApiError.conflict('ALREADY_MEMBER');
      try {
        const inserted = await this.prisma.$queryRaw<Array<{ id: string; created_at: Date; updated_at: Date }>>`
          INSERT INTO resource_members (${colRaw}, user_id, role, granted_by)
          VALUES (${id}::uuid, ${target.id}::uuid, ${input.role}::resource_role, ${actor.id}::uuid)
          RETURNING id, created_at, updated_at`;
      const row = inserted[0];
        await this.notifications.notify({
          userId: target.id,
          type: 'ACCESS_CHANGED',
          title: `${await this.actorName(actor.id)} đã chia sẻ "${resource.name}" với bạn`,
          body: `Bạn được cấp quyền ${input.role} trên ${TYPE_MAP[type] === 'folder' ? 'thư mục' : TYPE_MAP[type] === 'note' ? 'ghi chú' : 'lịch'} "${resource.name}".`,
          data: { resourceType: internalTypeOf(type), resourceId: id, role: input.role },
          url: this.resourceUrl(type, id),
        });
        await this.audit.log({
          actorId: actor.id, actorRole: actor.role, action: 'resource.member_add', resourceType: internalTypeOf(type),
          resourceId: id, targetUserId: target.id, changes: { userId: target.id, email, role: input.role }, ...meta,
        });
        await this.collab.publishRecheck();
        return {
          member: {
            id: row.id, userId: target.id, displayName: target.display_name, email: target.email,
            role: input.role, isOwner: false, isDirectOwner: false, grantedBy: await this.actorName(actor.id),
            createdAt: row.created_at.toISOString(), updatedAt: row.updated_at.toISOString(),
          },
        };
      } catch (err) {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw ApiError.conflict('ALREADY_MEMBER');
        throw err;
      }
    }

    // Email chưa có tài khoản → tạo lời mời pending 7 ngày
    const pending = await this.prisma.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM invites WHERE ${colRaw} = ${id}::uuid AND email = ${email}::citext AND status = 'PENDING'::invite_status LIMIT 1`;
    if (pending.length > 0) throw ApiError.conflict('INVITE_PENDING');
    const rawToken = randomToken(32);
    const expiresAt = new Date(Date.now() + 7 * 86_400_000);
    let invite: { id: string; created_at: Date };
    try {
      const rows = await this.prisma.$queryRaw<Array<{ id: string; created_at: Date }>>`
        INSERT INTO invites (${colRaw}, email, role, token_hash, invited_by, expires_at, status, last_sent_at)
        VALUES (${id}::uuid, ${email}::citext, ${input.role}::resource_role, ${sha256hex(rawToken)}, ${actor.id}::uuid, ${expiresAt}, 'PENDING'::invite_status, now())
        RETURNING id, created_at`;
      invite = rows[0];
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw ApiError.conflict('INVITE_PENDING');
      throw err;
    }
    const link = `${cfg.publicWebUrl.replace(/\/+$/, '')}/invites/${rawToken}`;
    const roleLabel = input.role;
    const typeLabel = TYPE_MAP[type] === 'folder' ? 'thư mục' : TYPE_MAP[type] === 'note' ? 'ghi chú' : 'lịch';
    try {
      await this.mail.send({
        to: email,
        subject: `Lời mời tham gia "${resource.name}" trên Cadence`,
        text: `${await this.actorName(actor.id)} mời bạn tham gia ${typeLabel} "${resource.name}" với quyền ${roleLabel}.\n\nChấp nhận lời mời (hết hạn sau 7 ngày):\n${link}\n\nNếu bạn chưa có tài khoản, hãy đăng ký bằng chính email này và xác thực email trước khi chấp nhận.`,
        html: `<p>Xin chào,</p><p><strong>${await this.actorName(actor.id)}</strong> mời bạn tham gia ${typeLabel} <strong>${resource.name}</strong> với quyền <strong>${roleLabel}</strong>.</p><p><a href="${link}">Chấp nhận lời mời</a> (hết hạn sau 7 ngày).</p><p>Nếu bạn chưa có tài khoản, hãy đăng ký bằng chính email này và xác thực email trước khi chấp nhận.</p>`,
      });
    } catch {
      // Gửi mail lỗi không làm hỏng việc tạo lời mời
    }
    await this.audit.log({
      actorId: actor.id, actorRole: actor.role, action: 'invite.create', resourceType: 'invite', resourceId: invite.id,
      changes: { email, role: input.role, resourceType: internalTypeOf(type), resourceId: id, expiresAt: expiresAt.toISOString() }, ...meta,
    });
    return {
      invitation: {
        id: invite.id, email, role: input.role, status: 'PENDING', expiresAt: expiresAt.toISOString(),
        resendCount: 0, lastSentAt: new Date().toISOString(), acceptedAt: null, createdAt: invite.created_at.toISOString(),
      },
    };
  }

  async updateMember(actor: Actor, type: ResourcePathType, id: string, memberId: string, input: UpdateMemberInput, meta: ActorMeta) {
    await this.requireAccess(actor, type, id, 'manage_members');
    const colRaw = Prisma.raw(arcColumnOf(type));
    const rows = await this.prisma.$queryRaw<Array<{ id: string; user_id: string; role: string }>>`
      SELECT id, user_id, role::text AS role FROM resource_members WHERE id = ${memberId}::uuid AND ${colRaw} = ${id}::uuid LIMIT 1`;
    const member = rows[0];
    if (!member) throw ApiError.notFound();
    if (member.role === 'OWNER') throw ApiError.unprocessable('CANNOT_CHANGE_OWNER');
    const resource = await this.loadResource(type, id);
    if (!resource) throw ApiError.notFound();
    await this.prisma.$executeRaw`
      UPDATE resource_members SET role = ${input.role}::resource_role, updated_at = now() WHERE id = ${memberId}::uuid`;
    await this.notifications.notify({
      userId: member.user_id,
      type: 'ACCESS_CHANGED',
      title: `Quyền truy cập "${resource.name}" của bạn đã thay đổi`,
      body: `Vai trò mới của bạn là ${input.role} (trước đó: ${member.role}).`,
      data: { resourceType: internalTypeOf(type), resourceId: id, role: input.role, previousRole: member.role },
      url: this.resourceUrl(type, id),
    });
    await this.audit.log({
      actorId: actor.id, actorRole: actor.role, action: 'resource.member_update', resourceType: internalTypeOf(type),
      resourceId: id, targetUserId: member.user_id, changes: { before: { role: member.role }, after: { role: input.role } }, ...meta,
    });
    await this.collab.publishRecheck();
    return { ok: true, memberId, role: input.role };
  }

  async removeMember(actor: Actor, type: ResourcePathType, id: string, memberId: string, meta: ActorMeta) {
    await this.requireAccess(actor, type, id, 'manage_members');
    const colRaw = Prisma.raw(arcColumnOf(type));
    const rows = await this.prisma.$queryRaw<Array<{ id: string; user_id: string; role: string }>>`
      SELECT id, user_id, role::text AS role FROM resource_members WHERE id = ${memberId}::uuid AND ${colRaw} = ${id}::uuid LIMIT 1`;
    const member = rows[0];
    if (!member) throw ApiError.notFound();
    if (member.role === 'OWNER') throw ApiError.unprocessable('CANNOT_CHANGE_OWNER');
    const resource = await this.loadResource(type, id);
    await this.prisma.$executeRaw`DELETE FROM resource_members WHERE id = ${memberId}::uuid`;
    if (resource) {
      await this.notifications.notify({
        userId: member.user_id,
        type: 'ACCESS_CHANGED',
        title: `Bạn đã bị xoá khỏi "${resource.name}"`,
        body: `${await this.actorName(actor.id)} đã thu hồi quyền truy cập của bạn.`,
        data: { resourceType: internalTypeOf(type), resourceId: id },
      });
      await this.audit.log({
        actorId: actor.id, actorRole: actor.role, action: 'resource.member_remove', resourceType: internalTypeOf(type),
        resourceId: id, targetUserId: member.user_id, changes: { userId: member.user_id, previousRole: member.role }, ...meta,
      });
    }
    await this.collab.publishRecheck();
    return { ok: true };
  }

  async mentionableUsers(actor: Actor, type: ResourcePathType, id: string, query: { q?: string; cursor?: string; limit: number }) {
    const access = await this.requireAccess(actor, type, id, 'view');
    const resource = await this.loadResource(type, id);
    if (!resource) throw ApiError.notFound();
    const userIds = new Set<string>([resource.owner_id]);

    if (type === 'folders' || type === 'notes') {
      const startFolder = type === 'folders' ? id : (await this.prisma.note.findUnique({ where: { id }, select: { folder_id: true } }))?.folder_id ?? null;
      const chain = await this.perms.getAncestorIds(startFolder);
      for (const fid of chain) {
        const f = await this.prisma.folder.findUnique({ where: { id: fid }, select: { owner_id: true } });
        if (f) userIds.add(f.owner_id);
        const members = await this.prisma.$queryRaw<Array<{ user_id: string }>>`SELECT user_id FROM resource_members WHERE folder_id = ${fid}::uuid`;
        for (const m of members) userIds.add(m.user_id);
      }
      if (type === 'notes') {
        const members = await this.prisma.$queryRaw<Array<{ user_id: string }>>`SELECT user_id FROM resource_members WHERE note_id = ${id}::uuid`;
        for (const m of members) userIds.add(m.user_id);
      }
    } else {
      const members = await this.prisma.$queryRaw<Array<{ user_id: string }>>`SELECT user_id FROM resource_members WHERE calendar_id = ${id}::uuid`;
      for (const m of members) userIds.add(m.user_id);
    }
    void access;
    const users = await this.prisma.user.findMany({
      where: { id: { in: [...userIds] }, deleted_at: null },
      select: { id: true, display_name: true, email: true, avatar_key: true },
      orderBy: { display_name: 'asc' },
    });
    const q = query.q?.trim().toLowerCase();
    const filtered = q
      ? users.filter((u) => u.display_name.toLowerCase().includes(q) || (u.email ?? '').toLowerCase().includes(q))
      : users;
    // Cursor đơn giản: base64url(JSON {o: offset})
    const cur = decodeCursor<{ o: number }>(query.cursor);
    const offset = cur && typeof cur.o === 'number' && cur.o >= 0 ? Math.floor(cur.o) : 0;
    const page = filtered.slice(offset, offset + query.limit);
    const nextOffset = offset + page.length;
    return {
      items: page.map((u) => ({ id: u.id, displayName: u.display_name, email: u.email, avatarKey: u.avatar_key })),
      nextCursor: nextOffset < filtered.length ? encodeCursor({ o: nextOffset }) : null,
    };
  }

  async activity(actor: Actor, type: ResourcePathType, id: string, query: { cursor?: string; limit: number }) {
    const access = await this.requireAccess(actor, type, id, 'view');
    const cur = decodeCursor<{ t: string; id: string }>(query.cursor);
    const rType = internalTypeOf(type);
    const cursorCond = cur
      ? Prisma.sql`AND (a.created_at, a.id) < (${new Date(cur.t)}::timestamptz, ${cur.id}::uuid)`
      : Prisma.empty;
    const rows = await this.prisma.$queryRaw<
      Array<{
        id: string; action: string; actor_id: string | null; actor_name: string | null; changes: unknown; created_at: Date;
      }>
    >`
      SELECT a.id, a.action, a.actor_id, u.display_name AS actor_name, a.changes, a.created_at
      FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_id
      WHERE a.resource_type = ${rType} AND a.resource_id = ${id}::uuid ${cursorCond}
      ORDER BY a.created_at DESC, a.id DESC
      LIMIT ${query.limit + 1}`;
    const hasMore = rows.length > query.limit;
    const page = hasMore ? rows.slice(0, query.limit) : rows;
    const canSeeChanges = access.role === 'OWNER';
    const last = page[page.length - 1];
    return {
      items: page.map((r) => ({
        id: r.id,
        action: r.action,
        actor: r.actor_id ? { id: r.actor_id, displayName: r.actor_name ?? null } : null,
        changes: canSeeChanges ? r.changes : null,
        createdAt: r.created_at.toISOString(),
      })),
      nextCursor: hasMore && last ? encodeCursor({ t: last.created_at.toISOString(), id: last.id }) : null,
    };
  }

  async sharedWithMe(actor: Actor, query: { cursor?: string; limit: number }) {
    const cur = decodeCursor<{ t: string; id: string }>(query.cursor);
    const cursorCond = cur
      ? Prisma.sql`AND (m.created_at, m.id) < (${new Date(cur.t)}::timestamptz, ${cur.id}::uuid)`
      : Prisma.empty;
    const rows = await this.prisma.$queryRaw<
      Array<{
        mid: string; role: string; shared_at: Date; kind: string; rid: string; name: string | null; owner_id: string;
        owner_name: string | null; is_locked: boolean | null; updated_at: Date;
      }>
    >`
      SELECT * FROM (
        SELECT m.id AS mid, m.role::text AS role, m.created_at AS shared_at, 'folder' AS kind, f.id AS rid, f.name AS name,
               f.owner_id, u.display_name AS owner_name, NULL::boolean AS is_locked, f.updated_at
        FROM resource_members m JOIN folders f ON f.id = m.folder_id JOIN users u ON u.id = f.owner_id
        WHERE m.user_id = ${actor.id}::uuid AND f.deleted_at IS NULL
        UNION ALL
        SELECT m.id, m.role::text, m.created_at, 'note', n.id, n.title, n.owner_id, u.display_name, n.is_locked, n.updated_at
        FROM resource_members m JOIN notes n ON n.id = m.note_id JOIN users u ON u.id = n.owner_id
        WHERE m.user_id = ${actor.id}::uuid AND n.deleted_at IS NULL
        UNION ALL
        SELECT m.id, m.role::text, m.created_at, 'calendar', c.id, c.name, c.owner_id, u.display_name, NULL::boolean, c.updated_at
        FROM resource_members m JOIN calendars c ON c.id = m.calendar_id JOIN users u ON u.id = c.owner_id
        WHERE m.user_id = ${actor.id}::uuid AND c.deleted_at IS NULL
      ) x
      WHERE NOT (x.kind <> 'note' AND x.owner_id = ${actor.id}::uuid)
        ${cur ? Prisma.sql`AND (x.shared_at, x.mid) < (${new Date(cur.t)}::timestamptz, ${cur.id}::uuid)` : Prisma.empty}
      ORDER BY x.shared_at DESC, x.mid DESC
      LIMIT ${query.limit + 1}`;
    void cursorCond;
    const hasMore = rows.length > query.limit;
    const page = hasMore ? rows.slice(0, query.limit) : rows;
    const last = page[page.length - 1];
    return {
      items: page.map((r) => ({
        memberId: r.mid,
        type: r.kind,
        id: r.rid,
        name: r.kind === 'note' && r.is_locked ? null : r.name,
        role: r.role,
        owner: { id: r.owner_id, displayName: r.owner_name },
        sharedAt: r.shared_at.toISOString(),
        updatedAt: r.updated_at.toISOString(),
      })),
      nextCursor: hasMore && last ? encodeCursor({ t: last.shared_at.toISOString(), id: last.mid }) : null,
    };
  }

  // ------------------------------------------------------------------ transfer ownership
  async transferOwnership(actor: Actor, type: ResourcePathType, id: string, input: TransferOwnershipInput, meta: ActorMeta) {
    await this.requireAccess(actor, type, id, 'transfer_ownership');
    const resource = await this.loadResource(type, id);
    if (!resource) throw ApiError.notFound();
    if (resource.deleted_at) throw ApiError.conflict('INVALID_STATE');
    const target = await this.prisma.user.findUnique({
      where: { id: input.userId },
      select: { id: true, display_name: true, email: true, deleted_at: true, status: true },
    });
    if (!target || target.deleted_at) throw ApiError.unprocessable('TARGET_NOT_MEMBER');
    if (target.id === actor.id) throw ApiError.unprocessable('INVALID_STATE', null, 'Không thể chuyển quyền sở hữu cho chính mình.');
    const targetMember = await this.prisma.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM resource_members WHERE ${Prisma.raw(arcColumnOf(type))} = ${id}::uuid AND user_id = ${target.id}::uuid LIMIT 1`;
    if (targetMember.length === 0) throw ApiError.unprocessable('TARGET_NOT_MEMBER');

    const oldOwnerId = resource.owner_id;
    await this.prisma.$transaction(async (tx) => {
      if (type === 'notes') {
        await tx.$executeRaw`UPDATE notes SET owner_id = ${target.id}::uuid, updated_at = now() WHERE id = ${id}::uuid`;
        await tx.$executeRaw`
          DELETE FROM resource_members WHERE note_id = ${id}::uuid AND user_id IN (${oldOwnerId}::uuid, ${target.id}::uuid)`;
        await tx.$executeRaw`
          INSERT INTO resource_members (note_id, user_id, role, granted_by) VALUES (${id}::uuid, ${target.id}::uuid, 'OWNER', ${actor.id}::uuid)`;
        if (input.oldOwnerAction === 'EDITOR') {
          await tx.$executeRaw`
            INSERT INTO resource_members (note_id, user_id, role, granted_by) VALUES (${id}::uuid, ${oldOwnerId}::uuid, 'EDITOR', ${actor.id}::uuid)`;
        }
        return;
      }
      if (type === 'calendars') {
        // Mỗi user chỉ có tối đa 1 calendar mặc định: nếu người nhận đã có default, bỏ default cũ của họ
        // để calendar vừa chuyển (is_default=true) trở thành default mới, tránh vi phạm calendars_default_uidx.
        await tx.$executeRaw`
          UPDATE calendars SET is_default = false, updated_at = now()
          WHERE owner_id = ${target.id}::uuid AND is_default = true AND id <> ${id}::uuid AND deleted_at IS NULL`;
        await tx.$executeRaw`UPDATE calendars SET owner_id = ${target.id}::uuid, updated_at = now() WHERE id = ${id}::uuid`;
        await tx.$executeRaw`
          DELETE FROM resource_members WHERE calendar_id = ${id}::uuid AND user_id IN (${oldOwnerId}::uuid, ${target.id}::uuid)`;
        await tx.$executeRaw`
          INSERT INTO resource_members (calendar_id, user_id, role, granted_by) VALUES (${id}::uuid, ${target.id}::uuid, 'OWNER', ${actor.id}::uuid)`;
        if (input.oldOwnerAction === 'EDITOR') {
          await tx.$executeRaw`
            INSERT INTO resource_members (calendar_id, user_id, role, granted_by) VALUES (${id}::uuid, ${oldOwnerId}::uuid, 'EDITOR', ${actor.id}::uuid)`;
        }
        return;
      }
      // Folder: chuyển sở hữu cả cây con đang thuộc oldOwner sang target
      const subtree = await tx.$queryRaw<Array<{ id: string }>>`
        WITH RECURSIVE sub AS (
          SELECT id FROM folders WHERE id = ${id}::uuid
          UNION ALL
          SELECT f.id FROM folders f JOIN sub ON f.parent_id = sub.id
        )
        SELECT id FROM sub`;
      const folderIds = subtree.map((s) => s.id);
      await tx.$executeRaw`
        UPDATE folders SET owner_id = ${target.id}::uuid, updated_at = now()
        WHERE id = ANY(${folderIds}::uuid[]) AND owner_id = ${oldOwnerId}::uuid`;
      await tx.$executeRaw`
        UPDATE notes SET owner_id = ${target.id}::uuid, updated_at = now()
        WHERE folder_id = ANY(${folderIds}::uuid[]) AND owner_id = ${oldOwnerId}::uuid`;
      // Gỡ mọi grant trực tiếp của oldOwner/target trong cây con để tránh trùng & tránh quyền cũ còn sót
      await tx.$executeRaw`
        DELETE FROM resource_members
        WHERE user_id IN (${oldOwnerId}::uuid, ${target.id}::uuid)
          AND (
            folder_id = ANY(${folderIds}::uuid[])
            OR note_id IN (SELECT id FROM notes WHERE folder_id = ANY(${folderIds}::uuid[]))
          )`;
      await tx.$executeRaw`
        INSERT INTO resource_members (folder_id, user_id, role, granted_by) VALUES (${id}::uuid, ${target.id}::uuid, 'OWNER', ${actor.id}::uuid)`;
      if (input.oldOwnerAction === 'EDITOR') {
        await tx.$executeRaw`
          INSERT INTO resource_members (folder_id, user_id, role, granted_by) VALUES (${id}::uuid, ${oldOwnerId}::uuid, 'EDITOR', ${actor.id}::uuid)`;
      }
    });

    const actorLabel = await this.actorName(actor.id);
    await this.notifications.notify({
      userId: target.id,
      type: 'ACCESS_CHANGED',
      title: `Bạn trở thành chủ sở hữu "${resource.name}"`,
      body: `${actorLabel} đã chuyển quyền sở hữu cho bạn.`,
      data: { resourceType: internalTypeOf(type), resourceId: id, role: 'OWNER' },
      url: this.resourceUrl(type, id),
    });
    if (oldOwnerId !== actor.id) {
      await this.notifications.notify({
        userId: oldOwnerId,
        type: 'ACCESS_CHANGED',
        title: `Quyền sở hữu "${resource.name}" đã được chuyển`,
        body: input.oldOwnerAction === 'EDITOR' ? 'Bạn được giữ quyền EDITOR.' : 'Bạn không còn quyền truy cập tài nguyên này.',
        data: { resourceType: internalTypeOf(type), resourceId: id, role: input.oldOwnerAction === 'EDITOR' ? 'EDITOR' : null },
      });
    }
    await this.audit.log({
      actorId: actor.id, actorRole: actor.role, action: 'resource.transfer_ownership', resourceType: internalTypeOf(type),
      resourceId: id, targetUserId: target.id,
      changes: { fromOwnerId: oldOwnerId, toOwnerId: target.id, oldOwnerAction: input.oldOwnerAction }, ...meta,
    });
    await this.collab.publishRecheck();
    return {
      ok: true as const,
      resourceType: internalTypeOf(type),
      resourceId: id,
      newOwner: { id: target.id, displayName: target.display_name, email: target.email },
      oldOwnerRole: input.oldOwnerAction,
    };
  }

  // ------------------------------------------------------------------ invites (management + public accept)
  async listInvites(actor: Actor, type: ResourcePathType, id: string) {
    await this.requireAccess(actor, type, id, 'manage_members');
    const col = Prisma.raw(arcColumnOf(type));
    const rows = await this.prisma.$queryRaw<
      Array<{ id: string; email: string; role: string; status: string; expires_at: Date; resend_count: number; last_sent_at: Date | null; accepted_at: Date | null; created_at: Date }>
    >`
      SELECT id, email, role::text AS role, status::text AS status, expires_at, resend_count, last_sent_at, accepted_at, created_at
      FROM invites WHERE ${col} = ${id}::uuid ORDER BY created_at DESC LIMIT 100`;
    return { items: rows.map(inviteDto) };
  }

  private async loadInviteWithAccess(actor: Actor, inviteId: string) {
    const rows = await this.prisma.$queryRaw<
      Array<{ id: string; email: string; role: string; status: string; expires_at: Date; token_hash: string; invited_by: string; folder_id: string | null; note_id: string | null; calendar_id: string | null; resend_count: number }>
    >`
      SELECT id, email, role::text AS role, status::text AS status, expires_at, token_hash, invited_by, folder_id, note_id, calendar_id, resend_count
      FROM invites WHERE id = ${inviteId}::uuid LIMIT 1`;
    const invite = rows[0];
    if (!invite) throw ApiError.notFound();
    const typeKey: ResourcePathType | null = invite.folder_id ? 'folders' : invite.note_id ? 'notes' : invite.calendar_id ? 'calendars' : null;
    const resourceId = invite.folder_id ?? invite.note_id ?? invite.calendar_id;
    if (!typeKey || !resourceId) throw ApiError.notFound();
    const access = await this.perms.getAccess(actor.id, internalTypeOf(typeKey), resourceId, actor.sessionId);
    if (!access) throw ApiError.notFound();
    this.perms.assertAction(actor.id, 'manage_members', access);
    return { invite, typeKey, resourceId };
  }

  async resendInvite(actor: Actor, inviteId: string, meta: ActorMeta) {
    const { invite, typeKey, resourceId } = await this.loadInviteWithAccess(actor, inviteId);
    if (invite.status !== 'PENDING') throw ApiError.conflict('INVITE_NOT_PENDING');
    const rawToken = randomToken(32);
    const expiresAt = new Date(Date.now() + 7 * 86_400_000);
    await this.prisma.$executeRaw`
      UPDATE invites SET token_hash = ${sha256hex(rawToken)}, expires_at = ${expiresAt}, resend_count = resend_count + 1,
        last_sent_at = now(), updated_at = now() WHERE id = ${inviteId}::uuid`;
    const resource = await this.loadResource(typeKey, resourceId);
    const link = `${cfg.publicWebUrl.replace(/\/+$/, '')}/invites/${rawToken}`;
    if (resource) {
      try {
        await this.mail.send({
          to: invite.email,
          subject: `Lời mời tham gia "${resource.name}" trên Cadence`,
          text: `${await this.actorName(actor.id)} mời bạn tham gia "${resource.name}" với quyền ${invite.role}.\n\nChấp nhận lời mời (hết hạn sau 7 ngày):\n${link}`,
          html: `<p><strong>${await this.actorName(actor.id)}</strong> mời bạn tham gia <strong>${resource.name}</strong> với quyền <strong>${invite.role}</strong>.</p><p><a href="${link}">Chấp nhận lời mời</a> (hết hạn sau 7 ngày).</p>`,
        });
      } catch {
        /* best effort */
      }
    }
    await this.audit.log({
      actorId: actor.id, actorRole: actor.role, action: 'invite.resend', resourceType: 'invite', resourceId: inviteId,
      changes: { email: invite.email, expiresAt: expiresAt.toISOString() }, ...meta,
    });
    return { ok: true as const, expiresAt: expiresAt.toISOString() };
  }

  async revokeInvite(actor: Actor, inviteId: string, meta: ActorMeta) {
    const { invite } = await this.loadInviteWithAccess(actor, inviteId);
    if (invite.status !== 'PENDING') throw ApiError.conflict('INVITE_NOT_PENDING');
    await this.prisma.$executeRaw`UPDATE invites SET status = 'REVOKED'::invite_status, updated_at = now() WHERE id = ${inviteId}::uuid`;
    await this.audit.log({
      actorId: actor.id, actorRole: actor.role, action: 'invite.revoke', resourceType: 'invite', resourceId: inviteId,
      changes: { email: invite.email }, ...meta,
    });
    return { ok: true as const };
  }

  async getInvitePreview(token: string) {
    const rows = await this.prisma.$queryRaw<
      Array<{ id: string; email: string; role: string; status: string; expires_at: Date; folder_id: string | null; note_id: string | null; calendar_id: string | null; invited_by: string }>
    >`
      SELECT id, email, role::text AS role, status::text AS status, expires_at, folder_id, note_id, calendar_id, invited_by
      FROM invites WHERE token_hash = ${sha256hex(token)} LIMIT 1`;
    const invite = rows[0];
    if (!invite) throw ApiError.notFound();
    if (invite.status === 'PENDING' && invite.expires_at.getTime() <= Date.now()) {
      await this.prisma.$executeRaw`UPDATE invites SET status = 'EXPIRED'::invite_status, updated_at = now() WHERE id = ${invite.id}::uuid AND status = 'PENDING'::invite_status`;
      throw ApiError.notFound();
    }
    if (invite.status !== 'PENDING') throw ApiError.notFound();
    const typeKey: ResourcePathType = invite.folder_id ? 'folders' : invite.note_id ? 'notes' : 'calendars';
    const resourceId = (invite.folder_id ?? invite.note_id ?? invite.calendar_id)!;
    const resource = await this.loadResource(typeKey, resourceId);
    if (!resource || resource.deleted_at) throw ApiError.notFound();
    const inviter = await this.prisma.user.findUnique({ where: { id: invite.invited_by }, select: { display_name: true } });
    return {
      resourceType: internalTypeOf(typeKey),
      resourceName: resource.name,
      role: invite.role,
      email: maskEmail(invite.email),
      invitedBy: inviter?.display_name ?? null,
      expiresAt: invite.expires_at.toISOString(),
      status: 'PENDING',
    };
  }

  async acceptInvite(actor: Actor, token: string, meta: ActorMeta) {
    const rows = await this.prisma.$queryRaw<
      Array<{ id: string; email: string; role: string; status: string; expires_at: Date; folder_id: string | null; note_id: string | null; calendar_id: string | null; invited_by: string }>
    >`
      SELECT id, email, role::text AS role, status::text AS status, expires_at, folder_id, note_id, calendar_id, invited_by
      FROM invites WHERE token_hash = ${sha256hex(token)} LIMIT 1`;
    const invite = rows[0];
    if (!invite) throw ApiError.notFound();
    if (invite.status === 'PENDING' && invite.expires_at.getTime() <= Date.now()) {
      await this.prisma.$executeRaw`UPDATE invites SET status = 'EXPIRED'::invite_status, updated_at = now() WHERE id = ${invite.id}::uuid AND status = 'PENDING'::invite_status`;
      throw ApiError.notFound();
    }
    if (invite.status !== 'PENDING') throw ApiError.notFound();

    const user = await this.prisma.user.findUnique({
      where: { id: actor.id },
      select: { id: true, email: true, display_name: true, email_verified_at: true, deleted_at: true },
    });
    if (!user || user.deleted_at) throw ApiError.unauthenticated();
    if (!user.email || user.email.toLowerCase() !== invite.email.toLowerCase()) {
      throw ApiError.forbidden('EMAIL_MISMATCH');
    }
    if (!user.email_verified_at) throw ApiError.forbidden('EMAIL_NOT_VERIFIED');

    const typeKey: ResourcePathType = invite.folder_id ? 'folders' : invite.note_id ? 'notes' : 'calendars';
    const resourceId = (invite.folder_id ?? invite.note_id ?? invite.calendar_id)!;
    const resource = await this.loadResource(typeKey, resourceId);
    if (!resource || resource.deleted_at) throw ApiError.notFound();
    const colRaw = Prisma.raw(arcColumnOf(typeKey));

    const accepted = await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.$executeRaw`
        UPDATE invites SET status = 'ACCEPTED'::invite_status, accepted_at = now(), accepted_by = ${user.id}::uuid, updated_at = now()
        WHERE id = ${invite.id}::uuid AND status = 'PENDING'::invite_status`;
      if (claimed === 0) return false;
      await tx.$executeRaw`
        INSERT INTO resource_members (${colRaw}, user_id, role, granted_by)
        VALUES (${resourceId}::uuid, ${user.id}::uuid, ${invite.role}::resource_role, ${invite.invited_by}::uuid)
        ON CONFLICT DO NOTHING`;
      return true;
    });
    if (!accepted) throw ApiError.notFound();

    await this.notifications.notify({
      userId: invite.invited_by,
      type: 'ACCESS_CHANGED',
      title: `${user.display_name} đã chấp nhận lời mời vào "${resource.name}"`,
      body: `Quyền của họ: ${invite.role}.`,
      data: { resourceType: internalTypeOf(typeKey), resourceId, userId: user.id, role: invite.role },
      url: this.resourceUrl(typeKey, resourceId),
    });
    await this.audit.log({
      actorId: user.id, actorRole: actor.role, action: 'invite.accept', resourceType: 'invite', resourceId: invite.id,
      targetUserId: user.id, changes: { inviteId: invite.id, resourceType: internalTypeOf(typeKey), resourceId, role: invite.role }, ...meta,
    });
    await this.collab.publishRecheck();
    return { ok: true as const, resourceType: internalTypeOf(typeKey), resourceId, role: invite.role };
  }

  // ------------------------------------------------------------------ share links (owner management)
  private assertShareableType(type: ResourcePathType, permission?: 'VIEW' | 'COMMENT' | 'EDIT'): void {
    // Calendar công khai chỉ hỗ trợ quyền xem (VIEW); bình luận/sửa qua link công khai chỉ dành cho note/folder.
    if (type === 'calendars' && permission !== undefined && permission !== 'VIEW') {
      throw ApiError.unprocessable('INVALID_STATE', null, 'Link công khai cho lịch chỉ hỗ trợ quyền xem (VIEW).');
    }
  }

  async listShareLinks(actor: Actor, type: ResourcePathType, id: string) {
    await this.requireAccess(actor, type, id, 'manage_share_links');
    const col = Prisma.raw(arcColumnOf(type));
    const rows = await this.prisma.$queryRaw<Parameters<typeof shareLinkDto>[0][]>`
      SELECT id, permission::text AS permission, password_hash, allow_attachment_download, expires_at, is_revoked, revoked_at,
             access_count, last_accessed_at, created_by, created_at, updated_at
      FROM share_links WHERE ${col} = ${id}::uuid ORDER BY created_at DESC LIMIT 50`;
    return { items: rows.map(shareLinkDto) };
  }

  async createShareLink(actor: Actor, type: ResourcePathType, id: string, input: CreateShareLinkInput, meta: ActorMeta) {
    await this.requireAccess(actor, type, id, 'manage_share_links');
    this.assertShareableType(type, input.permission);
    const resource = await this.loadResource(type, id);
    if (!resource) throw ApiError.notFound();
    if (resource.deleted_at) throw ApiError.conflict('INVALID_STATE');
    const enabled = await this.settings.get<boolean>('public_share_links_enabled');
    if (!enabled) throw ApiError.forbidden('PUBLIC_LINKS_DISABLED');
    const col = arcColumnOf(type);
    const colRaw = Prisma.raw(col);
    const active = await this.prisma.$queryRaw<Array<{ id: string; expires_at: Date | null }>>`
      SELECT id, expires_at FROM share_links WHERE ${colRaw} = ${id}::uuid AND is_revoked = false`;
    const nowMs = Date.now();
    // Còn link chưa thu hồi và chưa hết hạn → không cho tạo link mới; link đã hết hạn được tự động thu hồi để thay thế.
    if (active.some((l) => !l.expires_at || l.expires_at.getTime() > nowMs)) throw ApiError.conflict('SHARE_LINK_EXISTS');
    if (active.length > 0) {
      await this.prisma.$executeRaw`
        UPDATE share_links SET is_revoked = true, revoked_at = now(), updated_at = now()
        WHERE ${colRaw} = ${id}::uuid AND is_revoked = false AND expires_at IS NOT NULL AND expires_at <= now()`;
    }

    const token = randomToken(32);
    const enc = encryptGcm(token, cfg.encryptionKey);
    const passwordHash = input.password ? await hashPassword(input.password) : null;
    const expiresAt = input.expiresAt ? new Date(input.expiresAt) : null;
    let row: Parameters<typeof shareLinkDto>[0];
    try {
      const rows = await this.prisma.$queryRaw<Parameters<typeof shareLinkDto>[0][]>`
        INSERT INTO share_links (${colRaw}, token_hash, token_ciphertext, token_iv, token_tag, permission, password_hash, allow_attachment_download, expires_at, created_by)
        VALUES (${id}::uuid, ${sha256hex(token)}, ${enc.ciphertext}, ${enc.iv}, ${enc.tag}, ${input.permission}::share_permission, ${passwordHash},
                ${type === 'calendars' ? false : (input.allowAttachmentDownload ?? false)}, ${expiresAt}, ${actor.id}::uuid)
        RETURNING id, permission::text AS permission, password_hash, allow_attachment_download, expires_at, is_revoked, revoked_at,
                  access_count, last_accessed_at, created_by, created_at, updated_at`;
      row = rows[0];
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw ApiError.conflict('SHARE_LINK_EXISTS');
      throw err;
    }
    await this.audit.log({
      actorId: actor.id, actorRole: actor.role, action: 'share_link.create', resourceType: 'share_link', resourceId: row.id,
      changes: { resourceType: internalTypeOf(type), resourceId: id, permission: input.permission, hasPassword: passwordHash !== null, expiresAt: expiresAt?.toISOString() ?? null },
      ...meta,
    });
    const url = `${cfg.publicWebUrl.replace(/\/+$/, '')}/s/${token}`;
    return { ...shareLinkDto(row), token, url };
  }

  private async loadShareLinkWithAccess(actor: Actor, linkId: string) {
    const rows = await this.prisma.$queryRaw<
      Array<Parameters<typeof shareLinkDto>[0] & { folder_id: string | null; note_id: string | null; calendar_id: string | null }>
    >`
      SELECT id, folder_id, note_id, calendar_id, permission::text AS permission, password_hash, allow_attachment_download, expires_at,
             is_revoked, revoked_at, access_count, last_accessed_at, created_by, created_at, updated_at
      FROM share_links WHERE id = ${linkId}::uuid LIMIT 1`;
    const link = rows[0];
    if (!link) throw ApiError.notFound();
    const typeKey: ResourcePathType = link.folder_id ? 'folders' : link.note_id ? 'notes' : link.calendar_id ? 'calendars' : 'notes';
    const resourceId = (link.folder_id ?? link.note_id ?? link.calendar_id)!;
    const access = await this.perms.getAccess(actor.id, internalTypeOf(typeKey), resourceId, actor.sessionId);
    if (!access) throw ApiError.notFound();
    this.perms.assertAction(actor.id, 'manage_share_links', access);
    return { link, typeKey, resourceId };
  }

  async updateShareLink(actor: Actor, linkId: string, input: UpdateShareLinkInput, meta: ActorMeta) {
    const { link, typeKey, resourceId } = await this.loadShareLinkWithAccess(actor, linkId);
    if (link.is_revoked) throw ApiError.conflict('INVALID_STATE');
    if (input.expiresAt !== undefined && input.expiresAt !== null && new Date(input.expiresAt).getTime() <= Date.now()) {
      throw ApiError.badRequest('VALIDATION_ERROR', { issues: [{ path: 'expiresAt', message: 'expiresAt must be in the future' }] });
    }
    const newPermission = input.permission ?? link.permission;
    this.assertShareableType(typeKey, newPermission as 'VIEW' | 'COMMENT' | 'EDIT');
    let newPasswordHash = link.password_hash;
    if (input.password !== undefined) {
      newPasswordHash = input.password === null ? null : await hashPassword(input.password);
    }
    const newExpires = input.expiresAt !== undefined ? (input.expiresAt === null ? null : new Date(input.expiresAt)) : link.expires_at;
    const newAllow = typeKey === 'calendars' ? false : input.allowAttachmentDownload !== undefined ? input.allowAttachmentDownload : link.allow_attachment_download;
    const rows = await this.prisma.$queryRaw<Parameters<typeof shareLinkDto>[0][]>`
      UPDATE share_links SET permission = ${newPermission}::share_permission, password_hash = ${newPasswordHash},
        expires_at = ${newExpires}, allow_attachment_download = ${newAllow}, updated_at = now()
      WHERE id = ${linkId}::uuid
      RETURNING id, permission::text AS permission, password_hash, allow_attachment_download, expires_at, is_revoked, revoked_at,
                access_count, last_accessed_at, created_by, created_at, updated_at`;
    await this.audit.log({
      actorId: actor.id, actorRole: actor.role, action: 'share_link.update', resourceType: 'share_link', resourceId: linkId,
      changes: {
        resourceType: internalTypeOf(typeKey), resourceId,
        before: { permission: link.permission, hasPassword: link.password_hash !== null, expiresAt: link.expires_at?.toISOString() ?? null, allowAttachmentDownload: link.allow_attachment_download },
        after: { permission: newPermission, hasPassword: newPasswordHash !== null, expiresAt: newExpires?.toISOString() ?? null, allowAttachmentDownload: newAllow },
      },
      ...meta,
    });
    return shareLinkDto(rows[0]);
  }

  async revokeShareLink(actor: Actor, linkId: string, meta: ActorMeta) {
    const { link, typeKey, resourceId } = await this.loadShareLinkWithAccess(actor, linkId);
    if (link.is_revoked) return { ok: true as const };
    await this.prisma.$executeRaw`UPDATE share_links SET is_revoked = true, revoked_at = now(), updated_at = now() WHERE id = ${linkId}::uuid`;
    await this.audit.log({
      actorId: actor.id, actorRole: actor.role, action: 'share_link.revoke', resourceType: 'share_link', resourceId: linkId,
      changes: { resourceType: internalTypeOf(typeKey), resourceId }, ...meta,
    });
    return { ok: true as const };
  }

  async revealShareLink(actor: Actor, linkId: string, meta: ActorMeta) {
    const { link, typeKey, resourceId } = await this.loadShareLinkWithAccess(actor, linkId);
    if (link.is_revoked) throw ApiError.conflict('INVALID_STATE');
    const rows = await this.prisma.$queryRaw<Array<{ token_ciphertext: Buffer; token_iv: Buffer; token_tag: Buffer }>>`
      SELECT token_ciphertext, token_iv, token_tag FROM share_links WHERE id = ${linkId}::uuid LIMIT 1`;
    const token = decryptGcm({ ciphertext: rows[0].token_ciphertext, iv: rows[0].token_iv, tag: rows[0].token_tag }, cfg.encryptionKey);
    await this.audit.log({
      actorId: actor.id, actorRole: actor.role, action: 'share_link.reveal', resourceType: 'share_link', resourceId: linkId,
      changes: { resourceType: internalTypeOf(typeKey), resourceId }, ...meta,
    });
    return { token, url: `${cfg.publicWebUrl.replace(/\/+$/, '')}/s/${token}` };
  }
}