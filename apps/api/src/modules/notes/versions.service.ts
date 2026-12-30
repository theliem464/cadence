import { Injectable } from '@nestjs/common';
import { Prisma } from '@cadence/db';
import type { ListVersionsQuery, VersionDiffQuery } from '@cadence/shared';
import { PrismaService } from '../../infra/prisma.service';
import { AuditService } from '../../infra/audit.service';
import { ApiError } from '../../common/api-error';
import { decodeCursor } from '../../common/pagination';
import type { Actor, ActorMeta } from '../../common/actor';
import { PermissionService } from '../rbac/permission.service';
import { NotesService } from './notes.service';

export interface DiffHunk {
  type: 'equal' | 'add' | 'remove';
  lines: string[];
}

/**
 * Diff theo dòng: cắt tiền tố/hậu tố chung rồi LCS trên phần giữa.
 * Nếu phần giữa quá lớn (> 4.000.000 ô) thì suy biến thành 1 khối xoá + 1 khối thêm để giữ hiệu năng.
 */
export function diffLines(a: string[], b: string[]): DiffHunk[] {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const hunks: DiffHunk[] = [];
  const push = (type: DiffHunk['type'], lines: string[]) => {
    if (lines.length === 0) return;
    const last = hunks[hunks.length - 1];
    if (last && last.type === type) last.lines.push(...lines);
    else hunks.push({ type, lines });
  };
  push('equal', a.slice(0, start));
  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  if (midA.length > 0 || midB.length > 0) {
    if (midA.length === 0) {
      push('add', midB);
    } else if (midB.length === 0) {
      push('remove', midA);
    } else if (midA.length * midB.length > 4_000_000) {
      push('remove', midA);
      push('add', midB);
    } else {
      const n = midA.length;
      const m = midB.length;
      const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
      for (let i = n - 1; i >= 0; i--) {
        for (let j = m - 1; j >= 0; j--) {
          dp[i][j] = midA[i] === midB[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
        }
      }
      let i = 0;
      let j = 0;
      while (i < n && j < m) {
        if (midA[i] === midB[j]) {
          push('equal', [midA[i]]);
          i++;
          j++;
        } else if (dp[i + 1][j] >= dp[i][j + 1]) {
          push('remove', [midA[i]]);
          i++;
        } else {
          push('add', [midB[j]]);
          j++;
        }
      }
      if (i < n) push('remove', midA.slice(i));
      if (j < m) push('add', midB.slice(j));
    }
  }
  push('equal', a.slice(endA));
  return hunks;
}

interface VersionRow {
  id: string;
  note_id: string;
  version_number: number;
  title: string;
  content_json: unknown;
  content_text: string;
  created_by: string;
  kind: 'AUTO' | 'MANUAL' | 'ROLLBACK';
  source_version: number | null;
  created_at: Date;
  author_name?: string | null;
}

@Injectable()
export class VersionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly perms: PermissionService,
    private readonly notes: NotesService,
    private readonly audit: AuditService,
  ) {}

  private metaDto(v: Omit<VersionRow, 'content_json' | 'content_text'> & { content_text?: string }) {
    return {
      id: v.id,
      noteId: v.note_id,
      versionNumber: v.version_number,
      title: v.title,
      kind: v.kind,
      sourceVersion: v.source_version,
      createdBy: { id: v.created_by, displayName: v.author_name ?? null },
      createdAt: v.created_at.toISOString(),
      textLength: v.content_text !== undefined ? v.content_text.length : undefined,
    };
  }

  async list(actor: Actor, noteId: string, query: ListVersionsQuery) {
    await this.perms.assertAccess(actor.id, 'note', noteId, 'view_versions', actor.sessionId);
    const cur = decodeCursor<{ vn: number }>(query.cursor);
    if (cur && (typeof cur.vn !== 'number' || !Number.isFinite(cur.vn))) throw ApiError.badRequest('VALIDATION_ERROR', { issues: [{ path: 'cursor', message: 'Invalid cursor' }] });
    return this.listQuery(noteId, query, cur);
  }

  private async listQuery(noteId: string, query: ListVersionsQuery, cur: { vn: number } | null) {
    const where = cur ? Prisma.sql`AND v.version_number < ${cur.vn}` : Prisma.empty;
    const rows = await this.prisma.$queryRaw<VersionRow[]>`
      SELECT v.id, v.note_id, v.version_number, v.title, v.content_json, v.content_text, v.created_by, v.kind::text AS kind,
             v.source_version, v.created_at, u.display_name AS author_name
      FROM note_versions v JOIN users u ON u.id = v.created_by
      WHERE v.note_id = ${noteId}::uuid ${where}
      ORDER BY v.version_number DESC
      LIMIT ${query.limit + 1}
    `;
    const hasMore = rows.length > query.limit;
    const page = hasMore ? rows.slice(0, query.limit) : rows;
    const last = page[page.length - 1];
    return {
      items: page.map((r) => this.metaDto(r)),
      nextCursor: hasMore && last ? Buffer.from(JSON.stringify({ vn: last.version_number }), 'utf8').toString('base64url') : null,
    };
  }

  async getOne(actor: Actor, noteId: string, versionId: string) {
    await this.perms.assertAccess(actor.id, 'note', noteId, 'view_versions', actor.sessionId);
    const row = await this.loadVersion(noteId, versionId);
    return {
      ...this.metaDto(row),
      contentJson: row.content_json,
      contentText: row.content_text,
    };
  }

  private async loadVersion(noteId: string, versionId: string): Promise<VersionRow> {
    const rows = await this.prisma.$queryRaw<VersionRow[]>`
      SELECT v.id, v.note_id, v.version_number, v.title, v.content_json, v.content_text, v.created_by, v.kind::text AS kind,
             v.source_version, v.created_at, u.display_name AS author_name
      FROM note_versions v JOIN users u ON u.id = v.created_by
      WHERE v.note_id = ${noteId}::uuid AND v.id = ${versionId}::uuid
      LIMIT 1`;
    if (rows.length === 0) throw ApiError.notFound();
    return rows[0];
  }

  async snapshotManual(actor: Actor, noteId: string, meta: ActorMeta) {
    await this.perms.assertAccess(actor.id, 'note', noteId, 'edit_content', actor.sessionId);
    const note = await this.prisma.note.findUnique({ where: { id: noteId } });
    if (!note) throw ApiError.notFound();
    if (note.deleted_at) throw ApiError.conflict('INVALID_STATE');
    // "Lưu mốc": nếu version hiện tại đã có snapshot (auto) thì nâng thành MANUAL thay vì tạo trùng
    const row = await this.prisma.$queryRaw<VersionRow[]>`
      INSERT INTO note_versions (note_id, version_number, title, content_json, content_text, created_by, kind, source_version)
      VALUES (${noteId}::uuid, ${note.version}, ${note.title}, ${JSON.stringify(note.content_json)}::jsonb, ${note.content_text},
              ${actor.id}::uuid, 'MANUAL', ${note.version > 1 ? note.version - 1 : null})
      ON CONFLICT (note_id, version_number) DO UPDATE SET kind = 'MANUAL', created_by = EXCLUDED.created_by
      RETURNING id, note_id, version_number, title, content_json, content_text, created_by, kind::text AS kind, source_version, created_at`;
    await this.audit.log({
      actorId: actor.id,
      actorRole: actor.role,
      action: 'note.version_create',
      resourceType: 'note',
      resourceId: noteId,
      changes: { versionNumber: note.version },
      ...meta,
    });
    return { ...this.metaDto(row[0]), contentText: row[0].content_text };
  }

  async diff(actor: Actor, noteId: string, query: VersionDiffQuery) {
    await this.perms.assertAccess(actor.id, 'note', noteId, 'view_versions', actor.sessionId);
    const from = await this.loadVersion(noteId, query.from);
    const to = await this.loadVersion(noteId, query.to);
    const hunks = diffLines(from.content_text.split('\n'), to.content_text.split('\n'));
    const added = hunks.filter((h) => h.type === 'add').reduce((n, h) => n + h.lines.length, 0);
    const removed = hunks.filter((h) => h.type === 'remove').reduce((n, h) => n + h.lines.length, 0);
    return {
      from: { id: from.id, versionNumber: from.version_number, title: from.title, createdAt: from.created_at.toISOString() },
      to: { id: to.id, versionNumber: to.version_number, title: to.title, createdAt: to.created_at.toISOString() },
      titleChanged: { changed: from.title !== to.title, from: from.title, to: to.title },
      stats: { added, removed, unchanged: hunks.filter((h) => h.type === 'equal').reduce((n, h) => n + h.lines.length, 0) },
      hunks,
    };
  }

  /** Rollback: sao chép nội dung version cũ thành version MỚI (không sửa lịch sử cũ). */
  async rollback(actor: Actor, noteId: string, versionId: string, meta: ActorMeta) {
    await this.perms.assertAccess(actor.id, 'note', noteId, 'edit_content', actor.sessionId);
    const target = await this.loadVersion(noteId, versionId);
    const note = await this.prisma.note.findUnique({ where: { id: noteId } });
    if (!note) throw ApiError.notFound();
    if (note.deleted_at) throw ApiError.conflict('INVALID_STATE');

    const newVersion = note.version + 1;
    const updated = await this.prisma.$transaction(async (tx) => {
      const count = await tx.$executeRaw`
        UPDATE notes
        SET title = ${target.title}, content_json = ${JSON.stringify(target.content_json)}::jsonb, content_text = ${target.content_text},
            content_markdown = NULL, version = ${newVersion}, last_edited_by = ${actor.id}::uuid, updated_at = now()
        WHERE id = ${noteId}::uuid AND version = ${note.version} AND deleted_at IS NULL`;
      if (count === 0) throw ApiError.conflict('VERSION_CONFLICT');
      await tx.$executeRaw`
        INSERT INTO note_versions (note_id, version_number, title, content_json, content_text, created_by, kind, source_version)
        VALUES (${noteId}::uuid, ${newVersion}, ${target.title}, ${JSON.stringify(target.content_json)}::jsonb, ${target.content_text},
                ${actor.id}::uuid, 'ROLLBACK', ${target.version_number})`;
      return newVersion;
    });
    await this.audit.log({
      actorId: actor.id,
      actorRole: actor.role,
      action: 'note.rollback',
      resourceType: 'note',
      resourceId: noteId,
      changes: { fromVersion: note.version, toVersion: updated, restoredFrom: target.version_number },
      ...meta,
    });
    const fresh = await this.notes.get(actor, noteId, actor.sessionId);
    return { ok: true, note: fresh };
  }
}