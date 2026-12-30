import { Injectable } from '@nestjs/common';
import { Prisma } from '@cadence/db';
import type { SearchQuery } from '@cadence/shared';
import { ApiError } from '../../common/api-error';
import type { Actor } from '../../common/actor';
import { decodeCursor, encodeCursor } from '../../common/pagination';
import { PrismaService } from '../../infra/prisma.service';
import { RedisService } from '../../infra/redis.service';
import { PermissionService } from '../rbac/permission.service';

interface SearchRow {
  id: string;
  owner_id: string;
  folder_id: string | null;
  title: string;
  version: number;
  is_locked: boolean;
  viewer_download_enabled: boolean;
  created_at: Date;
  updated_at: Date;
  content_text: string;
  is_pinned: boolean;
  is_favorite: boolean;
  is_archived: boolean;
}

function makeExcerpt(text: string, term?: string): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  if (!term) return clean.slice(0, 200);
  const idx = clean.toLowerCase().indexOf(term.toLowerCase());
  if (idx < 0) return clean.slice(0, 200);
  const start = Math.max(0, idx - 80);
  return `${start > 0 ? '…' : ''}${clean.slice(start, start + 200)}${start + 200 < clean.length ? '…' : ''}`;
}

/**
 * Tìm kiếm nâng cao: PostgreSQL tsvector (cấu hình 'simple' + f_unaccent) kết hợp trigram/ILIKE không dấu,
 * lọc theo folder/tag/tác giả/ngày/pinned/archived/locked, phân trang cursor; chỉ trả note user có quyền xem;
 * note đang khóa (chưa mở khóa trong phiên) không bao giờ khớp theo nội dung và bị ẩn tiêu đề/excerpt.
 */
@Injectable()
export class SearchService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly perms: PermissionService,
    private readonly redis: RedisService,
  ) {}

  private async unlockedNoteIds(sessionId?: string): Promise<string[]> {
    if (!sessionId) return [];
    const prefix = `note-unlock:${sessionId}:`;
    const ids: string[] = [];
    let cursor = '0';
    do {
      const [next, keys] = await this.redis.client.scan(cursor, 'MATCH', `${prefix}*`, 'COUNT', 200);
      cursor = next;
      for (const k of keys) ids.push(k.slice(prefix.length));
    } while (cursor !== '0');
    return ids.filter((id) => /^[0-9a-f-]{36}$/i.test(id));
  }

  async search(actor: Actor, query: SearchQuery) {
    for (const [from, to] of [
      [query.createdFrom, query.createdTo],
      [query.updatedFrom, query.updatedTo],
    ] as const) {
      if (from && to && new Date(from).getTime() > new Date(to).getTime()) throw ApiError.unprocessable('INVALID_RANGE');
    }
    const map = await this.perms.getFolderAccessMap(actor.id);
    const active = await this.perms.getActiveFolderIds([...map.keys()]);
    const accessibleIds = [...map.keys()];
    const activeIds = [...active];
    if (query.folderId) {
      if (!map.has(query.folderId)) throw ApiError.notFound();
      if (!active.has(query.folderId)) return { items: [], nextCursor: null };
    }
    const cur = decodeCursor<{ t: string; id: string }>(query.cursor);
    const unlocked = await this.unlockedNoteIds(actor.sessionId);
    const term = query.q?.trim() || undefined;

    const conds: Prisma.Sql[] = [];
    const direct = Prisma.sql`EXISTS (SELECT 1 FROM resource_members m WHERE m.note_id = n.id AND m.user_id = ${actor.id}::uuid)`;
    conds.push(Prisma.sql`n.deleted_at IS NULL`);
    conds.push(Prisma.sql`(n.owner_id = ${actor.id}::uuid OR n.folder_id = ANY(${accessibleIds}::uuid[]) OR ${direct})`);
    conds.push(Prisma.sql`(n.folder_id IS NULL OR n.folder_id = ANY(${activeIds}::uuid[]) OR ${direct})`);

    if (term) {
      const like = `%${term.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
      conds.push(Prisma.sql`(n.is_locked = false OR n.id = ANY(${unlocked}::uuid[]))`);
      conds.push(Prisma.sql`(
        n.search_vector @@ plainto_tsquery('simple', f_unaccent(${term}))
        OR f_unaccent(n.title) ILIKE f_unaccent(${like})
        OR f_unaccent(left(n.content_text, 50000)) ILIKE f_unaccent(${like})
      )`);
    }
    if (query.folderId) conds.push(Prisma.sql`n.folder_id = ${query.folderId}::uuid`);
    if (query.tagId) conds.push(Prisma.sql`EXISTS (SELECT 1 FROM note_tags nt WHERE nt.note_id = n.id AND nt.tag_id = ${query.tagId}::uuid)`);
    if (query.authorId) conds.push(Prisma.sql`n.owner_id = ${query.authorId}::uuid`);
    if (query.createdFrom) conds.push(Prisma.sql`n.created_at >= ${new Date(query.createdFrom)}::timestamptz`);
    if (query.createdTo) conds.push(Prisma.sql`n.created_at <= ${new Date(query.createdTo)}::timestamptz`);
    if (query.updatedFrom) conds.push(Prisma.sql`n.updated_at >= ${new Date(query.updatedFrom)}::timestamptz`);
    if (query.updatedTo) conds.push(Prisma.sql`n.updated_at <= ${new Date(query.updatedTo)}::timestamptz`);
    if (query.pinned !== undefined) conds.push(Prisma.sql`COALESCE(s.is_pinned, false) = ${query.pinned}`);
    if (query.archived !== undefined) conds.push(Prisma.sql`COALESCE(s.is_archived, false) = ${query.archived}`);
    if (query.locked !== undefined) conds.push(Prisma.sql`n.is_locked = ${query.locked}`);
    if (cur) conds.push(Prisma.sql`(n.updated_at, n.id) < (${new Date(cur.t)}::timestamptz, ${cur.id}::uuid)`);

    const rows = await this.prisma.$queryRaw<SearchRow[]>`
      SELECT n.id, n.owner_id, n.folder_id, n.title, n.version, n.is_locked, n.viewer_download_enabled, n.created_at, n.updated_at, n.content_text,
             COALESCE(s.is_pinned, false) AS is_pinned, COALESCE(s.is_favorite, false) AS is_favorite, COALESCE(s.is_archived, false) AS is_archived
      FROM notes n
      LEFT JOIN note_user_states s ON s.note_id = n.id AND s.user_id = ${actor.id}::uuid
      WHERE ${Prisma.join(conds, ' AND ')}
      ORDER BY n.updated_at DESC, n.id DESC
      LIMIT ${query.limit + 1}`;

    const hasMore = rows.length > query.limit;
    const page = hasMore ? rows.slice(0, query.limit) : rows;
    const directRoles = await this.perms.getDirectNoteRoles(actor.id, page.map((r) => r.id));
    const items = [];
    for (const r of page) {
      const access = await this.perms.accessForLoadedNote(
        actor.id,
        { id: r.id, owner_id: r.owner_id, folder_id: r.folder_id, viewer_download_enabled: r.viewer_download_enabled, is_locked: r.is_locked },
        map,
        directRoles.get(r.id) ?? null,
        actor.sessionId,
      );
      if (!access) continue; // không bao giờ trả note không có quyền xem
      const hideContent = access.isLocked && !access.unlocked;
      items.push({
        id: r.id,
        ownerId: r.owner_id,
        folderId: r.folder_id,
        title: hideContent ? null : r.title,
        excerpt: hideContent ? null : makeExcerpt(r.content_text, term),
        version: r.version,
        isLocked: r.is_locked,
        role: access.role,
        via: access.via,
        state: { isPinned: r.is_pinned, isFavorite: r.is_favorite, isArchived: r.is_archived },
        createdAt: r.created_at.toISOString(),
        updatedAt: r.updated_at.toISOString(),
      });
    }
    const last = page[page.length - 1];
    return { items, nextCursor: hasMore && last ? encodeCursor({ t: last.updated_at.toISOString(), id: last.id }) : null };
  }
}