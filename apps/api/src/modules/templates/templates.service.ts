import { Injectable } from '@nestjs/common';
import { Prisma } from '@cadence/db';
import {
  sanitizeTiptapDoc,
  TiptapValidationError,
  type CreateTemplateInput,
  type ListTemplatesQuery,
  type UpdateTemplateInput,
  type UseTemplateInput,
} from '@cadence/shared';

type TemplateCategory = 'MEETING_MINUTES' | 'DAILY_PLAN' | 'JOURNAL' | 'TASK_CHECKLIST' | 'CUSTOM';
export interface ConvertToTemplateSchemaInput {
  name?: string;
  description?: string | null;
  category?: TemplateCategory;
}
import { ApiError } from '../../common/api-error';
import type { Actor, ActorMeta } from '../../common/actor';
import { decodeCursor, encodeCursor } from '../../common/pagination';
import { PrismaService } from '../../infra/prisma.service';
import { AuditService } from '../../infra/audit.service';
import { PermissionService } from '../rbac/permission.service';
import { NotesService } from '../notes/notes.service';

interface TemplateRow {
  id: string;
  owner_id: string | null;
  name: string;
  description: string | null;
  category: string;
  content_json: unknown;
  content_text: string;
  is_system: boolean;
  created_at: Date;
  updated_at: Date;
}

function sanitize(input: unknown): { doc: unknown; text: string } {
  try {
    return sanitizeTiptapDoc(input);
  } catch (err) {
    if (err instanceof TiptapValidationError) throw ApiError.badRequest('INVALID_CONTENT', { reason: err.message });
    throw err;
  }
}

@Injectable()
export class TemplatesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly perms: PermissionService,
    private readonly notes: NotesService,
    private readonly audit: AuditService,
  ) {}

  private toDto(r: TemplateRow, withContent: boolean) {
    return {
      id: r.id,
      ownerId: r.owner_id,
      name: r.name,
      description: r.description,
      category: r.category,
      isSystem: r.is_system,
      ...(withContent ? { contentJson: r.content_json, contentText: r.content_text } : { preview: r.content_text.slice(0, 200) }),
      createdAt: r.created_at.toISOString(),
      updatedAt: r.updated_at.toISOString(),
    };
  }

  private async loadAccessible(actor: Actor, id: string): Promise<TemplateRow> {
    const rows = await this.prisma.$queryRaw<TemplateRow[]>`
      SELECT * FROM templates WHERE id = ${id}::uuid AND (is_system = true OR owner_id = ${actor.id}::uuid) LIMIT 1`;
    if (rows.length === 0) throw ApiError.notFound();
    return rows[0];
  }

  async list(actor: Actor, query: ListTemplatesQuery) {
    const cur = decodeCursor<{ t: string; id: string }>(query.cursor);
    const conds: Prisma.Sql[] = [Prisma.sql`(is_system = true OR owner_id = ${actor.id}::uuid)`];
    if (query.category) conds.push(Prisma.sql`category = ${query.category}::template_category`);
    if (cur) conds.push(Prisma.sql`(created_at, id) < (${new Date(cur.t)}::timestamptz, ${cur.id}::uuid)`);
    const rows = await this.prisma.$queryRaw<TemplateRow[]>`
      SELECT * FROM templates WHERE ${Prisma.join(conds, ' AND ')}
      ORDER BY created_at DESC, id DESC LIMIT ${query.limit + 1}`;
    const hasMore = rows.length > query.limit;
    const page = hasMore ? rows.slice(0, query.limit) : rows;
    const last = page[page.length - 1];
    return {
      items: page.map((r) => this.toDto(r, false)),
      nextCursor: hasMore && last ? encodeCursor({ t: last.created_at.toISOString(), id: last.id }) : null,
    };
  }

  async getOne(actor: Actor, id: string) {
    return this.toDto(await this.loadAccessible(actor, id), true);
  }

  async create(actor: Actor, input: CreateTemplateInput, meta: ActorMeta) {
    const content = sanitize(input.contentJson);
    const rows = await this.prisma.$queryRaw<TemplateRow[]>`
      INSERT INTO templates (owner_id, name, description, category, content_json, content_text, is_system)
      VALUES (${actor.id}::uuid, ${input.name}, ${input.description ?? null}, ${input.category ?? 'CUSTOM'}::template_category, ${JSON.stringify(content.doc)}::jsonb, ${content.text}, false)
      RETURNING *`;
    await this.audit.log({ actorId: actor.id, actorRole: actor.role, action: 'template.create', resourceType: 'template', resourceId: rows[0].id, changes: { name: input.name, category: input.category }, ...meta });
    return this.toDto(rows[0], true);
  }

  async update(actor: Actor, id: string, input: UpdateTemplateInput, meta: ActorMeta) {
    const existing = await this.loadAccessible(actor, id);
    if (existing.is_system) throw ApiError.forbidden('TEMPLATE_READONLY');
    const content = input.contentJson !== undefined ? sanitize(input.contentJson) : null;
    const name = input.name ?? existing.name;
    const description = input.description !== undefined ? input.description : existing.description;
    const category = input.category ?? existing.category;
    await this.prisma.$executeRaw`
      UPDATE templates SET name = ${name}, description = ${description}, category = ${category}::template_category, updated_at = now() WHERE id = ${id}::uuid`;
    if (content) {
      await this.prisma.$executeRaw`
        UPDATE templates SET content_json = ${JSON.stringify(content.doc)}::jsonb, content_text = ${content.text}, updated_at = now() WHERE id = ${id}::uuid`;
    }
    await this.audit.log({ actorId: actor.id, actorRole: actor.role, action: 'template.update', resourceType: 'template', resourceId: id, ...meta });
    return this.toDto(await this.loadAccessible(actor, id), true);
  }

  async remove(actor: Actor, id: string, meta: ActorMeta) {
    const existing = await this.loadAccessible(actor, id);
    if (existing.is_system) throw ApiError.forbidden('TEMPLATE_READONLY');
    await this.prisma.$executeRaw`DELETE FROM templates WHERE id = ${id}::uuid AND owner_id = ${actor.id}::uuid`;
    await this.audit.log({ actorId: actor.id, actorRole: actor.role, action: 'template.delete', resourceType: 'template', resourceId: id, changes: { name: existing.name }, ...meta });
    return { ok: true as const };
  }

  async use(actor: Actor, id: string, input: UseTemplateInput, meta: ActorMeta) {
    const tpl = await this.loadAccessible(actor, id);
    if (input.folderId) {
      const folderAccess = await this.perms.getAccess(actor.id, 'folder', input.folderId);
      if (!folderAccess) throw ApiError.notFound();
      this.perms.assertAction(actor.id, 'create_child', folderAccess);
      const folder = await this.prisma.folder.findUnique({ where: { id: input.folderId }, select: { deleted_at: true } });
      if (!folder || folder.deleted_at) throw ApiError.conflict('FOLDER_DELETED');
    }
    const title = (input.title ?? tpl.name).slice(0, 500);
    const noteId = await this.prisma.$transaction(async (tx) => {
      const created = await tx.note.create({
        data: { owner_id: actor.id, folder_id: input.folderId ?? null, title, content_json: tpl.content_json as object, content_text: tpl.content_text, last_edited_by: actor.id },
      });
      await tx.resourceMember.create({ data: { note_id: created.id, user_id: actor.id, role: 'OWNER', granted_by: actor.id } });
      return created.id;
    });
    await this.audit.log({ actorId: actor.id, actorRole: actor.role, action: 'template.use', resourceType: 'note', resourceId: noteId, changes: { templateId: id }, ...meta });
    return this.notes.get(actor, noteId, actor.sessionId);
  }

  async convertFromNote(actor: Actor, noteId: string, input: ConvertToTemplateSchemaInput, meta: ActorMeta) {
    const access = await this.perms.getAccess(actor.id, 'note', noteId, actor.sessionId);
    if (!access) throw ApiError.notFound();
    this.perms.assertAction(actor.id, 'view', access); // note khóa & chưa unlock → 403 NOTE_LOCKED
    if (access.role !== 'OWNER') throw ApiError.forbidden();
    const note = await this.prisma.note.findUnique({ where: { id: noteId } });
    if (!note) throw ApiError.notFound();
    if (note.deleted_at) throw ApiError.conflict('INVALID_STATE');
    const name = (input.name ?? (note.title || 'Template')).slice(0, 160);
    const rows = await this.prisma.$queryRaw<TemplateRow[]>`
      INSERT INTO templates (owner_id, name, description, category, content_json, content_text, is_system)
      VALUES (${actor.id}::uuid, ${name}, ${input.description ?? null}, ${(input.category ?? 'CUSTOM')}::template_category, ${JSON.stringify(note.content_json)}::jsonb, ${note.content_text}, false)
      RETURNING *`;
    await this.audit.log({ actorId: actor.id, actorRole: actor.role, action: 'template.from_note', resourceType: 'template', resourceId: rows[0].id, changes: { noteId, name }, ...meta });
    return this.toDto(rows[0], true);
  }
}