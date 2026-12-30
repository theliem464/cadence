/**
 * DTO & helper cho bình luận (note & event).
 * Không bao giờ trả email của tác giả/khách — chỉ displayName / guestName.
 */

export type CommentResourceType = 'NOTE' | 'EVENT';

export interface CommentAuthorDto {
  id: string;
  displayName: string;
  avatarKey: string | null;
}

export interface CommentAnchorDto {
  from: number;
  to: number;
  text: string;
  json: unknown | null;
}

export interface CommentDto {
  id: string;
  resourceType: CommentResourceType;
  resourceId: string;
  parentId: string | null;
  body: string;
  author: CommentAuthorDto | null;
  guestName: string | null;
  anchor: CommentAnchorDto | null;
  isResolved: boolean;
  resolvedBy: string | null;
  resolvedAt: string | null;
  editedAt: string | null;
  isHidden: boolean;
  createdAt: string;
  updatedAt: string;
  canEdit: boolean;
  canDelete: boolean;
  canResolve: boolean;
  canHide: boolean;
  replies?: CommentDto[];
}

/** Hàng bình luận thô từ PostgreSQL (snake_case) kèm thông tin tác giả đã join. */
export interface CommentRow {
  id: string;
  note_id: string | null;
  event_id: string | null;
  parent_id: string | null;
  author_id: string | null;
  guest_name: string | null;
  guest_token_hash: string | null;
  body: string;
  anchor_from: number | null;
  anchor_to: number | null;
  anchor_text: string | null;
  anchor_json: unknown;
  is_resolved: boolean;
  resolved_by: string | null;
  resolved_at: Date | null;
  edited_at: Date | null;
  is_hidden: boolean;
  hidden_by: string | null;
  hidden_at: Date | null;
  deleted_at: Date | null;
  created_at: Date;
  updated_at: Date;
  author_display_name?: string | null;
  author_avatar_key?: string | null;
}

/** Cú pháp mention: @[Tên hiển thị](user:<uuid>) */
export const MENTION_PATTERN = /@\[([^\]\n]{1,80})\]\(user:([0-9a-fA-F-]{36})\)/g;
const CANONICAL_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Trả về danh sách userId duy nhất (chữ thường) được nhắc trong body; bỏ token không phải UUID hợp lệ. */
export function parseMentionedUserIds(body: string): string[] {
  const ids = new Set<string>();
  const re = new RegExp(MENTION_PATTERN.source, 'g');
  let match: RegExpExecArray | null;
  while ((match = re.exec(body)) !== null) {
    const candidate = match[2].toLowerCase();
    if (CANONICAL_UUID_RE.test(candidate)) ids.add(candidate);
  }
  return [...ids];
}

/** Bản xem trước ngắn gọn của nội dung bình luận cho thông báo. */
export function commentPreview(body: string, max = 200): string {
  return body.length > max ? body.slice(0, max) : body;
}

/** Danh sách cột comment + thông tin tác giả (alias bảng c = comments, u = users). */
export const COMMENT_COLUMNS = `
  c.id, c.note_id, c.event_id, c.parent_id, c.author_id, c.guest_name, c.guest_token_hash,
  c.body, c.anchor_from, c.anchor_to, c.anchor_text, c.anchor_json,
  c.is_resolved, c.resolved_by, c.resolved_at, c.edited_at,
  c.is_hidden, c.hidden_by, c.hidden_at, c.deleted_at, c.created_at, c.updated_at,
  u.display_name AS author_display_name, u.avatar_key AS author_avatar_key
`;