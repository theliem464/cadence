import { Injectable } from '@nestjs/common';
import { Prisma } from '@cadence/db';
import {
  LIMITS,
  type CreateFolderInput,
  type ResourceRole,
  type UpdateFolderInput,
} from '@cadence/shared';
import { PrismaService } from '../../infra/prisma.service';
import { SettingsService } from '../../infra/settings.service';
import { AuditService } from '../../infra/audit.service';
import { ApiError } from '../../common/api-error';
import { decodeCursor, pageFromRows } from '../../common/pagination';
import type { Actor, ActorMeta, ImpactUser, MoveImpact } from '../../common/actor';
import {
  PermissionService,
  type AccessInfo,
  type FolderAccessEntry,
} from '../rbac/permission.service';

interface FolderRow {
  id: string;
  owner_id: string;
  parent_id: string | null;
  name: string;
  color: string | null;
  icon: string | null;
  sort_order: number;
  depth: number;
  deleted_at: Date | null;
  purge_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

function toFolderDto(f: FolderRow, access?: AccessInfo) {
  return {
    id: f.id,
    ownerId: f.owner_id,
    parentId: f.parent_id,
    name: f.name,
    color: f.color,
    icon: f.icon,
    sortOrder: f.sort_order,
    depth: f.depth,
    role: access?.role ?? null,
    via: access?.via ?? null,
    deletedAt: f.deleted_at ? f.deleted_at.toISOString() : null,
    purgeAt: f.purge_at ? f.purge_at.toISOString() : null,
    createdAt: f.created_at.toISOString(),
    updatedAt: f.updated_at.toISOString(),
  };
}

function isPrismaError(err: unknown, code: string): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === code;
}

@Injectable()
export class FoldersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly perms: PermissionService,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
  ) {}

  private async getActiveSetForUser(userId: string): Promise<{ map: Map<string, FolderAccessEntry>; active: Set<string> }> {
    const map = await this.perms.getFolderAccessMap(userId);
    const active = await this.perms.getActiveFolderIds([...map.keys()]);
    return { map, active };
  }

  async list(
    actor: Actor,
    query: { trashed?: boolean; parentId?: string; cursor?: string; limit: number },
  ) {
    const { map, active } = await this.getActiveSetForUser(actor.id);
    let ids = [...map.keys()];
    if (query.trashed) {
      if (ids.length === 0) return { items: [], nextCursor: null };
      const rows = await this.prisma.folder.findMany({
        where: { id: { in: ids }, deleted_at: { not: null } },
        select: { id: true },
      });
      ids = rows.map((r) => r.id);
    } else {
      ids = ids.filter((id) => active.has(id));
    }
    if (ids.length === 0) return { items: [], nextCursor: null };
    const cur = decodeCursor<{ t: string; id: string }>(query.cursor);
    const rows = await this.prisma.folder.findMany({
      where: {
        id: { in: ids },
        ...(query.parentId ? { parent_id: query.parentId } : {}),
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
      items: page.items.map((f) => toFolderDto(f, { ...map.get(f.id)!, type: 'folder', id: f.id } as AccessInfo)),
      nextCursor: page.nextCursor,
    };
  }

  async get(actor: Actor, id: string) {
    const access = await this.perms.assertAccess(actor.id, 'folder', id, 'view');
    const folder = await this.prisma.folder.findUniqueOrThrow({ where: { id } });
    return toFolderDto(folder, access);
  }

  async create(actor: Actor, input: CreateFolderInput, meta: ActorMeta) {
    let parent: { id: string; depth: number; deleted_at: Date | null } | null = null;
    if (input.parentId) {
      const parentAccess = await this.perms.getAccess(actor.id, 'folder', input.parentId);
      if (!parentAccess) throw ApiError.notFound();
      this.perms.assertAction(actor.id, 'create_child', parentAccess);
      parent = await this.prisma.folder.findUnique({
        where: { id: input.parentId },
        select: { id: true, depth: true, deleted_at: true },
      });
      if (!parent || parent.deleted_at) throw ApiError.conflict('FOLDER_DELETED');
      if (parent.depth >= LIMITS.FOLDER_MAX_DEPTH) {
        throw ApiError.unprocessable('FOLDER_DEPTH_EXCEEDED', { maxDepth: LIMITS.FOLDER_MAX_DEPTH });
      }
    }
    try {
      const folder = await this.prisma.folder.create({
        data: {
          owner_id: actor.id,
          created_by: actor.id,
          parent_id: input.parentId ?? null,
          name: input.name,
          color: input.color ?? null,
          icon: input.icon ?? null,
          depth: parent ? parent.depth + 1 : 1,
        },
      });
      await this.audit.log({
        actorId: actor.id,
        actorRole: actor.role,
        action: 'folder.create',
        resourceType: 'folder',
        resourceId: folder.id,
        changes: { name: folder.name, parentId: folder.parent_id },
        ...meta,
      });
      const access = await this.perms.getAccess(actor.id, 'folder', folder.id);
      return toFolderDto(folder, access ?? undefined);
    } catch (err) {
      if (isPrismaError(err, 'P2002')) throw ApiError.conflict('DUPLICATE_NAME');
      const msg = (err as Error).message ?? '';
      if (msg.includes('folder depth exceeds')) throw ApiError.unprocessable('FOLDER_DEPTH_EXCEEDED');
      throw err;
    }
  }

  async update(actor: Actor, id: string, input: UpdateFolderInput, meta: ActorMeta) {
    await this.perms.assertAccess(actor.id, 'folder', id, 'edit_content');
    const before = await this.prisma.folder.findUniqueOrThrow({ where: { id } });
    try {
      const folder = await this.prisma.folder.update({
        where: { id },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.color !== undefined ? { color: input.color } : {}),
          ...(input.icon !== undefined ? { icon: input.icon } : {}),
          ...(input.sortOrder !== undefined ? { sort_order: input.sortOrder } : {}),
        },
      });
      await this.audit.log({
        actorId: actor.id,
        actorRole: actor.role,
        action: 'folder.update',
        resourceType: 'folder',
        resourceId: folder.id,
        changes: {
          before: { name: before.name, color: before.color, icon: before.icon, sortOrder: before.sort_order },
          after: { name: folder.name, color: folder.color, icon: folder.icon, sortOrder: folder.sort_order },
        },
        ...meta,
      });
      const access = await this.perms.getAccess(actor.id, 'folder', folder.id);
      return toFolderDto(folder, access ?? undefined);
    } catch (err) {
      if (isPrismaError(err, 'P2002')) throw ApiError.conflict('DUPLICATE_NAME');
      throw err;
    }
  }

  async softDelete(actor: Actor, id: string, meta: ActorMeta) {
    await this.perms.assertAccess(actor.id, 'folder', id, 'soft_delete');
    const folder = await this.prisma.folder.findUniqueOrThrow({ where: { id } });
    if (folder.deleted_at) throw ApiError.conflict('INVALID_STATE');
    const retentionDays = await this.settings.getTrashRetentionDays();
    const purgeAt = new Date(Date.now() + retentionDays * 86_400_000);
    await this.prisma.$transaction([
      this.prisma.$executeRaw`
        WITH RECURSIVE subtree AS (
          SELECT id FROM folders WHERE id = ${id}::uuid
          UNION ALL
          SELECT f.id FROM folders f JOIN subtree s ON f.parent_id = s.id
        )
        UPDATE folders SET deleted_at = now(), deleted_by = ${actor.id}::uuid, purge_at = ${purgeAt}
        WHERE id IN (SELECT id FROM subtree) AND deleted_at IS NULL`,
      this.prisma.$executeRaw`
        WITH RECURSIVE subtree AS (
          SELECT id FROM folders WHERE id = ${id}::uuid
          UNION ALL
          SELECT f.id FROM folders f JOIN subtree s ON f.parent_id = s.id
        )
        UPDATE notes SET deleted_at = now(), deleted_by = ${actor.id}::uuid, purge_at = ${purgeAt}
        WHERE folder_id IN (SELECT id FROM subtree) AND deleted_at IS NULL`,
    ]);
    await this.audit.log({
      actorId: actor.id,
      actorRole: actor.role,
      action: 'folder.delete',
      resourceType: 'folder',
      resourceId: id,
      changes: { purgeAt: purgeAt.toISOString(), retentionDays },
      ...meta,
    });
    return { ok: true, purgeAt: purgeAt.toISOString() };
  }

  async restore(actor: Actor, id: string, meta: ActorMeta) {
    const access = await this.perms.getAccess(actor.id, 'folder', id);
    if (!access) throw ApiError.notFound();
    if (access.role !== 'OWNER') throw ApiError.forbidden();
    const folder = await this.prisma.folder.findUniqueOrThrow({ where: { id } });
    if (!folder.deleted_at) throw ApiError.conflict('INVALID_STATE');
    if (folder.parent_id) {
      const parent = await this.prisma.folder.findUnique({ where: { id: folder.parent_id }, select: { id: true, deleted_at: true } });
      if (!parent || parent.deleted_at) throw ApiError.conflict('PARENT_DELETED');
      const active = await this.perms.getActiveFolderIds([parent.id]);
      if (!active.has(parent.id)) throw ApiError.conflict('PARENT_DELETED');
    }
    const batch = folder.purge_at ?? folder.deleted_at;
    await this.prisma.$transaction([
      this.prisma.$executeRaw`
        WITH RECURSIVE subtree AS (
          SELECT id FROM folders WHERE id = ${id}::uuid
          UNION ALL
          SELECT f.id FROM folders f JOIN subtree s ON f.parent_id = s.id
        ), restored AS (
          UPDATE folders SET deleted_at = NULL, deleted_by = NULL, purge_at = NULL
          WHERE id IN (SELECT id FROM subtree) AND purge_at IS NOT DISTINCT FROM ${batch} AND deleted_at IS NOT NULL
        )
        UPDATE notes SET deleted_at = NULL, deleted_by = NULL, purge_at = NULL
        WHERE folder_id IN (SELECT id FROM subtree) AND purge_at IS NOT DISTINCT FROM ${batch} AND deleted_at IS NOT NULL`,
    ]);
    await this.audit.log({
      actorId: actor.id,
      actorRole: actor.role,
      action: 'folder.restore',
      resourceType: 'folder',
      resourceId: id,
      ...meta,
    });
    return { ok: true };
  }

  async permanentDelete(actor: Actor, id: string, meta: ActorMeta) {
    const access = await this.perms.getAccess(actor.id, 'folder', id);
    if (!access) throw ApiError.notFound();
    if (access.role !== 'OWNER') throw ApiError.forbidden();
    const folder = await this.prisma.folder.findUniqueOrThrow({ where: { id } });
    if (!folder.deleted_at) throw ApiError.conflict('INVALID_STATE');

    const rows = await this.prisma.$queryRaw<Array<{ id: string; depth: number }>>`
      WITH RECURSIVE subtree AS (
        SELECT id, depth FROM folders WHERE id = ${id}::uuid
        UNION ALL
        SELECT f.id, f.depth FROM folders f JOIN subtree s ON f.parent_id = s.id
      )
      SELECT id, depth FROM subtree`;
    await this.prisma.$transaction(async (tx) => {
      const ids = rows.map((r) => r.id);
      await tx.$executeRaw`DELETE FROM notes WHERE folder_id = ANY(${ids}::uuid[])`;
      for (let d = 10; d >= 1; d--) {
        const level = rows.filter((r) => r.depth === d).map((r) => r.id);
        if (level.length) await tx.$executeRaw`DELETE FROM folders WHERE id = ANY(${level}::uuid[])`;
      }
    });
    await this.audit.log({
      actorId: actor.id,
      actorRole: actor.role,
      action: 'folder.delete_permanent',
      resourceType: 'folder',
      resourceId: id,
      changes: { deletedFolders: rows.length },
      ...meta,
    });
    return { ok: true, deletedFolders: rows.length };
  }

  // ------------------------------------------------------------------ move
  private async getSubtreeOrdered(rootId: string): Promise<Array<{ id: string; depth: number; parent_id: string | null; owner_id: string }>> {
    return this.prisma.$queryRaw`
      WITH RECURSIVE sub AS (
        SELECT id, depth, parent_id, owner_id FROM folders WHERE id = ${rootId}::uuid
        UNION ALL
        SELECT f.id, f.depth, f.parent_id, f.owner_id FROM folders f JOIN sub ON f.parent_id = sub.id
      )
      SELECT id, depth, parent_id, owner_id FROM sub ORDER BY depth ASC`;
  }

  private async validateMove(actor: Actor, folder: FolderRow, destParentId: string | null) {
    if (destParentId === folder.id) throw ApiError.unprocessable('INVALID_MOVE');
    const subtree = await this.getSubtreeOrdered(folder.id);
    const folderIds = subtree.map((s) => s.id);
    if (destParentId && folderIds.includes(destParentId)) throw ApiError.unprocessable('FOLDER_CYCLE');

    let dest: { id: string; depth: number } | null = null;
    if (destParentId) {
      const destAccess = await this.perms.getAccess(actor.id, 'folder', destParentId);
      if (!destAccess) throw ApiError.notFound();
      this.perms.assertAction(actor.id, 'move', destAccess);
      const active = await this.perms.getActiveFolderIds([destParentId]);
      if (!active.has(destParentId)) throw ApiError.notFound();
      dest = await this.prisma.folder.findUnique({ where: { id: destParentId }, select: { id: true, depth: true } });
      if (!dest) throw ApiError.notFound();
    }
    const height = Math.max(...subtree.map((s) => s.depth)) - folder.depth;
    const newDepth = (dest ? dest.depth : 0) + 1;
    if (newDepth + height > LIMITS.FOLDER_MAX_DEPTH) {
      throw ApiError.unprocessable('FOLDER_DEPTH_EXCEEDED', { maxDepth: LIMITS.FOLDER_MAX_DEPTH });
    }
    const dup = await this.prisma.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM folders
      WHERE owner_id = ${folder.owner_id}::uuid
        AND parent_id IS NOT DISTINCT FROM ${destParentId}::uuid
        AND lower(name) = lower(${folder.name})
        AND deleted_at IS NULL
        AND id <> ${folder.id}::uuid
      LIMIT 1`;
    if (dup.length > 0) throw ApiError.conflict('DUPLICATE_NAME');
    return { folderIds, dest, newDepth };
  }

  /** Tính danh sách user mất quyền / được thêm quyền nếu di chuyển folder (không thay đổi DB). */
  private async computeMoveImpact(folder: FolderRow, folderIds: string[], destParentId: string | null): Promise<MoveImpact> {
    const notes = await this.prisma.note.findMany({
      where: { folder_id: { in: folderIds }, deleted_at: null },
      select: { id: true, owner_id: true, folder_id: true, viewer_download_enabled: true, is_locked: true },
    });
    const noteIds = notes.map((n) => n.id);
    const destChain = await this.perms.getAncestorIds(destParentId);
    const sourceChain = await this.perms.getAncestorIds(folder.parent_id);
    const chainIds = Array.from(new Set([...destChain, ...sourceChain]));
    const subtree = await this.getSubtreeOrdered(folder.id);

    const grants = await this.prisma.resourceMember.findMany({
      where: {
        OR: [
          { folder_id: { in: [...folderIds, ...chainIds] } },
          ...(noteIds.length ? [{ note_id: { in: noteIds } }] : []),
        ],
      },
      select: { user_id: true, role: true, folder_id: true, note_id: true },
    });
    const chainFolders = chainIds.length
      ? await this.prisma.folder.findMany({ where: { id: { in: chainIds } }, select: { id: true, owner_id: true } })
      : [];

    const candidates = new Set<string>();
    for (const g of grants) candidates.add(g.user_id);
    for (const f of subtree) candidates.add(f.owner_id);
    for (const f of chainFolders) candidates.add(f.owner_id);
    for (const n of notes) candidates.add(n.owner_id);

    const directFolder = new Map<string, Map<string, ResourceRole>>();
    const directNote = new Map<string, Map<string, ResourceRole>>();
    for (const g of grants) {
      if (g.folder_id) {
        if (!directFolder.has(g.user_id)) directFolder.set(g.user_id, new Map());
        directFolder.get(g.user_id)!.set(g.folder_id, g.role);
      }
      if (g.note_id) {
        if (!directNote.has(g.user_id)) directNote.set(g.user_id, new Map());
        directNote.get(g.user_id)!.set(g.note_id, g.role);
      }
    }

    const users = candidates.size
      ? await this.prisma.user.findMany({ where: { id: { in: [...candidates] } }, select: { id: true, display_name: true, email: true } })
      : [];
    const userInfo = new Map(users.map((u) => [u.id, u]));

    const loses: ImpactUser[] = [];
    const gains: ImpactUser[] = [];
    for (const uid of candidates) {
      const map = await this.perms.getFolderAccessMap(uid);
      const hasNoteBefore = notes.some((n) => {
        const fe = n.folder_id ? map.get(n.folder_id) : undefined;
        return this.perms.resolveNoteRole(uid, n, fe, directNote.get(uid)?.get(n.id) ?? null) !== null;
      });
      const before = folderIds.some((fid) => map.has(fid)) || hasNoteBefore;

      // Mô phỏng cây sau khi di chuyển: duyệt từ gốc mới xuống con
      const entriesAfter = new Map<string, FolderAccessEntry>();
      const destEntry = destParentId ? map.get(destParentId) : undefined;
      for (const node of subtree) {
        const direct = directFolder.get(uid)?.get(node.id) ?? null;
        const parentAfter = node.id === folder.id ? destEntry : node.parent_id ? entriesAfter.get(node.parent_id) : undefined;
        let entry: FolderAccessEntry | null = null;
        if (node.owner_id === uid) entry = { role: 'OWNER', via: 'owner_field' };
        else if (parentAfter?.role === 'OWNER') entry = { role: 'OWNER', via: 'folder_owner' };
        else if (direct) entry = { role: direct, via: 'direct' };
        else if (parentAfter) entry = { role: parentAfter.role, via: 'folder_inherited' };
        if (entry) entriesAfter.set(node.id, entry);
      }
      const hasNoteAfter = notes.some((n) => {
        const fe = n.folder_id ? entriesAfter.get(n.folder_id) : undefined;
        return this.perms.resolveNoteRole(uid, n, fe, directNote.get(uid)?.get(n.id) ?? null) !== null;
      });
      const after = entriesAfter.size > 0 || hasNoteAfter;
      const info = userInfo.get(uid);
      if (before && !after) loses.push({ userId: uid, displayName: info?.display_name ?? null, email: info?.email ?? null });
      if (!before && after) gains.push({ userId: uid, displayName: info?.display_name ?? null, email: info?.email ?? null });
    }
    return { loses, gains };
  }

  async getMoveImpact(actor: Actor, id: string, to: string) {
    const folder = await this.prisma.folder.findUnique({ where: { id } });
    if (!folder) throw ApiError.notFound();
    const access = await this.perms.getAccess(actor.id, 'folder', id);
    if (!access) throw ApiError.notFound();
    this.perms.assertAction(actor.id, 'move', access);
    if (folder.deleted_at) throw ApiError.conflict('INVALID_STATE');
    const dest = to === 'root' ? null : to;
    const { folderIds } = await this.validateMove(actor, folder, dest);
    const impact = await this.computeMoveImpact(folder, folderIds, dest);
    return { folderId: id, fromParentId: folder.parent_id, toParentId: dest, ...impact };
  }

  async move(actor: Actor, id: string, targetParentId: string | null, meta: ActorMeta) {
    const folder = await this.prisma.folder.findUnique({ where: { id } });
    if (!folder) throw ApiError.notFound();
    const access = await this.perms.getAccess(actor.id, 'folder', id);
    if (!access) throw ApiError.notFound();
    this.perms.assertAction(actor.id, 'move', access);
    if (folder.deleted_at) throw ApiError.conflict('INVALID_STATE');
    if (folder.parent_id === targetParentId) {
      return { folder: toFolderDto(folder, access), impact: { loses: [], gains: [] } as MoveImpact };
    }
    const { folderIds } = await this.validateMove(actor, folder, targetParentId);
    const impact = await this.computeMoveImpact(folder, folderIds, targetParentId);
    try {
      const updated = await this.prisma.folder.update({ where: { id }, data: { parent_id: targetParentId } });
      await this.audit.log({
        actorId: actor.id,
        actorRole: actor.role,
        action: 'folder.move',
        resourceType: 'folder',
        resourceId: id,
        changes: {
          fromParentId: folder.parent_id,
          toParentId: targetParentId,
          loses: impact.loses.map((u) => u.userId),
          gains: impact.gains.map((u) => u.userId),
        },
        ...meta,
      });
      const newAccess = await this.perms.getAccess(actor.id, 'folder', id);
      return { folder: toFolderDto(updated, newAccess ?? undefined), impact };
    } catch (err) {
      const msg = (err as Error).message ?? '';
      if (msg.includes('folder cycle')) throw ApiError.unprocessable('FOLDER_CYCLE');
      if (msg.includes('folder depth exceeds')) throw ApiError.unprocessable('FOLDER_DEPTH_EXCEEDED');
      throw err;
    }
  }
}