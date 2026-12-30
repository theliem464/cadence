import { Prisma } from '@cadence/db';

/** Prisma client hoặc transaction client (các hàm dùng chung trong module booking). */
export type Db = Prisma.TransactionClient;

// ------------------------------------------------------------------ row shapes (snake_case từ SQL thô)
export interface BookingTypeRow {
  id: string;
  owner_id: string;
  name: string;
  slug: string;
  description: string | null;
  duration_minutes: number;
  buffer_before_minutes: number;
  buffer_after_minutes: number;
  min_notice_minutes: number;
  max_days_ahead: number;
  approval_mode: 'AUTO' | 'MANUAL';
  timezone: string;
  location_text: string | null;
  meeting_url: string | null;
  color: string | null;
  is_active: boolean;
  created_at: Date;
  updated_at: Date;
  deleted_at: Date | null;
}

export interface AvailabilityRuleRow {
  id: string;
  user_id: string;
  day_of_week: number;
  /** 'HH:mm' */
  start_time: string;
  /** 'HH:mm' */
  end_time: string;
  timezone: string;
  is_enabled: boolean;
  created_at?: Date;
  updated_at?: Date;
}

export interface DateOverrideRow {
  id: string;
  user_id: string;
  /** 'YYYY-MM-DD' */
  date: string;
  kind: 'UNAVAILABLE' | 'EXTRA_AVAILABLE';
  /** 'HH:mm' | null */
  start_time: string | null;
  end_time: string | null;
  timezone: string;
  reason: string | null;
  created_at?: Date;
  updated_at?: Date;
}

export type BookingStatus = 'PENDING' | 'ACCEPTED' | 'DECLINED' | 'PROPOSE_NEW_TIME' | 'CANCELLED' | 'EXPIRED';

export interface BookingRow {
  id: string;
  booking_type_id: string;
  booking_type_name: string;
  booking_type_slug: string;
  host_id: string;
  host_display_name: string | null;
  guest_name: string;
  guest_email: string;
  guest_phone: string | null;
  guest_timezone: string;
  start_at: Date;
  end_at: Date;
  status: BookingStatus;
  proposed_start_at: Date | null;
  proposed_end_at: Date | null;
  proposed_by: 'HOST' | 'GUEST' | null;
  status_reason: string | null;
  expires_at: Date | null;
  guest_message: string | null;
  responded_at: Date | null;
  cancelled_at: Date | null;
  cancelled_by: 'HOST' | 'GUEST' | null;
  created_at: Date;
  updated_at: Date;
  buffer_before_minutes?: number;
  buffer_after_minutes?: number;
}

export interface BookingDto {
  id: string;
  bookingTypeId: string;
  bookingTypeName: string;
  bookingTypeSlug: string;
  hostId: string;
  hostDisplayName: string | null;
  guestName: string;
  guestEmail: string;
  guestPhone: string | null;
  guestTimezone: string;
  startAt: string;
  endAt: string;
  status: BookingStatus;
  proposedStartAt: string | null;
  proposedEndAt: string | null;
  proposedBy: 'HOST' | 'GUEST' | null;
  statusReason: string | null;
  expiresAt: string | null;
  guestMessage: string | null;
  respondedAt: string | null;
  cancelledAt: string | null;
  cancelledBy: 'HOST' | 'GUEST' | null;
  createdAt: string;
  updatedAt: string;
}

export interface BookingTypeDto {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  durationMinutes: number;
  bufferBeforeMinutes: number;
  bufferAfterMinutes: number;
  minNoticeMinutes: number;
  maxDaysAhead: number;
  approvalMode: 'AUTO' | 'MANUAL';
  timezone: string;
  locationText: string | null;
  meetingUrl: string | null;
  color: string | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AvailabilityRuleDto {
  id: string;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  timezone: string;
  isEnabled: boolean;
}

export interface DateOverrideDto {
  id: string;
  date: string;
  kind: 'UNAVAILABLE' | 'EXTRA_AVAILABLE';
  startTime: string | null;
  endTime: string | null;
  timezone: string;
  reason: string | null;
}

// ------------------------------------------------------------------ DTO mapping
const iso = (d: Date | null | undefined): string | null => (d ? new Date(d).toISOString() : null);

/** Chỉ trả các trường công khai — tuyệt đối không có guest_token_hash / idempotency_key. */
export function toBookingDto(r: BookingRow): BookingDto {
  return {
    id: r.id,
    bookingTypeId: r.booking_type_id,
    bookingTypeName: r.booking_type_name,
    bookingTypeSlug: r.booking_type_slug,
    hostId: r.host_id,
    hostDisplayName: r.host_display_name ?? null,
    guestName: r.guest_name,
    guestEmail: r.guest_email,
    guestPhone: r.guest_phone,
    guestTimezone: r.guest_timezone,
    startAt: new Date(r.start_at).toISOString(),
    endAt: new Date(r.end_at).toISOString(),
    status: r.status,
    proposedStartAt: iso(r.proposed_start_at),
    proposedEndAt: iso(r.proposed_end_at),
    proposedBy: r.proposed_by,
    statusReason: r.status_reason,
    expiresAt: iso(r.expires_at),
    guestMessage: r.guest_message,
    respondedAt: iso(r.responded_at),
    cancelledAt: iso(r.cancelled_at),
    cancelledBy: r.cancelled_by,
    createdAt: new Date(r.created_at).toISOString(),
    updatedAt: new Date(r.updated_at).toISOString(),
  };
}

export function toBookingTypeDto(r: BookingTypeRow): BookingTypeDto {
  return {
    id: r.id,
    name: r.name,
    slug: r.slug,
    description: r.description,
    durationMinutes: Number(r.duration_minutes),
    bufferBeforeMinutes: Number(r.buffer_before_minutes),
    bufferAfterMinutes: Number(r.buffer_after_minutes),
    minNoticeMinutes: Number(r.min_notice_minutes),
    maxDaysAhead: Number(r.max_days_ahead),
    approvalMode: r.approval_mode,
    timezone: r.timezone,
    locationText: r.location_text,
    meetingUrl: r.meeting_url,
    color: r.color,
    isActive: r.is_active,
    createdAt: new Date(r.created_at).toISOString(),
    updatedAt: new Date(r.updated_at).toISOString(),
  };
}

export function toRuleDto(r: AvailabilityRuleRow): AvailabilityRuleDto {
  return {
    id: r.id,
    dayOfWeek: Number(r.day_of_week),
    startTime: r.start_time,
    endTime: r.end_time,
    timezone: r.timezone,
    isEnabled: r.is_enabled,
  };
}

export function toOverrideDto(r: DateOverrideRow): DateOverrideDto {
  return {
    id: r.id,
    date: r.date,
    kind: r.kind,
    startTime: r.start_time ?? null,
    endTime: r.end_time ?? null,
    timezone: r.timezone,
    reason: r.reason ?? null,
  };
}

// ------------------------------------------------------------------ SQL fragments
export const BOOKING_TYPE_COLUMNS = Prisma.sql`
  id, owner_id, name, slug, description, duration_minutes, buffer_before_minutes, buffer_after_minutes,
  min_notice_minutes, max_days_ahead, approval_mode::text AS approval_mode, timezone, location_text,
  meeting_url, color, is_active, created_at, updated_at, deleted_at`;

export const RULE_COLUMNS = Prisma.sql`
  id, user_id, day_of_week, to_char(start_time, 'HH24:MI') AS start_time,
  to_char(end_time, 'HH24:MI') AS end_time, timezone, is_enabled, created_at, updated_at`;

export const OVERRIDE_COLUMNS = Prisma.sql`
  id, user_id, to_char(date, 'YYYY-MM-DD') AS date, kind::text AS kind,
  to_char(start_time, 'HH24:MI') AS start_time, to_char(end_time, 'HH24:MI') AS end_time,
  timezone, reason, created_at, updated_at`;

export const BOOKING_SELECT = Prisma.sql`
  SELECT b.id, b.booking_type_id, bt.name AS booking_type_name, bt.slug AS booking_type_slug,
         b.host_id, u.display_name AS host_display_name,
         b.guest_name, b.guest_email::text AS guest_email, b.guest_phone, b.guest_timezone,
         b.start_at, b.end_at, b.status::text AS status,
         b.proposed_start_at, b.proposed_end_at, b.proposed_by::text AS proposed_by,
         b.status_reason, b.expires_at, b.guest_message, b.responded_at,
         b.cancelled_at, b.cancelled_by::text AS cancelled_by, b.created_at, b.updated_at,
         b.buffer_before_minutes, b.buffer_after_minutes
  FROM bookings b
  JOIN booking_types bt ON bt.id = b.booking_type_id
  JOIN users u ON u.id = b.host_id`;

// ------------------------------------------------------------------ Postgres error mapping
export interface PgErrorInfo {
  code?: string;
  message?: string;
}

/** Prisma bọc lỗi Postgres thô trong PrismaClientKnownRequestError (P2010) với meta.code / meta.message. */
export function pgErrorInfo(err: unknown): PgErrorInfo {
  if (!err || typeof err !== 'object') return {};
  const e = err as { code?: unknown; message?: unknown; meta?: { code?: unknown; message?: unknown } };
  const meta = e.meta;
  if (meta && typeof meta.code === 'string') {
    return { code: meta.code, message: typeof meta.message === 'string' ? meta.message : typeof e.message === 'string' ? e.message : undefined };
  }
  if (typeof e.code === 'string' && /^[0-9A-Z]{5}$/.test(e.code)) {
    return { code: e.code, message: typeof e.message === 'string' ? e.message : undefined };
  }
  return {};
}

export function isPgCode(err: unknown, code: string): boolean {
  return pgErrorInfo(err).code === code;
}

export function isUniqueViolationOn(err: unknown, marker: string): boolean {
  const info = pgErrorInfo(err);
  if (info.code !== '23505') return false;
  // Postgres/Prisma với unique index biểu thức chỉ trả "Key (...)=(...) already exists." (không có tên constraint)
  return typeof info.message === 'string' && info.message.toLowerCase().includes(marker.toLowerCase());
}

export function displayNameOf(name: string | null | undefined): string {
  return name && name.trim().length > 0 ? name : 'Host';
}
