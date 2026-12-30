import { Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '@cadence/db';
import {
  can,
  daysBetween,
  eventTimingError,
  expandRecurrence,
  LIMITS,
  normalizeRrule,
  parseCsvUuids,
  validateRruleString,
  type CreateEventInput,
  type EventMutationQuery,
  type ListEventsQuery,
  type Occurrence,
  type PutEventRemindersInput,
  type ResourceRole,
  type RsvpInput,
  type UpdateEventInput,
} from '@cadence/shared';

type EventNoteLinkInput = { noteId: string };
type EventOccurrenceQuery = { occurrence?: string };
import { PrismaService } from '../../infra/prisma.service';
import { AuditService } from '../../infra/audit.service';
import { MailService } from '../../infra/mail.service';
import { ApiError } from '../../common/api-error';
import type { Actor, ActorMeta } from '../../common/actor';
import { PermissionService, type AccessInfo } from '../rbac/permission.service';
import { NotificationsService } from '../notifications/notifications.service';
import {
  effectiveVisibility,
  isHiddenForNonOwner,
  serializeEventForAccess,
  serializeOccurrenceForAccess,
  toFullEventDto,
  type EventVisibility,
  type PrivacyEvent,
  type SerializedEvent,
} from './event-privacy';
import {
  buildEffectiveOccurrence,
  dateOnlyToDate,
  dateToDateOnly,
  eventSelect,
  findOccurrence,
  getRruleValue,
  locateOccurrence,
  mapExceptionRow,
  normalizeOccurrenceParam,
  occurrenceFromException,
  occurrenceMetaFor,
  pseudoUntilForOccurrence,
  setRruleValue,
  toRecurrenceShape,
  wallFromInstant,
  wallToDate,
  wallToInstant,
  type EffectiveOccurrence,
  type EventRow,
  type ExceptionRow,
} from './occurrence';
import {
  buildInviteEmail,
  getAttendeeRows,
  insertAttendeeRows,
  insertOrganizerRow,
  replaceAttendees,
  resolveAttendees,
  toAttendeeApiItem,
  type OrganizerInfo,
  type ResolvedAttendee,
  type RsvpStatus,
} from './attendees';

type CalendarRow = {
  id: string;
  owner_id: string;
  timezone: string;
  default_visibility: EventVisibility;
  deleted_at: Date | null;
};

const calendarSelect = { id: true, owner_id: true, timezone: true, default_visibility: true, deleted_at: true } as const;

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

interface MergedTiming {
  isAllDay: boolean;
  startAt: string | null;
  endAt: string | null;
  startDate: string | null;
  endDate: string | null;
}

/** Gộp PATCH lên thời gian hiệu lực của một occurrence (cùng quy tắc với PATCH event đơn). */
function mergeTiming(eff: EffectiveOccurrence, input: UpdateEventInput): MergedTiming {
  const isAllDay = input.isAllDay ?? eff.isAllDay;
  const baseStartAt = !eff.isAllDay && eff.startAt ? eff.startAt.toISOString() : null;
  const baseEndAt = !eff.isAllDay && eff.endAt ? eff.endAt.toISOString() : null;
  const baseStartDate = eff.isAllDay && eff.startDate ? dateToDateOnly(eff.startDate) : null;
  const baseEndDate = eff.isAllDay && eff.endDate ? dateToDateOnly(eff.endDate) : null;
  const startAt = input.startAt !== undefined ? input.startAt : isAllDay ? null : baseStartAt;
  const endAt = input.endAt !== undefined ? input.endAt : isAllDay ? null : baseEndAt;
  const startDate = input.startDate !== undefined ? input.startDate : isAllDay ? baseStartDate : null;
  const endDate = input.endDate !== undefined ? input.endDate : isAllDay ? baseEndDate : null;
  return { isAllDay, startAt, endAt, startDate, endDate };
}

@Injectable()
export class EventsService {
  private readonly logger = new Logger('Events');

  constructor(
    private readonly prisma: PrismaService,
    private readonly perms: PermissionService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly mail: MailService,
  ) {}

  // ------------------------------------------------------------------ helpers

  private async accessibleCalendars(actor: Actor): Promise<Array<{ calendar: CalendarRow; access: AccessInfo }>> {
    const select = calendarSelect;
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

  private async getUserBrief(userId: string): Promise<{ email: string | null; displayName: string | null }> {
    const u = await this.prisma.user.findUnique({ where: { id: userId }, select: { email: true, display_name: true } });
    return { email: u?.email ?? null, displayName: u?.display_name ?? null };
  }

  private async organizerFor(userId: string): Promise<OrganizerInfo> {
    const brief = await this.getUserBrief(userId);
    return { id: userId, email: brief.email, displayName: brief.displayName };
  }

  private async loadForView(actor: Actor, id: string) {
    const event = await this.prisma.event.findUnique({ where: { id }, select: eventSelect });
    if (!event || event.deleted_at) throw ApiError.notFound();
    const calendar = await this.prisma.calendar.findUnique({ where: { id: event.calendar_id }, select: calendarSelect });
    if (!calendar || calendar.deleted_at) throw ApiError.notFound();
    const access = await this.perms.getAccess(actor.id, 'calendar', calendar.id, actor.sessionId);
    if (!access) throw ApiError.notFound();
    return { event: event as EventRow, calendar: calendar as CalendarRow, access };
  }

  private async loadAuthorized(actor: Actor, id: string, action: 'edit_event' | 'delete_event') {
    const event = await this.prisma.event.findUnique({ where: { id }, select: eventSelect });
    if (!event || event.deleted_at) throw ApiError.notFound();
    const calendar = await this.prisma.calendar.findUnique({ where: { id: event.calendar_id }, select: calendarSelect });
    if (!calendar || calendar.deleted_at) throw ApiError.notFound();
    const access = await this.perms.getAccess(actor.id, 'calendar', calendar.id, actor.sessionId);
    if (!access) throw ApiError.notFound();
    // Sự kiện PRIVATE: người không phải OWNER không được biết là nó tồn tại
    if (isHiddenForNonOwner(event as EventRow, calendar as CalendarRow, access)) throw ApiError.notFound();
    this.perms.assertAction(actor.id, action, access);
    return { event: event as EventRow, calendar: calendar as CalendarRow, access };
  }

  private assertFullVisibility(access: AccessInfo, event: EventRow, calendar: CalendarRow): void {
    if (access.role !== 'OWNER' && effectiveVisibility(event, calendar) !== 'FULL_DETAILS') throw ApiError.notFound();
  }

  private async getException(eventId: string, key: string): Promise<ExceptionRow | null> {
    const rows = await this.prisma.$queryRaw<ExceptionRow[]>`
      SELECT * FROM event_exceptions WHERE event_id = ${eventId}::uuid AND occurrence_key = ${key} LIMIT 1`;
    return rows.length ? mapExceptionRow(rows[0]) : null;
  }

  private async getExceptionTx(tx: Prisma.TransactionClient, eventId: string, key: string): Promise<ExceptionRow | null> {
    const rows = await tx.$queryRaw<ExceptionRow[]>`
      SELECT * FROM event_exceptions WHERE event_id = ${eventId}::uuid AND occurrence_key = ${key} LIMIT 1`;
    return rows.length ? mapExceptionRow(rows[0]) : null;
  }

  private async deleteFutureDeliveries(tx: Prisma.TransactionClient, eventId: string, occurrenceKey?: string): Promise<void> {
    if (occurrenceKey !== undefined) {
      await tx.$executeRaw`
        DELETE FROM reminder_deliveries d USING reminders r
        WHERE d.reminder_id = r.id AND r.event_id = ${eventId}::uuid
          AND d.occurrence_key = ${occurrenceKey}
          AND d.status = 'SCHEDULED'::delivery_status AND d.fire_at > now()`;
      return;
    }
    await tx.$executeRaw`
      DELETE FROM reminder_deliveries d USING reminders r
      WHERE d.reminder_id = r.id AND r.event_id = ${eventId}::uuid
        AND d.status = 'SCHEDULED'::delivery_status AND d.fire_at > now()`;
  }

  private async dispatchInvites(args: {
    actor: Actor;
    actorName: string;
    eventId: string;
    calendarId: string;
    title: string;
    detail?: string;
    added: ResolvedAttendee[];
  }): Promise<void> {
    for (const a of args.added) {
      if (!a.userId || a.userId === args.actor.id) continue;
      await this.notifications.notify({
        userId: a.userId,
        type: 'INVITED_TO_EVENT',
        title: `${args.actorName} đã mời bạn tham gia sự kiện`,
        body: `Bạn được mời tham gia sự kiện "${args.title}".`,
        data: { eventId: args.eventId, calendarId: args.calendarId, url: '/calendar' },
        dedupeKey: `event-invite:${args.eventId}:${a.userId}`,
        url: '/calendar',
      });
    }
    for (const a of args.added) {
      if (a.userId || !a.email) continue;
      try {
        const tpl = buildInviteEmail(args.actorName, args.title, args.detail);
        await this.mail.send({ to: a.email, subject: tpl.subject, text: tpl.text, html: tpl.html });
      } catch (err) {
        this.logger.warn(`Không gửi được email mời tới ${a.email}: ${(err as Error).message}`);
      }
    }
  }

  // ------------------------------------------------------------------ create

  async create(actor: Actor, input: CreateEventInput, meta: ActorMeta) {
    const calendarId = input.calendarId;
    const calendar = await this.prisma.calendar.findUnique({
      where: { id: calendarId },
      select: calendarSelect,
    });
    if (!calendar || calendar.deleted_at) throw ApiError.notFound();
    const access = await this.perms.getAccess(actor.id, 'calendar', calendarId, actor.sessionId);
    if (!access) throw ApiError.notFound();
    this.perms.assertAction(actor.id, 'create_event', access);

    // ----- recurrence validation
    let rrule: string | null = null;
    let recurrenceTz: string | null = null;
    let dtstartLocalDate: Date | null = null;
    if (input.rrule !== undefined && input.rrule !== null) {
      const invalid = validateRruleString(input.rrule);
      if (invalid) throw ApiError.unprocessable('INVALID_RECURRENCE', { reason: invalid });
      rrule = normalizeRrule(input.rrule);
      recurrenceTz = input.recurrenceTz ?? input.timezone;
      let dtLocal: string;
      if (input.isAllDay) {
        const startDateStr = input.startDate;
        dtLocal = `${startDateStr} 00:00:00`;
        if (input.recurrenceDtstartLocal !== undefined && input.recurrenceDtstartLocal !== null && input.recurrenceDtstartLocal.slice(0, 10) !== startDateStr) {
          throw ApiError.unprocessable('INVALID_RECURRENCE', { reason: 'dtstart_mismatch' });
        }
      } else {
        const start = new Date(input.startAt);
        dtLocal = input.recurrenceDtstartLocal ?? wallFromInstant(start, recurrenceTz);
        const dtUtc = wallToInstant(dtLocal, recurrenceTz);
        if (!dtUtc || Math.floor(dtUtc.getTime() / 1000) !== Math.floor(start.getTime() / 1000)) {
          throw ApiError.unprocessable('INVALID_RECURRENCE', { reason: 'dtstart_mismatch' });
        }
      }
      dtstartLocalDate = wallToDate(dtLocal);
    }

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
      rrule,
      recurrence_dtstart_local: dtstartLocalDate,
      recurrence_tz: recurrenceTz,
    };
    const data = input.isAllDay
      ? {
          ...common,
          is_all_day: true,
          start_date: dateOnlyToDate(input.startDate),
          end_date: dateOnlyToDate(input.endDate),
        }
      : {
          ...common,
          is_all_day: false,
          start_at: new Date(input.startAt),
          end_at: new Date(input.endAt),
        };

    const actorBrief = await this.getUserBrief(actor.id);
    const organizer: OrganizerInfo = { id: actor.id, email: actorBrief.email, displayName: actorBrief.displayName };
    const actorName = actorBrief.displayName ?? actorBrief.email ?? 'Người dùng';
    const reminderOffsets = input.reminders !== undefined ? [...new Set(input.reminders)].sort((a, b) => a - b) : [];

    const { event, added } = await this.prisma.$transaction(async (tx) => {
      const created = await tx.event.create({ data });
      let addedAttendees: ResolvedAttendee[] = [];
      if (input.attendees !== undefined) {
        const resolved = await resolveAttendees(tx, organizer, input.attendees);
        await insertOrganizerRow(tx, created.id, organizer);
        await insertAttendeeRows(tx, created.id, resolved);
        addedAttendees = resolved;
      }
      for (const offset of reminderOffsets) {
        await tx.$executeRaw`
          INSERT INTO reminders (event_id, user_id, offset_minutes, is_enabled)
          VALUES (${created.id}::uuid, ${actor.id}::uuid, ${offset}, true)
          ON CONFLICT (event_id, user_id, offset_minutes) DO NOTHING`;
      }
      return { event: created, added: addedAttendees };
    });

    await this.audit.log({
      actorId: actor.id,
      actorRole: actor.role,
      action: 'event.create',
      resourceType: 'event',
      resourceId: event.id,
      changes: { title: event.title, calendarId, isAllDay: event.is_all_day, rrule: event.rrule, recurrenceTz: event.recurrence_tz },
      ...meta,
    });
    if (added.length > 0) {
      await this.audit.log({
        actorId: actor.id,
        actorRole: actor.role,
        action: 'event.invite',
        resourceType: 'event',
        resourceId: event.id,
        changes: { userIds: added.filter((a) => a.userId).map((a) => a.userId), emails: added.filter((a) => !a.userId).map((a) => a.email) },
        ...meta,
      });
      await this.dispatchInvites({
        actor,
        actorName,
        eventId: event.id,
        calendarId,
        title: event.title,
        detail: formatInviteDetail(event as EventRow),
        added,
      });
    }
    return toFullEventDto(event as EventRow);
  }

  // ------------------------------------------------------------------ list (single + recurring expansion)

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
    return { items: await this.expandEvents(selected, query.from, query.to) };
  }

  /** Sự kiện của 1 calendar cho khách công khai (share link): áp privacy theo defaultVisibility + override, role VIEWER. */
  async listPublicCalendar(calendarId: string, fromIso: string, toIso: string): Promise<SerializedEvent[]> {
    this.validateRange(fromIso, toIso);
    const calendar = await this.prisma.calendar.findFirst({ where: { id: calendarId, deleted_at: null }, select: calendarSelect });
    if (!calendar) return [];
    return this.expandEvents(
      [{ calendar: calendar as CalendarRow, access: calendarAccess(calendar.id, 'VIEWER', 'direct') }],
      fromIso,
      toIso,
    );
  }

  private validateRange(fromIso: string, toIso: string): { from: Date; to: Date; fromDate: Date; toDate: Date } {
    const fromMs = new Date(fromIso).getTime();
    const toMs = new Date(toIso).getTime();
    if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs <= fromMs) throw ApiError.unprocessable('INVALID_RANGE');
    if (daysBetween(fromIso, toIso) > LIMITS.EVENT_RANGE_MAX_DAYS) {
      throw ApiError.unprocessable('INVALID_RANGE', { maxDays: LIMITS.EVENT_RANGE_MAX_DAYS });
    }
    return {
      from: new Date(fromIso),
      to: new Date(toIso),
      fromDate: new Date(`${fromIso.slice(0, 10)}T00:00:00.000Z`),
      toDate: new Date(`${toIso.slice(0, 10)}T00:00:00.000Z`),
    };
  }

  private async expandEvents(
    selected: Array<{ calendar: CalendarRow; access: AccessInfo }>,
    fromIso: string,
    toIso: string,
  ): Promise<SerializedEvent[]> {
    if (selected.length === 0) return [];
    const byCalendar = new Map(selected.map((c) => [c.calendar.id, c]));
    const calendarIds = [...byCalendar.keys()];
    const { from, to, fromDate, toDate } = this.validateRange(fromIso, toIso);
    const fromMs = from.getTime();
    const toMs = to.getTime();

    const [timed, allDay, masters] = await Promise.all([
      this.prisma.event.findMany({
        where: {
          calendar_id: { in: calendarIds },
          deleted_at: null,
          status: { not: 'CANCELLED' },
          rrule: null,
          is_all_day: false,
          start_at: { lt: to },
          end_at: { gt: from },
        },
        select: eventSelect,
      }),
      this.prisma.event.findMany({
        where: {
          calendar_id: { in: calendarIds },
          deleted_at: null,
          status: { not: 'CANCELLED' },
          rrule: null,
          is_all_day: true,
          start_date: { lt: toDate },
          end_date: { gt: fromDate },
        },
        select: eventSelect,
      }),
      this.prisma.event.findMany({
        where: {
          calendar_id: { in: calendarIds },
          deleted_at: null,
          status: { not: 'CANCELLED' },
          rrule: { not: null },
        },
        select: eventSelect,
      }),
    ]);

    const masterIds = masters.map((m) => m.id);
    const exceptions = masterIds.length
      ? (
          await this.prisma.$queryRaw<ExceptionRow[]>`
            SELECT * FROM event_exceptions WHERE event_id = ANY(${masterIds}::uuid[])`
        ).map(mapExceptionRow)
      : [];
    const excByKey = new Map(exceptions.map((e) => [`${e.event_id}:${e.occurrence_key}`, e]));

    const cap = LIMITS.EVENTS_PER_QUERY_MAX;
    let candidateCount = timed.length + allDay.length;
    if (candidateCount > cap) {
      throw ApiError.unprocessable('INVALID_RANGE', { reason: 'too_many_events', max: cap });
    }

    type ListItem = { sortKey: number; allDayRank: number; order: number; item: SerializedEvent };
    const items: ListItem[] = [];
    let order = 0;
    const pushItem = (sortKey: number, isAllDay: boolean, item: SerializedEvent) => {
      items.push({ sortKey, allDayRank: isAllDay ? 0 : 1, order: order++, item });
    };

    // Sự kiện đơn: giữ nguyên thứ tự all-day trước timed như Phase 1
    const singleRows: EventRow[] = [...(allDay as EventRow[]), ...(timed as EventRow[])];
    for (const row of singleRows) {
      const entry = byCalendar.get(row.calendar_id);
      if (!entry) continue;
      const serialized = serializeEventForAccess(row, entry.calendar, entry.access);
      if (!serialized) continue;
      const sortKey = row.is_all_day ? (row.start_date?.getTime() ?? 0) : (row.start_at?.getTime() ?? 0);
      pushItem(sortKey, row.is_all_day, serialized);
    }

    // Master lặp: mở rộng occurrence trong [from, to), gộp exception, áp privacy
    const masterRows: EventRow[] = masters as EventRow[];
    const orderedMasters = [...masterRows.filter((m) => m.is_all_day), ...masterRows.filter((m) => !m.is_all_day)];
    for (const master of orderedMasters) {
      const entry = byCalendar.get(master.calendar_id);
      if (!entry) continue;
      if (!master.recurrence_dtstart_local || !master.recurrence_tz) continue;
      const occs = expandRecurrence(toRecurrenceShape(master), from, to, { max: 1000 });
      for (const occ of occs) {
        candidateCount += 1;
        if (candidateCount > cap) {
          throw ApiError.unprocessable('INVALID_RANGE', { reason: 'too_many_events', max: cap });
        }
        const exception = excByKey.get(`${master.id}:${occ.key}`) ?? null;
        if (exception && exception.action === 'CANCELLED') continue;
        const eff = buildEffectiveOccurrence(master, occ, exception);
        let include: boolean;
        if (eff.isAllDay) {
          const s = eff.startDate!.getTime();
          const e = eff.endDate!.getTime();
          include =
            (s >= fromDate.getTime() && s < toDate.getTime()) ||
            (occ.startUtc.getTime() >= fromMs && occ.startUtc.getTime() < toMs) ||
            (s < toDate.getTime() && e > fromDate.getTime());
        } else {
          const s = eff.startAt!.getTime();
          const e = eff.endAt!.getTime();
          include =
            (s >= fromMs && s < toMs) ||
            (occ.startUtc.getTime() >= fromMs && occ.startUtc.getTime() < toMs) ||
            (s < toMs && e > fromMs);
        }
        if (!include) continue;
        const meta = occurrenceMetaFor(master, occ, exception);
        const serialized = serializeOccurrenceForAccess(eff.view, entry.calendar, entry.access, meta);
        if (!serialized) continue;
        pushItem(eff.isAllDay ? eff.startDate!.getTime() : eff.startAt!.getTime(), eff.isAllDay, serialized);
      }
    }

    items.sort((a, b) => a.sortKey - b.sortKey || a.allDayRank - b.allDayRank || a.order - b.order);
    return items.map((i) => i.item);
  }

  // ------------------------------------------------------------------ get (master/single hoặc occurrence)

  async get(actor: Actor, id: string, query: EventOccurrenceQuery = {}): Promise<SerializedEvent> {
    const { event, calendar, access } = await this.loadForView(actor, id);
    const occurrence = query.occurrence;
    if (event.rrule === null) {
      if (occurrence !== undefined) throw ApiError.notFound();
      const serialized = serializeEventForAccess(event, calendar, access);
      if (!serialized) throw ApiError.notFound();
      return serialized;
    }
    if (occurrence === undefined) {
      // Master lặp: trả DTO master (không mở rộng)
      const serialized = serializeEventForAccess(event, calendar, access);
      if (!serialized) throw ApiError.notFound();
      return serialized;
    }
    const key = normalizeOccurrenceParam(event, occurrence);
    if (!key) throw ApiError.notFound();
    const occ = findOccurrence(event, key);
    if (!occ) throw ApiError.notFound();
    const exception = await this.getException(event.id, key);
    if (exception && exception.action === 'CANCELLED') throw ApiError.notFound();
    const eff = buildEffectiveOccurrence(event, occ, exception);
    const meta = occurrenceMetaFor(event, occ, exception);
    const serialized = serializeOccurrenceForAccess(eff.view, calendar, access, meta);
    if (!serialized) throw ApiError.notFound();
    return serialized;
  }

  // ------------------------------------------------------------------ update (single / recurring scopes)

  async update(actor: Actor, id: string, input: UpdateEventInput, meta: ActorMeta, query: EventMutationQuery = {}) {
    const { event, calendar, access } = await this.loadAuthorized(actor, id, 'edit_event');

    if (event.rrule === null) {
      // Không cho thêm recurrence vào sự kiện đơn đã tồn tại ở Phase 2 (rrule: null là no-op)
      if (input.rrule !== undefined && input.rrule !== null) {
        throw ApiError.unprocessable('INVALID_RECURRENCE', { reason: 'cannot_add_recurrence_to_single_event' });
      }
      return this.updateSingleNonRecurring(actor, event, calendar, access, input, meta);
    }

    const scope = query.scope ?? 'single';
    if (scope === 'all') return this.updateAll(actor, event, calendar, access, input, meta);
    if (query.occurrence === undefined) {
      throw ApiError.badRequest('VALIDATION_ERROR', {
        issues: [{ path: 'occurrence', code: 'custom', message: 'occurrence is required for scope=single/following' }],
      });
    }
    const key = normalizeOccurrenceParam(event, query.occurrence);
    if (!key) throw ApiError.notFound();
    if (scope === 'following') return this.updateFollowing(actor, event, calendar, access, input, key, meta);
    return this.updateOccurrence(actor, event, calendar, access, input, key, meta);
  }

  private async updateSingleNonRecurring(
    actor: Actor,
    event: EventRow,
    calendar: CalendarRow,
    access: AccessInfo,
    input: UpdateEventInput,
    meta: ActorMeta,
  ) {
    const isAllDay = input.isAllDay ?? event.is_all_day;
    const startAt = input.startAt !== undefined ? input.startAt : isAllDay ? null : (event.start_at ? event.start_at.toISOString() : null);
    const endAt = input.endAt !== undefined ? input.endAt : isAllDay ? null : (event.end_at ? event.end_at.toISOString() : null);
    const startDate = input.startDate !== undefined ? input.startDate : isAllDay ? (event.start_date ? dateToDateOnly(event.start_date) : null) : null;
    const endDate = input.endDate !== undefined ? input.endDate : isAllDay ? (event.end_date ? dateToDateOnly(event.end_date) : null) : null;

    const timingError = eventTimingError({ isAllDay, startAt, endAt, startDate, endDate });
    if (timingError) throw ApiError.unprocessable(timingError);

    const organizer = input.attendees !== undefined ? await this.organizerFor(event.created_by) : null;
    const actorBrief = input.attendees !== undefined ? await this.getUserBrief(actor.id) : null;
    const actorName = actorBrief?.displayName ?? actorBrief?.email ?? 'Người dùng';

    const { updated, added } = await this.prisma.$transaction(async (tx) => {
      const upd = await tx.event.update({
        where: { id: event.id },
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
          start_date: isAllDay ? dateOnlyToDate(startDate!) : null,
          end_date: isAllDay ? dateOnlyToDate(endDate!) : null,
        },
      });
      let addedAttendees: ResolvedAttendee[] = [];
      if (input.attendees !== undefined && organizer) {
        addedAttendees = await replaceAttendees(tx, event.id, organizer, input.attendees);
      }
      return { updated: upd, added: addedAttendees };
    });

    await this.audit.log({
      actorId: actor.id,
      actorRole: actor.role,
      action: 'event.update',
      resourceType: 'event',
      resourceId: event.id,
      changes: {
        before: { title: event.title, isAllDay: event.is_all_day, startAt: event.start_at, endAt: event.end_at, startDate: event.start_date, endDate: event.end_date, visibilityOverride: event.visibility_override },
        after: { title: updated.title, isAllDay: updated.is_all_day, startAt: updated.start_at, endAt: updated.end_at, startDate: updated.start_date, endDate: updated.end_date, visibilityOverride: updated.visibility_override },
      },
      ...meta,
    });
    if (added.length > 0) {
      await this.dispatchInvites({
        actor,
        actorName,
        eventId: event.id,
        calendarId: event.calendar_id,
        title: updated.title,
        detail: formatInviteDetail(updated as EventRow),
        added,
      });
    }
    const serialized = serializeEventForAccess(updated as EventRow, calendar, access);
    return serialized ?? { ok: true, hidden: true as const };
  }

  private async updateAll(
    actor: Actor,
    event: EventRow,
    calendar: CalendarRow,
    access: AccessInfo,
    input: UpdateEventInput,
    meta: ActorMeta,
  ) {
    const isAllDay = input.isAllDay ?? event.is_all_day;
    const startAt = input.startAt !== undefined ? input.startAt : isAllDay ? null : (event.start_at ? event.start_at.toISOString() : null);
    const endAt = input.endAt !== undefined ? input.endAt : isAllDay ? null : (event.end_at ? event.end_at.toISOString() : null);
    const startDate = input.startDate !== undefined ? input.startDate : isAllDay ? (event.start_date ? dateToDateOnly(event.start_date) : null) : null;
    const endDate = input.endDate !== undefined ? input.endDate : isAllDay ? (event.end_date ? dateToDateOnly(event.end_date) : null) : null;

    const timingError = eventTimingError({ isAllDay, startAt, endAt, startDate, endDate });
    if (timingError) throw ApiError.unprocessable(timingError);

    const finalTimezone = input.timezone ?? event.timezone;
    let newRrule: string | null = event.rrule;
    let removeRecurrence = false;
    if (input.rrule !== undefined) {
      if (input.rrule === null) {
        removeRecurrence = true;
        newRrule = null;
      } else {
        const invalid = validateRruleString(input.rrule);
        if (invalid) throw ApiError.unprocessable('INVALID_RECURRENCE', { reason: invalid });
        newRrule = normalizeRrule(input.rrule);
      }
    }
    if (!removeRecurrence && newRrule === null) {
      // không thể xảy ra với sự kiện lặp, phòng thủ
      throw ApiError.unprocessable('INVALID_RECURRENCE', { reason: 'missing_rrule' });
    }
    let recurrenceTz: string | null = event.recurrence_tz ?? event.timezone;
    if (input.recurrenceTz !== undefined) recurrenceTz = input.recurrenceTz ?? finalTimezone;
    let dtstartLocalDate: Date | null = null;
    if (!removeRecurrence) {
      if (!recurrenceTz) recurrenceTz = finalTimezone;
      const dtLocal = isAllDay ? `${startDate} 00:00:00` : wallFromInstant(new Date(startAt!), recurrenceTz);
      dtstartLocalDate = wallToDate(dtLocal);
    }

    const oldNormRrule = event.rrule ? normalizeRrule(event.rrule) : null;
    const timingOrRuleChanged =
      removeRecurrence ||
      isAllDay !== event.is_all_day ||
      (isAllDay
        ? startDate !== dateToDateOnly(event.start_date!) || endDate !== dateToDateOnly(event.end_date!)
        : new Date(startAt!).getTime() !== event.start_at!.getTime() || new Date(endAt!).getTime() !== event.end_at!.getTime()) ||
      newRrule !== oldNormRrule ||
      finalTimezone !== event.timezone ||
      (recurrenceTz ?? finalTimezone) !== (event.recurrence_tz ?? event.timezone);

    const organizer = input.attendees !== undefined ? await this.organizerFor(event.created_by) : null;
    const actorBrief = input.attendees !== undefined ? await this.getUserBrief(actor.id) : null;
    const actorName = actorBrief?.displayName ?? actorBrief?.email ?? 'Người dùng';

    const { updated, added } = await this.prisma.$transaction(async (tx) => {
      const upd = await tx.event.update({
        where: { id: event.id },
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
          start_date: isAllDay ? dateOnlyToDate(startDate!) : null,
          end_date: isAllDay ? dateOnlyToDate(endDate!) : null,
          timezone: finalTimezone,
          rrule: newRrule,
          recurrence_dtstart_local: removeRecurrence ? null : dtstartLocalDate,
          recurrence_tz: removeRecurrence ? null : recurrenceTz,
        },
      });
      if (timingOrRuleChanged) {
        // Thời gian/quy tắc/múi giờ thay đổi → đặt lại toàn bộ exception & các lần gửi nhắc tương lai
        await tx.$executeRaw`DELETE FROM event_exceptions WHERE event_id = ${event.id}::uuid`;
        await this.deleteFutureDeliveries(tx, event.id);
      }
      let addedAttendees: ResolvedAttendee[] = [];
      if (input.attendees !== undefined && organizer) {
        addedAttendees = await replaceAttendees(tx, event.id, organizer, input.attendees);
      }
      return { updated: upd, added: addedAttendees };
    });

    await this.audit.log({
      actorId: actor.id,
      actorRole: actor.role,
      action: 'event.update',
      resourceType: 'event',
      resourceId: event.id,
      changes: {
        before: { title: event.title, isAllDay: event.is_all_day, startAt: event.start_at, endAt: event.end_at, startDate: event.start_date, endDate: event.end_date, visibilityOverride: event.visibility_override, rrule: event.rrule, recurrenceTz: event.recurrence_tz },
        after: { title: updated.title, isAllDay: updated.is_all_day, startAt: updated.start_at, endAt: updated.end_at, startDate: updated.start_date, endDate: updated.end_date, visibilityOverride: updated.visibility_override, rrule: updated.rrule, recurrenceTz: updated.recurrence_tz },
        exceptionsReset: timingOrRuleChanged,
      },
      ...meta,
    });
    if (added.length > 0) {
      await this.dispatchInvites({
        actor,
        actorName,
        eventId: event.id,
        calendarId: event.calendar_id,
        title: updated.title,
        detail: formatInviteDetail(updated as EventRow),
        added,
      });
    }
    const serialized = serializeEventForAccess(updated as EventRow, calendar, access);
    return serialized ?? { ok: true, hidden: true as const };
  }

  private async updateOccurrence(
    actor: Actor,
    master: EventRow,
    calendar: CalendarRow,
    access: AccessInfo,
    input: UpdateEventInput,
    key: string,
    meta: ActorMeta,
  ) {
    const result = await this.prisma.$transaction(async (tx) => {
      const existing = await this.getExceptionTx(tx, master.id, key);
      const found = findOccurrence(master, key);
      let occ: Occurrence;
      if (found) occ = found;
      else if (existing) occ = occurrenceFromException(master, existing, key);
      else throw ApiError.notFound();

      const eff = buildEffectiveOccurrence(master, occ, existing);
      const timing = mergeTiming(eff, input);
      const timingError = eventTimingError(timing);
      if (timingError) throw ApiError.unprocessable(timingError);

      const title = input.title !== undefined ? input.title : eff.view.title;
      const description = input.description !== undefined ? input.description : eff.view.description;
      const locationText = input.locationText !== undefined ? input.locationText : eff.view.location_text;
      const locationUrl = input.locationUrl !== undefined ? input.locationUrl : eff.view.location_url;
      const meetingUrl = input.meetingUrl !== undefined ? input.meetingUrl : eff.view.meeting_url;
      const color = input.color !== undefined ? input.color : eff.view.color;
      const visibilityOverride = input.visibilityOverride !== undefined ? input.visibilityOverride : eff.view.visibility_override;

      const startAtDate = timing.isAllDay ? null : new Date(timing.startAt!);
      const endAtDate = timing.isAllDay ? null : new Date(timing.endAt!);
      const startDateStr = timing.isAllDay ? timing.startDate! : null;
      const endDateStr = timing.isAllDay ? timing.endDate! : null;
      const occStartAt = master.is_all_day ? null : occ.startUtc;
      const occStartDateStr = master.is_all_day ? key : null;

      await tx.$executeRaw`
        INSERT INTO event_exceptions (
          event_id, occurrence_key, occurrence_start_at, occurrence_start_date, action,
          title, description, location_text, location_url, meeting_url, color,
          is_all_day, start_at, end_at, start_date, end_date, visibility_override, created_by
        )
        VALUES (
          ${master.id}::uuid, ${key}, ${occStartAt}, ${occStartDateStr}::date, 'MODIFIED'::exception_action,
          ${title}, ${description}, ${locationText}, ${locationUrl}, ${meetingUrl}, ${color},
          ${timing.isAllDay}, ${startAtDate}, ${endAtDate}, ${startDateStr}::date, ${endDateStr}::date,
          ${visibilityOverride}::event_visibility, ${actor.id}::uuid
        )
        ON CONFLICT (event_id, occurrence_key) DO UPDATE SET
          occurrence_start_at = EXCLUDED.occurrence_start_at,
          occurrence_start_date = EXCLUDED.occurrence_start_date,
          action = 'MODIFIED'::exception_action,
          title = EXCLUDED.title,
          description = EXCLUDED.description,
          location_text = EXCLUDED.location_text,
          location_url = EXCLUDED.location_url,
          meeting_url = EXCLUDED.meeting_url,
          color = EXCLUDED.color,
          is_all_day = EXCLUDED.is_all_day,
          start_at = EXCLUDED.start_at,
          end_at = EXCLUDED.end_at,
          start_date = EXCLUDED.start_date,
          end_date = EXCLUDED.end_date,
          visibility_override = EXCLUDED.visibility_override,
          updated_at = now()`;

      // Nhắc cho riêng occurrence này (nếu đã được vật chất hóa) không còn đúng giờ
      await this.deleteFutureDeliveries(tx, master.id, key);

      const now = new Date();
      const respView = {
        ...eff.view,
        title,
        description,
        location_text: locationText,
        location_url: locationUrl,
        meeting_url: meetingUrl,
        color,
        is_all_day: timing.isAllDay,
        start_at: startAtDate,
        end_at: endAtDate,
        start_date: startDateStr ? dateOnlyToDate(startDateStr) : null,
        end_date: endDateStr ? dateOnlyToDate(endDateStr) : null,
        visibility_override: visibilityOverride,
        updated_at: now,
      };
      return { occ, view: respView };
    });

    const metaInfo = occurrenceMetaFor(master, result.occ, null);
    const serialized = serializeOccurrenceForAccess(result.view, calendar, access, metaInfo);
    await this.audit.log({
      actorId: actor.id,
      actorRole: actor.role,
      action: 'event.update_occurrence',
      resourceType: 'event',
      resourceId: master.id,
      changes: { occurrenceKey: key, title: result.view.title, startAt: result.view.start_at, endAt: result.view.end_at, startDate: result.view.start_date, endDate: result.view.end_date },
      ...meta,
    });
    return serialized ?? { ok: true, hidden: true as const };
  }

  private async updateFollowing(
    actor: Actor,
    master: EventRow,
    calendar: CalendarRow,
    access: AccessInfo,
    input: UpdateEventInput,
    key: string,
    meta: ActorMeta,
  ) {
    const located = locateOccurrence(master, key);
    if (!located) throw ApiError.notFound();
    if (located.index === 0) {
      // Tách ngay từ lần lặp đầu tiên = sửa toàn chuỗi
      return this.updateAll(actor, master, calendar, access, input, meta);
    }
    const idx = located.index;
    const oldRule = normalizeRrule(master.rrule!);
    const countStr = getRruleValue(oldRule, 'COUNT');
    const origCount = countStr !== null ? parseInt(countStr, 10) : null;
    if (origCount !== null && (!Number.isFinite(origCount) || origCount - idx < 1)) throw ApiError.notFound();
    const prevOcc = located.occurrences[idx - 1];
    const oldMasterRule =
      origCount !== null ? setRruleValue(oldRule, 'COUNT', String(idx)) : setRruleValue(oldRule, 'UNTIL', pseudoUntilForOccurrence(prevOcc));
    const newMasterRule = origCount !== null ? setRruleValue(oldRule, 'COUNT', String(origCount - idx)) : oldRule;
    if (validateRruleString(oldMasterRule) || validateRruleString(newMasterRule)) {
      throw ApiError.unprocessable('INVALID_RECURRENCE', { reason: 'invalid_split_rule' });
    }

    const existing = await this.getException(master.id, key);
    const eff = buildEffectiveOccurrence(master, located.occ, existing);
    const timing = mergeTiming(eff, input);
    const timingError = eventTimingError(timing);
    if (timingError) throw ApiError.unprocessable(timingError);

    const title = input.title !== undefined ? input.title : eff.view.title;
    const description = input.description !== undefined ? input.description : eff.view.description;
    const locationText = input.locationText !== undefined ? input.locationText : eff.view.location_text;
    const locationUrl = input.locationUrl !== undefined ? input.locationUrl : eff.view.location_url;
    const meetingUrl = input.meetingUrl !== undefined ? input.meetingUrl : eff.view.meeting_url;
    const color = input.color !== undefined ? input.color : eff.view.color;
    const visibilityOverride = input.visibilityOverride !== undefined ? input.visibilityOverride : eff.view.visibility_override;
    const finalTimezone = input.timezone ?? master.timezone;
    const finalStatus = input.status ?? master.status;
    const newRecurrenceTz = input.recurrenceTz !== undefined ? (input.recurrenceTz ?? finalTimezone) : (master.recurrence_tz ?? finalTimezone);
    const dtLocal = timing.isAllDay ? `${timing.startDate} 00:00:00` : wallFromInstant(new Date(timing.startAt!), newRecurrenceTz);
    const newDtstartLocal = wallToDate(dtLocal);
    const newId = randomUuid();

    const organizer = await this.organizerFor(actor.id);
    const actorName = organizer.displayName ?? organizer.email ?? 'Người dùng';

    const result = await this.prisma.$transaction(async (tx) => {
      // 1) Rút ngắn chuỗi cũ
      await tx.event.update({ where: { id: master.id }, data: { rrule: oldMasterRule } });

      // 2) Tạo master mới cho phần sau
      const created = await tx.event.create({
        data: {
          id: newId,
          calendar_id: master.calendar_id,
          created_by: actor.id,
          title,
          description,
          location_text: locationText,
          location_url: locationUrl,
          meeting_url: meetingUrl,
          color,
          is_all_day: timing.isAllDay,
          start_at: timing.isAllDay ? null : new Date(timing.startAt!),
          end_at: timing.isAllDay ? null : new Date(timing.endAt!),
          start_date: timing.isAllDay ? dateOnlyToDate(timing.startDate!) : null,
          end_date: timing.isAllDay ? dateOnlyToDate(timing.endDate!) : null,
          timezone: finalTimezone,
          visibility_override: visibilityOverride,
          status: finalStatus,
          rrule: newMasterRule,
          recurrence_dtstart_local: newDtstartLocal,
          recurrence_tz: newRecurrenceTz,
          series_id: master.series_id,
        },
      });

      // 3) Chuyển exception của các occurrence từ điểm tách trở đi sang master mới
      if (master.is_all_day) {
        await tx.$executeRaw`
          UPDATE event_exceptions SET event_id = ${newId}::uuid, updated_at = now()
          WHERE event_id = ${master.id}::uuid AND occurrence_start_date >= ${key}::date`;
      } else {
        await tx.$executeRaw`
          UPDATE event_exceptions SET event_id = ${newId}::uuid, updated_at = now()
          WHERE event_id = ${master.id}::uuid AND occurrence_start_at >= ${located.occ.startUtc}`;
      }
      // Exception của chính occurrence tách đã được gộp vào master mới → bỏ
      await tx.$executeRaw`DELETE FROM event_exceptions WHERE event_id = ${newId}::uuid AND occurrence_key = ${key}`;

      // 4) Sao chép reminders
      await tx.$executeRaw`
        INSERT INTO reminders (event_id, user_id, offset_minutes, is_enabled)
        SELECT ${newId}::uuid, user_id, offset_minutes, is_enabled FROM reminders WHERE event_id = ${master.id}::uuid
        ON CONFLICT (event_id, user_id, offset_minutes) DO NOTHING`;

      // 5) Sao chép attendees (organizer của master mới = actor)
      const oldAttendees = await getAttendeeRows(tx, master.id);
      const actorRow = oldAttendees.find((r) => r.user_id === actor.id) ?? null;
      const now = new Date();
      for (const r of oldAttendees) {
        const isActor = r.user_id === actor.id;
        const isOrganizer = isActor;
        const responseStatus: RsvpStatus = isActor ? (r.is_organizer ? r.response_status : 'ACCEPTED') : r.response_status;
        const respondedAt = isActor ? (r.is_organizer ? r.responded_at : (r.responded_at ?? now)) : r.responded_at;
        await tx.$executeRaw`
          INSERT INTO event_attendees (event_id, user_id, email, display_name, response_status, is_organizer, responded_at)
          VALUES (${newId}::uuid, ${r.user_id}::uuid, ${r.email}, ${r.display_name}, ${responseStatus}::rsvp_status, ${isOrganizer}, ${respondedAt})
          ON CONFLICT DO NOTHING`;
      }
      if (oldAttendees.length > 0 && !actorRow) await insertOrganizerRow(tx, newId, organizer);

      let added: ResolvedAttendee[] = [];
      if (input.attendees !== undefined) {
        added = await replaceAttendees(tx, newId, organizer, input.attendees);
      }

      // 6) Xóa các lần gửi nhắc tương lai của chuỗi cũ (worker sẽ vật chất hóa lại)
      await this.deleteFutureDeliveries(tx, master.id);

      const updatedOld = await tx.event.findUniqueOrThrow({ where: { id: master.id }, select: eventSelect });
      return { created, updatedOld: updatedOld as EventRow, added };
    });

    await this.audit.log({
      actorId: actor.id,
      actorRole: actor.role,
      action: 'event.split',
      resourceType: 'event',
      resourceId: master.id,
      changes: {
        previousId: master.id,
        newEventId: newId,
        seriesId: master.series_id,
        occurrenceKey: key,
        splitIndex: idx,
        oldRrule: oldMasterRule,
        newRrule: newMasterRule,
        title,
      },
      ...meta,
    });
    if (result.added.length > 0) {
      await this.dispatchInvites({
        actor,
        actorName,
        eventId: result.created.id,
        calendarId: result.created.calendar_id,
        title: result.created.title,
        detail: formatInviteDetail(result.created as EventRow),
        added: result.added,
      });
    }
    const previousDto = serializeEventForAccess(result.updatedOld, calendar, access);
    const newDto = serializeEventForAccess(result.created as EventRow, calendar, access);
    return {
      event: newDto ?? { ok: true as const, hidden: true as const },
      previous: previousDto ?? { ok: true as const, hidden: true as const },
    };
  }

  // ------------------------------------------------------------------ delete (single / recurring scopes)

  async remove(actor: Actor, id: string, meta: ActorMeta, query: EventMutationQuery = {}) {
    const { event, calendar, access } = await this.loadAuthorized(actor, id, 'delete_event');
    if (event.rrule === null) {
      await this.prisma.event.update({ where: { id }, data: { deleted_at: new Date() } });
      await this.audit.log({
        actorId: actor.id,
        actorRole: actor.role,
        action: 'event.delete',
        resourceType: 'event',
        resourceId: id,
        changes: { title: event.title, calendarId: event.calendar_id, visibility: effectiveVisibility(event, calendar) },
        ...meta,
      });
      return { ok: true };
    }

    const scope = query.scope ?? 'single';
    if (scope === 'all') return this.deleteAll(actor, event, calendar, meta);
    if (query.occurrence === undefined) {
      throw ApiError.badRequest('VALIDATION_ERROR', {
        issues: [{ path: 'occurrence', code: 'custom', message: 'occurrence is required for scope=single/following' }],
      });
    }
    const key = normalizeOccurrenceParam(event, query.occurrence);
    if (!key) throw ApiError.notFound();
    if (scope === 'following') return this.deleteFollowing(actor, event, calendar, key, meta);
    return this.deleteOccurrence(actor, event, key, meta);
  }

  private async deleteAll(actor: Actor, event: EventRow, calendar: CalendarRow, meta: ActorMeta) {
    await this.prisma.$transaction(async (tx) => {
      await tx.event.update({ where: { id: event.id }, data: { deleted_at: new Date() } });
      await this.deleteFutureDeliveries(tx, event.id);
    });
    await this.audit.log({
      actorId: actor.id,
      actorRole: actor.role,
      action: 'event.delete',
      resourceType: 'event',
      resourceId: event.id,
      changes: { title: event.title, calendarId: event.calendar_id, visibility: effectiveVisibility(event, calendar), scope: 'all' },
      ...meta,
    });
    return { ok: true };
  }

  private async deleteOccurrence(actor: Actor, master: EventRow, key: string, meta: ActorMeta) {
    const found = findOccurrence(master, key);
    const existing = await this.getException(master.id, key);
    if (!found && !existing) throw ApiError.notFound();
    const occStartAt = master.is_all_day ? null : new Date(key);
    const occStartDate = master.is_all_day ? key : null;
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        INSERT INTO event_exceptions (event_id, occurrence_key, occurrence_start_at, occurrence_start_date, action, created_by)
        VALUES (${master.id}::uuid, ${key}, ${occStartAt}, ${occStartDate}::date, 'CANCELLED'::exception_action, ${actor.id}::uuid)
        ON CONFLICT (event_id, occurrence_key) DO UPDATE SET
          occurrence_start_at = EXCLUDED.occurrence_start_at,
          occurrence_start_date = EXCLUDED.occurrence_start_date,
          action = 'CANCELLED'::exception_action,
          title = NULL,
          description = NULL,
          location_text = NULL,
          location_url = NULL,
          meeting_url = NULL,
          color = NULL,
          is_all_day = NULL,
          start_at = NULL,
          end_at = NULL,
          start_date = NULL,
          end_date = NULL,
          visibility_override = NULL,
          updated_at = now()`;
      await this.deleteFutureDeliveries(tx, master.id, key);
    });
    await this.audit.log({
      actorId: actor.id,
      actorRole: actor.role,
      action: 'event.delete_occurrence',
      resourceType: 'event',
      resourceId: master.id,
      changes: { occurrenceKey: key, title: master.title },
      ...meta,
    });
    return { ok: true };
  }

  private async deleteFollowing(actor: Actor, master: EventRow, calendar: CalendarRow, key: string, meta: ActorMeta) {
    const located = locateOccurrence(master, key);
    if (!located) throw ApiError.notFound();
    // Tách từ lần lặp đầu tiên = xóa toàn chuỗi
    if (located.index === 0) return this.deleteAll(actor, master, calendar, meta);
    const idx = located.index;
    const oldRule = normalizeRrule(master.rrule!);
    const countStr = getRruleValue(oldRule, 'COUNT');
    const origCount = countStr !== null ? parseInt(countStr, 10) : null;
    const prevOcc = located.occurrences[idx - 1];
    const newRule =
      origCount !== null ? setRruleValue(oldRule, 'COUNT', String(idx)) : setRruleValue(oldRule, 'UNTIL', pseudoUntilForOccurrence(prevOcc));
    if (validateRruleString(newRule)) throw ApiError.unprocessable('INVALID_RECURRENCE', { reason: 'invalid_trim_rule' });
    await this.prisma.$transaction(async (tx) => {
      await tx.event.update({ where: { id: master.id }, data: { rrule: newRule } });
      if (master.is_all_day) {
        await tx.$executeRaw`
          DELETE FROM event_exceptions WHERE event_id = ${master.id}::uuid AND occurrence_start_date >= ${key}::date`;
      } else {
        await tx.$executeRaw`
          DELETE FROM event_exceptions WHERE event_id = ${master.id}::uuid AND occurrence_start_at >= ${located.occ.startUtc}`;
      }
      await this.deleteFutureDeliveries(tx, master.id);
    });
    await this.audit.log({
      actorId: actor.id,
      actorRole: actor.role,
      action: 'event.delete_following',
      resourceType: 'event',
      resourceId: master.id,
      changes: { occurrenceKey: key, title: master.title, splitIndex: idx, newRrule: newRule },
      ...meta,
    });
    return { ok: true };
  }

  // ------------------------------------------------------------------ attendees / RSVP

  async rsvp(actor: Actor, id: string, input: RsvpInput, meta: ActorMeta) {
    const event = await this.prisma.event.findUnique({ where: { id }, select: eventSelect });
    if (!event || event.deleted_at) throw ApiError.notFound();
    const calendar = await this.prisma.calendar.findUnique({ where: { id: event.calendar_id }, select: calendarSelect });
    if (!calendar || calendar.deleted_at) throw ApiError.notFound();
    const rows = await this.prisma.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM event_attendees WHERE event_id = ${event.id}::uuid AND user_id = ${actor.id}::uuid LIMIT 1`;
    if (!rows.length) {
      // Không phải attendee: chỉ khi có quyền xem calendar mới trả 403; người lạ → 404
      const access = await this.perms.getAccess(actor.id, 'calendar', calendar.id, actor.sessionId);
      if (!access) throw ApiError.notFound();
      if (isHiddenForNonOwner(event as EventRow, calendar as CalendarRow, access)) throw ApiError.notFound();
      throw ApiError.forbidden();
    }
    // Người được mời có thể RSVP dù chưa được chia sẻ calendar; trừ event PRIVATE của người khác
    if (calendar.owner_id !== actor.id && effectiveVisibility(event as EventRow, calendar as CalendarRow) === 'PRIVATE') {
      throw ApiError.notFound();
    }
    await this.prisma.$executeRaw`
      UPDATE event_attendees
      SET response_status = ${input.response}::rsvp_status, responded_at = now(), updated_at = now()
      WHERE id = ${rows[0].id}::uuid`;
    await this.audit.log({
      actorId: actor.id,
      actorRole: actor.role,
      action: 'event.rsvp',
      resourceType: 'event',
      resourceId: event.id,
      changes: { responseStatus: input.response },
      ...meta,
    });
    return { ok: true, responseStatus: input.response };
  }

  async listAttendees(actor: Actor, id: string) {
    const { event, calendar, access } = await this.loadForView(actor, id);
    this.assertFullVisibility(access, event, calendar);
    const rows = await getAttendeeRows(this.prisma, event.id);
    return { items: rows.map(toAttendeeApiItem) };
  }

  // ------------------------------------------------------------------ reminders (per user)

  async getReminders(actor: Actor, id: string) {
    const { event, calendar, access } = await this.loadForView(actor, id);
    this.assertFullVisibility(access, event, calendar);
    const rows = await this.prisma.$queryRaw<Array<{ offset_minutes: number }>>`
      SELECT offset_minutes FROM reminders
      WHERE event_id = ${event.id}::uuid AND user_id = ${actor.id}::uuid
      ORDER BY offset_minutes ASC`;
    return { offsets: rows.map((r) => r.offset_minutes) };
  }

  async putReminders(actor: Actor, id: string, input: PutEventRemindersInput, meta: ActorMeta) {
    const { event, calendar, access } = await this.loadForView(actor, id);
    this.assertFullVisibility(access, event, calendar);
    const offsets = [...new Set(input.offsets)].sort((a, b) => a - b);
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        DELETE FROM reminder_deliveries d USING reminders r
        WHERE d.reminder_id = r.id AND r.event_id = ${event.id}::uuid AND r.user_id = ${actor.id}::uuid
          AND d.status = 'SCHEDULED'::delivery_status AND d.fire_at > now()`;
      await tx.$executeRaw`DELETE FROM reminders WHERE event_id = ${event.id}::uuid AND user_id = ${actor.id}::uuid`;
      for (const offset of offsets) {
        await tx.$executeRaw`
          INSERT INTO reminders (event_id, user_id, offset_minutes, is_enabled)
          VALUES (${event.id}::uuid, ${actor.id}::uuid, ${offset}, true)
          ON CONFLICT (event_id, user_id, offset_minutes) DO NOTHING`;
      }
    });
    await this.audit.log({
      actorId: actor.id,
      actorRole: actor.role,
      action: 'event.reminders_update',
      resourceType: 'event',
      resourceId: event.id,
      changes: { offsets },
      ...meta,
    });
    return { offsets };
  }

  // ------------------------------------------------------------------ note–event links (không auto-grant)

  async listNotes(actor: Actor, id: string) {
    const { event, calendar, access } = await this.loadForView(actor, id);
    this.assertFullVisibility(access, event, calendar);
    const links = await this.prisma.$queryRaw<Array<{ note_id: string; title: string; folder_id: string | null }>>`
      SELECT l.note_id, n.title, n.folder_id
      FROM note_event_links l
      JOIN notes n ON n.id = l.note_id
      WHERE l.event_id = ${event.id}::uuid AND n.deleted_at IS NULL
      ORDER BY l.created_at ASC, l.note_id ASC`;
    const items: Array<{ id: string; title: string; folderId: string | null; role: ResourceRole; via: AccessInfo['via'] }> = [];
    for (const link of links) {
      // Không bao giờ auto-grant: quyền note tính độc lập; không có quyền → bỏ hoàn toàn
      const noteAccess = await this.perms.getAccess(actor.id, 'note', link.note_id, actor.sessionId);
      if (!noteAccess) continue;
      // Note đang khóa & phiên chưa mở khóa → bỏ (không lộ tiêu đề)
      if (noteAccess.isLocked && !noteAccess.unlocked) continue;
      items.push({ id: link.note_id, title: link.title, folderId: link.folder_id, role: noteAccess.role, via: noteAccess.via });
    }
    return { items };
  }

  async linkNote(actor: Actor, id: string, input: EventNoteLinkInput, meta: ActorMeta) {
    const { event, calendar, access } = await this.loadForView(actor, id);
    if (isHiddenForNonOwner(event, calendar, access)) throw ApiError.notFound();
    this.perms.assertAction(actor.id, 'edit_event', access);
    // Quyền xem note là bắt buộc (404 nếu không có; NOTE_LOCKED nếu khóa chưa mở)
    await this.perms.assertAccess(actor.id, 'note', input.noteId, 'view', actor.sessionId);
    await this.prisma.$executeRaw`
      INSERT INTO note_event_links (note_id, event_id, created_by)
      VALUES (${input.noteId}::uuid, ${event.id}::uuid, ${actor.id}::uuid)
      ON CONFLICT (note_id, event_id) DO NOTHING`;
    await this.audit.log({
      actorId: actor.id,
      actorRole: actor.role,
      action: 'event.link_note',
      resourceType: 'event',
      resourceId: event.id,
      changes: { noteId: input.noteId },
      ...meta,
    });
    return { ok: true };
  }

  async unlinkNote(actor: Actor, id: string, noteId: string, meta: ActorMeta) {
    const { event, calendar, access } = await this.loadForView(actor, id);
    if (isHiddenForNonOwner(event, calendar, access)) throw ApiError.notFound();
    const canEditEvent = can({ id: actor.id }, 'edit_event', this.perms.toDescriptor(access));
    let canEditNote = false;
    const noteAccess = await this.perms.getAccess(actor.id, 'note', noteId, actor.sessionId);
    if (noteAccess) canEditNote = can({ id: actor.id }, 'edit_content', this.perms.toDescriptor(noteAccess));
    if (!canEditEvent && !canEditNote) throw ApiError.forbidden();
    const deleted = await this.prisma.$queryRaw<Array<{ id: string }>>`
      DELETE FROM note_event_links WHERE event_id = ${event.id}::uuid AND note_id = ${noteId}::uuid RETURNING id`;
    if (!deleted.length) throw ApiError.notFound();
    await this.audit.log({
      actorId: actor.id,
      actorRole: actor.role,
      action: 'event.unlink_note',
      resourceType: 'event',
      resourceId: event.id,
      changes: { noteId },
      ...meta,
    });
    return { ok: true };
  }
}

// ------------------------------------------------------------------ module-level utils

function randomUuid(): string {
  // crypto.randomUUID có sẵn từ Node 19+ toàn cục
  return globalThis.crypto.randomUUID();
}

function formatInviteDetail(e: EventRow): string | undefined {
  if (e.is_all_day && e.start_date) {
    const s = dateToDateOnly(e.start_date);
    const en = e.end_date ? dateToDateOnly(e.end_date) : s;
    return `Thời gian: ${s} → ${en} (cả ngày, ${e.timezone})`;
  }
  if (e.start_at && e.end_at) {
    const s = wallFromInstant(e.start_at, e.timezone);
    const en = wallFromInstant(e.end_at, e.timezone);
    return `Thời gian: ${s} → ${en} (${e.timezone})`;
  }
  return undefined;
}