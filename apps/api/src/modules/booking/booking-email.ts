import { DateTime } from 'luxon';
import { cfg } from '../../config';

/**
 * Email cho guest (tiếng Việt, thuần text + HTML đơn giản).
 * Link quản lý booking: `${publicWebUrl}/booking/manage/<token>` — token ở đây là JWT ngắn hạn
 * (typ='booking_guest', hạn 30 ngày) vì DB chỉ lưu hash của token gốc; endpoint guest chấp nhận
 * CẢ token gốc (tra theo hash) LẪN JWT đã ký.
 */

export interface EmailContent {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export interface BookingEmailData {
  guestName: string;
  guestEmail: string;
  bookingTypeName: string;
  hostName: string;
  startAt: Date;
  endAt: Date;
  /** TZ của host (booking type) */
  timezone: string;
  /** TZ của khách */
  guestTimezone: string;
  manageUrl: string;
  locationText?: string | null;
  meetingUrl?: string | null;
  reason?: string | null;
  proposedStartAt?: Date | null;
  proposedEndAt?: Date | null;
}

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatTime(date: Date, tz: string): string {
  const dt = DateTime.fromJSDate(date, { zone: tz });
  if (!dt.isValid) return new Date(date).toISOString();
  return `${dt.toFormat('HH:mm')} ${dt.toFormat('dd/MM/yyyy')} (${tz})`;
}

function layout(title: string, lines: string[], manageUrl: string, linkLabel = 'Quản lý lịch hẹn'): { text: string; html: string } {
  const text = [...lines, '', `${linkLabel}: ${manageUrl}`, '', '— Cadence'].join('\n');
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.6;color:#111827">
<h2 style="font-size:18px;margin:0 0 12px">${esc(title)}</h2>
${lines.map((l) => `<p style="margin:0 0 8px">${esc(l)}</p>`).join('\n')}
<p style="margin:16px 0"><a href="${esc(manageUrl)}" style="display:inline-block;padding:10px 16px;background:#2563eb;color:#fff;border-radius:6px;text-decoration:none">${esc(linkLabel)}</a></p>
<p style="color:#6b7280;font-size:12px;margin-top:16px">— Cadence</p>
</div>`;
  return { text, html };
}

function timeLines(d: BookingEmailData, propose = false): string[] {
  const guestTime = formatTime(d.startAt, d.guestTimezone);
  const hostTime = d.timezone === d.guestTimezone ? null : formatTime(d.startAt, d.timezone);
  const lines = [`Thời gian: ${guestTime}`];
  if (hostTime) lines.push(`Giờ của host: ${hostTime}`);
  if (propose && d.proposedStartAt) {
    lines.push(`Giờ đề xuất: ${formatTime(d.proposedStartAt, d.guestTimezone)}`);
    if (d.timezone !== d.guestTimezone) lines.push(`Giờ đề xuất (host): ${formatTime(d.proposedStartAt, d.timezone)}`);
  }
  if (d.locationText) lines.push(`Địa điểm: ${d.locationText}`);
  if (d.meetingUrl) lines.push(`Link họp: ${d.meetingUrl}`);
  return lines;
}

export function pendingEmail(d: BookingEmailData): EmailContent {
  const title = `Đã nhận yêu cầu đặt lịch: ${d.bookingTypeName}`;
  const lines = [
    `Xin chào ${d.guestName},`,
    `Yêu cầu đặt lịch "${d.bookingTypeName}" với ${d.hostName} đã được ghi nhận và đang chờ host xác nhận.`,
    ...timeLines(d),
    'Bạn sẽ nhận được email ngay khi host phản hồi.',
  ];
  const body = layout(title, lines, d.manageUrl);
  return { to: d.guestEmail, subject: `[Cadence] ${title}`, ...body };
}

export function confirmedEmail(d: BookingEmailData, opts: { rescheduled?: boolean } = {}): EmailContent {
  const title = opts.rescheduled ? `Đã đổi giờ hẹn: ${d.bookingTypeName}` : `Đã xác nhận lịch hẹn: ${d.bookingTypeName}`;
  const lines = [
    `Xin chào ${d.guestName},`,
    opts.rescheduled
      ? `Lịch hẹn "${d.bookingTypeName}" với ${d.hostName} đã được đổi sang giờ mới.`
      : `Lịch hẹn "${d.bookingTypeName}" với ${d.hostName} đã được xác nhận.`,
    ...timeLines(d),
    'Bạn có thể xem, đổi giờ hoặc hủy lịch hẹn bất cứ lúc nào qua liên kết bên dưới.',
  ];
  const body = layout(title, lines, d.manageUrl);
  return { to: d.guestEmail, subject: `[Cadence] ${title}`, ...body };
}

export function declinedEmail(d: BookingEmailData): EmailContent {
  const title = `Yêu cầu đặt lịch bị từ chối: ${d.bookingTypeName}`;
  const lines = [
    `Xin chào ${d.guestName},`,
    `Rất tiếc, ${d.hostName} đã từ chối yêu cầu đặt lịch "${d.bookingTypeName}".`,
    ...timeLines(d),
    ...(d.reason ? [`Lý do: ${d.reason}`] : []),
    'Bạn có thể chọn khung giờ khác trên trang đặt lịch.',
  ];
  const body = layout(title, lines, d.manageUrl, 'Xem lịch hẹn');
  return { to: d.guestEmail, subject: `[Cadence] ${title}`, ...body };
}

export function proposedEmail(d: BookingEmailData): EmailContent {
  const title = `Host đề xuất giờ mới: ${d.bookingTypeName}`;
  const lines = [
    `Xin chào ${d.guestName},`,
    `${d.hostName} đề xuất một giờ mới cho lịch hẹn "${d.bookingTypeName}".`,
    `Giờ bạn đã chọn: ${formatTime(d.startAt, d.guestTimezone)}`,
    ...timeLines(d, true),
    ...(d.reason ? [`Lời nhắn của host: ${d.reason}`] : []),
    'Vui lòng mở liên kết bên dưới để chấp nhận hoặc từ chối giờ đề xuất.',
  ];
  const body = layout(title, lines, d.manageUrl, 'Xem và phản hồi đề xuất');
  return { to: d.guestEmail, subject: `[Cadence] ${title}`, ...body };
}

export function cancelledEmail(d: BookingEmailData): EmailContent {
  const title = `Lịch hẹn đã bị hủy: ${d.bookingTypeName}`;
  const lines = [
    `Xin chào ${d.guestName},`,
    `Lịch hẹn "${d.bookingTypeName}" với ${d.hostName} đã bị hủy.`,
    ...timeLines(d),
    ...(d.reason ? [`Lý do: ${d.reason}`] : []),
    'Bạn có thể đặt lại khung giờ khác bất cứ lúc nào.',
  ];
  const body = layout(title, lines, d.manageUrl, 'Xem lịch hẹn');
  return { to: d.guestEmail, subject: `[Cadence] ${title}`, ...body };
}

export function proposalDeclinedEmail(d: BookingEmailData): EmailContent {
  const title = `Khách từ chối giờ đề xuất: ${d.bookingTypeName}`;
  const lines = [
    `Xin chào ${d.guestName},`,
    `Bạn đã từ chối giờ đề xuất cho lịch hẹn "${d.bookingTypeName}" với ${d.hostName}. Lịch hẹn đã bị hủy.`,
    ...timeLines(d, true),
    ...(d.reason ? [`Lý do: ${d.reason}`] : []),
    'Bạn có thể đặt lại khung giờ khác bất cứ lúc nào.',
  ];
  const body = layout(title, lines, d.manageUrl, 'Xem lịch hẹn');
  return { to: d.guestEmail, subject: `[Cadence] ${title}`, ...body };
}

/** URL quản lý booking cho guest: dùng token gốc (opaque) nếu có, nếu không dùng JWT đã ký. */
export function manageUrlFor(token: string): string {
  return `${cfg.publicWebUrl.replace(/\/+$/, '')}/booking/manage/${token}`;
}
