import { Injectable, Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { DateTime } from 'luxon';
import { z } from 'zod';
import { Prisma } from '@cadence/db';
import {
  hhmmSchema,
  listBookingsQuerySchema,
  timezoneSchema,
  type CreateBookingTypeInput,
  type OverrideInput,
  type PublicBookingInput,
  type PublicSlotsQuery,
  type UpdateBookingTypeInput,
} from '@cadence/shared';
import { PrismaService } from '../../infra/prisma.service';
import { MailService } from '../../infra/mail.service';
import { AuditService } from '../../infra/audit.service';
import { RateLimitService } from '../../infra/rate-limit.service';
import { NotificationsService } from '../notifications/notifications.service';
import { ApiError } from '../../common/api-error';
import { normalizeIp, randomToken, sha256hex } from '../../common/crypto';
import { decodeCursor, encodeCursor } from '../../common/pagination';
import { parseOrThrow } from '../../common/zod.pipe';
import type { Actor, ActorMeta } from '../../common/actor';
import {
  BOOKING_SELECT,
  BOOKING_TYPE_COLUMNS,
  OVERRIDE_COLUMNS,
  RULE_COLUMNS,
  isUniqueViolationOn,
  pgErrorInfo,
  toBookingDto,
  toBookingTypeDto,
  toOverrideDto,
  toRuleDto,
  type AvailabilityRuleDto,
  type AvailabilityRuleRow,
  type BookingDto,
  type BookingRow,
  type BookingTypeDto,
  type BookingTypeRow,
  type DateOverrideDto,
  type DateOverrideRow,
  type Db,
} from './booking.types';
import {
  DAY_MS,
  checkSlotTime,
  collectBusyIntervals,
  computeSlots,
  hasBusyConflict,
  type SlotDto,
} from './slots';
import {
  cancelledEmail,
  confirmedEmail,
  declinedEmail,
  manageUrlFor,
  pendingEmail,
  proposalDeclinedEmail,
  proposedEmail,
  type BookingEmailData,
  type EmailContent,
} from './booking-email';

/** PATCH /availability/rules/:id — partial (refine end>start kiểm tra sau khi gộp). */
export type ListBookingsQuery = z.infer<typeof listBookingsQuerySchema>;

export const availabilityRulePatchSchema = z
  .object({
    dayOfWeek: z.number().int().min(0).max(6).optional(),
    startTime: hhmmSchema.optional(),
    endTime: hhmmSchema.optional(),
    timezone: timezoneSchema.optional(),
    isEnabled: z.boolean().optional(),
  })
  .strict();
export type AvailabilityRulePatch = z.infer<typeof availabilityRulePatchSchema>;

export const idempotencyKeySchema = z.string().min(8).max(128);

const DAY_NAMES_VI = ['Chủ nhật', 'Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy'];

function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

function hasOverlap<T extends { dayOfWeek: number; startTime: string; endTime: string }>(rules: T[]): boolean {
  for (let i = 0; i < rules.length; i++) {
    for (let j = i + 1; j < rules.length; j++) {
      const a = rules[i];
      const b = rules[j];
      if (a.dayOfWeek !== b.dayOfWeek) continue;
      const aS = toMinutes(a.startTime);
      const aE = toMinutes(a.endTime);
      const bS = toMinutes(b.startTime);
      const bE = toMinutes(b.endTime);
      if (aS < bE && bS < aE) return true;
    }
  }
  return false;
}

/** Khóa advisory theo host để tuần tự hóa kiểm tra trùng + ghi booking (tránh race event vs booking). */
async function lockHost(tx: Db, hostId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('cadence:host:' || ${hostId}))`;
}

/** Lỗi ghi DB → ApiError chuẩn (23P01 = exclusion_violation → 409 SLOT_TAKEN). */
function mapWriteError(err: unknown): never {
  if (err instanceof ApiError) throw err;
  const info = pgErrorInfo(err);
  if (info.code === '23P01') throw ApiError.conflict('SLOT_TAKEN');
  if (info.code === '23505') throw ApiError.conflict('CONFLICT');
  throw err;
}

export interface PublicBookingResult {
  status: 200 | 201;
  body: {
    booking: BookingDto;
    manageToken: string | null;
    manageUrl: string | null;
    idempotentReplay: boolean;
  };
}

@Injectable()
export class BookingService {
  private readonly logger = new Logger('Booking');

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly audit: AuditService,
    private readonly rateLimit: RateLimitService,
    private readonly notifications: NotificationsService,
    private readonly jwt: JwtService,
  ) {}

  // ================================================================== shared loaders
  private async prefTimezone(db: Db, userId: string): Promise<string> {
    const rows = await db.$queryRaw<Array<{ timezone: string }>>`
      SELECT timezone FROM user_preferences WHERE user_id = ${userId}::uuid LIMIT 1`;
    return rows[0]?.timezone ?? 'Asia/Ho_Chi_Minh';
  }

  private loadRules(db: Db, userId: string): Promise<AvailabilityRuleRow[]> {
    return db.$queryRaw<AvailabilityRuleRow[]>`
      SELECT ${RULE_COLUMNS} FROM availability_rules
      WHERE user_id = ${userId}::uuid
      ORDER BY day_of_week ASC, start_time ASC, id ASC`;
  }

  private loadOverrides(db: Db, userId: string, from?: string, to?: string): Promise<DateOverrideRow[]> {
    const conds: Prisma.Sql[] = [Prisma.sql`user_id = ${userId}::uuid`];
    if (from) conds.push(Prisma.sql`date >= ${from}::date`);
    if (to) conds.push(Prisma.sql`date <= ${to}::date`);
    return db.$queryRaw<DateOverrideRow[]>`
      SELECT ${OVERRIDE_COLUMNS} FROM date_overrides
      WHERE ${Prisma.join(conds, ' AND ')}
      ORDER BY date ASC, start_time ASC NULLS FIRST, id ASC`;
  }

  private loadTypeById(db: Db, id: string): Promise<BookingTypeRow | null> {
    return db
      .$queryRaw<BookingTypeRow[]>`SELECT ${BOOKING_TYPE_COLUMNS} FROM booking_types WHERE id = ${id}::uuid LIMIT 1`
      .then((r) => r[0] ?? null);
  }

  private loadOwnType(db: Db, ownerId: string, id: string): Promise<BookingTypeRow | null> {
    return db
      .$queryRaw<BookingTypeRow[]>`
        SELECT ${BOOKING_TYPE_COLUMNS} FROM booking_types
        WHERE id = ${id}::uuid AND owner_id = ${ownerId}::uuid AND deleted_at IS NULL LIMIT 1`
      .then((r) => r[0] ?? null);
  }

  private async loadActiveTypeBySlug(db: Db, slug: string): Promise<BookingTypeRow | null> {
    const rows = await db.$queryRaw<BookingTypeRow[]>`
      SELECT ${BOOKING_TYPE_COLUMNS} FROM booking_types
      WHERE lower(slug) = lower(${slug}) AND deleted_at IS NULL AND is_active = true LIMIT 1`;
    return rows[0] ?? null;
  }

  private loadBookingRow(db: Db, id: string): Promise<BookingRow | null> {
    return db
      .$queryRaw<BookingRow[]>`${BOOKING_SELECT} WHERE b.id = ${id}::uuid LIMIT 1`
      .then((r) => r[0] ?? null);
  }

  private loadHostBookingRow(db: Db, hostId: string, id: string): Promise<BookingRow | null> {
    return db
      .$queryRaw<BookingRow[]>`${BOOKING_SELECT} WHERE b.id = ${id}::uuid AND b.host_id = ${hostId}::uuid LIMIT 1`
      .then((r) => r[0] ?? null);
  }

  private loadBookingByIdem(db: Db, typeId: string, key: string): Promise<BookingRow | null> {
    return db
      .$queryRaw<BookingRow[]>`
        ${BOOKING_SELECT} WHERE b.booking_type_id = ${typeId}::uuid AND b.idempotency_key = ${key} LIMIT 1`
      .then((r) => r[0] ?? null);
  }

  private async hostDisplayName(db: Db, userId: string): Promise<string> {
    const rows = await db.$queryRaw<Array<{ display_name: string }>>`
      SELECT display_name FROM users WHERE id = ${userId}::uuid LIMIT 1`;
    return rows[0]?.display_name ?? 'Host';
  }

  // ================================================================== guest token / email helpers
  /**
   * Token quản lý booking cho guest:
   *  - Token gốc (opaque, 256-bit) chỉ trả về 1 lần khi tạo booking và lưu hash SHA-256 trong DB.
   *  - Các email gửi sau (host chấp nhận/đề xuất/từ chối...) không có token gốc → dùng JWT HS256
   *    { typ: 'booking_guest', bid, jti, exp: +30 ngày }. Endpoint /public/booking/:token chấp nhận
   *    CẢ token gốc (tra theo hash) LẪN JWT hợp lệ (tra theo bid).
   *  - jti cố ý ngắn (8 ký tự) để URL token vẫn ≤ 256 ký tự (giới hạn của guestTokenParamsSchema).
   */
  private async signGuestToken(bookingId: string): Promise<string> {
    return this.jwt.signAsync(
      { typ: 'booking_guest', bid: bookingId, jti: randomToken(6) },
      { expiresIn: '30d', algorithm: 'HS256' },
    );
  }

  /** Tra booking theo token guest (opaque hash hoặc JWT đã ký). Không tìm thấy → 404. */
  private async resolveGuestRow(db: Db, token: string): Promise<BookingRow> {
    const raw = token.trim();
    if (raw.split('.').length === 3) {
      let bid: string | null = null;
      try {
        const payload = await this.jwt.verifyAsync<{ typ?: string; bid?: string }>(raw, { algorithms: ['HS256'] });
        if (payload?.typ === 'booking_guest' && typeof payload.bid === 'string') bid = payload.bid;
      } catch {
        throw ApiError.notFound();
      }
      if (!bid) throw ApiError.notFound();
      const row = await this.loadBookingRow(db, bid);
      if (!row) throw ApiError.notFound();
      return row;
    }
    const hash = sha256hex(raw);
    const rows = await db.$queryRaw<BookingRow[]>`${BOOKING_SELECT} WHERE b.guest_token_hash = ${hash} LIMIT 1`;
    if (!rows[0]) throw ApiError.notFound();
    return rows[0];
  }

  private async emailDataFor(row: BookingRow, manageUrl: string, type?: BookingTypeRow | null): Promise<BookingEmailData> {
    return {
      guestName: row.guest_name,
      guestEmail: row.guest_email,
      bookingTypeName: row.booking_type_name,
      hostName: row.host_display_name ?? 'Host',
      startAt: new Date(row.start_at),
      endAt: new Date(row.end_at),
      timezone: type?.timezone ?? 'Asia/Ho_Chi_Minh',
      guestTimezone: row.guest_timezone,
      manageUrl,
      locationText: type?.location_text ?? null,
      meetingUrl: type?.meeting_url ?? null,
      reason: row.status_reason,
      proposedStartAt: row.proposed_start_at ? new Date(row.proposed_start_at) : null,
      proposedEndAt: row.proposed_end_at ? new Date(row.proposed_end_at) : null,
    };
  }

  /** Gửi email best-effort: lỗi SMTP không bao giờ làm hỏng API. */
  private async sendMailSafe(content: EmailContent): Promise<void> {
    try {
      await this.mail.send({ to: content.to, subject: content.subject, text: content.text, html: content.html });
    } catch (err) {
      this.logger.warn(`Gửi email booking thất bại: ${(err as Error).message}`);
    }
  }

  private async notifyHostBooking(
    hostId: string,
    type: 'BOOKING_PENDING' | 'BOOKING_ACCEPTED' | 'BOOKING_CANCELLED',
    bookingId: string,
    title: string,
    body: string,
    dedupeKey?: string,
  ): Promise<void> {
    try {
      await this.notifications.notify({
        userId: hostId,
        type,
        title,
        body,
        data: { bookingId, url: '/bookings' },
        ...(dedupeKey ? { dedupeKey } : {}),
        email: false,
      });
    } catch (err) {
      this.logger.warn(`Không tạo được thông báo host: ${(err as Error).message}`);
    }
  }

  private formatHostLocal(date: Date, tz: string): string {
    const dt = DateTime.fromJSDate(date, { zone: tz });
    if (!dt.isValid) return new Date(date).toISOString();
    const dow = DAY_NAMES_VI[dt.weekday % 7];
    return `${dt.toFormat('HH:mm')} ${dow} ${dt.toFormat('dd/MM/yyyy')}`;
  }

  // ================================================================== slot validation (DB)
  /**
   * Kiểm tra một startAt cụ thể có đặt được không (availability, min notice, max days ahead,
   * lịch bận events + bookings PENDING/ACCEPTED khác). Ném ApiError 409/422 nếu không hợp lệ.
   */
  private async assertValidSlot(
    db: Db,
    type: BookingTypeRow,
    startMs: number,
    opts: { ignoreBookingId?: string | null; durationMs?: number; now?: Date } = {},
  ): Promise<void> {
    const nowMs = (opts.now ?? new Date()).getTime();
    const durMs = opts.durationMs ?? Number(type.duration_minutes) * 60_000;
    const startDt = DateTime.fromMillis(startMs, { zone: type.timezone });
    if (!startDt.isValid) throw ApiError.unprocessable('SLOT_OUTSIDE_AVAILABILITY');
    const dateStr = startDt.toFormat('yyyy-MM-dd');
    const [rules, overrides] = await Promise.all([
      this.loadRules(db, type.owner_id),
      db.$queryRaw<DateOverrideRow[]>`
        SELECT ${OVERRIDE_COLUMNS} FROM date_overrides
        WHERE user_id = ${type.owner_id}::uuid AND date = ${dateStr}::date`,
    ]);
    const err = checkSlotTime(type, rules, overrides, startMs, nowMs, durMs);
    if (err) throw ApiError.unprocessable(err);
    const b1 = Number(type.buffer_before_minutes) * 60_000;
    const b2 = Number(type.buffer_after_minutes) * 60_000;
    const windowStart = startMs - b1 - DAY_MS;
    const windowEnd = startMs + durMs + b2 + DAY_MS;
    const busy = await collectBusyIntervals(db, type.owner_id, windowStart, windowEnd, opts.ignoreBookingId ?? null);
    if (hasBusyConflict(busy, startMs, startMs + durMs, Number(type.buffer_before_minutes), Number(type.buffer_after_minutes))) {
      throw ApiError.conflict('SLOT_TAKEN');
    }
  }

  // ================================================================== availability
  async getAvailability(userId: string, query: { from?: string; to?: string }) {
    const [rules, overrides, timezone] = await Promise.all([
      this.loadRules(this.prisma, userId),
      this.loadOverrides(this.prisma, userId, query.from, query.to),
      this.prefTimezone(this.prisma, userId),
    ]);
    return {
      rules: rules.map(toRuleDto),
      overrides: overrides.map(toOverrideDto),
      timezone,
    };
  }

  private async auditAvailability(actor: Actor, action: string, resourceType: 'availability_rule' | 'date_override', resourceId: string | null, changes: unknown, meta: ActorMeta) {
    await this.audit.log({
      actorId: actor.id,
      actorRole: actor.role,
      action,
      resourceType,
      resourceId,
      changes,
      ...meta,
    });
  }

  async putRules(actor: Actor, input: { rules: Array<{ dayOfWeek: number; startTime: string; endTime: string; timezone: string; isEnabled?: boolean }> }, meta: ActorMeta) {
    if (hasOverlap(input.rules)) throw ApiError.unprocessable('OVERLAPPING_RULES');
    const created: AvailabilityRuleRow[] = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`DELETE FROM availability_rules WHERE user_id = ${actor.id}::uuid`;
      const out: AvailabilityRuleRow[] = [];
      for (const r of input.rules) {
        const rows = await tx.$queryRaw<AvailabilityRuleRow[]>`
          INSERT INTO availability_rules (user_id, day_of_week, start_time, end_time, timezone, is_enabled)
          VALUES (${actor.id}::uuid, ${r.dayOfWeek}, ${`${r.startTime}:00`}::time, ${`${r.endTime}:00`}::time, ${r.timezone}, ${r.isEnabled ?? true})
          RETURNING ${RULE_COLUMNS}`;
        out.push(rows[0]);
      }
      return out;
    });
    created.sort((a, b) => a.day_of_week - b.day_of_week || a.start_time.localeCompare(b.start_time) || a.id.localeCompare(b.id));
    await this.auditAvailability(actor, 'availability.rules_replace', 'availability_rule', null, { count: created.length }, meta);
    return { rules: created.map(toRuleDto) };
  }

  async createRule(actor: Actor, input: { dayOfWeek: number; startTime: string; endTime: string; timezone: string; isEnabled?: boolean }, meta: ActorMeta) {
    const existing = await this.loadRules(this.prisma, actor.id);
    const candidate = [
      ...existing.map((r) => ({ dayOfWeek: Number(r.day_of_week), startTime: r.start_time, endTime: r.end_time })),
      { dayOfWeek: input.dayOfWeek, startTime: input.startTime, endTime: input.endTime },
    ];
    if (hasOverlap(candidate)) throw ApiError.unprocessable('OVERLAPPING_RULES');
    const rows = await this.prisma.$queryRaw<AvailabilityRuleRow[]>`
      INSERT INTO availability_rules (user_id, day_of_week, start_time, end_time, timezone, is_enabled)
      VALUES (${actor.id}::uuid, ${input.dayOfWeek}, ${`${input.startTime}:00`}::time, ${`${input.endTime}:00`}::time, ${input.timezone}, ${input.isEnabled ?? true})
      RETURNING ${RULE_COLUMNS}`;
    await this.auditAvailability(actor, 'availability.rule_create', 'availability_rule', rows[0].id, { dayOfWeek: input.dayOfWeek, startTime: input.startTime, endTime: input.endTime }, meta);
    return toRuleDto(rows[0]);
  }

  async updateRule(actor: Actor, id: string, patch: AvailabilityRulePatch, meta: ActorMeta): Promise<AvailabilityRuleDto> {
    const owned = await this.prisma.$queryRaw<AvailabilityRuleRow[]>`
      SELECT ${RULE_COLUMNS} FROM availability_rules WHERE id = ${id}::uuid AND user_id = ${actor.id}::uuid LIMIT 1`;
    if (!owned[0]) throw ApiError.notFound();
    const cur = owned[0];
    const dayOfWeek = patch.dayOfWeek ?? Number(cur.day_of_week);
    const startTime = patch.startTime ?? cur.start_time;
    const endTime = patch.endTime ?? cur.end_time;
    const timezone = patch.timezone ?? cur.timezone;
    const isEnabled = patch.isEnabled ?? cur.is_enabled;
    if (endTime <= startTime) throw ApiError.unprocessable('END_BEFORE_START');
    const others = await this.loadRules(this.prisma, actor.id);
    const candidate = [
      ...others.filter((r) => r.id !== id).map((r) => ({ dayOfWeek: Number(r.day_of_week), startTime: r.start_time, endTime: r.end_time })),
      { dayOfWeek, startTime, endTime },
    ];
    if (hasOverlap(candidate)) throw ApiError.unprocessable('OVERLAPPING_RULES');
    const rows = await this.prisma.$queryRaw<AvailabilityRuleRow[]>`
      UPDATE availability_rules
      SET day_of_week = ${dayOfWeek}, start_time = ${`${startTime}:00`}::time, end_time = ${`${endTime}:00`}::time,
          timezone = ${timezone}, is_enabled = ${isEnabled}
      WHERE id = ${id}::uuid AND user_id = ${actor.id}::uuid
      RETURNING ${RULE_COLUMNS}`;
    if (!rows[0]) throw ApiError.notFound();
    await this.auditAvailability(actor, 'availability.rule_update', 'availability_rule', id, { dayOfWeek, startTime, endTime, timezone, isEnabled }, meta);
    return toRuleDto(rows[0]);
  }

  async deleteRule(actor: Actor, id: string, meta: ActorMeta) {
    const count = await this.prisma.$executeRaw`
      DELETE FROM availability_rules WHERE id = ${id}::uuid AND user_id = ${actor.id}::uuid`;
    if (Number(count) === 0) throw ApiError.notFound();
    await this.auditAvailability(actor, 'availability.rule_delete', 'availability_rule', id, {}, meta);
    return { ok: true as const };
  }

  async listOverrides(actor: Actor, query: { from?: string; to?: string; limit: number; cursor?: string }) {
    const cur = decodeCursor<{ d: string; s: string | null; id: string }>(query.cursor);
    const conds: Prisma.Sql[] = [Prisma.sql`user_id = ${actor.id}::uuid`];
    if (query.from) conds.push(Prisma.sql`date >= ${query.from}::date`);
    if (query.to) conds.push(Prisma.sql`date <= ${query.to}::date`);
    if (cur) {
      if (cur.s === null) {
        conds.push(
          Prisma.sql`(date > ${cur.d}::date OR (date = ${cur.d}::date AND (start_time IS NOT NULL OR id > ${cur.id}::uuid)))`,
        );
      } else {
        conds.push(
          Prisma.sql`(date > ${cur.d}::date OR (date = ${cur.d}::date AND (start_time > ${cur.s}::time OR (start_time = ${cur.s}::time AND id > ${cur.id}::uuid))))`,
        );
      }
    }
    const rows = await this.prisma.$queryRaw<DateOverrideRow[]>`
      SELECT ${OVERRIDE_COLUMNS} FROM date_overrides
      WHERE ${Prisma.join(conds, ' AND ')}
      ORDER BY date ASC, start_time ASC NULLS FIRST, id ASC
      LIMIT ${query.limit + 1}`;
    const hasMore = rows.length > query.limit;
    const page = hasMore ? rows.slice(0, query.limit) : rows;
    const last = page[page.length - 1];
    return {
      items: page.map(toOverrideDto),
      nextCursor: hasMore && last ? encodeCursor({ d: last.date, s: last.start_time, id: last.id }) : null,
    };
  }

  async createOverride(actor: Actor, input: OverrideInput, meta: ActorMeta): Promise<DateOverrideDto> {
    const startTime = input.startTime ?? null;
    const endTime = input.endTime ?? null;
    try {
      const rows = await this.prisma.$queryRaw<DateOverrideRow[]>`
        INSERT INTO date_overrides (user_id, date, kind, start_time, end_time, timezone, reason)
        VALUES (${actor.id}::uuid, ${input.date}::date, ${input.kind}::override_kind,
                ${startTime}::time, ${endTime}::time, ${input.timezone}, ${input.reason ?? null})
        RETURNING ${OVERRIDE_COLUMNS}`;
      await this.auditAvailability(actor, 'availability.override_create', 'date_override', rows[0].id, { date: input.date, kind: input.kind, startTime, endTime }, meta);
      return toOverrideDto(rows[0]);
    } catch (err) {
      const info = pgErrorInfo(err);
      if (info.code === '23P01') throw ApiError.conflict('SLOT_TAKEN');
      if (info.code === '23505') throw ApiError.conflict('CONFLICT');
      throw err;
    }
  }

  async updateOverride(actor: Actor, id: string, input: OverrideInput, meta: ActorMeta): Promise<DateOverrideDto> {
    const owned = await this.prisma.$queryRaw<DateOverrideRow[]>`
      SELECT ${OVERRIDE_COLUMNS} FROM date_overrides WHERE id = ${id}::uuid AND user_id = ${actor.id}::uuid LIMIT 1`;
    if (!owned[0]) throw ApiError.notFound();
    const startTime = input.startTime ?? null;
    const endTime = input.endTime ?? null;
    try {
      const rows = await this.prisma.$queryRaw<DateOverrideRow[]>`
        UPDATE date_overrides
        SET date = ${input.date}::date, kind = ${input.kind}::override_kind,
            start_time = ${startTime}::time, end_time = ${endTime}::time,
            timezone = ${input.timezone}, reason = ${input.reason ?? null}
        WHERE id = ${id}::uuid AND user_id = ${actor.id}::uuid
        RETURNING ${OVERRIDE_COLUMNS}`;
      if (!rows[0]) throw ApiError.notFound();
      await this.auditAvailability(actor, 'availability.override_update', 'date_override', id, { date: input.date, kind: input.kind, startTime, endTime }, meta);
      return toOverrideDto(rows[0]);
    } catch (err) {
      if (pgErrorInfo(err).code === '23505') throw ApiError.conflict('CONFLICT');
      throw err;
    }
  }

  async deleteOverride(actor: Actor, id: string, meta: ActorMeta) {
    const count = await this.prisma.$executeRaw`
      DELETE FROM date_overrides WHERE id = ${id}::uuid AND user_id = ${actor.id}::uuid`;
    if (Number(count) === 0) throw ApiError.notFound();
    await this.auditAvailability(actor, 'availability.override_delete', 'date_override', id, {}, meta);
    return { ok: true as const };
  }

  // ================================================================== booking types
  async listTypes(actor: Actor, query: { limit: number; cursor?: string }) {
    const cur = decodeCursor<{ t: string; id: string }>(query.cursor);
    const conds: Prisma.Sql[] = [
      Prisma.sql`owner_id = ${actor.id}::uuid`,
      Prisma.sql`deleted_at IS NULL`,
    ];
    if (cur) {
      conds.push(
        Prisma.sql`(created_at < ${cur.t}::timestamptz OR (created_at = ${cur.t}::timestamptz AND id < ${cur.id}::uuid))`,
      );
    }
    const rows = await this.prisma.$queryRaw<BookingTypeRow[]>`
      SELECT ${BOOKING_TYPE_COLUMNS} FROM booking_types
      WHERE ${Prisma.join(conds, ' AND ')}
      ORDER BY created_at DESC, id DESC
      LIMIT ${query.limit + 1}`;
    const hasMore = rows.length > query.limit;
    const page = hasMore ? rows.slice(0, query.limit) : rows;
    const last = page[page.length - 1];
    return {
      items: page.map(toBookingTypeDto),
      nextCursor: hasMore && last ? encodeCursor({ t: new Date(last.created_at).toISOString(), id: last.id }) : null,
    };
  }

  async createType(actor: Actor, input: CreateBookingTypeInput, meta: ActorMeta): Promise<BookingTypeDto> {
    const tz = input.timezone ?? (await this.prefTimezone(this.prisma, actor.id));
    try {
      const rows = await this.prisma.$queryRaw<BookingTypeRow[]>`
        INSERT INTO booking_types (
          owner_id, name, slug, description, duration_minutes, buffer_before_minutes, buffer_after_minutes,
          min_notice_minutes, max_days_ahead, approval_mode, timezone, location_text, meeting_url, color, is_active
        ) VALUES (
          ${actor.id}::uuid, ${input.name}, ${input.slug.toLowerCase()}, ${input.description ?? null}, ${input.durationMinutes},
          ${input.bufferBeforeMinutes ?? 0}, ${input.bufferAfterMinutes ?? 0},
          ${input.minNoticeMinutes ?? 120}, ${input.maxDaysAhead ?? 30},
          ${input.approvalMode ?? 'AUTO'}::approval_mode, ${tz}, ${input.locationText ?? null},
          ${input.meetingUrl ?? null}, ${input.color ?? null}, ${input.isActive ?? true}
        )
        RETURNING ${BOOKING_TYPE_COLUMNS}`;
      await this.audit.log({
        actorId: actor.id,
        actorRole: actor.role,
        action: 'booking_type.create',
        resourceType: 'booking_type',
        resourceId: rows[0].id,
        changes: { name: rows[0].name, slug: rows[0].slug, durationMinutes: rows[0].duration_minutes },
        ...meta,
      });
      return toBookingTypeDto(rows[0]);
    } catch (err) {
      if (isUniqueViolationOn(err, 'slug')) throw ApiError.conflict('SLUG_TAKEN');
      throw err;
    }
  }

  async getType(actor: Actor, id: string): Promise<BookingTypeDto> {
    const row = await this.loadOwnType(this.prisma, actor.id, id);
    if (!row) throw ApiError.notFound();
    return toBookingTypeDto(row);
  }

  async updateType(actor: Actor, id: string, input: UpdateBookingTypeInput, meta: ActorMeta): Promise<BookingTypeDto> {
    const cur = await this.loadOwnType(this.prisma, actor.id, id);
    if (!cur) throw ApiError.notFound();
    const name = input.name ?? cur.name;
    const slug = (input.slug ?? cur.slug).toLowerCase();
    const description = input.description !== undefined ? input.description : cur.description;
    const durationMinutes = input.durationMinutes ?? cur.duration_minutes;
    const bufferBeforeMinutes = input.bufferBeforeMinutes ?? cur.buffer_before_minutes;
    const bufferAfterMinutes = input.bufferAfterMinutes ?? cur.buffer_after_minutes;
    const minNoticeMinutes = input.minNoticeMinutes ?? cur.min_notice_minutes;
    const maxDaysAhead = input.maxDaysAhead ?? cur.max_days_ahead;
    const approvalMode = input.approvalMode ?? cur.approval_mode;
    const timezone = input.timezone ?? cur.timezone;
    const locationText = input.locationText !== undefined ? input.locationText : cur.location_text;
    const meetingUrl = input.meetingUrl !== undefined ? input.meetingUrl : cur.meeting_url;
    const color = input.color !== undefined ? input.color : cur.color;
    const isActive = input.isActive ?? cur.is_active;
    try {
      const rows = await this.prisma.$queryRaw<BookingTypeRow[]>`
        UPDATE booking_types
        SET name = ${name}, slug = ${slug}, description = ${description}, duration_minutes = ${durationMinutes},
            buffer_before_minutes = ${bufferBeforeMinutes}, buffer_after_minutes = ${bufferAfterMinutes},
            min_notice_minutes = ${minNoticeMinutes}, max_days_ahead = ${maxDaysAhead},
            approval_mode = ${approvalMode}::approval_mode, timezone = ${timezone},
            location_text = ${locationText}, meeting_url = ${meetingUrl}, color = ${color}, is_active = ${isActive}
        WHERE id = ${id}::uuid AND owner_id = ${actor.id}::uuid AND deleted_at IS NULL
        RETURNING ${BOOKING_TYPE_COLUMNS}`;
      if (!rows[0]) throw ApiError.notFound();
      await this.audit.log({
        actorId: actor.id,
        actorRole: actor.role,
        action: 'booking_type.update',
        resourceType: 'booking_type',
        resourceId: id,
        changes: { before: { name: cur.name, slug: cur.slug, isActive: cur.is_active }, after: { name, slug, isActive } },
        ...meta,
      });
      return toBookingTypeDto(rows[0]);
    } catch (err) {
      if (isUniqueViolationOn(err, 'slug')) throw ApiError.conflict('SLUG_TAKEN');
      throw err;
    }
  }

  async deleteType(actor: Actor, id: string, meta: ActorMeta) {
    const cur = await this.loadOwnType(this.prisma, actor.id, id);
    if (!cur) throw ApiError.notFound();
    const active = await this.prisma.$queryRaw<Array<{ exists: boolean }>>`
      SELECT EXISTS (
        SELECT 1 FROM bookings
        WHERE host_id = ${actor.id}::uuid AND booking_type_id = ${id}::uuid
          AND status IN ('PENDING'::booking_status, 'ACCEPTED'::booking_status, 'PROPOSE_NEW_TIME'::booking_status)
          AND (start_at > now() OR proposed_start_at > now())
      ) AS exists`;
    if (active[0]?.exists) throw ApiError.conflict('ACTIVE_BOOKINGS_EXIST');
    await this.prisma.$executeRaw`
      UPDATE booking_types SET deleted_at = now(), is_active = false
      WHERE id = ${id}::uuid AND owner_id = ${actor.id}::uuid AND deleted_at IS NULL`;
    await this.audit.log({
      actorId: actor.id,
      actorRole: actor.role,
      action: 'booking_type.delete',
      resourceType: 'booking_type',
      resourceId: id,
      changes: { slug: cur.slug },
      ...meta,
    });
    return { ok: true as const };
  }

  // ================================================================== host bookings
  async listBookings(actor: Actor, query: ListBookingsQuery) {
    const cur = decodeCursor<{ t: string; id: string }>(query.cursor);
    const conds: Prisma.Sql[] = [Prisma.sql`b.host_id = ${actor.id}::uuid`];
    if (query.status) conds.push(Prisma.sql`b.status = ${query.status}::booking_status`);
    if (query.from) conds.push(Prisma.sql`b.start_at >= ${new Date(query.from)}::timestamptz`);
    if (query.to) conds.push(Prisma.sql`b.start_at < ${new Date(query.to)}::timestamptz`);
    if (query.bookingTypeId) conds.push(Prisma.sql`b.booking_type_id = ${query.bookingTypeId}::uuid`);
    if (cur) {
      conds.push(
        Prisma.sql`(b.start_at < ${cur.t}::timestamptz OR (b.start_at = ${cur.t}::timestamptz AND b.id < ${cur.id}::uuid))`,
      );
    }
    const rows = await this.prisma.$queryRaw<BookingRow[]>`
      ${BOOKING_SELECT}
      WHERE ${Prisma.join(conds, ' AND ')}
      ORDER BY b.start_at DESC, b.id DESC
      LIMIT ${query.limit + 1}`;
    const hasMore = rows.length > query.limit;
    const page = hasMore ? rows.slice(0, query.limit) : rows;
    const last = page[page.length - 1];
    return {
      items: page.map(toBookingDto),
      nextCursor: hasMore && last ? encodeCursor({ t: new Date(last.start_at).toISOString(), id: last.id }) : null,
    };
  }

  async getBooking(actor: Actor, id: string): Promise<BookingDto> {
    const row = await this.loadHostBookingRow(this.prisma, actor.id, id);
    if (!row) throw ApiError.notFound();
    return toBookingDto(row);
  }

  async acceptBooking(actor: Actor, id: string, meta: ActorMeta): Promise<BookingDto> {
    const existing = await this.loadHostBookingRow(this.prisma, actor.id, id);
    if (!existing) throw ApiError.notFound();
    if (existing.status !== 'PENDING') throw ApiError.unprocessable('INVALID_STATE');
    try {
      await this.prisma.$transaction(async (tx) => {
        await lockHost(tx, existing.host_id);
        const cur = await this.loadHostBookingRow(tx, actor.id, id);
        if (!cur) throw ApiError.notFound();
        if (cur.status !== 'PENDING') throw ApiError.unprocessable('INVALID_STATE');
        const startMs = new Date(cur.start_at).getTime();
        const endMs = new Date(cur.end_at).getTime();
        const b1 = Number(cur.buffer_before_minutes ?? 0);
        const b2 = Number(cur.buffer_after_minutes ?? 0);
        const busy = await collectBusyIntervals(tx, cur.host_id, startMs - b1 * 60_000 - DAY_MS, endMs + b2 * 60_000 + DAY_MS, cur.id);
        if (hasBusyConflict(busy, startMs, endMs, b1, b2)) throw ApiError.conflict('SLOT_TAKEN');
        await tx.$executeRaw`
          UPDATE bookings
          SET status = 'ACCEPTED'::booking_status, responded_at = now(), expires_at = NULL, status_reason = NULL
          WHERE id = ${id}::uuid`;
      });
    } catch (err) {
      mapWriteError(err);
    }
    const row = (await this.loadBookingRow(this.prisma, id))!;
    const type = await this.loadTypeById(this.prisma, row.booking_type_id);
    const manageUrl = manageUrlFor(await this.signGuestToken(row.id));
    await this.sendMailSafe(confirmedEmail(await this.emailDataFor(row, manageUrl, type)));
    await this.audit.log({
      actorId: actor.id,
      actorRole: actor.role,
      action: 'booking.accept',
      resourceType: 'booking',
      resourceId: id,
      changes: { from: 'PENDING', to: 'ACCEPTED' },
      ...meta,
    });
    return toBookingDto(row);
  }

  async declineBooking(actor: Actor, id: string, input: { reason?: string }, meta: ActorMeta): Promise<BookingDto> {
    const existing = await this.loadHostBookingRow(this.prisma, actor.id, id);
    if (!existing) throw ApiError.notFound();
    if (existing.status !== 'PENDING') throw ApiError.unprocessable('INVALID_STATE');
    const updated = await this.prisma.$queryRaw<Array<{ id: string }>>`
      UPDATE bookings
      SET status = 'DECLINED'::booking_status, status_reason = ${input.reason ?? null}, responded_at = now(), expires_at = NULL
      WHERE id = ${id}::uuid AND host_id = ${actor.id}::uuid AND status = 'PENDING'::booking_status
      RETURNING id`;
    if (!updated[0]) throw ApiError.unprocessable('INVALID_STATE');
    const row = (await this.loadBookingRow(this.prisma, id))!;
    const type = await this.loadTypeById(this.prisma, row.booking_type_id);
    const manageUrl = manageUrlFor(await this.signGuestToken(row.id));
    await this.sendMailSafe(declinedEmail(await this.emailDataFor(row, manageUrl, type)));
    await this.audit.log({
      actorId: actor.id,
      actorRole: actor.role,
      action: 'booking.decline',
      resourceType: 'booking',
      resourceId: id,
      changes: { from: 'PENDING', to: 'DECLINED', reason: input.reason ?? null },
      ...meta,
    });
    return toBookingDto(row);
  }

  async proposeTime(actor: Actor, id: string, input: { startAt: string; reason: string }, meta: ActorMeta): Promise<BookingDto> {
    const existing = await this.loadHostBookingRow(this.prisma, actor.id, id);
    if (!existing) throw ApiError.notFound();
    if (existing.status !== 'PENDING') throw ApiError.unprocessable('INVALID_STATE');
    const newStartMs = new Date(input.startAt).getTime();
    let hostTz = 'Asia/Ho_Chi_Minh';
    try {
      await this.prisma.$transaction(async (tx) => {
        await lockHost(tx, existing.host_id);
        const cur = await this.loadHostBookingRow(tx, actor.id, id);
        if (!cur) throw ApiError.notFound();
        if (cur.status !== 'PENDING') throw ApiError.unprocessable('INVALID_STATE');
        const type = await this.loadTypeById(tx, cur.booking_type_id);
        if (!type) throw ApiError.notFound();
        hostTz = type.timezone;
        await this.assertValidSlot(tx, type, newStartMs, { ignoreBookingId: cur.id });
        const newEnd = new Date(newStartMs + Number(type.duration_minutes) * 60_000);
        await tx.$executeRaw`
          UPDATE bookings
          SET status = 'PROPOSE_NEW_TIME'::booking_status,
              proposed_start_at = ${new Date(newStartMs)}, proposed_end_at = ${newEnd},
              proposed_by = 'HOST'::actor_side, status_reason = ${input.reason},
              responded_at = now(), expires_at = NULL
          WHERE id = ${id}::uuid`;
      });
    } catch (err) {
      mapWriteError(err);
    }
    const row = (await this.loadBookingRow(this.prisma, id))!;
    const type = await this.loadTypeById(this.prisma, row.booking_type_id);
    const manageUrl = manageUrlFor(await this.signGuestToken(row.id));
    await this.sendMailSafe(proposedEmail(await this.emailDataFor(row, manageUrl, type)));
    await this.audit.log({
      actorId: actor.id,
      actorRole: actor.role,
      action: 'booking.propose',
      resourceType: 'booking',
      resourceId: id,
      changes: { from: 'PENDING', to: 'PROPOSE_NEW_TIME', proposedStartAt: row.proposed_start_at, reason: input.reason },
      ...meta,
    });
    void hostTz;
    return toBookingDto(row);
  }

  async cancelBooking(actor: Actor, id: string, input: { reason?: string }, meta: ActorMeta): Promise<BookingDto> {
    const existing = await this.loadHostBookingRow(this.prisma, actor.id, id);
    if (!existing) throw ApiError.notFound();
    const updated = await this.prisma.$queryRaw<Array<{ id: string }>>`
      UPDATE bookings
      SET status = 'CANCELLED'::booking_status, cancelled_at = now(), cancelled_by = 'HOST'::actor_side,
          status_reason = COALESCE(${input.reason ?? null}, status_reason), expires_at = NULL,
          proposed_start_at = NULL, proposed_end_at = NULL, proposed_by = NULL
      WHERE id = ${id}::uuid AND host_id = ${actor.id}::uuid
        AND status IN ('PENDING'::booking_status, 'ACCEPTED'::booking_status, 'PROPOSE_NEW_TIME'::booking_status)
      RETURNING id`;
    if (!updated[0]) throw ApiError.unprocessable('INVALID_STATE');
    const row = (await this.loadBookingRow(this.prisma, id))!;
    const type = await this.loadTypeById(this.prisma, row.booking_type_id);
    const manageUrl = manageUrlFor(await this.signGuestToken(row.id));
    await this.sendMailSafe(cancelledEmail(await this.emailDataFor(row, manageUrl, type)));
    await this.audit.log({
      actorId: actor.id,
      actorRole: actor.role,
      action: 'booking.cancel',
      resourceType: 'booking',
      resourceId: id,
      changes: { from: existing.status, to: 'CANCELLED', reason: input.reason ?? null },
      ...meta,
    });
    return toBookingDto(row);
  }

  // ================================================================== public: type, slots, book
  /** Token guest luôn chứa dấu '.' (JWT) hoặc là chuỗi base64url dài; slug chỉ gồm [a-z0-9-]. */
  isSlugCandidate(param: string): boolean {
    return param.length <= 80 && /^[a-z0-9]+(-[a-z0-9]+)*$/i.test(param);
  }

  async getPublicType(slug: string) {
    const type = await this.loadActiveTypeBySlug(this.prisma, slug);
    if (!type) throw ApiError.notFound();
    const hostName = await this.hostDisplayName(this.prisma, type.owner_id);
    return {
      slug: type.slug,
      name: type.name,
      description: type.description,
      durationMinutes: Number(type.duration_minutes),
      bufferBeforeMinutes: Number(type.buffer_before_minutes),
      bufferAfterMinutes: Number(type.buffer_after_minutes),
      minNoticeMinutes: Number(type.min_notice_minutes),
      maxDaysAhead: Number(type.max_days_ahead),
      approvalMode: type.approval_mode,
      timezone: type.timezone,
      locationText: type.location_text,
      meetingUrl: type.meeting_url,
      color: type.color,
      hostDisplayName: hostName,
    };
  }

  async getPublicSlots(slug: string, query: PublicSlotsQuery, meta: ActorMeta): Promise<{ timezone: string; slots: SlotDto[]; truncated: boolean }> {
    await this.rateLimit.enforce([
      { bucket: 'public-slots:ip', subject: normalizeIp(meta.ip) ?? 'unknown', limit: 60, windowSec: 60 },
    ]);
    const type = await this.loadActiveTypeBySlug(this.prisma, slug);
    if (!type) throw ApiError.notFound();
    const rules = await this.loadRules(this.prisma, type.owner_id);
    const overrides = await this.loadOverrides(this.prisma, type.owner_id, query.from, query.to);
    const fromDt = DateTime.fromISO(query.from, { zone: type.timezone }).startOf('day');
    const toDt = DateTime.fromISO(query.to, { zone: type.timezone }).plus({ days: 1 }).startOf('day');
    if (!fromDt.isValid || !toDt.isValid) throw ApiError.badRequest('VALIDATION_ERROR', { issues: [{ path: 'from', message: 'Invalid date range' }] });
    const b1 = Number(type.buffer_before_minutes) * 60_000;
    const b2 = Number(type.buffer_after_minutes) * 60_000;
    const busy = await collectBusyIntervals(
      this.prisma,
      type.owner_id,
      fromDt.toMillis() - b1 - DAY_MS,
      toDt.toMillis() + b2 + DAY_MS,
    );
    const { slots, truncated } = computeSlots({
      type,
      rules,
      overrides,
      busy,
      from: query.from,
      to: query.to,
      guestTz: query.tz,
      now: new Date(),
    });
    return { timezone: query.tz, slots, truncated };
  }

  async publicBook(slug: string, idempotencyKey: string | undefined, input: PublicBookingInput, meta: ActorMeta): Promise<PublicBookingResult> {
    const keyParsed = idempotencyKeySchema.safeParse(idempotencyKey);
    if (!keyParsed.success) {
      throw ApiError.badRequest('VALIDATION_ERROR', {
        issues: [
          {
            path: 'Idempotency-Key',
            code: keyParsed.error.issues[0]?.code ?? 'custom',
            message: 'Idempotency-Key header is required and must be 8..128 characters',
          },
        ],
      });
    }
    const key = keyParsed.data;
    await this.rateLimit.enforce([
      { bucket: 'public-book:ip', subject: normalizeIp(meta.ip) ?? 'unknown', limit: 30, windowSec: 600 },
    ]);
    const type = await this.loadActiveTypeBySlug(this.prisma, slug);
    if (!type) throw ApiError.notFound();

    const startMs = new Date(input.startAt).getTime();
    const tz = input.guestTimezone;
    const email = input.guestEmail;

    const replayOrConflict = (existing: BookingRow): PublicBookingResult => {
      const sameEmail = existing.guest_email.toLowerCase() === email.toLowerCase();
      const sameStart = new Date(existing.start_at).getTime() === startMs;
      const sameTz = existing.guest_timezone === tz;
      if (sameEmail && sameStart && sameTz) {
        return {
          status: 200,
          body: { booking: toBookingDto(existing), manageToken: null, manageUrl: null, idempotentReplay: true },
        };
      }
      throw ApiError.conflict('IDEMPOTENCY_CONFLICT');
    };

    const early = await this.loadBookingByIdem(this.prisma, type.id, key);
    if (early) return replayOrConflict(early);

    const now = new Date();
    const hostName = await this.hostDisplayName(this.prisma, type.owner_id);
    let created: { row: BookingRow; rawToken: string } | { replay: BookingRow };
    try {
      created = await this.prisma.$transaction(async (tx) => {
        await lockHost(tx, type.owner_id);
        // Kiểm tra lại sau khi có khóa (2 request cùng key chạy song song).
        const dup = await this.loadBookingByIdem(tx, type.id, key);
        if (dup) return { replay: dup };
        await this.assertValidSlot(tx, type, startMs, { now });
        const status: 'ACCEPTED' | 'PENDING' = type.approval_mode === 'AUTO' ? 'ACCEPTED' : 'PENDING';
        const endMs = startMs + Number(type.duration_minutes) * 60_000;
        const expiresAt = status === 'PENDING' ? new Date(Math.min(startMs, now.getTime() + DAY_MS)) : null;
        const raw = randomToken(32);
        const hash = sha256hex(raw);
        const inserted = await tx.$queryRaw<Array<{ id: string }>>`
          INSERT INTO bookings (
            booking_type_id, host_id, guest_name, guest_email, guest_phone, guest_timezone,
            start_at, end_at, buffer_before_minutes, buffer_after_minutes,
            status, expires_at, guest_message, guest_token_hash, idempotency_key
          ) VALUES (
            ${type.id}::uuid, ${type.owner_id}::uuid, ${input.guestName}, ${email}::citext, ${input.guestPhone ?? null}, ${tz},
            ${new Date(startMs)}, ${new Date(endMs)}, ${Number(type.buffer_before_minutes)}, ${Number(type.buffer_after_minutes)},
            ${status}::booking_status, ${expiresAt}, ${input.guestMessage ?? null}, ${hash}, ${key}
          )
          RETURNING id`;
        const row = await this.loadBookingRow(tx, inserted[0].id);
        if (!row) throw new Error('booking insert returned no row');
        return { row, rawToken: raw };
      });
    } catch (err) {
      if (err instanceof ApiError) throw err;
      const info = pgErrorInfo(err);
      if (info.code === '23P01') throw ApiError.conflict('SLOT_TAKEN');
      if (info.code === '23505') {
        if (isUniqueViolationOn(err, 'idempotency_key')) {
          const existing = await this.loadBookingByIdem(this.prisma, type.id, key);
          if (existing) return replayOrConflict(existing);
          throw ApiError.conflict('IDEMPOTENCY_CONFLICT');
        }
        throw ApiError.conflict('CONFLICT');
      }
      throw err;
    }

    if ('replay' in created) return replayOrConflict(created.replay);

    const row = created.row;
    const raw = created.rawToken;
    const manageUrl = manageUrlFor(raw);
    const isAccepted = row.status === 'ACCEPTED';
    const localTime = this.formatHostLocal(new Date(row.start_at), type.timezone);
    await this.notifyHostBooking(
      type.owner_id,
      isAccepted ? 'BOOKING_ACCEPTED' : 'BOOKING_PENDING',
      row.id,
      isAccepted ? 'Lịch hẹn mới đã được xác nhận' : 'Yêu cầu đặt lịch mới',
      `${row.guest_name} đã đặt "${type.name}" lúc ${localTime}${isAccepted ? '' : ' (đang chờ bạn xác nhận)'}`,
      `booking:${row.id}:created`,
    );
    const emailData = await this.emailDataFor(row, manageUrl, type);
    await this.sendMailSafe(isAccepted ? confirmedEmail(emailData) : pendingEmail(emailData));
    await this.audit.log({
      actorId: null,
      actorRole: null,
      action: 'booking.create',
      resourceType: 'booking',
      resourceId: row.id,
      changes: { bookingTypeId: type.id, startAt: row.start_at, status: row.status, guestEmail: email, hostName },
      ...meta,
    });
    return {
      status: 201,
      body: { booking: toBookingDto(row), manageToken: raw, manageUrl, idempotentReplay: false },
    };
  }

  // ================================================================== public: guest token endpoints
  async getGuestBooking(token: string) {
    const row = await this.resolveGuestRow(this.prisma, token);
    const type = await this.loadTypeById(this.prisma, row.booking_type_id);
    return {
      booking: toBookingDto(row),
      bookingType: {
        name: row.booking_type_name,
        slug: type?.slug ?? null,
        durationMinutes: type ? Number(type.duration_minutes) : Math.round((new Date(row.end_at).getTime() - new Date(row.start_at).getTime()) / 60_000),
        timezone: type?.timezone ?? 'Asia/Ho_Chi_Minh',
        locationText: type?.location_text ?? null,
        meetingUrl: type?.meeting_url ?? null,
        hostDisplayName: row.host_display_name ?? 'Host',
      },
    };
  }

  async guestCancel(token: string, body: unknown, meta: ActorMeta): Promise<{ booking: BookingDto }> {
    const input = parseOrThrow(z.object({ reason: z.string().trim().max(200).optional() }).strict(), body ?? {});
    const existing = await this.resolveGuestRow(this.prisma, token);
    if (!['PENDING', 'ACCEPTED', 'PROPOSE_NEW_TIME'].includes(existing.status)) throw ApiError.unprocessable('INVALID_STATE');
    let row!: BookingRow;
    try {
      row = await this.prisma.$transaction(async (tx) => {
        await lockHost(tx, existing.host_id);
        const cur = await this.loadBookingRow(tx, existing.id);
        if (!cur) throw ApiError.notFound();
        const updated = await tx.$queryRaw<Array<{ id: string }>>`
          UPDATE bookings
          SET status = 'CANCELLED'::booking_status, cancelled_at = now(), cancelled_by = 'GUEST'::actor_side,
              status_reason = COALESCE(${input.reason ?? null}, status_reason), expires_at = NULL,
              proposed_start_at = NULL, proposed_end_at = NULL, proposed_by = NULL
          WHERE id = ${cur.id}::uuid
            AND status IN ('PENDING'::booking_status, 'ACCEPTED'::booking_status, 'PROPOSE_NEW_TIME'::booking_status)
          RETURNING id`;
        if (!updated[0]) throw ApiError.unprocessable('INVALID_STATE');
        return (await this.loadBookingRow(tx, cur.id))!;
      });
    } catch (err) {
      mapWriteError(err);
    }
    const type = await this.loadTypeById(this.prisma, row.booking_type_id);
    const manageUrl = manageUrlFor(token);
    await this.sendMailSafe(cancelledEmail(await this.emailDataFor(row, manageUrl, type)));
    await this.notifyHostBooking(
      row.host_id,
      'BOOKING_CANCELLED',
      row.id,
      'Khách đã hủy lịch hẹn',
      `${row.guest_name} đã hủy lịch "${row.booking_type_name}" lúc ${this.formatHostLocal(new Date(row.start_at), type?.timezone ?? 'Asia/Ho_Chi_Minh')}`,
    );
    await this.audit.log({
      actorId: null,
      actorRole: null,
      action: 'booking.guest_cancel',
      resourceType: 'booking',
      resourceId: row.id,
      changes: { from: existing.status, to: 'CANCELLED', cancelledBy: 'GUEST', reason: input.reason ?? null },
      ...meta,
    });
    return { booking: toBookingDto(row) };
  }

  async guestReschedule(token: string, body: unknown, meta: ActorMeta): Promise<{ booking: BookingDto }> {
    const input = parseOrThrow(z.object({ startAt: z.string().datetime({ offset: true }) }).strict(), body ?? {});
    const existing = await this.resolveGuestRow(this.prisma, token);
    if (!['PENDING', 'ACCEPTED'].includes(existing.status)) throw ApiError.unprocessable('INVALID_STATE');
    const newStartMs = new Date(input.startAt).getTime();
    const now = new Date();
    let row!: BookingRow;
    try {
      row = await this.prisma.$transaction(async (tx) => {
        await lockHost(tx, existing.host_id);
        const cur = await this.loadBookingRow(tx, existing.id);
        if (!cur) throw ApiError.notFound();
        if (!['PENDING', 'ACCEPTED'].includes(cur.status)) throw ApiError.unprocessable('INVALID_STATE');
        const type = await this.loadTypeById(tx, cur.booking_type_id);
        if (!type) throw ApiError.notFound();
        await this.assertValidSlot(tx, type, newStartMs, { ignoreBookingId: cur.id, now });
        const endMs = newStartMs + Number(type.duration_minutes) * 60_000;
        const expiresAt =
          cur.status === 'PENDING' ? new Date(Math.min(newStartMs, now.getTime() + DAY_MS)) : null;
        await tx.$executeRaw`
          UPDATE bookings
          SET start_at = ${new Date(newStartMs)}, end_at = ${new Date(endMs)},
              buffer_before_minutes = ${Number(type.buffer_before_minutes)},
              buffer_after_minutes = ${Number(type.buffer_after_minutes)},
              expires_at = ${expiresAt}
          WHERE id = ${cur.id}::uuid`;
        return (await this.loadBookingRow(tx, cur.id))!;
      });
    } catch (err) {
      mapWriteError(err);
    }
    const type = await this.loadTypeById(this.prisma, row.booking_type_id);
    const manageUrl = manageUrlFor(token);
    await this.sendMailSafe(confirmedEmail(await this.emailDataFor(row, manageUrl, type), { rescheduled: true }));
    const localTime = this.formatHostLocal(new Date(row.start_at), type?.timezone ?? 'Asia/Ho_Chi_Minh');
    await this.notifyHostBooking(
      row.host_id,
      row.status === 'ACCEPTED' ? 'BOOKING_ACCEPTED' : 'BOOKING_PENDING',
      row.id,
      'Khách đổi giờ hẹn',
      `${row.guest_name} đã đổi lịch "${row.booking_type_name}" sang ${localTime}`,
    );
    await this.audit.log({
      actorId: null,
      actorRole: null,
      action: 'booking.guest_reschedule',
      resourceType: 'booking',
      resourceId: row.id,
      changes: { from: new Date(existing.start_at), to: new Date(row.start_at), status: row.status },
      ...meta,
    });
    return { booking: toBookingDto(row) };
  }

  async guestAcceptProposal(token: string, meta: ActorMeta): Promise<{ booking: BookingDto }> {
    const existing = await this.resolveGuestRow(this.prisma, token);
    if (existing.status !== 'PROPOSE_NEW_TIME' || existing.proposed_by !== 'HOST' || !existing.proposed_start_at || !existing.proposed_end_at) {
      throw ApiError.unprocessable('INVALID_STATE');
    }
    const now = new Date();
    let row!: BookingRow;
    try {
      row = await this.prisma.$transaction(async (tx) => {
        await lockHost(tx, existing.host_id);
        const cur = await this.loadBookingRow(tx, existing.id);
        if (!cur) throw ApiError.notFound();
        if (cur.status !== 'PROPOSE_NEW_TIME' || cur.proposed_by !== 'HOST' || !cur.proposed_start_at || !cur.proposed_end_at) {
          throw ApiError.unprocessable('INVALID_STATE');
        }
        const type = await this.loadTypeById(tx, cur.booking_type_id);
        if (!type) throw ApiError.notFound();
        const pStartMs = new Date(cur.proposed_start_at).getTime();
        const pEndMs = new Date(cur.proposed_end_at).getTime();
        await this.assertValidSlot(tx, type, pStartMs, {
          ignoreBookingId: cur.id,
          durationMs: pEndMs - pStartMs,
          now,
        });
        await tx.$executeRaw`
          UPDATE bookings
          SET start_at = ${new Date(pStartMs)}, end_at = ${new Date(pEndMs)},
              buffer_before_minutes = ${Number(type.buffer_before_minutes)},
              buffer_after_minutes = ${Number(type.buffer_after_minutes)},
              status = 'ACCEPTED'::booking_status,
              proposed_start_at = NULL, proposed_end_at = NULL, proposed_by = NULL,
              responded_at = now(), expires_at = NULL, status_reason = NULL
          WHERE id = ${cur.id}::uuid`;
        return (await this.loadBookingRow(tx, cur.id))!;
      });
    } catch (err) {
      mapWriteError(err);
    }
    const type = await this.loadTypeById(this.prisma, row.booking_type_id);
    const manageUrl = manageUrlFor(token);
    await this.sendMailSafe(confirmedEmail(await this.emailDataFor(row, manageUrl, type)));
    await this.notifyHostBooking(
      row.host_id,
      'BOOKING_ACCEPTED',
      row.id,
      'Khách đã chấp nhận giờ đề xuất',
      `${row.guest_name} đã chấp nhận giờ đề xuất cho "${row.booking_type_name}" lúc ${this.formatHostLocal(new Date(row.start_at), type?.timezone ?? 'Asia/Ho_Chi_Minh')}`,
    );
    await this.audit.log({
      actorId: null,
      actorRole: null,
      action: 'booking.guest_accept_proposal',
      resourceType: 'booking',
      resourceId: row.id,
      changes: { from: 'PROPOSE_NEW_TIME', to: 'ACCEPTED', startAt: new Date(row.start_at) },
      ...meta,
    });
    return { booking: toBookingDto(row) };
  }

  async guestDeclineProposal(token: string, body: unknown, meta: ActorMeta): Promise<{ booking: BookingDto }> {
    const input = parseOrThrow(z.object({ reason: z.string().trim().max(500).optional() }).strict(), body ?? {});
    const existing = await this.resolveGuestRow(this.prisma, token);
    if (existing.status !== 'PROPOSE_NEW_TIME' || existing.proposed_by !== 'HOST') throw ApiError.unprocessable('INVALID_STATE');
    let row!: BookingRow;
    try {
      row = await this.prisma.$transaction(async (tx) => {
        await lockHost(tx, existing.host_id);
        const cur = await this.loadBookingRow(tx, existing.id);
        if (!cur) throw ApiError.notFound();
        if (cur.status !== 'PROPOSE_NEW_TIME' || cur.proposed_by !== 'HOST') throw ApiError.unprocessable('INVALID_STATE');
        const reason = input.reason ?? 'Khách từ chối giờ đề xuất';
        const updated = await tx.$queryRaw<Array<{ id: string }>>`
          UPDATE bookings
          SET status = 'CANCELLED'::booking_status, cancelled_at = now(), cancelled_by = 'GUEST'::actor_side,
              status_reason = ${reason}, expires_at = NULL,
              proposed_start_at = NULL, proposed_end_at = NULL, proposed_by = NULL
          WHERE id = ${cur.id}::uuid AND status = 'PROPOSE_NEW_TIME'::booking_status AND proposed_by = 'HOST'::actor_side
          RETURNING id`;
        if (!updated[0]) throw ApiError.unprocessable('INVALID_STATE');
        return (await this.loadBookingRow(tx, cur.id))!;
      });
    } catch (err) {
      mapWriteError(err);
    }
    const type = await this.loadTypeById(this.prisma, row.booking_type_id);
    const manageUrl = manageUrlFor(token);
    await this.sendMailSafe(proposalDeclinedEmail(await this.emailDataFor(row, manageUrl, type)));
    await this.notifyHostBooking(
      row.host_id,
      'BOOKING_CANCELLED',
      row.id,
      'Khách đã từ chối giờ đề xuất',
      `${row.guest_name} đã từ chối giờ đề xuất cho "${row.booking_type_name}". Lịch hẹn đã bị hủy.`,
    );
    await this.audit.log({
      actorId: null,
      actorRole: null,
      action: 'booking.guest_decline_proposal',
      resourceType: 'booking',
      resourceId: row.id,
      changes: { from: 'PROPOSE_NEW_TIME', to: 'CANCELLED', reason: row.status_reason },
      ...meta,
    });
    return { booking: toBookingDto(row) };
  }

  /** Dùng cho controller public: phân biệt slug booking type vs token guest trên cùng GET /public/booking/:param. */
  async resolvePublicGet(param: string) {
    if (param.length < 1 || param.length > 256) throw ApiError.notFound();
    if (this.isSlugCandidate(param)) {
      const type = await this.loadActiveTypeBySlug(this.prisma, param);
      if (type) return this.publicTypeResponse(type);
    }
    return this.getGuestBooking(param);
  }

  private async publicTypeResponse(type: BookingTypeRow) {
    const hostName = await this.hostDisplayName(this.prisma, type.owner_id);
    return {
      slug: type.slug,
      name: type.name,
      description: type.description,
      durationMinutes: Number(type.duration_minutes),
      bufferBeforeMinutes: Number(type.buffer_before_minutes),
      bufferAfterMinutes: Number(type.buffer_after_minutes),
      minNoticeMinutes: Number(type.min_notice_minutes),
      maxDaysAhead: Number(type.max_days_ahead),
      approvalMode: type.approval_mode,
      timezone: type.timezone,
      locationText: type.location_text,
      meetingUrl: type.meeting_url,
      color: type.color,
      hostDisplayName: hostName,
    };
  }
}
