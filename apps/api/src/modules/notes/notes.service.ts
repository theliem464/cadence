import { Injectable } from '@nestjs/common';
import { Prisma } from '@cadence/db';
import {
  EMPTY_TIPTAP_DOC,
  sanitizeTiptapDoc,
  TiptapValidationError,
  type CreateNoteInput,
  type ListNotesQuery,
  type ResourceRole,
  type UpdateNoteInput,
  type UpdateNoteStateInput,
} from '@cadence/shared';
import { PrismaService } from '../../infra/prisma.service';
import { SettingsService } from '../../infra/settings.service';
import { AuditService } from '../../infra/audit.service';
import { ApiError } from '../../common/api-error';
import { decodeCursor, encodeCursor } from '../../common/pagination';
import type { Actor, ActorMeta, ImpactUser, MoveImpact } from '../../common/actor';
import { tiptapToHtml, tiptapToMarkdown } from './tiptap-export';
import { StorageService } from '../../infra/storage.service';
import { CollabService } from '../collab/collab.service';
import { PermissionService, type AccessInfo } from '../rbac/permission.service';

interface NoteRow {
  id: string;
  owner_id: string;
  folder_id: string | null;
  title: string;
  content_json: unknown;
  content_text: string;
  version: number;
  viewer_download_enabled: boolean;
  is_locked: boolean;
  created_at: Date;
  updated_at: Date;
  deleted_at: Date | null;
  purge_at: Date | null;
}

interface NoteListRow {
  id: string;
  owner_id: string;
  folder_id: string | null;
  title: string;
  content_text: string;
  version: number;
  viewer_download_enabled: boolean;
  is_locked: boolean;
  created_at: Date;
  updated_at: Date;
  deleted_at: Date | null;
  purge_at: Date | null;
  is_pinned: boolean;
  is_favorite: boolean;
  is_archived: boolean;
}

export interface TagDto {
  id: string;
  name: string;
  color: string;
  ownerId: string;
}

function sanitizeContent(input: unknown): { doc: unknown; text: string } {
  try {
    return sanitizeTiptapDoc(input);
  } catch (err) {
    if (err instanceof TiptapValidationError) {
      throw ApiError.badRequest('INVALID_CONTENT', { reason: err.message });
    }
    throw err;
  }
}

@Injectable()
export class NotesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly perms: PermissionService,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
    private readonly collab: CollabService,
  ) {}

  private async tagsForNotes(noteIds: string[]): Promise<Map<string, TagDto[]>> {
    const out = new Map<string, TagDto[]>();
    if (noteIds.length === 0) return out;
    const rows = await this.prisma.$queryRaw<
      Array<{ note_id: string; id: string; name: string; color: string; owner_id: string }>
    >`
      SELECT nt.note_id, t.id, t.name, t.color, t.owner_id
      FROM note_tags nt JOIN tags t ON t.id = nt.tag_id
      WHERE nt.note_id = ANY(${noteIds}::uuid[])
      ORDER BY t.name ASC`;
    for (const r of rows) {
      const list = out.get(r.note_id) ?? [];
      list.push({ id: r.id, name: r.name, color: r.color, ownerId: r.owner_id });
      out.set(r.note_id, list);
    }
    return out;
  }

  private async fullDto(actor: Actor, note: NoteRow, access: AccessInfo, state?: { is_pinned: boolean; is_favorite: boolean; is_archived: boolean } | null) {
    const tags = (await this.tagsForNotes([note.id])).get(note.id) ?? [];
    const st = state === undefined
      ? await this.prisma.noteUserState.findUnique({ where: { note_id_user_id: { note_id: note.id, user_id: actor.id } } })
      : state;
    return {
      id: note.id,
      ownerId: note.owner_id,
      folderId: note.folder_id,
      title: note.title,
      contentJson: note.content_json,
      contentText: note.content_text,
      version: note.version,
      viewerDownloadEnabled: note.viewer_download_enabled,
      isLocked: note.is_locked,
      role: access.role,
      via: access.via,
      tags,
      state: {
        isPinned: st?.is_pinned ?? false,
        isFavorite: st?.is_favorite ?? false,
        isArchived: st?.is_archived ?? false,
      },
      isDeleted: note.deleted_at !== null,
      deletedAt: note.deleted_at ? note.deleted_at.toISOString() : null,
      purgeAt: note.purge_at ? note.purge_at.toISOString() : null,
      createdAt: note.created_at.toISOString(),
      updatedAt: note.updated_at.toISOString(),
    };
  }

  // ------------------------------------------------------------------ list
  async list(actor: Actor, query: ListNotesQuery) {
    const map = await this.perms.getFolderAccessMap(actor.id);
    const active = await this.perms.getActiveFolderIds([...map.keys()]);
    const activeFolderIds = [...active];
    const cur = decodeCursor<{ t: string; id: string }>(query.cursor);

    if (query.folderId) {
      if (!map.has(query.folderId)) throw ApiError.notFound();
      if (query.scope !== 'trash' && !active.has(query.folderId)) throw ApiError.notFound();
    }

    const conds: Prisma.Sql[] = [];
    const directMember = Prisma.sql`EXISTS (SELECT 1 FROM resource_members m WHERE m.note_id = n.id AND m.user_id = ${actor.id}::uuid)`;
    conds.push(Prisma.sql`(n.owner_id = ${actor.id}::uuid OR n.folder_id = ANY(${activeFolderIds}::uuid[]) OR ${directMember})`);
    if (query.scope === 'trash') {
      conds.push(Prisma.sql`n.deleted_at IS NOT NULL`);
    } else {
      conds.push(Prisma.sql`n.deleted_at IS NULL`);
      conds.push(Prisma.sql`(n.folder_id IS NULL OR n.folder_id = ANY(${activeFolderIds}::uuid[]) OR ${directMember})`);
      if (query.scope === 'archived') {
        conds.push(Prisma.sql`COALESCE(s.is_archived, false) = true`);
      } else {
        conds.push(Prisma.sql`COALESCE(s.is_archived, false) = false`);
        if (query.scope === 'pinned') conds.push(Prisma.sql`COALESCE(s.is_pinned, false) = true`);
        if (query.scope === 'favorite') conds.push(Prisma.sql`COALESCE(s.is_favorite, false) = true`);
      }
    }
    if (query.folderId) conds.push(Prisma.sql`n.folder_id = ${query.folderId}::uuid`);
    if (query.tagId) {
      conds.push(Prisma.sql`EXISTS (SELECT 1 FROM note_tags nt WHERE nt.note_id = n.id AND nt.tag_id = ${query.tagId}::uuid)`);
    }
    if (cur) {
      conds.push(Prisma.sql`(n.updated_at, n.id) < (${new Date(cur.t)}::timestamptz, ${cur.id}::uuid)`);
    }

    const rows = await this.prisma.$queryRaw<NoteListRow[]>`
      SELECT n.id, n.owner_id, n.folder_id, n.title, n.content_text, n.version, n.viewer_download_enabled, n.is_locked,
             n.created_at, n.updated_at, n.deleted_at, n.purge_at,
             COALESCE(s.is_pinned, false) AS is_pinned,
             COALESCE(s.is_favorite, false) AS is_favorite,
             COALESCE(s.is_archived, false) AS is_archived
      FROM notes n
      LEFT JOIN note_user_states s ON s.note_id = n.id AND s.user_id = ${actor.id}::uuid
      WHERE ${Prisma.join(conds, ' AND ')}
      ORDER BY n.updated_at DESC, n.id DESC
      LIMIT ${query.limit + 1}
    `;

    const hasMore = rows.length > query.limit;
    const pageRows = hasMore ? rows.slice(0, query.limit) : rows;
    const directRoles = await this.perms.getDirectNoteRoles(actor.id, pageRows.map((r) => r.id));

    const items = [];
    for (const r of pageRows) {
      const access = await this.perms.accessForLoadedNote(
        actor.id,
        {
          id: r.id,
          owner_id: r.owner_id,
          folder_id: r.folder_id,
          viewer_download_enabled: r.viewer_download_enabled,
          is_locked: r.is_locked,
        },
        map,
        directRoles.get(r.id) ?? null,
        actor.sessionId,
      );
      if (!access) continue; // phòng thủ: không bao giờ trả note không có quyền
      const hideContent = access.isLocked && !access.unlocked;
      items.push({
        id: r.id,
        ownerId: r.owner_id,
        folderId: r.folder_id,
        title: hideContent ? null : r.title,
        excerpt: hideContent ? null : r.content_text.slice(0, 200),
        version: r.version,
        isLocked: r.is_locked,
        role: access.role,
        via: access.via,
        state: { isPinned: r.is_pinned, isFavorite: r.is_favorite, isArchived: r.is_archived },
        isDeleted: r.deleted_at !== null,
        deletedAt: r.deleted_at ? r.deleted_at.toISOString() : null,
        purgeAt: r.purge_at ? r.purge_at.toISOString() : null,
        createdAt: r.created_at.toISOString(),
        updatedAt: r.updated_at.toISOString(),
      });
    }
    const last = pageRows[pageRows.length - 1];
    return {
      items,
      nextCursor: hasMore && last ? encodeCursor({ t: last.updated_at.toISOString(), id: last.id }) : null,
    };
  }

  // ------------------------------------------------------------------ get
  async get(actor: Actor, id: string, sessionId?: string) {
    const note = await this.prisma.note.findUnique({ where: { id } });
    if (!note) throw ApiError.notFound();
    const access = await this.perms.getAccess(actor.id, 'note', id, sessionId ?? actor.sessionId);
    if (!access) throw ApiError.notFound();
    this.perms.assertAction(actor.id, 'view', access);
    return this.fullDto(actor, note, access);
  }

  // ------------------------------------------------------------------ create
  async create(actor: Actor, input: CreateNoteInput, meta: ActorMeta) {
    const content = input.contentJson !== undefined ? sanitizeContent(input.contentJson) : { doc: EMPTY_TIPTAP_DOC, text: '' };
    if (input.folderId) {
      const folderAccess = await this.perms.getAccess(actor.id, 'folder', input.folderId);
      if (!folderAccess) throw ApiError.notFound();
      this.perms.assertAction(actor.id, 'create_child', folderAccess);
      const folder = await this.prisma.folder.findUnique({ where: { id: input.folderId }, select: { deleted_at: true } });
      if (!folder || folder.deleted_at) throw ApiError.conflict('FOLDER_DELETED');
    }
    const note = await this.prisma.$transaction(async (tx) => {
      const created = await tx.note.create({
        data: {
          owner_id: actor.id,
          folder_id: input.folderId ?? null,
          title: input.title ?? '',
          content_json: content.doc as object,
          content_text: content.text,
          last_edited_by: actor.id,
        },
      });
      // Người tạo note được grant OWNER tường minh (OWNER folder vẫn có OWNER ngầm theo quy tắc 1)
      await tx.resourceMember.create({
        data: { note_id: created.id, user_id: actor.id, role: 'OWNER', granted_by: actor.id },
      });
      return created;
    });
    await this.audit.log({
      actorId: actor.id,
      actorRole: actor.role,
      action: 'note.create',
      resourceType: 'note',
      resourceId: note.id,
      changes: { title: note.title, folderId: note.folder_id },
      ...meta,
    });
    return this.get(actor, note.id, actor.sessionId);
  }

  // ------------------------------------------------------------------ update (auto-save + optimistic lock)
  async update(actor: Actor, id: string, input: UpdateNoteInput, meta: ActorMeta) {
    const access = await this.perms.assertAccess(actor.id, 'note', id, 'edit_content', actor.sessionId);
    const note = await this.prisma.note.findUniqueOrThrow({ where: { id } });
    if (note.deleted_at) throw ApiError.conflict('INVALID_STATE');

    const title = input.title !== undefined ? input.title : note.title;
    const content = input.contentJson !== undefined ? sanitizeContent(input.contentJson) : null;
    const doc = content ? content.doc : note.content_json;
    const text = content ? content.text : note.content_text;
    const vde = input.viewerDownloadEnabled !== undefined ? input.viewerDownloadEnabled : note.viewer_download_enabled;

    const updatedCount = await this.prisma.$executeRaw`
      UPDATE notes
      SET title = ${title},
          content_json = ${JSON.stringify(doc)}::jsonb,
          content_text = ${text},
          content_markdown = NULL,
          viewer_download_enabled = ${vde},
          version = version + 1,
          last_edited_by = ${actor.id}::uuid,
          updated_at = now()
      WHERE id = ${id}::uuid AND version = ${input.version} AND deleted_at IS NULL
    `;
    if (updatedCount === 0) {
      const current = await this.prisma.note.findUnique({ where: { id }, select: { version: true, deleted_at: true } });
      if (!current) throw ApiError.notFound();
      if (current.deleted_at) throw ApiError.conflict('INVALID_STATE');
      throw ApiError.conflict('VERSION_CONFLICT', { currentVersion: current.version });
    }
    const updated = await this.prisma.note.findUniqueOrThrow({ where: { id } });
    // Snapshot tự động: tối đa 1 bản AUTO / 10 phút cho mỗi note (giữ lịch sử khi đang sửa liên tục)
    try {
      const recent = await this.prisma.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM note_versions
        WHERE note_id = ${id}::uuid AND kind = 'AUTO' AND created_at > now() - interval '10 minutes'
        LIMIT 1`;
      if (recent.length === 0) {
        await this.prisma.$executeRaw`
          INSERT INTO note_versions (note_id, version_number, title, content_json, content_text, created_by, kind, source_version)
          VALUES (${id}::uuid, ${updated.version}, ${updated.title}, ${JSON.stringify(updated.content_json)}::jsonb, ${updated.content_text},
                  ${actor.id}::uuid, 'AUTO', ${note.version})
          ON CONFLICT (note_id, version_number) DO NOTHING`;
      }
    } catch {
      // Snapshot lỗi không được làm hỏng việc lưu nội dung chính
    }
    await this.audit.log({
      actorId: actor.id,
      actorRole: actor.role,
      action: 'note.update',
      resourceType: 'note',
      resourceId: id,
      changes: {
        version: { before: note.version, after: updated.version },
        titleChanged: title !== note.title,
        contentChanged: content !== null,
        viewerDownloadEnabled: { before: note.viewer_download_enabled, after: vde },
      },
      ...meta,
    });
    const freshAccess = await this.perms.getAccess(actor.id, 'note', id, actor.sessionId);
    if (!freshAccess) throw ApiError.notFound();
    return this.fullDto(actor, updated, freshAccess);
  }

  // ------------------------------------------------------------------ per-user state
  async updateState(actor: Actor, id: string, input: UpdateNoteStateInput) {
    const access = await this.perms.getAccess(actor.id, 'note', id, actor.sessionId);
    if (!access) throw ApiError.notFound();
    const state = await this.prisma.noteUserState.upsert({
      where: { note_id_user_id: { note_id: id, user_id: actor.id } },
      create: {
        note_id: id,
        user_id: actor.id,
        is_pinned: input.isPinned ?? false,
        is_favorite: input.isFavorite ?? false,
        is_archived: input.isArchived ?? false,
      },
      update: {
        ...(input.isPinned !== undefined ? { is_pinned: input.isPinned } : {}),
        ...(input.isFavorite !== undefined ? { is_favorite: input.isFavorite } : {}),
        ...(input.isArchived !== undefined ? { is_archived: input.isArchived } : {}),
      },
    });
    return {
      isPinned: state.is_pinned,
      isFavorite: state.is_favorite,
      isArchived: state.is_archived,
    };
  }

  // ------------------------------------------------------------------ trash
  async softDelete(actor: Actor, id: string, meta: ActorMeta) {
    await this.perms.assertAccess(actor.id, 'note', id, 'soft_delete', actor.sessionId);
    const note = await this.prisma.note.findUniqueOrThrow({ where: { id } });
    if (note.deleted_at) throw ApiError.conflict('INVALID_STATE');
    const retentionDays = await this.settings.getTrashRetentionDays();
    const purgeAt = new Date(Date.now() + retentionDays * 86_400_000);
    await this.prisma.note.update({
      where: { id },
      data: { deleted_at: new Date(), deleted_by: actor.id, purge_at: purgeAt },
    });
    await this.audit.log({
      actorId: actor.id,
      actorRole: actor.role,
      action: 'note.delete',
      resourceType: 'note',
      resourceId: id,
      changes: { purgeAt: purgeAt.toISOString(), retentionDays },
      ...meta,
    });
    await this.collab.publishRecheck();
    return { ok: true, purgeAt: purgeAt.toISOString() };
  }

  async restore(actor: Actor, id: string, meta: ActorMeta) {
    const access = await this.perms.getAccess(actor.id, 'note', id);
    if (!access) throw ApiError.notFound();
    if (access.role !== 'OWNER') throw ApiError.forbidden();
    const note = await this.prisma.note.findUniqueOrThrow({ where: { id } });
    if (!note.deleted_at) throw ApiError.conflict('INVALID_STATE');
    if (note.folder_id) {
      const active = await this.perms.getActiveFolderIds([note.folder_id]);
      if (!active.has(note.folder_id)) throw ApiError.conflict('FOLDER_DELETED');
    }
    await this.prisma.note.update({
      where: { id },
      data: { deleted_at: null, deleted_by: null, purge_at: null },
    });
    await this.audit.log({
      actorId: actor.id,
      actorRole: actor.role,
      action: 'note.restore',
      resourceType: 'note',
      resourceId: id,
      ...meta,
    });
    return { ok: true };
  }

  async permanentDelete(actor: Actor, id: string, meta: ActorMeta) {
    const access = await this.perms.getAccess(actor.id, 'note', id);
    if (!access) throw ApiError.notFound();
    if (access.role !== 'OWNER') throw ApiError.forbidden();
    const note = await this.prisma.note.findUniqueOrThrow({ where: { id } });
    if (!note.deleted_at) throw ApiError.conflict('INVALID_STATE');
    const atts = await this.prisma.$queryRaw<Array<{ file_key: string; size_bytes: bigint; uploaded_by: string; status: string }>>`
      SELECT file_key, size_bytes, uploaded_by, status::text AS status FROM attachments WHERE note_id = ${id}::uuid`;
    await this.prisma.$transaction(async (tx) => {
      const perUser = new Map<string, bigint>();
      for (const a of atts) {
        if (a.status === 'READY' && a.size_bytes > 0n) perUser.set(a.uploaded_by, (perUser.get(a.uploaded_by) ?? 0n) + a.size_bytes);
      }
      for (const [uid, total] of perUser) {
        await tx.$executeRaw`
          UPDATE users SET storage_used_bytes = GREATEST(0, storage_used_bytes - ${total}), updated_at = now() WHERE id = ${uid}::uuid`;
      }
      await tx.note.delete({ where: { id } });
    });
    for (const a of atts) await this.storage.deleteObject(a.file_key);
    await this.audit.log({
      actorId: actor.id,
      actorRole: actor.role,
      action: 'note.delete_permanent',
      resourceType: 'note',
      resourceId: id,
      ...meta,
    });
    await this.collab.publishRecheck();
    return { ok: true };
  }

  // ------------------------------------------------------------------ move
  private async computeMoveImpact(
    note: { id: string; owner_id: string; folder_id: string | null },
    destFolderId: string | null,
  ): Promise<MoveImpact> {
    const srcChain = note.folder_id ? await this.perms.getAncestorIds(note.folder_id) : [];
    const dstChain = destFolderId ? await this.perms.getAncestorIds(destFolderId) : [];
    const chainIds = Array.from(new Set([...srcChain, ...dstChain]));
    const grants = await this.prisma.resourceMember.findMany({
      where: {
        OR: [
          { note_id: note.id },
          ...(chainIds.length ? [{ folder_id: { in: chainIds } }] : []),
        ],
      },
      select: { user_id: true, role: true, folder_id: true, note_id: true },
    });
    const chainFolders = chainIds.length
      ? await this.prisma.folder.findMany({ where: { id: { in: chainIds } }, select: { id: true, owner_id: true } })
      : [];
    const candidates = new Set<string>([note.owner_id]);
    for (const g of grants) candidates.add(g.user_id);
    for (const f of chainFolders) candidates.add(f.owner_id);

    const directNote = new Map<string, ResourceRole>();
    for (const g of grants) if (g.note_id === note.id) directNote.set(g.user_id, g.role);

    const users = await this.prisma.user.findMany({
      where: { id: { in: [...candidates] } },
      select: { id: true, display_name: true, email: true },
    });
    const info = new Map(users.map((u) => [u.id, u]));

    const loses: ImpactUser[] = [];
    const gains: ImpactUser[] = [];
    for (const uid of candidates) {
      const map = await this.perms.getFolderAccessMap(uid);
      const direct = directNote.get(uid) ?? null;
      const beforeEntry = note.folder_id ? map.get(note.folder_id) : undefined;
      const before = this.perms.resolveNoteRole(uid, note, beforeEntry, direct) !== null;
      // Quyền của note không đổi khi di chuyển ra root; khi vào folder đích, note thừa hưởng quyền folder đích
      const destEntry = destFolderId ? map.get(destFolderId) : undefined;
      const after = this.perms.resolveNoteRole(uid, note, destEntry, direct) !== null;
      const u = info.get(uid);
      if (before && !after) loses.push({ userId: uid, displayName: u?.display_name ?? null, email: u?.email ?? null });
      if (!before && after) gains.push({ userId: uid, displayName: u?.display_name ?? null, email: u?.email ?? null });
    }
    return { loses, gains };
  }

  private async loadAndAuthorizeMove(actor: Actor, id: string, destFolderId: string | null) {
    const note = await this.prisma.note.findUnique({ where: { id } });
    if (!note) throw ApiError.notFound();
    const access = await this.perms.getAccess(actor.id, 'note', id, actor.sessionId);
    if (!access) throw ApiError.notFound();
    this.perms.assertAction(actor.id, 'move', access);
    if (note.deleted_at) throw ApiError.conflict('INVALID_STATE');
    if (destFolderId) {
      const destAccess = await this.perms.getAccess(actor.id, 'folder', destFolderId);
      if (!destAccess) throw ApiError.notFound();
      this.perms.assertAction(actor.id, 'move', destAccess);
      const active = await this.perms.getActiveFolderIds([destFolderId]);
      if (!active.has(destFolderId)) throw ApiError.notFound();
    }
    return note;
  }

  async getMoveImpact(actor: Actor, id: string, to: string) {
    const destFolderId = to === 'root' ? null : to;
    const note = await this.loadAndAuthorizeMove(actor, id, destFolderId);
    const impact = await this.computeMoveImpact(note, destFolderId);
    return { noteId: id, fromFolderId: note.folder_id, toFolderId: destFolderId, ...impact };
  }

  async move(actor: Actor, id: string, destFolderId: string | null, meta: ActorMeta) {
    const note = await this.loadAndAuthorizeMove(actor, id, destFolderId);
    if (note.folder_id === destFolderId) {
      const access = await this.perms.getAccess(actor.id, 'note', id, actor.sessionId);
      return { note: await this.fullDto(actor, note, access!), impact: { loses: [], gains: [] } as MoveImpact };
    }
    const impact = await this.computeMoveImpact(note, destFolderId);
    const updated = await this.prisma.note.update({ where: { id }, data: { folder_id: destFolderId } });
    await this.audit.log({
      actorId: actor.id,
      actorRole: actor.role,
      action: 'note.move',
      resourceType: 'note',
      resourceId: id,
      changes: {
        fromFolderId: note.folder_id,
        toFolderId: destFolderId,
        loses: impact.loses.map((u) => u.userId),
        gains: impact.gains.map((u) => u.userId),
      },
      ...meta,
    });
    const access = await this.perms.getAccess(actor.id, 'note', id, actor.sessionId);
    if (!access) throw ApiError.notFound();
    return { note: await this.fullDto(actor, updated, access), impact };
  }

  // ------------------------------------------------------------------ tags
  async putTags(actor: Actor, noteId: string, tagIds: string[], meta: ActorMeta) {
    await this.perms.assertAccess(actor.id, 'note', noteId, 'edit_content', actor.sessionId);
    const unique = [...new Set(tagIds)];
    const owned = await this.prisma.tag.findMany({
      where: { owner_id: actor.id, id: { in: unique } },
      select: { id: true },
    });
    if (owned.length !== unique.length) {
      throw ApiError.badRequest('VALIDATION_ERROR', {
        issues: [{ path: 'tagIds', message: 'Một hoặc nhiều thẻ không tồn tại hoặc không thuộc sở hữu của bạn' }],
      });
    }
    await this.prisma.$transaction(async (tx) => {
      // Chỉ gỡ các thẻ do chính user sở hữu; thẻ của người khác trên note được giữ nguyên
      await tx.$executeRaw`
        DELETE FROM note_tags nt USING tags t
        WHERE nt.tag_id = t.id AND nt.note_id = ${noteId}::uuid AND t.owner_id = ${actor.id}::uuid`;
      for (const tagId of unique) {
        await tx.noteTag.createMany({ data: [{ note_id: noteId, tag_id: tagId }], skipDuplicates: true });
      }
    });
    await this.audit.log({
      actorId: actor.id,
      actorRole: actor.role,
      action: 'note.tags_update',
      resourceType: 'note',
      resourceId: noteId,
      changes: { tagIds: unique },
      ...meta,
    });
    return { tags: (await this.tagsForNotes([noteId])).get(noteId) ?? [] };
  }

  /** Xuất nội dung note (md/json/html) — yêu cầu quyền export_content (note khóa → 403 NOTE_LOCKED). */
  async exportNote(actor: Actor, noteId: string, format: 'md' | 'json' | 'html') {
    await this.perms.assertAccess(actor.id, 'note', noteId, 'export_content', actor.sessionId);
    const note = await this.prisma.note.findUnique({ where: { id: noteId } });
    if (!note) throw ApiError.notFound();
    if (note.deleted_at) throw ApiError.conflict('INVALID_STATE');
    const title = note.title || 'note';
    const safeName = title.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').replace(/[^a-zA-Z0-9-_]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'note';
    if (format === 'json') {
      return {
        filename: `${safeName}.json`, mime: 'application/json',
        content: JSON.stringify({ title: note.title, version: note.version, contentJson: note.content_json, contentText: note.content_text, exportedAt: new Date().toISOString() }, null, 2),
      };
    }
    if (format === 'html') {
      const escTitle = title.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] ?? c));
      return {
        filename: `${safeName}.html`, mime: 'text/html',
        content: `<!doctype html><html lang="vi"><head><meta charset="utf-8"><title>${escTitle}</title></head><body><h1>${escTitle}</h1>${tiptapToHtml(note.content_json)}</body></html>`,
      };
    }
    const md = tiptapToMarkdown(note.content_json);
    return { filename: `${safeName}.md`, mime: 'text/markdown', content: `${note.title ? `# ${note.title}\n\n` : ''}${md}` };
  }
}