import { Injectable } from '@nestjs/common';
import type { Request, Response } from 'express';
import { randomUUID } from 'crypto';
import argon2 from 'argon2';
import { z } from 'zod';
import { sanitizeTiptapDoc, TiptapValidationError, type GuestCommentInput, type PublicCalendarQuery, type PublicEditNoteInput } from '@cadence/shared';
import { PrismaService } from '../../infra/prisma.service';
import { RateLimitService } from '../../infra/rate-limit.service';
import { SettingsService } from '../../infra/settings.service';
import { AuditService } from '../../infra/audit.service';
import { StorageService } from '../../infra/storage.service';
import { NotificationsService } from '../notifications/notifications.service';
import { EventsService } from '../events/events.service';
import { ApiError } from '../../common/api-error';
import { sha256hex } from '../../common/crypto';
import type { ActorMeta } from '../../common/actor';
import { cfg } from '../../config';
import { GUEST_TTL_SECONDS, readGuestCookie, writeGuestCookie, type GuestCookiePayload } from './guest-cookie';

interface LinkRow {
  id: string;
  folder_id: string | null;
  note_id: string | null;
  calendar_id: string | null;
  permission: 'VIEW' | 'COMMENT' | 'EDIT';
  password_hash: string | null;
  allow_attachment_download: boolean;
  expires_at: Date | null;
  is_revoked: boolean;
  created_by: string;
  created_at: Date;
}

interface GuestCommentRow {
  id: string;
  note_id: string | null;
  parent_id: string | null;
  author_id: string | null;
  guest_name: string | null;
  guest_token_hash: string | null;
  body: string;
  is_resolved: boolean;
  edited_at: Date | null;
  is_hidden: boolean;
  created_at: Date;
  updated_at: Date;
  title?: string;
}

const PERMISSION_RANK: Record<LinkRow['permission'], number> = { VIEW: 1, COMMENT: 2, EDIT: 3 };

@Injectable()
export class PublicShareService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly rateLimit: RateLimitService,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly events: EventsService,
    private readonly storage: StorageService,
  ) {}

  // ------------------------------------------------------------------ link + guest session
  private async resolveLink(token: string): Promise<LinkRow> {
    if (!token || token.length < 16) throw ApiError.notFound();
    const rows = await this.prisma.$queryRaw<LinkRow[]>`
      SELECT id, folder_id, note_id, calendar_id, permission::text AS permission, password_hash, allow_attachment_download,
             expires_at, is_revoked, created_by, created_at
      FROM share_links WHERE token_hash = ${sha256hex(token)} LIMIT 1`;
    const link = rows[0];
    if (!link) throw ApiError.notFound();
    if (link.is_revoked) throw ApiError.notFound();
    if (link.expires_at && link.expires_at.getTime() <= Date.now()) throw ApiError.notFound();
    if (!link.folder_id && !link.note_id && !link.calendar_id) throw ApiError.notFound();
    const enabled = await this.settings.get<boolean>('public_share_links_enabled');
    if (!enabled) throw ApiError.notFound();
    return link;
  }

  /** Kiểm tra mật khẩu link (nếu có) và cấp/duy trì cookie phiên khách (share_guest). */
  private ensureGuest(link: LinkRow, req: Request, res: Response): GuestCookiePayload {
    const existing = readGuestCookie(req);
    const sameLink = existing && existing.lid === link.id ? existing : null;
    if (link.password_hash && !(sameLink && sameLink.pw)) {
      throw ApiError.unauthenticated('SHARE_LINK_PASSWORD_REQUIRED');
    }
    if (sameLink) return sameLink;
    const payload: GuestCookiePayload = {
      lid: link.id,
      gid: randomUUID(),
      pw: link.password_hash === null,
      exp: Math.floor(Date.now() / 1000) + GUEST_TTL_SECONDS,
    };
    writeGuestCookie(res, payload);
    return payload;
  }

  private async touch(linkId: string): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE share_links SET access_count = access_count + 1, last_accessed_at = now() WHERE id = ${linkId}::uuid`;
  }

  private assertPermission(link: LinkRow, required: 'VIEW' | 'COMMENT' | 'EDIT'): void {
    if (PERMISSION_RANK[link.permission] < PERMISSION_RANK[required]) throw ApiError.forbidden();
  }

  // ------------------------------------------------------------------ metadata & unlock
  async metadata(token: string, req: Request, res: Response) {
    const link = await this.resolveLink(token);
    const guest = this.ensureGuest(link, req, res);
    await this.touch(link.id);
    if (link.note_id) {
      const rows = await this.prisma.$queryRaw<
        Array<{ id: string; title: string; is_locked: boolean; updated_at: Date; deleted_at: Date | null }>
      >`SELECT id, title, is_locked, updated_at, deleted_at FROM notes WHERE id = ${link.note_id}::uuid LIMIT 1`;
      const note = rows[0];
      if (!note || note.deleted_at) throw ApiError.notFound();
      return {
        resourceType: 'note',
        resourceId: note.id,
        title: note.is_locked ? null : note.title,
        locked: note.is_locked,
        updatedAt: note.updated_at.toISOString(),
        permission: link.permission,
        hasPassword: link.password_hash !== null,
        expiresAt: link.expires_at ? link.expires_at.toISOString() : null,
        allowAttachmentDownload: link.allow_attachment_download,
      };
    }
    if (link.calendar_id) {
      const rows = await this.prisma.$queryRaw<
        Array<{ id: string; name: string; color: string; timezone: string; updated_at: Date; deleted_at: Date | null }>
      >`SELECT id, name, color, timezone, updated_at, deleted_at FROM calendars WHERE id = ${link.calendar_id}::uuid LIMIT 1`;
      const calendar = rows[0];
      if (!calendar || calendar.deleted_at) throw ApiError.notFound();
      return {
        resourceType: 'calendar',
        resourceId: calendar.id,
        title: calendar.name,
        color: calendar.color,
        timezone: calendar.timezone,
        locked: false,
        updatedAt: calendar.updated_at.toISOString(),
        permission: link.permission,
        hasPassword: link.password_hash !== null,
        expiresAt: link.expires_at ? link.expires_at.toISOString() : null,
        allowAttachmentDownload: false,
      };
    }
    const rows = await this.prisma.$queryRaw<Array<{ id: string; name: string; updated_at: Date; deleted_at: Date | null }>>`
      SELECT id, name, updated_at, deleted_at FROM folders WHERE id = ${link.folder_id}::uuid LIMIT 1`;
    const folder = rows[0];
    if (!folder || folder.deleted_at) throw ApiError.notFound();
    return {
      resourceType: 'folder',
      resourceId: folder.id,
      title: folder.name,
      locked: false,
      updatedAt: folder.updated_at.toISOString(),
      permission: link.permission,
      hasPassword: link.password_hash !== null,
      expiresAt: link.expires_at ? link.expires_at.toISOString() : null,
      allowAttachmentDownload: link.allow_attachment_download,
    };
  }

  async unlock(token: string, password: string, req: Request, res: Response, meta: ActorMeta) {
    const link = await this.resolveLink(token);
    await this.rateLimit.enforce([
      { bucket: 'share:unlock:ip', subject: meta.ip ?? 'unknown', limit: 20, windowSec: 900 },
      { bucket: 'share:unlock:link', subject: link.id, limit: 8, windowSec: 900 },
    ]);
    const existing = readGuestCookie(req);
    const sameLink = existing && existing.lid === link.id ? existing : null;
    if (!link.password_hash) {
      if (!sameLink) {
        writeGuestCookie(res, { lid: link.id, gid: randomUUID(), pw: true, exp: Math.floor(Date.now() / 1000) + GUEST_TTL_SECONDS });
      }
      return { ok: true as const };
    }
    const ok = await argon2.verify(link.password_hash, password).catch(() => false);
    if (!ok) throw ApiError.unauthenticated('INVALID_LINK_PASSWORD');
    writeGuestCookie(res, {
      lid: link.id,
      gid: sameLink?.gid ?? randomUUID(),
      pw: true,
      exp: Math.floor(Date.now() / 1000) + GUEST_TTL_SECONDS,
    });
    await this.audit.log({ action: 'share_link.unlock', resourceType: 'share_link', resourceId: link.id, ...meta });
    return { ok: true as const };
  }

  // ------------------------------------------------------------------ content / items / edit
  private async guestNotePayload(noteId: string) {
    const rows = await this.prisma.$queryRaw<
      Array<{ id: string; title: string; content_json: unknown; content_text: string; version: number; is_locked: boolean; deleted_at: Date | null; updated_at: Date }>
    >`
      SELECT id, title, content_json, content_text, version, is_locked, deleted_at, updated_at
      FROM notes WHERE id = ${noteId}::uuid LIMIT 1`;
    const note = rows[0];
    if (!note || note.deleted_at) throw ApiError.notFound();
    if (note.is_locked) throw ApiError.forbidden('NOTE_LOCKED');
    return {
      id: note.id,
      title: note.title,
      contentJson: note.content_json,
      contentText: note.content_text,
      version: note.version,
      updatedAt: note.updated_at.toISOString(),
    };
  }

  async content(token: string, req: Request, res: Response) {
    const link = await this.resolveLink(token);
    this.ensureGuest(link, req, res);
    if (link.note_id) {
      return { resourceType: 'note' as const, permission: link.permission, note: await this.guestNotePayload(link.note_id) };
    }
    if (link.calendar_id) {
      const rows = await this.prisma.$queryRaw<
        Array<{ id: string; name: string; color: string; timezone: string; default_visibility: string; deleted_at: Date | null; updated_at: Date }>
      >`SELECT id, name, color, timezone, default_visibility::text AS default_visibility, deleted_at, updated_at FROM calendars WHERE id = ${link.calendar_id}::uuid LIMIT 1`;
      const calendar = rows[0];
      if (!calendar || calendar.deleted_at) throw ApiError.notFound();
      return {
        resourceType: 'calendar' as const,
        permission: link.permission,
        calendar: { id: calendar.id, name: calendar.name, color: calendar.color, timezone: calendar.timezone, updatedAt: calendar.updated_at.toISOString() },
      };
    }
    const folderRows = await this.prisma.$queryRaw<Array<{ id: string; name: string; deleted_at: Date | null; updated_at: Date }>>`
      SELECT id, name, deleted_at, updated_at FROM folders WHERE id = ${link.folder_id}::uuid LIMIT 1`;
    const folder = folderRows[0];
    if (!folder || folder.deleted_at) throw ApiError.notFound();
    const items = await this.listFolderNoteItems(folder.id);
    return {
      resourceType: 'folder' as const,
      permission: link.permission,
      folder: { id: folder.id, name: folder.name, updatedAt: folder.updated_at.toISOString() },
      items,
    };
  }

  private async listFolderNoteItems(folderId: string) {
    // Note đang khóa KHÔNG được trả về (không tiêu đề, không preview)
    const rows = await this.prisma.$queryRaw<Array<{ id: string; title: string; updated_at: Date }>>`
      SELECT id, title, updated_at FROM notes
      WHERE folder_id = ${folderId}::uuid AND deleted_at IS NULL AND is_locked = false
      ORDER BY updated_at DESC LIMIT 200`;
    return rows.map((n) => ({ id: n.id, title: n.title, updatedAt: n.updated_at.toISOString() }));
  }

  /** Nội dung 1 note trong phạm vi link (link gắn note đó, hoặc note nằm trong folder của link). */
  async noteContent(token: string, noteId: string, req: Request, res: Response) {
    const link = await this.resolveLink(token);
    this.ensureGuest(link, req, res);
    const note = await this.resolveGuestNote(link, noteId);
    return { resourceType: 'note' as const, permission: link.permission, note: await this.guestNotePayload(note.id) };
  }

  async items(token: string, req: Request, res: Response) {
    const link = await this.resolveLink(token);
    this.ensureGuest(link, req, res);
    if (link.note_id) {
      const rows = await this.prisma.$queryRaw<Array<{ id: string; title: string; updated_at: Date; is_locked: boolean; deleted_at: Date | null }>>`
        SELECT id, title, updated_at, is_locked, deleted_at FROM notes WHERE id = ${link.note_id}::uuid LIMIT 1`;
      const note = rows[0];
      if (!note || note.deleted_at) throw ApiError.notFound();
      return {
        items: note.is_locked ? [] : [{ id: note.id, title: note.title, updatedAt: note.updated_at.toISOString() }],
        permission: link.permission,
      };
    }
    const folderRows = await this.prisma.$queryRaw<Array<{ id: string; deleted_at: Date | null }>>`
      SELECT id, deleted_at FROM folders WHERE id = ${link.folder_id}::uuid LIMIT 1`;
    const folder = folderRows[0];
    if (!folder || folder.deleted_at) throw ApiError.notFound();
    return { items: await this.listFolderNoteItems(folder.id), permission: link.permission };
  }

  /** Sự kiện lịch công khai trong khoảng [from, to): áp privacy (FULL_DETAILS đầy đủ, BUSY_ONLY chỉ khung bận, PRIVATE ẩn). */
  async calendar(token: string, query: PublicCalendarQuery, req: Request, res: Response) {
    const link = await this.resolveLink(token);
    this.ensureGuest(link, req, res);
    if (!link.calendar_id) throw ApiError.notFound();
    const rows = await this.prisma.$queryRaw<
      Array<{ id: string; name: string; color: string; timezone: string; deleted_at: Date | null }>
    >`SELECT id, name, color, timezone, deleted_at FROM calendars WHERE id = ${link.calendar_id}::uuid LIMIT 1`;
    const cal = rows[0];
    if (!cal || cal.deleted_at) throw ApiError.notFound();
    const events = await this.events.listPublicCalendar(cal.id, query.from, query.to);
    await this.touch(link.id);
    return {
      resourceType: 'calendar' as const,
      permission: link.permission,
      calendar: { id: cal.id, name: cal.name, color: cal.color, timezone: cal.timezone },
      events,
    };
  }

  /** Khách tải tệp đính kèm qua link công khai (chỉ khi link bật allowAttachmentDownload; tôn trọng note khóa). */
  async attachmentDownload(token: string, attachmentId: string, req: Request, res: Response) {
    const link = await this.resolveLink(token);
    this.ensureGuest(link, req, res);
    if (!link.allow_attachment_download) throw ApiError.forbidden('DOWNLOAD_FORBIDDEN');
    if (!link.note_id && !link.folder_id) throw ApiError.notFound();
    const rows = await this.prisma.$queryRaw<
      Array<{
        id: string;
        note_id: string;
        file_key: string;
        file_name: string;
        mime_type: string;
        size_bytes: bigint;
        status: string;
        deleted_at: Date | null;
        note_deleted_at: Date | null;
        note_locked: boolean;
        folder_id: string | null;
      }>
    >`
      SELECT a.id, a.note_id, a.file_key, a.file_name, a.mime_type, a.size_bytes, a.status::text AS status, a.deleted_at,
             n.deleted_at AS note_deleted_at, n.is_locked AS note_locked, n.folder_id
      FROM attachments a JOIN notes n ON n.id = a.note_id
      WHERE a.id = ${attachmentId}::uuid LIMIT 1`;
    const row = rows[0];
    if (!row || row.deleted_at || row.status !== 'READY' || row.note_deleted_at) throw ApiError.notFound();
    const inScope = link.note_id ? row.note_id === link.note_id : row.folder_id === link.folder_id;
    if (!inScope) throw ApiError.notFound();
    if (row.note_locked) throw ApiError.forbidden('NOTE_LOCKED');
    const signed = await this.storage.presignDownload(row.file_key, {
      mimeType: row.mime_type,
      fileName: row.file_name,
      disposition: 'attachment',
      expiresIn: 300,
    });
    await this.touch(link.id);
    return {
      url: signed.url,
      method: signed.method,
      expiresAt: signed.expiresAt,
      fileName: row.file_name,
      mimeType: row.mime_type,
      sizeBytes: Number(row.size_bytes),
    };
  }

  async editContent(token: string, body: PublicEditNoteInput, req: Request, res: Response, meta: ActorMeta) {
    const link = await this.resolveLink(token);
    this.ensureGuest(link, req, res);
    this.assertPermission(link, 'EDIT');
    if (!link.note_id) throw ApiError.unprocessable('INVALID_STATE', null, 'Chỉ link gắn trực tiếp với một ghi chú mới cho phép sửa nội dung.');
    const rows = await this.prisma.$queryRaw<
      Array<{ id: string; title: string; content_json: unknown; content_text: string; version: number; is_locked: boolean; deleted_at: Date | null }>
    >`SELECT id, title, content_json, content_text, version, is_locked, deleted_at FROM notes WHERE id = ${link.note_id}::uuid LIMIT 1`;
    const note = rows[0];
    if (!note || note.deleted_at) throw ApiError.notFound();
    if (note.is_locked) throw ApiError.forbidden('NOTE_LOCKED');

    const title = body.title !== undefined ? body.title : note.title;
    let doc: unknown = note.content_json;
    let text = note.content_text;
    if (body.contentJson !== undefined) {
      try {
        const clean = sanitizeTiptapDoc(body.contentJson);
        doc = clean.doc;
        text = clean.text;
      } catch (err) {
        if (err instanceof TiptapValidationError) throw ApiError.badRequest('INVALID_CONTENT', { reason: err.message });
        throw err;
      }
    }
    const count = await this.prisma.$executeRaw`
      UPDATE notes SET title = ${title}, content_json = ${JSON.stringify(doc)}::jsonb, content_text = ${text}, content_markdown = NULL,
        version = version + 1, last_edited_by = NULL, updated_at = now()
      WHERE id = ${note.id}::uuid AND version = ${body.version} AND is_locked = false AND deleted_at IS NULL`;
    if (count === 0) {
      const current = await this.prisma.$queryRaw<Array<{ version: number; is_locked: boolean }>>`
        SELECT version, is_locked FROM notes WHERE id = ${note.id}::uuid LIMIT 1`;
      if (current[0]?.is_locked) throw ApiError.forbidden('NOTE_LOCKED');
      throw ApiError.conflict('VERSION_CONFLICT', { currentVersion: current[0]?.version ?? null });
    }
    await this.audit.log({
      action: 'public_share.edit', resourceType: 'note', resourceId: note.id,
      changes: { shareLinkId: link.id, versionBefore: body.version }, ...meta,
    });
    return { resourceType: 'note' as const, permission: link.permission, note: await this.guestNotePayload(note.id) };
  }

  // ------------------------------------------------------------------ guest comments
  private async resolveGuestNote(link: LinkRow, noteIdParam: string | undefined) {
    let noteId: string;
    if (link.note_id) {
      if (noteIdParam && noteIdParam !== link.note_id) throw ApiError.notFound();
      noteId = link.note_id;
    } else {
      if (!noteIdParam) throw ApiError.badRequest('VALIDATION_ERROR', { issues: [{ path: 'noteId', message: 'noteId is required for folder share links' }] });
      const parsed = z.string().uuid().safeParse(noteIdParam);
      if (!parsed.success) throw ApiError.badRequest('VALIDATION_ERROR', { issues: [{ path: 'noteId', message: 'Invalid noteId' }] });
      noteId = parsed.data;
    }
    const rows = await this.prisma.$queryRaw<
      Array<{ id: string; title: string; folder_id: string | null; is_locked: boolean; deleted_at: Date | null; owner_id: string }>
    >`SELECT id, title, folder_id, is_locked, deleted_at, owner_id FROM notes WHERE id = ${noteId}::uuid LIMIT 1`;
    const note = rows[0];
    if (!note || note.deleted_at) throw ApiError.notFound();
    if (link.folder_id && note.folder_id !== link.folder_id) throw ApiError.notFound();
    if (note.is_locked) throw ApiError.forbidden('NOTE_LOCKED');
    return note;
  }

  private guestCommentDto(row: GuestCommentRow, guest: GuestCookiePayload, permission: LinkRow['permission']) {
    const own = row.guest_token_hash !== null && row.guest_token_hash === sha256hex(guest.gid) && permission !== 'VIEW';
    return {
      id: row.id,
      parentId: row.parent_id,
      body: row.body,
      author: null as null,
      guestName: row.guest_name,
      anchor: null,
      isResolved: row.is_resolved,
      editedAt: row.edited_at ? row.edited_at.toISOString() : null,
      isHidden: false,
      canEdit: own,
      canDelete: own,
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
    };
  }

  private async loadVisibleGuestComments(noteId: string, guest: GuestCookiePayload, permission: LinkRow['permission']) {
    const rows = await this.prisma.$queryRaw<GuestCommentRow[]>`
      SELECT id, note_id, parent_id, author_id, guest_name, guest_token_hash, body, is_resolved, edited_at, is_hidden, created_at, updated_at
      FROM comments
      WHERE note_id = ${noteId}::uuid AND deleted_at IS NULL AND is_hidden = false
      ORDER BY created_at ASC, id ASC`;
    const roots = rows.filter((r) => r.parent_id === null);
    const repliesByParent = new Map<string, GuestCommentRow[]>();
    const visibleIds = new Set(roots.map((r) => r.id));
    for (const r of rows) {
      if (r.parent_id && visibleIds.has(r.parent_id)) {
        const list = repliesByParent.get(r.parent_id) ?? [];
        list.push(r);
        repliesByParent.set(r.parent_id, list);
      }
    }
    return roots.map((root) => ({
      ...this.guestCommentDto(root, guest, permission),
      replies: (repliesByParent.get(root.id) ?? []).map((r) => this.guestCommentDto(r, guest, permission)),
    }));
  }

  async listComments(token: string, noteIdParam: string | undefined, req: Request, res: Response) {
    const link = await this.resolveLink(token);
    const guest = this.ensureGuest(link, req, res);
    const note = await this.resolveGuestNote(link, noteIdParam);
    return { items: await this.loadVisibleGuestComments(note.id, guest, link.permission) };
  }

  async createComment(token: string, noteIdParam: string | undefined, body: GuestCommentInput, req: Request, res: Response, meta: ActorMeta) {
    const link = await this.resolveLink(token);
    const guest = this.ensureGuest(link, req, res);
    this.assertPermission(link, 'COMMENT');
    await this.rateLimit.enforce([{ bucket: 'share:comment:ip', subject: meta.ip ?? 'unknown', limit: 30, windowSec: 600 }]);
    const note = await this.resolveGuestNote(link, noteIdParam);
    if (body.parentId) {
      const parentRows = await this.prisma.$queryRaw<Array<{ id: string; parent_id: string | null; is_hidden: boolean; deleted_at: Date | null; note_id: string | null }>>`
        SELECT id, parent_id, is_hidden, deleted_at, note_id FROM comments WHERE id = ${body.parentId}::uuid LIMIT 1`;
      const parent = parentRows[0];
      if (!parent || parent.deleted_at || parent.is_hidden || parent.note_id !== note.id) throw ApiError.notFound();
      if (parent.parent_id !== null) throw ApiError.unprocessable('INVALID_STATE', null, 'Chỉ hỗ trợ trả lời 1 cấp.');
    }
    const rows = await this.prisma.$queryRaw<GuestCommentRow[]>`
      INSERT INTO comments (note_id, parent_id, author_id, guest_name, guest_token_hash, body)
      VALUES (${note.id}::uuid, ${body.parentId ?? null}::uuid, NULL, ${body.guestName}, ${sha256hex(guest.gid)}, ${body.body})
      RETURNING id, note_id, parent_id, author_id, guest_name, guest_token_hash, body, is_resolved, edited_at, is_hidden, created_at, updated_at`;
    const row = rows[0];
    try {
      await this.notifications.notify({
        userId: note.owner_id,
        type: 'NEW_COMMENT',
        title: `${body.guestName} (khách) đã bình luận trong "${note.title}"`,
        body: body.body.slice(0, 200),
        data: { commentId: row.id, resourceType: 'NOTE', resourceId: note.id, shareLinkId: link.id },
        dedupeKey: `comment:${row.id}:${note.owner_id}`,
        url: `/notes/${note.id}`,
      });
    } catch {
      /* best effort */
    }
    await this.audit.log({
      action: 'comment.guest_create', resourceType: 'note', resourceId: note.id,
      changes: { commentId: row.id, shareLinkId: link.id, guestName: body.guestName }, ...meta,
    });
    return this.guestCommentDto(row, guest, link.permission);
  }

  private async loadOwnGuestComment(link: LinkRow, commentId: string, guest: GuestCookiePayload) {
    const rows = await this.prisma.$queryRaw<Array<GuestCommentRow & { note_folder_id: string | null; note_is_locked: boolean }>>`
      SELECT c.id, c.note_id, c.parent_id, c.author_id, c.guest_name, c.guest_token_hash, c.body, c.is_resolved, c.edited_at, c.is_hidden,
             c.created_at, c.updated_at, n.folder_id AS note_folder_id, n.is_locked AS note_is_locked
      FROM comments c JOIN notes n ON n.id = c.note_id
      WHERE c.id = ${commentId}::uuid AND c.note_id IS NOT NULL AND c.deleted_at IS NULL
      LIMIT 1`;
    const row = rows[0];
    if (!row) throw ApiError.notFound();
    const inLinkScope = link.note_id ? row.note_id === link.note_id : row.note_folder_id === link.folder_id;
    if (!inLinkScope) throw ApiError.notFound();
    if (row.note_is_locked) throw ApiError.forbidden('NOTE_LOCKED');
    if (row.guest_token_hash === null || row.guest_token_hash !== sha256hex(guest.gid)) throw ApiError.notFound();
    return row;
  }

  async updateComment(token: string, noteIdParam: string | undefined, commentId: string, body: string, req: Request, res: Response) {
    const link = await this.resolveLink(token);
    const guest = this.ensureGuest(link, req, res);
    if (link.folder_id && noteIdParam !== undefined) {
      // đảm bảo noteId (nếu gửi kèm) hợp lệ & trong phạm vi link
      await this.resolveGuestNote(link, noteIdParam);
    }
    this.assertPermission(link, 'COMMENT');
    await this.loadOwnGuestComment(link, commentId, guest);
    const rows = await this.prisma.$queryRaw<GuestCommentRow[]>`
      UPDATE comments SET body = ${body}, edited_at = now(), updated_at = now()
      WHERE id = ${commentId}::uuid AND deleted_at IS NULL
      RETURNING id, note_id, parent_id, author_id, guest_name, guest_token_hash, body, is_resolved, edited_at, is_hidden, created_at, updated_at`;
    return this.guestCommentDto(rows[0], guest, link.permission);
  }

  async deleteComment(token: string, noteIdParam: string | undefined, commentId: string, req: Request, res: Response) {
    const link = await this.resolveLink(token);
    const guest = this.ensureGuest(link, req, res);
    if (link.folder_id && noteIdParam !== undefined) await this.resolveGuestNote(link, noteIdParam);
    this.assertPermission(link, 'COMMENT');
    await this.loadOwnGuestComment(link, commentId, guest);
    await this.prisma.$executeRaw`UPDATE comments SET deleted_at = now(), updated_at = now() WHERE id = ${commentId}::uuid AND deleted_at IS NULL`;
    return { ok: true as const };
  }
}