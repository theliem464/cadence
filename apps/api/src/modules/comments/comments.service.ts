import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { Prisma } from '@cadence/db';
import {
  can,
  type CreateCommentInput,
  type ListCommentsQuery,
  type UpdateCommentInput,
} from '@cadence/shared';
import { PrismaService } from '../../infra/prisma.service';
import { AuditService } from '../../infra/audit.service';
import { ApiError } from '../../common/api-error';
import { decodeCursor, encodeCursor } from '../../common/pagination';
import { parseOrThrow } from '../../common/zod.pipe';
import { sha256hex } from '../../common/crypto';
import type { Actor, ActorMeta } from '../../common/actor';
import { PermissionService, type AccessInfo } from '../rbac/permission.service';
import { effectiveVisibility } from '../events/event-privacy';
import { NotificationsService } from '../notifications/notifications.service';
import {
  COMMENT_COLUMNS,
  commentPreview,
  parseMentionedUserIds,
  type CommentDto,
  type CommentResourceType,
  type CommentRow,
} from './comment-dto';

/** Danh tính khách từ phiên share-link (không phải user đăng nhập). */
export interface GuestActor {
  guestId: string;
  guestName?: string;
}

interface NoteRow {
  id: string;
  owner_id: string;
  title: string;
  content_text: string;
  deleted_at: Date | null;
}

interface EventRow {
  id: string;
  calendar_id: string;
  created_by: string;
  title: string;
  visibility_override: 'FULL_DETAILS' | 'BUSY_ONLY' | 'PRIVATE' | null;
  deleted_at: Date | null;
}

interface CalendarRow {
  id: string;
  owner_id: string;
  default_visibility: 'FULL_DETAILS' | 'BUSY_ONLY' | 'PRIVATE';
  deleted_at: Date | null;
}

interface ResourceContext {
  resourceType: CommentResourceType;
  resourceId: string;
  access: AccessInfo;
  note: NoteRow | null;
  event: EventRow | null;
  calendar: CalendarRow | null;
}

interface MapOptions {
  resourceType: CommentResourceType;
  resourceId: string;
  viewerId: string | null;
  guestHash?: string | null;
  canResolve: boolean;
  canHide: boolean;
}

interface NotifySpec {
  type: 'NEW_COMMENT' | 'MENTION';
  title: string;
  dedupeKey: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ZERO_UUID = '00000000-0000-0000-0000-000000000000';
const COLUMNS = Prisma.raw(COMMENT_COLUMNS);
const guestBodySchema = z.object({ body: z.string().trim().min(1).max(5000) }).strict();

@Injectable()
export class CommentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly perms: PermissionService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  // ================================================================ loaders & access

  private async loadCommentRow(id: string): Promise<CommentRow | null> {
    const rows = await this.prisma.$queryRaw<CommentRow[]>(Prisma.sql`
      SELECT ${COLUMNS}
      FROM comments c LEFT JOIN users u ON u.id = c.author_id
      WHERE c.id = ${id}::uuid
      LIMIT 1`);
    return rows[0] ?? null;
  }

  private async loadLiveComment(id: string): Promise<CommentRow> {
    const row = await this.loadCommentRow(id);
    if (!row || row.deleted_at) throw ApiError.notFound();
    return row;
  }

  private async loadNoteForAccess(
    userId: string,
    noteId: string,
    sessionId?: string,
  ): Promise<{ note: NoteRow; access: AccessInfo }> {
    const note = await this.prisma.note.findUnique({
      where: { id: noteId },
      select: { id: true, owner_id: true, title: true, content_text: true, deleted_at: true },
    });
    if (!note) throw ApiError.notFound();
    const access = await this.perms.getAccess(userId, 'note', noteId, sessionId);
    if (!access) throw ApiError.notFound();
    return { note, access };
  }

  private async loadEventForAccess(
    userId: string,
    eventId: string,
    sessionId?: string,
  ): Promise<{ event: EventRow; calendar: CalendarRow; access: AccessInfo }> {
    const event = await this.prisma.event.findUnique({
      where: { id: eventId },
      select: { id: true, calendar_id: true, created_by: true, title: true, visibility_override: true, deleted_at: true },
    });
    if (!event || event.deleted_at) throw ApiError.notFound();
    const calendar = await this.prisma.calendar.findUnique({
      where: { id: event.calendar_id },
      select: { id: true, owner_id: true, default_visibility: true, deleted_at: true },
    });
    if (!calendar || calendar.deleted_at) throw ApiError.notFound();
    const access = await this.perms.getAccess(userId, 'calendar', calendar.id, sessionId);
    if (!access) throw ApiError.notFound();
    // Bình luận chỉ hiển thị khi event hiển thị đầy đủ với người xem (OWNER luôn thấy đủ)
    if (access.role !== 'OWNER' && effectiveVisibility(event, calendar) !== 'FULL_DETAILS') throw ApiError.notFound();
    return { event, calendar, access };
  }

  /** Nạp ngữ cảnh tài nguyên của bình luận + kiểm tra quyền xem của người gọi (404/403 NOTE_LOCKED). */
  private async resolveCommentTargetForViewer(actor: Actor, row: CommentRow): Promise<ResourceContext> {
    if (row.note_id) {
      const { note, access } = await this.loadNoteForAccess(actor.id, row.note_id, actor.sessionId);
      if (note.deleted_at) throw ApiError.notFound();
      this.perms.assertAction(actor.id, 'view', access);
      return { resourceType: 'NOTE', resourceId: row.note_id, access, note, event: null, calendar: null };
    }
    const eventId = row.event_id;
    if (!eventId) throw ApiError.notFound();
    const { event, calendar, access } = await this.loadEventForAccess(actor.id, eventId, actor.sessionId);
    this.perms.assertAction(actor.id, 'view', access);
    return { resourceType: 'EVENT', resourceId: eventId, access, note: null, event, calendar };
  }

  private canResolveFor(actorId: string, access: AccessInfo): boolean {
    return can({ id: actorId }, 'resolve_comment', this.perms.toDescriptor(access));
  }

  private canHideFor(actorId: string, access: AccessInfo): boolean {
    return can({ id: actorId }, 'hide_comment', this.perms.toDescriptor(access));
  }

  // ================================================================ DTO mapping

  private rowToDto(row: CommentRow, opts: MapOptions): CommentDto {
    const authoredByViewer = row.author_id !== null && opts.viewerId !== null && row.author_id === opts.viewerId;
    const guestOwned =
      row.guest_token_hash !== null &&
      opts.guestHash !== undefined &&
      opts.guestHash !== null &&
      row.guest_token_hash === opts.guestHash;
    const canEdit = row.deleted_at === null && (authoredByViewer || guestOwned);
    return {
      id: row.id,
      resourceType: opts.resourceType,
      resourceId: opts.resourceId,
      parentId: row.parent_id,
      body: row.body,
      author:
        row.author_id && row.author_display_name
          ? { id: row.author_id, displayName: row.author_display_name, avatarKey: row.author_avatar_key ?? null }
          : null,
      guestName: row.guest_name,
      anchor:
        row.anchor_from !== null && row.anchor_to !== null && row.anchor_text !== null
          ? { from: row.anchor_from, to: row.anchor_to, text: row.anchor_text, json: row.anchor_json ?? null }
          : null,
      isResolved: row.is_resolved,
      resolvedBy: row.resolved_by,
      resolvedAt: row.resolved_at ? row.resolved_at.toISOString() : null,
      editedAt: row.edited_at ? row.edited_at.toISOString() : null,
      isHidden: row.is_hidden,
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
      canEdit,
      canDelete: canEdit,
      canResolve: opts.canResolve,
      canHide: opts.canHide,
    };
  }

  private mapOptionsFromContext(actor: Actor, ctx: ResourceContext): MapOptions {
    return {
      resourceType: ctx.resourceType,
      resourceId: ctx.resourceId,
      viewerId: actor.id,
      canResolve: this.canResolveFor(actor.id, ctx.access),
      canHide: this.canHideFor(actor.id, ctx.access),
    };
  }

  private async rootReplies(
    rootIds: string[],
    includeHidden: boolean,
    mapOpts: MapOptions,
  ): Promise<Map<string, CommentDto[]>> {
    const out = new Map<string, CommentDto[]>();
    if (rootIds.length === 0) return out;
    const rows = await this.prisma.$queryRaw<CommentRow[]>(Prisma.sql`
      SELECT ${COLUMNS}
      FROM comments c LEFT JOIN users u ON u.id = c.author_id
      WHERE c.parent_id = ANY(${rootIds}::uuid[])
        AND c.deleted_at IS NULL
        AND (${includeHidden}::boolean OR c.is_hidden = false)
      ORDER BY c.created_at ASC, c.id ASC`);
    for (const r of rows) {
      if (!r.parent_id) continue;
      const list = out.get(r.parent_id) ?? [];
      list.push(this.rowToDto(r, mapOpts));
      out.set(r.parent_id, list);
    }
    return out;
  }

  // ================================================================ mention resolution

  private async resolveValidMentions(body: string, ctx: ResourceContext, actorId?: string): Promise<Set<string>> {
    const ids = parseMentionedUserIds(body);
    const valid = new Set<string>();
    if (ids.length === 0) return valid;
    const users = await this.prisma.user.findMany({
      where: { id: { in: ids }, deleted_at: null },
      select: { id: true },
    });
    const existing = new Set(users.map((u) => u.id.toLowerCase()));
    for (const id of ids) {
      if (!existing.has(id)) continue;
      if (actorId && id === actorId) continue; // tự nhắc mình: không tạo mention/notification
      if (ctx.resourceType === 'NOTE') {
        const access = await this.perms.getAccess(id, 'note', ctx.resourceId);
        if (access) valid.add(id);
      } else if (ctx.event && ctx.calendar) {
        const access = await this.perms.getAccess(id, 'calendar', ctx.calendar.id);
        if (!access) continue;
        if (access.role === 'OWNER' || effectiveVisibility(ctx.event, ctx.calendar) === 'FULL_DETAILS') valid.add(id);
      }
    }
    return valid;
  }

  private async insertMentionRows(commentId: string, userIds: Iterable<string>): Promise<void> {
    for (const uid of userIds) {
      await this.prisma.$executeRaw`
        INSERT INTO mentions (comment_id, mentioned_user_id, notified_at)
        VALUES (${commentId}::uuid, ${uid}::uuid, now())
        ON CONFLICT (comment_id, mentioned_user_id) DO NOTHING`;
    }
  }

  private async actorDisplayName(userId: string): Promise<string> {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { display_name: true } });
    return user?.display_name ?? 'Người dùng';
  }

  private resourceOwnerAndTitle(ctx: ResourceContext): { ownerId: string; title: string; url: string } {
    if (ctx.resourceType === 'NOTE' && ctx.note) {
      return { ownerId: ctx.note.owner_id, title: ctx.note.title, url: `/notes/${ctx.resourceId}` };
    }
    return { ownerId: ctx.event!.created_by, title: ctx.event!.title, url: '/calendar' };
  }

  // ================================================================ list

  private decodeListCursor(raw: string | undefined): { t: Date; id: string } | null {
    if (!raw) return null;
    const parsed = decodeCursor<{ t?: unknown; id?: unknown }>(raw);
    if (
      !parsed ||
      typeof parsed.t !== 'string' ||
      typeof parsed.id !== 'string' ||
      Number.isNaN(Date.parse(parsed.t)) ||
      !UUID_RE.test(parsed.id)
    ) {
      throw ApiError.badRequest('VALIDATION_ERROR', { issues: [{ path: 'cursor', code: 'custom', message: 'Invalid cursor' }] });
    }
    return { t: new Date(parsed.t), id: parsed.id };
  }

  async list(actor: Actor, query: ListCommentsQuery): Promise<{ items: CommentDto[]; nextCursor: string | null }> {
    let ctx: ResourceContext;
    if (query.resourceType === 'NOTE') {
      const { note, access } = await this.loadNoteForAccess(actor.id, query.resourceId, actor.sessionId);
      if (note.deleted_at) throw ApiError.notFound();
      this.perms.assertAction(actor.id, 'view', access);
      ctx = { resourceType: 'NOTE', resourceId: query.resourceId, access, note, event: null, calendar: null };
    } else {
      const { event, calendar, access } = await this.loadEventForAccess(actor.id, query.resourceId, actor.sessionId);
      this.perms.assertAction(actor.id, 'view', access);
      ctx = { resourceType: 'EVENT', resourceId: query.resourceId, access, note: null, event, calendar };
    }

    const includeResolved = query.includeResolved === true;
    const includeHidden = this.canHideFor(actor.id, ctx.access);
    const cursor = this.decodeListCursor(query.cursor);
    const mapOpts = this.mapOptionsFromContext(actor, ctx);
    const limit = query.limit;
    const targetColumn = Prisma.raw(ctx.resourceType === 'NOTE' ? 'note_id' : 'event_id');

    const rootRows = await this.prisma.$queryRaw<CommentRow[]>(Prisma.sql`
      SELECT ${COLUMNS}
      FROM comments c LEFT JOIN users u ON u.id = c.author_id
      WHERE c.${targetColumn} = ${ctx.resourceId}::uuid
        AND c.parent_id IS NULL
        AND c.deleted_at IS NULL
        AND (${includeHidden}::boolean OR c.is_hidden = false)
        AND (${includeResolved}::boolean OR c.is_resolved = false)
        AND (
          ${cursor !== null}::boolean = false
          OR (c.created_at, c.id) > (${cursor ? cursor.t : new Date(0)}::timestamptz, ${cursor ? cursor.id : ZERO_UUID}::uuid)
        )
      ORDER BY c.created_at ASC, c.id ASC
      LIMIT ${limit + 1}`);

    const hasMore = rootRows.length > limit;
    const page = hasMore ? rootRows.slice(0, limit) : rootRows;
    const replies = await this.rootReplies(
      page.map((r) => r.id),
      includeHidden,
      mapOpts,
    );
    const items: CommentDto[] = page.map((r) => ({
      ...this.rowToDto(r, mapOpts),
      replies: replies.get(r.id) ?? [],
    }));
    const last = page[page.length - 1];
    const nextCursor = hasMore && last ? encodeCursor({ t: last.created_at.toISOString(), id: last.id }) : null;
    return { items, nextCursor };
  }

  // ================================================================ create

  async create(actor: Actor, input: CreateCommentInput, meta: ActorMeta): Promise<CommentDto> {
    let ctx: ResourceContext;
    if (input.resourceType === 'NOTE') {
      const { note, access } = await this.loadNoteForAccess(actor.id, input.resourceId, actor.sessionId);
      if (note.deleted_at) {
        throw ApiError.conflict('INVALID_STATE', { reason: 'note_deleted' }, 'Ghi chú đang ở trong thùng rác.');
      }
      this.perms.assertAction(actor.id, 'comment', access);
      ctx = { resourceType: 'NOTE', resourceId: input.resourceId, access, note, event: null, calendar: null };
    } else {
      const { event, calendar, access } = await this.loadEventForAccess(actor.id, input.resourceId, actor.sessionId);
      this.perms.assertAction(actor.id, 'comment', access);
      ctx = { resourceType: 'EVENT', resourceId: input.resourceId, access, note: null, event, calendar };
    }

    // Anchor chỉ hỗ trợ trên note
    if (input.anchor) {
      if (ctx.resourceType !== 'NOTE' || !ctx.note) {
        throw ApiError.badRequest('VALIDATION_ERROR', {
          issues: [{ path: 'anchor', code: 'custom', message: 'Anchors are only supported on notes' }],
        });
      }
      const textLength = ctx.note.content_text.length;
      if (input.anchor.to > textLength) {
        throw ApiError.unprocessable('INVALID_ANCHOR', { length: textLength, to: input.anchor.to });
      }
    }

    // Parent (reply 1 cấp, cùng tài nguyên, chưa xóa/chưa ẩn)
    let parent: CommentRow | null = null;
    if (input.parentId) {
      const candidate = await this.loadCommentRow(input.parentId);
      if (!candidate || candidate.deleted_at) throw ApiError.notFound();
      const sameTarget =
        ctx.resourceType === 'NOTE'
          ? candidate.note_id === ctx.resourceId && candidate.event_id === null
          : candidate.event_id === ctx.resourceId && candidate.note_id === null;
      if (!sameTarget) throw ApiError.notFound();
      if (candidate.parent_id !== null) {
        throw ApiError.unprocessable('INVALID_STATE', { reason: 'reply_depth_exceeded' });
      }
      if (candidate.is_hidden) throw ApiError.notFound();
      parent = candidate;
    }

    const now = new Date();
    const anchor = input.anchor;
    const anchorJson = anchor && anchor.json !== undefined ? JSON.stringify(anchor.json) : null;
    const inserted = await this.prisma.$queryRaw<Array<{ id: string }>>`
      INSERT INTO comments (
        note_id, event_id, parent_id, author_id, body,
        anchor_from, anchor_to, anchor_text, anchor_json, created_at, updated_at
      )
      VALUES (
        ${ctx.resourceType === 'NOTE' ? ctx.resourceId : null}::uuid,
        ${ctx.resourceType === 'EVENT' ? ctx.resourceId : null}::uuid,
        ${input.parentId ?? null}::uuid,
        ${actor.id}::uuid,
        ${input.body},
        ${anchor ? anchor.from : null},
        ${anchor ? anchor.to : null},
        ${anchor ? anchor.text : null},
        ${anchorJson}::jsonb,
        ${now}, ${now}
      )
      RETURNING id`;
    const commentId = inserted[0].id;

    // Mentions: chỉ user tồn tại + còn quyền xem tài nguyên; tự mention chính mình bị bỏ qua
    const validMentions = await this.resolveValidMentions(input.body, ctx, actor.id);
    await this.insertMentionRows(commentId, validMentions);

    // Notifications: mỗi người nhận tối đa 1 thông báo / bình luận; ưu tiên MENTION > NEW_COMMENT
    const actorName = await this.actorDisplayName(actor.id);
    const { ownerId, title: resourceTitle, url } = this.resourceOwnerAndTitle(ctx);
    const preview = commentPreview(input.body);
    const data = { commentId, resourceType: ctx.resourceType, resourceId: ctx.resourceId, url };
    const commentTitle = `${actorName} đã bình luận trong "${resourceTitle}"`;
    const recipients = new Map<string, NotifySpec>();

    if (ownerId !== actor.id) {
      recipients.set(ownerId, {
        type: 'NEW_COMMENT',
        title: commentTitle,
        dedupeKey: `comment:${commentId}:${ownerId}`,
      });
    }
    if (parent && parent.author_id && parent.author_id !== actor.id && !recipients.has(parent.author_id)) {
      recipients.set(parent.author_id, {
        type: 'NEW_COMMENT',
        title: commentTitle,
        dedupeKey: `reply:${commentId}:${parent.author_id}`,
      });
    }
    for (const mentionedId of validMentions) {
      if (mentionedId === actor.id) continue;
      recipients.set(mentionedId, {
        type: 'MENTION',
        title: `${actorName} đã nhắc đến bạn`,
        dedupeKey: `mention:${commentId}:${mentionedId}`,
      });
    }
    for (const [userId, spec] of recipients) {
      await this.notifications.notify({
        userId,
        type: spec.type,
        title: spec.title,
        body: preview,
        data,
        url,
        dedupeKey: spec.dedupeKey,
      });
    }

    await this.audit.log({
      actorId: actor.id,
      actorRole: actor.role,
      action: 'comment.create',
      resourceType: 'comment',
      resourceId: commentId,
      changes: {
        resourceType: ctx.resourceType,
        resourceId: ctx.resourceId,
        parentId: input.parentId ?? null,
        hasAnchor: Boolean(anchor),
        mentions: validMentions.size,
      },
      ...meta,
    });

    const saved = await this.loadLiveComment(commentId);
    const dto = this.rowToDto(saved, this.mapOptionsFromContext(actor, ctx));
    return input.parentId ? dto : { ...dto, replies: [] };
  }

  // ================================================================ update (edit own)

  async update(actor: Actor, id: string, input: UpdateCommentInput, meta: ActorMeta): Promise<CommentDto> {
    const row = await this.loadLiveComment(id);
    const ctx = await this.resolveCommentTargetForViewer(actor, row);
    if (!row.author_id || row.author_id !== actor.id) throw ApiError.forbidden();

    await this.prisma.$executeRaw`
      UPDATE comments SET body = ${input.body}, edited_at = now()
      WHERE id = ${id}::uuid AND deleted_at IS NULL`;

    // Đồng bộ mention rows: xóa mention không còn hợp lệ, thêm mention mới và chỉ thông báo mention mới
    const oldRows = await this.prisma.$queryRaw<Array<{ mentioned_user_id: string }>>`
      SELECT mentioned_user_id FROM mentions WHERE comment_id = ${id}::uuid`;
    const oldSet = new Set(oldRows.map((r) => r.mentioned_user_id.toLowerCase()));
    const newSet = await this.resolveValidMentions(input.body, ctx, actor.id);
    const removed = [...oldSet].filter((uid) => !newSet.has(uid));
    const added = [...newSet].filter((uid) => !oldSet.has(uid));

    if (removed.length > 0) {
      await this.prisma.$executeRaw`
        DELETE FROM mentions
        WHERE comment_id = ${id}::uuid AND mentioned_user_id = ANY(${removed}::uuid[])`;
    }
    if (added.length > 0) {
      await this.insertMentionRows(id, added);
      const actorName = await this.actorDisplayName(actor.id);
      const { url } = this.resourceOwnerAndTitle(ctx);
      const preview = commentPreview(input.body);
      const data = { commentId: id, resourceType: ctx.resourceType, resourceId: ctx.resourceId, url };
      for (const mentionedId of added) {
        if (mentionedId === actor.id) continue;
        await this.notifications.notify({
          userId: mentionedId,
          type: 'MENTION',
          title: `${actorName} đã nhắc đến bạn`,
          body: preview,
          data,
          url,
          dedupeKey: `mention:${id}:${mentionedId}`,
        });
      }
    }

    await this.audit.log({
      actorId: actor.id,
      actorRole: actor.role,
      action: 'comment.edit',
      resourceType: 'comment',
      resourceId: id,
      changes: {
        resourceType: ctx.resourceType,
        resourceId: ctx.resourceId,
        mentionsAdded: added.length,
        mentionsRemoved: removed.length,
      },
      ...meta,
    });

    const saved = await this.loadLiveComment(id);
    const mapOpts = this.mapOptionsFromContext(actor, ctx);
    const dto = this.rowToDto(saved, mapOpts);
    if (saved.parent_id !== null) return dto;
    const includeHidden = this.canHideFor(actor.id, ctx.access);
    const replies = await this.rootReplies([saved.id], includeHidden, mapOpts);
    return { ...dto, replies: replies.get(saved.id) ?? [] };
  }

  // ================================================================ delete own

  async remove(actor: Actor, id: string, meta: ActorMeta): Promise<{ ok: true }> {
    const row = await this.loadLiveComment(id);
    const ctx = await this.resolveCommentTargetForViewer(actor, row);
    if (!row.author_id || row.author_id !== actor.id) throw ApiError.forbidden();
    await this.prisma.$executeRaw`
      UPDATE comments SET deleted_at = now()
      WHERE id = ${id}::uuid AND deleted_at IS NULL`;
    await this.audit.log({
      actorId: actor.id,
      actorRole: actor.role,
      action: 'comment.delete',
      resourceType: 'comment',
      resourceId: id,
      changes: { resourceType: ctx.resourceType, resourceId: ctx.resourceId, parentId: row.parent_id },
      ...meta,
    });
    return { ok: true };
  }

  // ================================================================ resolve / reopen

  async setResolved(actor: Actor, id: string, resolved: boolean, meta: ActorMeta): Promise<{ ok: true; isResolved: boolean }> {
    const row = await this.loadLiveComment(id);
    const ctx = await this.resolveCommentTargetForViewer(actor, row);
    this.perms.assertAction(actor.id, 'resolve_comment', ctx.access);
    if (row.parent_id !== null) {
      throw ApiError.unprocessable('INVALID_STATE', { reason: 'only_root_comments_can_be_resolved' });
    }
    if (resolved) {
      await this.prisma.$executeRaw`
        UPDATE comments SET is_resolved = true, resolved_by = ${actor.id}::uuid, resolved_at = now()
        WHERE id = ${id}::uuid AND deleted_at IS NULL AND is_resolved = false`;
    } else {
      await this.prisma.$executeRaw`
        UPDATE comments SET is_resolved = false, resolved_by = NULL, resolved_at = NULL
        WHERE id = ${id}::uuid AND deleted_at IS NULL AND is_resolved = true`;
    }
    await this.audit.log({
      actorId: actor.id,
      actorRole: actor.role,
      action: resolved ? 'comment.resolve' : 'comment.reopen',
      resourceType: 'comment',
      resourceId: id,
      changes: { resourceType: ctx.resourceType, resourceId: ctx.resourceId, isResolved: resolved },
      ...meta,
    });
    return { ok: true, isResolved: resolved };
  }

  // ================================================================ hide / unhide (OWNER)

  async setHidden(actor: Actor, id: string, hidden: boolean, meta: ActorMeta): Promise<{ ok: true; isHidden: boolean }> {
    const row = await this.loadLiveComment(id);
    const ctx = await this.resolveCommentTargetForViewer(actor, row);
    this.perms.assertAction(actor.id, 'hide_comment', ctx.access);
    if (hidden) {
      await this.prisma.$executeRaw`
        UPDATE comments SET is_hidden = true, hidden_by = ${actor.id}::uuid, hidden_at = now()
        WHERE id = ${id}::uuid AND deleted_at IS NULL AND is_hidden = false`;
    } else {
      await this.prisma.$executeRaw`
        UPDATE comments SET is_hidden = false, hidden_by = NULL, hidden_at = NULL
        WHERE id = ${id}::uuid AND deleted_at IS NULL AND is_hidden = true`;
    }
    await this.audit.log({
      actorId: actor.id,
      actorRole: actor.role,
      action: hidden ? 'comment.hide' : 'comment.unhide',
      resourceType: 'comment',
      resourceId: id,
      changes: { resourceType: ctx.resourceType, resourceId: ctx.resourceId, isHidden: hidden },
      ...meta,
    });
    return { ok: true, isHidden: hidden };
  }

  // ================================================================ guest comment service methods (public share-link)

  private guestRowToDto(row: CommentRow, guestHash: string): CommentDto {
    const opts: MapOptions = {
      resourceType: row.note_id ? 'NOTE' : 'EVENT',
      resourceId: row.note_id ?? row.event_id ?? '',
      viewerId: null,
      guestHash,
      canResolve: false,
      canHide: false,
    };
    return this.rowToDto(row, opts);
  }

  async listForPublicNote(noteId: string, guest: { guestId: string }): Promise<{ items: CommentDto[] }> {
    const guestHash = sha256hex(guest.guestId);
    const rows = await this.prisma.$queryRaw<CommentRow[]>(Prisma.sql`
      SELECT ${COLUMNS}
      FROM comments c LEFT JOIN users u ON u.id = c.author_id
      WHERE c.note_id = ${noteId}::uuid AND c.deleted_at IS NULL AND c.is_hidden = false
      ORDER BY c.created_at ASC, c.id ASC`);
    const byParent = new Map<string, CommentDto[]>();
    const roots: CommentRow[] = [];
    for (const r of rows) {
      if (r.parent_id === null) {
        roots.push(r);
      } else {
        const list = byParent.get(r.parent_id) ?? [];
        list.push(this.guestRowToDto(r, guestHash));
        byParent.set(r.parent_id, list);
      }
    }
    const items = roots.map((r) => ({ ...this.guestRowToDto(r, guestHash), replies: byParent.get(r.id) ?? [] }));
    return { items };
  }

  async createGuestComment(params: {
    noteId: string;
    body: string;
    guestName: string;
    guestId: string;
    parentId?: string;
  }): Promise<CommentDto> {
    const { body } = parseOrThrow(guestBodySchema, { body: params.body });
    const guestName = (params.guestName ?? '').trim();
    if (guestName.length === 0) throw ApiError.badRequest('GUEST_NAME_REQUIRED');
    if (guestName.length > 120) {
      throw ApiError.badRequest('VALIDATION_ERROR', {
        issues: [{ path: 'guestName', code: 'too_big', message: 'String must contain at most 120 character(s)' }],
      });
    }
    const note = await this.prisma.note.findUnique({
      where: { id: params.noteId },
      select: { id: true, owner_id: true, title: true, deleted_at: true },
    });
    if (!note || note.deleted_at) throw ApiError.notFound();

    if (params.parentId) {
      const parent = await this.loadCommentRow(params.parentId);
      if (!parent || parent.note_id !== params.noteId || parent.deleted_at || parent.is_hidden) throw ApiError.notFound();
      if (parent.parent_id !== null) {
        throw ApiError.unprocessable('INVALID_STATE', { reason: 'reply_depth_exceeded' });
      }
    }

    const guestHash = sha256hex(params.guestId);
    const now = new Date();
    const inserted = await this.prisma.$queryRaw<Array<{ id: string }>>`
      INSERT INTO comments (
        note_id, event_id, parent_id, author_id, guest_name, guest_token_hash, body, created_at, updated_at
      )
      VALUES (
        ${params.noteId}::uuid, ${null}::uuid, ${params.parentId ?? null}::uuid, ${null}::uuid,
        ${guestName}, ${guestHash}, ${body}, ${now}, ${now}
      )
      RETURNING id`;
    const commentId = inserted[0].id;

    const owner = await this.prisma.user.findUnique({
      where: { id: note.owner_id },
      select: { id: true, deleted_at: true },
    });
    if (owner && !owner.deleted_at) {
      await this.notifications.notify({
        userId: owner.id,
        type: 'NEW_COMMENT',
        title: `${guestName} (khách) đã bình luận trong "${note.title}"`,
        body: commentPreview(body),
        data: { commentId, resourceType: 'NOTE', resourceId: params.noteId, url: `/notes/${params.noteId}` },
        url: `/notes/${params.noteId}`,
        dedupeKey: `comment:${commentId}:${owner.id}`,
      });
    }

    await this.audit.log({
      actorId: null,
      action: 'comment.guest_create',
      resourceType: 'comment',
      resourceId: commentId,
      changes: { noteId: params.noteId, parentId: params.parentId ?? null },
    });

    const saved = await this.loadLiveComment(commentId);
    const dto = this.guestRowToDto(saved, guestHash);
    return params.parentId ? dto : { ...dto, replies: [] };
  }

  async updateGuestComment(params: {
    noteId: string;
    commentId: string;
    guestId: string;
    body: string;
  }): Promise<CommentDto> {
    const row = await this.loadCommentRow(params.commentId);
    const guestHash = sha256hex(params.guestId);
    if (
      !row ||
      row.deleted_at ||
      row.note_id !== params.noteId ||
      row.guest_token_hash === null ||
      row.guest_token_hash !== guestHash
    ) {
      throw ApiError.notFound();
    }
    const { body } = parseOrThrow(guestBodySchema, { body: params.body });
    await this.prisma.$executeRaw`
      UPDATE comments SET body = ${body}, edited_at = now()
      WHERE id = ${params.commentId}::uuid AND note_id = ${params.noteId}::uuid AND deleted_at IS NULL`;
    await this.audit.log({
      actorId: null,
      action: 'comment.guest_edit',
      resourceType: 'comment',
      resourceId: params.commentId,
      changes: { noteId: params.noteId },
    });
    const saved = await this.loadLiveComment(params.commentId);
    return this.guestRowToDto(saved, guestHash);
  }

  async deleteGuestComment(params: { noteId: string; commentId: string; guestId: string }): Promise<{ ok: true }> {
    const row = await this.loadCommentRow(params.commentId);
    const guestHash = sha256hex(params.guestId);
    if (
      !row ||
      row.deleted_at ||
      row.note_id !== params.noteId ||
      row.guest_token_hash === null ||
      row.guest_token_hash !== guestHash
    ) {
      throw ApiError.notFound();
    }
    await this.prisma.$executeRaw`
      UPDATE comments SET deleted_at = now()
      WHERE id = ${params.commentId}::uuid AND note_id = ${params.noteId}::uuid AND deleted_at IS NULL`;
    await this.audit.log({
      actorId: null,
      action: 'comment.guest_delete',
      resourceType: 'comment',
      resourceId: params.commentId,
      changes: { noteId: params.noteId },
    });
    return { ok: true };
  }
}