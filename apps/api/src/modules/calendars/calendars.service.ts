import { Injectable } from '@nestjs/common';
import type { CreateCalendarInput, UpdateCalendarInput } from '@cadence/shared';
import { PrismaService } from '../../infra/prisma.service';
import { AuditService } from '../../infra/audit.service';
import { ApiError } from '../../common/api-error';
import type { Actor, ActorMeta } from '../../common/actor';
import { PermissionService } from '../rbac/permission.service';

interface CalendarRow {
  id: string;
  owner_id: string;
  name: string;
  color: string;
  timezone: string;
  default_visibility: 'FULL_DETAILS' | 'BUSY_ONLY' | 'PRIVATE';
  is_default: boolean;
  deleted_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

function toCalendarDto(c: CalendarRow, role: string | null, via: string | null) {
  return {
    id: c.id,
    ownerId: c.owner_id,
    name: c.name,
    color: c.color,
    timezone: c.timezone,
    defaultVisibility: c.default_visibility,
    isDefault: c.is_default,
    role,
    via,
    createdAt: c.created_at.toISOString(),
    updatedAt: c.updated_at.toISOString(),
  };
}

@Injectable()
export class CalendarsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly perms: PermissionService,
    private readonly audit: AuditService,
  ) {}

  async list(actor: Actor) {
    const owned = await this.prisma.calendar.findMany({
      where: { owner_id: actor.id, deleted_at: null },
      orderBy: [{ is_default: 'desc' }, { created_at: 'asc' }],
    });
    const memberRows = await this.prisma.resourceMember.findMany({
      where: { user_id: actor.id, calendar_id: { not: null } },
      select: { calendar_id: true, role: true },
    });
    const memberIds = memberRows.map((m) => m.calendar_id!).filter(Boolean);
    const shared = memberIds.length
      ? await this.prisma.calendar.findMany({ where: { id: { in: memberIds }, deleted_at: null }, orderBy: { created_at: 'asc' } })
      : [];
    const roleByCalendar = new Map(memberRows.map((m) => [m.calendar_id!, m.role]));
    return {
      items: [
        ...owned.map((c) => toCalendarDto(c, 'OWNER', 'owner_field')),
        ...shared.filter((c) => c.owner_id !== actor.id).map((c) => toCalendarDto(c, roleByCalendar.get(c.id) ?? null, 'direct')),
      ],
    };
  }

  async create(actor: Actor, input: CreateCalendarInput, meta: ActorMeta) {
    const prefs = await this.prisma.userPreference.findUnique({ where: { user_id: actor.id }, select: { timezone: true } });
    const existingCount = await this.prisma.calendar.count({ where: { owner_id: actor.id, deleted_at: null } });
    const calendar = await this.prisma.calendar.create({
      data: {
        owner_id: actor.id,
        name: input.name,
        color: input.color ?? '#3b82f6',
        timezone: input.timezone ?? prefs?.timezone ?? 'Asia/Ho_Chi_Minh',
        default_visibility: input.defaultVisibility ?? 'FULL_DETAILS',
        is_default: existingCount === 0,
      },
    });
    await this.audit.log({
      actorId: actor.id,
      actorRole: actor.role,
      action: 'calendar.create',
      resourceType: 'calendar',
      resourceId: calendar.id,
      changes: { name: calendar.name, timezone: calendar.timezone },
      ...meta,
    });
    return toCalendarDto(calendar, 'OWNER', 'owner_field');
  }

  async get(actor: Actor, id: string, sessionId?: string) {
    const calendar = await this.prisma.calendar.findUnique({ where: { id } });
    if (!calendar || calendar.deleted_at) throw ApiError.notFound();
    const access = await this.perms.getAccess(actor.id, 'calendar', id, sessionId ?? actor.sessionId);
    if (!access) throw ApiError.notFound();
    return toCalendarDto(calendar, access.role, access.via);
  }

  async update(actor: Actor, id: string, input: UpdateCalendarInput, meta: ActorMeta) {
    const calendar = await this.prisma.calendar.findUnique({ where: { id } });
    if (!calendar || calendar.deleted_at) throw ApiError.notFound();
    await this.perms.assertAccess(actor.id, 'calendar', id, 'manage_calendar', actor.sessionId);
    const updated = await this.prisma.calendar.update({
      where: { id },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.color !== undefined ? { color: input.color } : {}),
        ...(input.timezone !== undefined ? { timezone: input.timezone } : {}),
        ...(input.defaultVisibility !== undefined ? { default_visibility: input.defaultVisibility } : {}),
      },
    });
    await this.audit.log({
      actorId: actor.id,
      actorRole: actor.role,
      action: 'calendar.update',
      resourceType: 'calendar',
      resourceId: id,
      changes: {
        before: { name: calendar.name, color: calendar.color, timezone: calendar.timezone, defaultVisibility: calendar.default_visibility },
        after: { name: updated.name, color: updated.color, timezone: updated.timezone, defaultVisibility: updated.default_visibility },
      },
      ...meta,
    });
    return toCalendarDto(updated, 'OWNER', 'owner_field');
  }

  async remove(actor: Actor, id: string, meta: ActorMeta) {
    const calendar = await this.prisma.calendar.findUnique({ where: { id } });
    if (!calendar || calendar.deleted_at) throw ApiError.notFound();
    await this.perms.assertAccess(actor.id, 'calendar', id, 'soft_delete', actor.sessionId);
    const now = new Date();
    await this.prisma.$transaction([
      this.prisma.calendar.update({ where: { id }, data: { deleted_at: now, is_default: false } }),
      this.prisma.event.updateMany({ where: { calendar_id: id, deleted_at: null }, data: { deleted_at: now } }),
    ]);
    // Nếu calendar mặc định bị xóa, chọn calendar còn lại làm mặc định
    if (calendar.is_default) {
      const next = await this.prisma.calendar.findFirst({ where: { owner_id: actor.id, deleted_at: null }, orderBy: { created_at: 'asc' } });
      if (next) await this.prisma.calendar.update({ where: { id: next.id }, data: { is_default: true } });
    }
    await this.audit.log({
      actorId: actor.id,
      actorRole: actor.role,
      action: 'calendar.delete',
      resourceType: 'calendar',
      resourceId: id,
      ...meta,
    });
    return { ok: true };
  }
}