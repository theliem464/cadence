import { Injectable } from '@nestjs/common';
import {
  daysBetween,
  eventTimingError,
  LIMITS,
  parseCsvUuids,
  type CreateEventInput,
  type ListEventsQuery,
  type ResourceRole,
  type UpdateEventInput,
} from '@cadence/shared';
import { PrismaService } from '../../infra/prisma.service';
import { AuditService } from '../../infra/audit.service';
import { ApiError } from '../../common/api-error';
import type { Actor, ActorMeta } from '../../common/actor';
import { PermissionService, type AccessInfo } from '../rbac/permission.service';
import {
  effectiveVisibility,
  isHiddenForNonOwner,
  serializeEventForAccess,
  toFullEventDto,
  type PrivacyEvent,
  type SerializedEvent,
} from './event-privacy';

type CalendarRow = {
  id: string;
  owner_id: string;
  timezone: string;
  default_visibility: 'FULL_DETAILS' | 'BUSY_ONLY' | 'PRIVATE';
  deleted_at: Date | null;
};

function calendarAccess(calendarId: string, role: ResourceRole, via: AccessInfo['via']): AccessInfo {
  return {
    type: 'calendar',
    id: calendarId,
    role,
    via,
    isContainerChild: false,
    viewerDownloadEnabled: false,
    isLocked: false,
    unlocked: false,
  };
}

@Injectable()
export class EventsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly perms: PermissionService,
    private readonly audit: AuditService,
  ) {}

  private async accessibleCalendars(actor: Actor): Promise<Array<{ calendar: CalendarRow; access: AccessInfo }>> {
    const select = { id: true, owner_id: true, timezone: true, default_visibility: true, deleted_at: true } as const;
    const owned = await this.prisma.calendar.findMany({ where: { owner_id: actor.id, deleted_at: null }, select });
    const memberRows = await this.prisma.resourceMember.findMany({
      where: { user_id: actor.id, calendar_id: { not: null } },
      select: { calendar_id: true, role: true },
    });
    const ids = memberRows.map((m) => m.calendar_id!).filter(Boolean);
    const shared = ids.length
      ? await this.prisma.calendar.findMany({ where: { id: { in: ids }, deleted_at: null }, select })
      : [];
    const roleByCalendar = new Map(memberRows.map((m) => [m.calendar_id!, m.role]));
    const out: Array<{ calendar: CalendarRow; access: AccessInfo }> = [];
    for (const calendar of owned) out.push({ calendar, access: calendarAccess(calendar.id, 'OWNER', 'owner_field') });
    for (const calendar of shared) {
      if (calendar.owner_id === actor.id) continue;
      const role = roleByCalendar.get(calendar.id);
      if (role) out.push({ calendar, access: calendarAccess(calendar.id, role, 'direct') });
    }
    return out;
  }

  async create(actor: Actor, input: CreateEventInput, meta: ActorMeta) {
    const calendarId = input.calendarId;
    const calendar = await this.prisma.calendar.findUnique({
      where: { id: calendarId },
      select: { id: true, owner_id: true, timezone: true, default_visibility: true, deleted_at: true },
    });
    if (!calendar || calendar.deleted_at) throw ApiError.notFound();
    const access = await this.perms.getAccess(actor.id, 'calendar', calendarId, actor.sessionId);
    if (!access) throw ApiError.notFound();
    this.perms.assertAction(actor.id, 'create_event', access);

    const common = {
      calendar_id: calendarId,
      created_by: actor.id,
      title: input.title,
      description: input.description ?? null,
      location_text: input.locationText ?? null,
      location_url: input.locationUrl ?? null,
      meeting_url: input.meetingUrl ?? null,
      color: input.color ?? null,
      timezone: input.timezone,
      visibility_override: input.visibilityOverride ?? null,
      status: input.status ?? ('CONFIRMED' as const),
    };
    const data = input.isAllDay
      ? {
          ...common,
          is_all_day: true,
          start_date: new Date(`${input.startDate}T00:00:00.000Z`),
          end_date: new Date(`${input.endDate}T00:00:00.000Z`),
        }
      : {
          ...common,
          is_all_day: false,
          start_at: new Date(input.startAt),
          end_at: new Date(input.endAt),
        };
    const event = await this.prisma.event.create({ data });
    await this.audit.log({
      actorId: actor.id,
      actorRole: actor.role,
      action: 'event.create',
      resourceType: 'event',
      resourceId: event.id,
      changes: { title: event.title, calendarId, isAllDay: event.is_all_day },
      ...meta,
    });
    return toFullEventDto(event);
  }

  async list(actor: Actor, query: ListEventsQuery): Promise<{ items: SerializedEvent[] }> {
    const fromMs = new Date(query.from).getTime();
    const toMs = new Date(query.to).getTime();
    if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs <= fromMs) throw ApiError.unprocessable('INVALID_RANGE');
    if (daysBetween(query.from, query.to) > LIMITS.EVENT_RANGE_MAX_DAYS) {
      throw ApiError.unprocessable('INVALID_RANGE', { maxDays: LIMITS.EVENT_RANGE_MAX_DAYS });
    }
    let requestedIds: string[] | undefined;
    try {
      requestedIds = parseCsvUuids(query.calendarIds);
    } catch {
      throw ApiError.badRequest('VALIDATION_ERROR', { issues: [{ path: 'calendarIds', message: 'Invalid calendar id list' }] });
    }

    const accessible = await this.accessibleCalendars(actor);
    const selected = accessible.filter((c) => !requestedIds || requestedIds.includes(c.calendar.id));
    if (selected.length === 0) return { items: [] };
    const byCalendar = new Map(selected.map((c) => [c.calendar.id, c]));
    const calendarIds = [...byCalendar.keys()];
    const from = new Date(query.from);
    const to = new Date(query.to);
    const fromDate = new Date(`${query.from.slice(0, 10)}T00:00:00.000Z`);
    const toDate = new Date(`${query.to.slice(0, 10)}T00:00:00.000Z`);

    const select = {
      id: true, calendar_id: true, created_by: true, title: true, description: true, location_text: true,
      location_url: true, meeting_url: true, color: true, is_all_day: true, start_at: true, end_at: true,
      start_date: true, end_date: true, timezone: true, rrule: true, visibility_override: true, status: true,
      created_at: true, updated_at: true,
    } as const;

    const [timed, allDay] = await Promise.all([
      this.prisma.event.findMany({
        where: {
          calendar_id: { in: calendarIds },
          deleted_at: null,
          status: { not: 'CANCELLED' },
          is_all_day: false,
          start_at: { lt: to },
          end_at: { gt: from },
        },
        select,
      }),
      this.prisma.event.findMany({
        where: {
          calendar_id: { in: calendarIds },
          deleted_at: null,
          status: { not: 'CANCELLED' },
          is_all_day: true,
          start_date: { lt: toDate },
          end_date: { gt: fromDate },
        },
        select,
      }),
    ]);

    const rows = [...allDay, ...timed];
    if (rows.length > LIMITS.EVENTS_PER_QUERY_MAX) {
      throw ApiError.unprocessable('INVALID_RANGE', { reason: 'too_many_events', max: LIMITS.EVENTS_PER_QUERY_MAX });
    }

    rows.sort((a, b) => {
      const ak = a.is_all_day ? (a.start_date?.getTime() ?? 0) : (a.start_at?.getTime() ?? 0);
      const bk = b.is_all_day ? (b.start_date?.getTime() ?? 0) : (b.start_at?.getTime() ?? 0);
      return ak - bk;
    });

    const items: SerializedEvent[] = [];
    for (const row of rows) {
      const entry = byCalendar.get(row.calendar_id);
      if (!entry) continue;
      const serialized = serializeEventForAccess(row, entry.calendar, entry.access);
      if (serialized) items.push(serialized);
    }
    return { items };
  }

  async get(actor: Actor, id: string): Promise<SerializedEvent> {
    const event = await this.prisma.event.findUnique({
      where: { id },
      select: {
        id: true, calendar_id: true, created_by: true, title: true, description: true, location_text: true,
        location_url: true, meeting_url: true, color: true, is_all_day: true, start_at: true, end_at: true,
        start_date: true, end_date: true, timezone: true, rrule: true, visibility_override: true, status: true,
        created_at: true, updated_at: true, deleted_at: true,
      },
    });
    if (!event || event.deleted_at) throw ApiError.notFound();
    const calendar = await this.prisma.calendar.findUnique({
      where: { id: event.calendar_id },
      select: { id: true, owner_id: true, timezone: true, default_visibility: true, deleted_at: true },
    });
    if (!calendar || calendar.deleted_at) throw ApiError.notFound();
    const access = await this.perms.getAccess(actor.id, 'calendar', calendar.id, actor.sessionId);
    if (!access) throw ApiError.notFound();
    const serialized = serializeEventForAccess(event, calendar, access);
    if (!serialized) throw ApiError.notFound();
    return serialized;
  }

  private async loadAuthorized(actor: Actor, id: string, action: 'edit_event' | 'delete_event') {
    const event = await this.prisma.event.findUnique({
      where: { id },
      select: {
        id: true, calendar_id: true, created_by: true, title: true, description: true, location_text: true,
        location_url: true, meeting_url: true, color: true, is_all_day: true, start_at: true, end_at: true,
        start_date: true, end_date: true, timezone: true, rrule: true, visibility_override: true, status: true,
        created_at: true, updated_at: true, deleted_at: true,
      },
    });
    if (!event || event.deleted_at) throw ApiError.notFound();
    const calendar = await this.prisma.calendar.findUnique({
      where: { id: event.calendar_id },
      select: { id: true, owner_id: true, timezone: true, default_visibility: true, deleted_at: true },
    });
    if (!calendar || calendar.deleted_at) throw ApiError.notFound();
    const access = await this.perms.getAccess(actor.id, 'calendar', calendar.id, actor.sessionId);
    if (!access) throw ApiError.notFound();
    // Sự kiện PRIVATE: người không phải OWNER không được biết là nó tồn tại
    if (isHiddenForNonOwner(event, calendar, access)) throw ApiError.notFound();
    this.perms.assertAction(actor.id, action, access);
    return { event, calendar, access };
  }

  async update(actor: Actor, id: string, input: UpdateEventInput, meta: ActorMeta) {
    const { event, calendar, access } = await this.loadAuthorized(actor, id, 'edit_event');

    const isAllDay = input.isAllDay ?? event.is_all_day;
    const startAt = input.startAt !== undefined ? input.startAt : isAllDay ? null : (event.start_at ? event.start_at.toISOString() : null);
    const endAt = input.endAt !== undefined ? input.endAt : isAllDay ? null : (event.end_at ? event.end_at.toISOString() : null);
    const startDate = input.startDate !== undefined ? input.startDate : isAllDay ? (event.start_date ? event.start_date.toISOString().slice(0, 10) : null) : null;
    const endDate = input.endDate !== undefined ? input.endDate : isAllDay ? (event.end_date ? event.end_date.toISOString().slice(0, 10) : null) : null;

    const timingError = eventTimingError({ isAllDay, startAt, endAt, startDate, endDate });
    if (timingError) throw ApiError.unprocessable(timingError);

    const updated = await this.prisma.event.update({
      where: { id },
      data: {
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.locationText !== undefined ? { location_text: input.locationText } : {}),
        ...(input.locationUrl !== undefined ? { location_url: input.locationUrl } : {}),
        ...(input.meetingUrl !== undefined ? { meeting_url: input.meetingUrl } : {}),
        ...(input.color !== undefined ? { color: input.color } : {}),
        ...(input.timezone !== undefined ? { timezone: input.timezone } : {}),
        ...(input.visibilityOverride !== undefined ? { visibility_override: input.visibilityOverride } : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
        is_all_day: isAllDay,
        start_at: isAllDay ? null : new Date(startAt!),
        end_at: isAllDay ? null : new Date(endAt!),
        start_date: isAllDay ? new Date(`${startDate!}T00:00:00.000Z`) : null,
        end_date: isAllDay ? new Date(`${endDate!}T00:00:00.000Z`) : null,
      },
    });
    await this.audit.log({
      actorId: actor.id,
      actorRole: actor.role,
      action: 'event.update',
      resourceType: 'event',
      resourceId: id,
      changes: {
        before: { title: event.title, isAllDay: event.is_all_day, startAt: event.start_at, endAt: event.end_at, startDate: event.start_date, endDate: event.end_date, visibilityOverride: event.visibility_override },
        after: { title: updated.title, isAllDay: updated.is_all_day, startAt: updated.start_at, endAt: updated.end_at, startDate: updated.start_date, endDate: updated.end_date, visibilityOverride: updated.visibility_override },
      },
      ...meta,
    });
    // Trả về theo góc nhìn của người vừa sửa; nếu họ vừa đặt PRIVATE và không phải OWNER, ẩn chi tiết
    const serialized = serializeEventForAccess(updated, calendar, access);
    return serialized ?? { ok: true, hidden: true as const };
  }

  async remove(actor: Actor, id: string, meta: ActorMeta) {
    const { event } = await this.loadAuthorized(actor, id, 'delete_event');
    await this.prisma.event.update({ where: { id }, data: { deleted_at: new Date() } });
    await this.audit.log({
      actorId: actor.id,
      actorRole: actor.role,
      action: 'event.delete',
      resourceType: 'event',
      resourceId: id,
      changes: { title: event.title, calendarId: event.calendar_id, visibility: effectiveVisibility(event, { owner_id: '', default_visibility: 'FULL_DETAILS' }) },
      ...meta,
    });
    return { ok: true };
  }
}