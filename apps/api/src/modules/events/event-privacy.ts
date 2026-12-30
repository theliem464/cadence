import type { ResourceRole } from '@cadence/shared';

export type EventVisibility = 'FULL_DETAILS' | 'BUSY_ONLY' | 'PRIVATE';

export interface PrivacyCalendar {
  owner_id: string;
  default_visibility: EventVisibility;
}

export interface PrivacyEvent {
  id: string;
  calendar_id: string;
  created_by: string;
  title: string;
  description: string | null;
  location_text: string | null;
  location_url: string | null;
  meeting_url: string | null;
  color: string | null;
  is_all_day: boolean;
  start_at: Date | null;
  end_at: Date | null;
  start_date: Date | null;
  end_date: Date | null;
  timezone: string;
  rrule: string | null;
  visibility_override: EventVisibility | null;
  status: 'CONFIRMED' | 'TENTATIVE' | 'CANCELLED';
  created_at: Date;
  updated_at: Date;
}

export interface FullEventDto {
  busy?: undefined;
  id: string;
  calendarId: string;
  createdBy: string;
  title: string;
  description: string | null;
  locationText: string | null;
  locationUrl: string | null;
  meetingUrl: string | null;
  color: string | null;
  isAllDay: boolean;
  startAt: string | null;
  endAt: string | null;
  startDate: string | null;
  endDate: string | null;
  timezone: string;
  visibilityOverride: EventVisibility | null;
  status: 'CONFIRMED' | 'TENTATIVE' | 'CANCELLED';
  isRecurring: boolean;
  createdAt: string;
  updatedAt: string;
}

/** Khung giờ "Bận": TUYỆT ĐỐI không chứa id, tiêu đề, mô tả, địa điểm, người tạo hay attendees. */
export interface BusyEventDto {
  busy: true;
  isAllDay: boolean;
  startAt?: string;
  endAt?: string;
  startDate?: string;
  endDate?: string;
}

export type SerializedEvent = FullEventDto | BusyEventDto;

export function effectiveVisibility(event: Pick<PrivacyEvent, 'visibility_override'>, calendar: PrivacyCalendar): EventVisibility {
  return event.visibility_override ?? calendar.default_visibility;
}

export function toFullEventDto(e: PrivacyEvent): FullEventDto {
  return {
    id: e.id,
    calendarId: e.calendar_id,
    createdBy: e.created_by,
    title: e.title,
    description: e.description,
    locationText: e.location_text,
    locationUrl: e.location_url,
    meetingUrl: e.meeting_url,
    color: e.color,
    isAllDay: e.is_all_day,
    startAt: e.start_at ? e.start_at.toISOString() : null,
    endAt: e.end_at ? e.end_at.toISOString() : null,
    startDate: e.start_date ? e.start_date.toISOString().slice(0, 10) : null,
    endDate: e.end_date ? e.end_date.toISOString().slice(0, 10) : null,
    timezone: e.timezone,
    visibilityOverride: e.visibility_override,
    status: e.status,
    isRecurring: e.rrule !== null,
    createdAt: e.created_at.toISOString(),
    updatedAt: e.updated_at.toISOString(),
  };
}

export function toBusyEventDto(e: PrivacyEvent): BusyEventDto {
  if (e.is_all_day) {
    return {
      busy: true,
      isAllDay: true,
      startDate: e.start_date ? e.start_date.toISOString().slice(0, 10) : undefined,
      endDate: e.end_date ? e.end_date.toISOString().slice(0, 10) : undefined,
    };
  }
  return {
    busy: true,
    isAllDay: false,
    startAt: e.start_at ? e.start_at.toISOString() : undefined,
    endAt: e.end_at ? e.end_at.toISOString() : undefined,
  };
}

/**
 * Áp dụng quyền riêng tư lịch ở tầng server:
 *  - OWNER calendar luôn thấy đầy đủ.
 *  - Non-owner: visibility hiệu lực = event.visibility_override ?? calendar.default_visibility
 *      FULL_DETAILS → đầy đủ; BUSY_ONLY → chỉ khung giờ bận; PRIVATE → null (coi như không tồn tại).
 */
export function serializeEventForAccess(
  event: PrivacyEvent,
  calendar: PrivacyCalendar,
  access: { role: ResourceRole },
): SerializedEvent | null {
  if (access.role === 'OWNER') return toFullEventDto(event);
  const visibility = effectiveVisibility(event, calendar);
  if (visibility === 'PRIVATE') return null;
  if (visibility === 'BUSY_ONLY') return toBusyEventDto(event);
  return toFullEventDto(event);
}

/** Sự kiện PRIVATE chỉ OWNER được sửa/xóa/xem chi tiết. */
export function isHiddenForNonOwner(event: PrivacyEvent, calendar: PrivacyCalendar, access: { role: ResourceRole }): boolean {
  return access.role !== 'OWNER' && effectiveVisibility(event, calendar) === 'PRIVATE';
}