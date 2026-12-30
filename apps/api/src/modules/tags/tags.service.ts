import { Injectable } from '@nestjs/common';
import { Prisma } from '@cadence/db';
import type { CreateTagInput, UpdateTagInput } from '@cadence/shared';
import { PrismaService } from '../../infra/prisma.service';
import { AuditService } from '../../infra/audit.service';
import { ApiError } from '../../common/api-error';
import { decodeCursor, encodeCursor } from '../../common/pagination';
import type { Actor, ActorMeta } from '../../common/actor';

function toTagDto(t: { id: string; owner_id: string; name: string; color: string; created_at: Date; updated_at: Date }) {
  return {
    id: t.id,
    ownerId: t.owner_id,
    name: t.name,
    color: t.color,
    createdAt: t.created_at.toISOString(),
    updatedAt: t.updated_at.toISOString(),
  };
}

@Injectable()
export class TagsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(actor: Actor, query: { cursor?: string; limit: number }) {
    const cur = decodeCursor<{ n: string; id: string }>(query.cursor);
    const rows = await this.prisma.tag.findMany({
      where: {
        owner_id: actor.id,
        ...(cur
          ? {
              OR: [
                { name: { gt: cur.n } },
                { name: cur.n, id: { gt: cur.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      take: query.limit + 1,
    });
    const hasMore = rows.length > query.limit;
    const items = hasMore ? rows.slice(0, query.limit) : rows;
    const last = items[items.length - 1];
    return {
      items: items.map(toTagDto),
      nextCursor: hasMore && last ? encodeCursor({ n: last.name, id: last.id }) : null,
    };
  }

  async create(actor: Actor, input: CreateTagInput, meta: ActorMeta) {
    try {
      const tag = await this.prisma.tag.create({
        data: { owner_id: actor.id, name: input.name, color: input.color ?? '#64748b' },
      });
      await this.audit.log({
        actorId: actor.id,
        actorRole: actor.role,
        action: 'tag.create',
        resourceType: 'tag',
        resourceId: tag.id,
        changes: { name: tag.name, color: tag.color },
        ...meta,
      });
      return toTagDto(tag);
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw ApiError.conflict('DUPLICATE_TAG');
      }
      throw err;
    }
  }

  async update(actor: Actor, id: string, input: UpdateTagInput, meta: ActorMeta) {
    const existing = await this.prisma.tag.findFirst({ where: { id, owner_id: actor.id } });
    if (!existing) throw ApiError.notFound();
    try {
      const tag = await this.prisma.tag.update({
        where: { id },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.color !== undefined ? { color: input.color } : {}),
        },
      });
      await this.audit.log({
        actorId: actor.id,
        actorRole: actor.role,
        action: 'tag.update',
        resourceType: 'tag',
        resourceId: id,
        changes: { before: { name: existing.name, color: existing.color }, after: { name: tag.name, color: tag.color } },
        ...meta,
      });
      return toTagDto(tag);
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw ApiError.conflict('DUPLICATE_TAG');
      }
      throw err;
    }
  }

  async remove(actor: Actor, id: string, meta: ActorMeta) {
    const existing = await this.prisma.tag.findFirst({ where: { id, owner_id: actor.id } });
    if (!existing) throw ApiError.notFound();
    await this.prisma.tag.delete({ where: { id } });
    await this.audit.log({
      actorId: actor.id,
      actorRole: actor.role,
      action: 'tag.delete',
      resourceType: 'tag',
      resourceId: id,
      ...meta,
    });
    return { ok: true };
  }
}