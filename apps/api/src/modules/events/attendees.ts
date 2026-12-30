import type { Prisma } from '@cadence/db';
import type { EventAttendeeInput } from '@cadence/shared';
import { ApiError } from '../../common/api-error';

export type RsvpStatus = 'NEEDS_ACTION' | 'ACCEPTED' | 'DECLINED' | 'TENTATIVE';

export interface OrganizerInfo {
  id: string;
  email: string | null;
  displayName: string | null;
}

export interface ResolvedAttendee {
  userId: string | null;
  email: string | null;
  displayName: string | null;
  isOrganizer: boolean;
  responseStatus: RsvpStatus;
  respondedAt: Date | null;
}

export interface AttendeeDbRow {
  id: string;
  user_id: string | null;
  email: string | null;
  display_name: string | null;
  response_status: RsvpStatus;
  is_organizer: boolean;
  responded_at: Date | null;
  created_at: Date;
}

export type AttendeeApiItem = {
  id: string;
  userId: string | null;
  email: string | null;
  displayName: string | null;
  responseStatus: RsvpStatus;
  isOrganizer: boolean;
  respondedAt: string | null;
};

/**
 * Kiểm tra & chuẩn hóa danh sách attendees đầu vào:
 *  - userId phải tồn tại (nếu không → 422 VALIDATION_ERROR, path 'attendees');
 *  - suy ra email/displayName từ user; dedupe theo userId và email (không phân biệt hoa thường);
 *  - bỏ qua trùng với organizer (chính người tạo).
 */
export async function resolveAttendees(
  tx: Prisma.TransactionClient,
  organizer: OrganizerInfo,
  inputs: EventAttendeeInput[],
): Promise<ResolvedAttendee[]> {
  const userIds = [...new Set(inputs.filter((i) => Boolean(i.userId)).map((i) => i.userId!))];
  const users = userIds.length
    ? await tx.$queryRaw<Array<{ id: string; email: string | null; display_name: string | null }>>`
        SELECT id, email::text AS email, display_name FROM users
        WHERE id = ANY(${userIds}::uuid[]) AND deleted_at IS NULL`
    : [];
  const byId = new Map(users.map((u) => [u.id, u]));
  for (const id of userIds) {
    if (!byId.has(id)) {
      throw ApiError.unprocessable('VALIDATION_ERROR', {
        issues: [{ path: 'attendees', code: 'custom', message: 'Attendee user not found' }],
      });
    }
  }

  const seenUsers = new Set<string>();
  const seenEmails = new Set<string>();
  if (organizer.email) seenEmails.add(organizer.email.toLowerCase());
  const out: ResolvedAttendee[] = [];
  for (const input of inputs) {
    if (input.userId) {
      if (input.userId === organizer.id) continue;
      const u = byId.get(input.userId);
      if (!u) continue;
      if (seenUsers.has(u.id)) continue;
      const emailLower = u.email ? u.email.toLowerCase() : null;
      if (emailLower && seenEmails.has(emailLower)) continue;
      seenUsers.add(u.id);
      if (emailLower) seenEmails.add(emailLower);
      out.push({
        userId: u.id,
        email: u.email,
        displayName: input.displayName ?? u.display_name,
        isOrganizer: false,
        responseStatus: 'NEEDS_ACTION',
        respondedAt: null,
      });
    } else if (input.email) {
      const emailLower = input.email.toLowerCase();
      if (seenEmails.has(emailLower)) continue;
      seenEmails.add(emailLower);
      out.push({
        userId: null,
        email: input.email,
        displayName: input.displayName ?? null,
        isOrganizer: false,
        responseStatus: 'NEEDS_ACTION',
        respondedAt: null,
      });
    }
  }
  return out;
}

export async function insertOrganizerRow(tx: Prisma.TransactionClient, eventId: string, organizer: OrganizerInfo): Promise<void> {
  await tx.$executeRaw`
    INSERT INTO event_attendees (event_id, user_id, email, display_name, response_status, is_organizer, responded_at)
    VALUES (${eventId}::uuid, ${organizer.id}::uuid, ${organizer.email}, ${organizer.displayName}, 'ACCEPTED'::rsvp_status, true, now())
    ON CONFLICT DO NOTHING`;
}

export async function insertAttendeeRows(tx: Prisma.TransactionClient, eventId: string, list: ResolvedAttendee[]): Promise<void> {
  for (const a of list) {
    await tx.$executeRaw`
      INSERT INTO event_attendees (event_id, user_id, email, display_name, response_status, is_organizer, responded_at)
      VALUES (${eventId}::uuid, ${a.userId}::uuid, ${a.email}, ${a.displayName}, ${a.responseStatus}::rsvp_status, ${a.isOrganizer}, ${a.respondedAt})
      ON CONFLICT DO NOTHING`;
  }
}

export async function getAttendeeRows(tx: Prisma.TransactionClient, eventId: string): Promise<AttendeeDbRow[]> {
  const rows = await tx.$queryRaw<AttendeeDbRow[]>`
    SELECT id, user_id, email::text AS email, display_name, response_status::text AS response_status, is_organizer, responded_at, created_at
    FROM event_attendees WHERE event_id = ${eventId}::uuid
    ORDER BY is_organizer DESC, created_at ASC, id ASC`;
  return rows.map((r) => ({
    ...r,
    responded_at: r.responded_at ? new Date(r.responded_at) : null,
    created_at: new Date(r.created_at),
  }));
}

export function toAttendeeApiItem(r: AttendeeDbRow): AttendeeApiItem {
  return {
    id: r.id,
    userId: r.user_id,
    email: r.email,
    displayName: r.display_name,
    responseStatus: r.response_status,
    isOrganizer: r.is_organizer,
    respondedAt: r.responded_at ? r.responded_at.toISOString() : null,
  };
}

/**
 * Thay thế tập attendees (giữ nguyên hàng organizer đang có; nếu chưa có thì tạo organizer row):
 *  - xóa toàn bộ hàng không phải organizer;
 *  - chèn danh sách mới (đã dedupe, bỏ trùng organizer);
 *  - trả về những người/email MỚI (so với trước khi thay) để gửi thông báo/email mời.
 */
export async function replaceAttendees(
  tx: Prisma.TransactionClient,
  eventId: string,
  organizer: OrganizerInfo,
  inputs: EventAttendeeInput[],
): Promise<ResolvedAttendee[]> {
  const resolved = await resolveAttendees(tx, organizer, inputs);
  const existing = await tx.$queryRaw<Array<{ user_id: string | null; email: string | null }>>`
    SELECT user_id, email::text AS email FROM event_attendees
    WHERE event_id = ${eventId}::uuid AND is_organizer = false`;
  const existingUsers = new Set(existing.map((r) => r.user_id).filter((v): v is string => Boolean(v)));
  const existingEmails = new Set(existing.map((r) => (r.email ? r.email.toLowerCase() : '')).filter(Boolean));

  await tx.$executeRaw`DELETE FROM event_attendees WHERE event_id = ${eventId}::uuid AND is_organizer = false`;
  await insertOrganizerRow(tx, eventId, organizer);
  await insertAttendeeRows(tx, eventId, resolved);

  return resolved.filter((a) => {
    if (a.userId) return !existingUsers.has(a.userId);
    return a.email ? !existingEmails.has(a.email.toLowerCase()) : false;
  });
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch] ?? ch));
}

/** Email mời đơn giản cho khách ngoài (không có tài khoản). */
export function buildInviteEmail(actorName: string, eventTitle: string, detail?: string): { subject: string; text: string; html: string } {
  const subject = `Lời mời tham gia sự kiện: ${eventTitle}`;
  const detailText = detail ? `\n${detail}` : '';
  const text = `${actorName} đã mời bạn tham gia sự kiện "${eventTitle}".${detailText}\nXem lịch: /calendar`;
  const detailHtml = detail ? `<p>${escapeHtml(detail)}</p>` : '';
  const html = `<p>${escapeHtml(actorName)} đã mời bạn tham gia sự kiện <strong>${escapeHtml(eventTitle)}</strong>.</p>${detailHtml}<p><a href="/calendar">Xem lịch</a></p>`;
  return { subject, text, html };
}
