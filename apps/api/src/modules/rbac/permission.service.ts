import { Injectable } from '@nestjs/common';
import {
  can,
  type AccessVia,
  type Action,
  type ResourceDescriptor,
  type ResourceRole,
  type ResourceType,
} from '@cadence/shared';
import { PrismaService } from '../../infra/prisma.service';
import { RedisService } from '../../infra/redis.service';
import { ApiError } from '../../common/api-error';

export interface FolderAccessEntry {
  role: ResourceRole;
  via: AccessVia;
}

export interface AccessInfo {
  type: ResourceType;
  id: string;
  role: ResourceRole;
  via: AccessVia;
  isContainerChild: boolean;
  viewerDownloadEnabled: boolean;
  isLocked: boolean;
  unlocked: boolean;
}

export interface NoteLike {
  id: string;
  owner_id: string;
  folder_id: string | null;
  viewer_download_enabled: boolean;
  is_locked: boolean;
}

export const NOTE_UNLOCK_TTL_SECONDS = 600;
const LOCK_PROTECTED: ReadonlySet<Action> = new Set<Action>([
  'view',
  'edit_content',
  'comment',
  'view_versions',
  'export_content',
  'download_attachment',
]);

/**
 * Service phân quyền duy nhất phía API:
 *  - Tính quyền hiệu lực theo cây folder (recursive CTE) + grant trực tiếp trên note/calendar.
 *  - Ủy quyền quyết định cuối cùng cho hàm thuần `can()` trong @cadence/shared.
 *  - Không có quyền xem → 404 (chống dò ID); có xem nhưng thiếu quyền hành động → 403.
 */
@Injectable()
export class PermissionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  /**
   * Trả về map folderId → quyền hiệu lực của user (bao gồm cả folder đã xóa mềm để phục vụ thùng rác).
   * Thứ tự ưu tiên: owner folder (OWNER, kế thừa xuống con không ghi đè được) > grant trực tiếp
   * trên folder > grant kế thừa từ folder cha gần nhất.
   */
  async getFolderAccessMap(userId: string): Promise<Map<string, FolderAccessEntry>> {
    const rows = await this.prisma.$queryRaw<Array<{ id: string; role: ResourceRole; via: AccessVia }>>`
      WITH RECURSIVE tree AS (
        SELECT f.id, f.parent_id,
          COALESCE(CASE WHEN f.owner_id = ${userId}::uuid THEN 'OWNER'::resource_role END, m.role) AS role,
          CASE WHEN f.owner_id = ${userId}::uuid THEN 'owner_field'
               WHEN m.role IS NOT NULL THEN 'direct'
               ELSE 'none' END AS via
        FROM folders f
        LEFT JOIN resource_members m ON m.folder_id = f.id AND m.user_id = ${userId}::uuid
        WHERE f.parent_id IS NULL
        UNION ALL
        SELECT f.id, f.parent_id,
          CASE WHEN f.owner_id = ${userId}::uuid THEN 'OWNER'::resource_role
               WHEN t.role = 'OWNER'::resource_role THEN 'OWNER'::resource_role
               WHEN m.role IS NOT NULL THEN m.role
               ELSE t.role END,
          CASE WHEN f.owner_id = ${userId}::uuid THEN 'owner_field'
               WHEN t.role = 'OWNER'::resource_role THEN 'folder_owner'
               WHEN m.role IS NOT NULL THEN 'direct'
               WHEN t.role IS NOT NULL THEN 'folder_inherited'
               ELSE 'none' END
        FROM folders f
        JOIN tree t ON f.parent_id = t.id
        LEFT JOIN resource_members m ON m.folder_id = f.id AND m.user_id = ${userId}::uuid
      )
      SELECT id, role::text AS role, via::text AS via FROM tree WHERE role IS NOT NULL
    `;
    const map = new Map<string, FolderAccessEntry>();
    for (const r of rows) map.set(r.id, { role: r.role, via: r.via });
    return map;
  }

  /**
   * Trả về tập folder "đang hoạt động" (chính nó và toàn bộ tổ tiên đều chưa bị xóa mềm)
   * trong số các folder truyền vào.
   */
  async getActiveFolderIds(folderIds: string[]): Promise<Set<string>> {
    if (folderIds.length === 0) return new Set();
    const rows = await this.prisma.$queryRaw<Array<{ id: string }>>`
      WITH RECURSIVE up AS (
        SELECT f.id, f.parent_id, (f.deleted_at IS NULL) AS active
        FROM folders f WHERE f.parent_id IS NULL
        UNION ALL
        SELECT f.id, f.parent_id, (f.deleted_at IS NULL AND up.active)
        FROM folders f JOIN up ON f.parent_id = up.id
      )
      SELECT id FROM up WHERE active AND id = ANY(${folderIds}::uuid[])
    `;
    return new Set(rows.map((r) => r.id));
  }

  /** Danh sách id tổ tiên (gần nhất trước) của một folder. */
  async getAncestorIds(startFolderId: string | null): Promise<string[]> {
    const ids: string[] = [];
    let cur = startFolderId;
    let guard = 0;
    while (cur && guard++ < 20) {
      const f = await this.prisma.folder.findUnique({ where: { id: cur }, select: { id: true, parent_id: true } });
      if (!f) break;
      ids.push(f.id);
      cur = f.parent_id;
    }
    return ids;
  }

  /** Quy tắc quyền hiệu lực trên note (thuần, dùng lại cho move-impact). */
  resolveNoteRole(
    userId: string,
    note: { owner_id: string },
    folderEntry: FolderAccessEntry | undefined | null,
    directRole: ResourceRole | null,
  ): { role: ResourceRole; via: AccessVia } | null {
    // 1) OWNER của folder tổ tiên → OWNER, không gì ghi đè được
    if (folderEntry && folderEntry.role === 'OWNER') return { role: 'OWNER', via: 'folder_owner' };
    // 2) owner_field (người tạo note)
    if (note.owner_id === userId) return { role: 'OWNER', via: 'owner_field' };
    // 3) grant trực tiếp trên note
    if (directRole) return { role: directRole, via: 'direct' };
    // 4) grant folder tổ tiên gần nhất
    if (folderEntry) return { role: folderEntry.role, via: 'folder_inherited' };
    // 5) từ chối
    return null;
  }

  async getDirectNoteRole(userId: string, noteId: string): Promise<ResourceRole | null> {
    const row = await this.prisma.resourceMember.findFirst({
      where: { note_id: noteId, user_id: userId },
      select: { role: true },
    });
    return row?.role ?? null;
  }

  async getDirectNoteRoles(userId: string, noteIds: string[]): Promise<Map<string, ResourceRole>> {
    const out = new Map<string, ResourceRole>();
    if (noteIds.length === 0) return out;
    const rows = await this.prisma.resourceMember.findMany({
      where: { user_id: userId, note_id: { in: noteIds } },
      select: { note_id: true, role: true },
    });
    for (const r of rows) if (r.note_id) out.set(r.note_id, r.role);
    return out;
  }

  unlockKey(sessionId: string, noteId: string): string {
    return `note-unlock:${sessionId}:${noteId}`;
  }

  async isNoteUnlocked(sessionId: string | undefined, noteId: string): Promise<boolean> {
    if (!sessionId) return false;
    return this.redis.exists(this.unlockKey(sessionId, noteId));
  }

  /** Quyền trên một note đã nạp sẵn (dùng khi list/impact để tránh N+1). */
  async accessForLoadedNote(
    userId: string,
    note: NoteLike,
    folderMap: Map<string, FolderAccessEntry>,
    directRole?: ResourceRole | null,
    sessionId?: string,
  ): Promise<AccessInfo | null> {
    const folderEntry = note.folder_id ? folderMap.get(note.folder_id) : undefined;
    const direct = directRole !== undefined ? directRole : await this.getDirectNoteRole(userId, note.id);
    const resolved = this.resolveNoteRole(userId, note, folderEntry, direct);
    if (!resolved) return null;
    return {
      type: 'note',
      id: note.id,
      role: resolved.role,
      via: resolved.via,
      isContainerChild: note.folder_id !== null,
      viewerDownloadEnabled: note.viewer_download_enabled,
      isLocked: note.is_locked,
      unlocked: note.is_locked ? await this.isNoteUnlocked(sessionId, note.id) : false,
    };
  }

  /** Trả về quyền hiệu lực hoặc null nếu tài nguyên không tồn tại / user không có quyền xem. */
  async getAccess(
    userId: string,
    type: ResourceType,
    id: string,
    sessionId?: string,
  ): Promise<AccessInfo | null> {
    if (type === 'folder') {
      const folder = await this.prisma.folder.findUnique({
        where: { id },
        select: { id: true, owner_id: true, parent_id: true },
      });
      if (!folder) return null;
      const map = await this.getFolderAccessMap(userId);
      const entry = map.get(folder.id);
      if (!entry) return null;
      return {
        type: 'folder',
        id: folder.id,
        role: entry.role,
        via: entry.via,
        isContainerChild: folder.parent_id !== null,
        viewerDownloadEnabled: false,
        isLocked: false,
        unlocked: false,
      };
    }

    if (type === 'note') {
      const note = await this.prisma.note.findUnique({
        where: { id },
        select: { id: true, owner_id: true, folder_id: true, viewer_download_enabled: true, is_locked: true },
      });
      if (!note) return null;
      const map = await this.getFolderAccessMap(userId);
      return this.accessForLoadedNote(userId, note, map, undefined, sessionId);
    }

    // calendar
    const calendar = await this.prisma.calendar.findUnique({
      where: { id },
      select: { id: true, owner_id: true },
    });
    if (!calendar) return null;
    if (calendar.owner_id === userId) {
      return {
        type: 'calendar',
        id: calendar.id,
        role: 'OWNER',
        via: 'owner_field',
        isContainerChild: false,
        viewerDownloadEnabled: false,
        isLocked: false,
        unlocked: false,
      };
    }
    const member = await this.prisma.resourceMember.findFirst({
      where: { calendar_id: calendar.id, user_id: userId },
      select: { role: true },
    });
    if (!member) return null;
    return {
      type: 'calendar',
      id: calendar.id,
      role: member.role,
      via: 'direct',
      isContainerChild: false,
      viewerDownloadEnabled: false,
      isLocked: false,
      unlocked: false,
    };
  }

  toDescriptor(access: AccessInfo): ResourceDescriptor {
    return {
      type: access.type,
      role: access.role,
      via: access.via,
      isContainerChild: access.isContainerChild,
      viewerDownloadEnabled: access.viewerDownloadEnabled,
      isLocked: access.isLocked,
      unlocked: access.unlocked,
    };
  }

  /** Kiểm tra hành động trên AccessInfo đã có; ném 403 (hoặc NOTE_LOCKED nếu note đang khóa). */
  assertAction(userId: string, action: Action, access: AccessInfo): void {
    if (can({ id: userId }, action, this.toDescriptor(access))) return;
    if (access.type === 'note' && access.isLocked && !access.unlocked && LOCK_PROTECTED.has(action)) {
      throw ApiError.forbidden('NOTE_LOCKED');
    }
    throw ApiError.forbidden();
  }

  /**
   * Cổng kiểm soát chính cho mọi API tài nguyên:
   *  - Không tồn tại hoặc không có quyền xem → 404 (không lộ sự tồn tại của ID).
   *  - Có xem nhưng hành động bị cấm → 403.
   */
  async assertAccess(
    userId: string,
    type: ResourceType,
    id: string,
    action: Action,
    sessionId?: string,
  ): Promise<AccessInfo> {
    const access = await this.getAccess(userId, type, id, sessionId);
    if (!access) throw ApiError.notFound();
    this.assertAction(userId, action, access);
    return access;
  }
}