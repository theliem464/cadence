/**
 * Hàm phân quyền thuần (dùng chung FE/BE) — nguồn sự thật duy nhất cho ma trận Resource RBAC.
 *
 * Quyền hiệu lực (role + via) do PermissionService (API) tính từ DB theo thứ tự:
 *   1. OWNER của folder tổ tiên  → OWNER trên mọi nội dung con (via 'folder_owner'), không ghi đè được.
 *   2. owner_field (người tạo note / chủ folder / chủ calendar) → OWNER.
 *   3. grant trực tiếp trên note (via 'direct') → role được cấp.
 *   4. grant của folder tổ tiên gần nhất (via 'folder_inherited') → role được cấp.
 *   5. không có → từ chối.
 *
 * Lưu ý: Global ADMIN/SUPER_ADMIN KHÔNG tự động có quyền đọc nội dung riêng tư vì vậy
 * hàm này chỉ xét quyền tài nguyên, không dùng globalRole.
 */
export type GlobalRole = 'SUPER_ADMIN' | 'ADMIN' | 'USER';
export type ResourceRole = 'OWNER' | 'EDITOR' | 'COMMENTER' | 'VIEWER';
export const RESOURCE_ROLES: readonly ResourceRole[] = ['OWNER', 'EDITOR', 'COMMENTER', 'VIEWER'];

export type ResourceType = 'folder' | 'note' | 'calendar';
export type AccessVia = 'owner_field' | 'folder_owner' | 'direct' | 'folder_inherited' | 'none';

export type Action =
  | 'view'
  | 'edit_content'
  | 'create_child'
  | 'move'
  | 'comment'
  | 'delete_own_comment'
  | 'resolve_comment'
  | 'hide_comment'
  | 'soft_delete'
  | 'delete_permanent'
  | 'manage_members'
  | 'manage_share_links'
  | 'transfer_ownership'
  | 'download_attachment'
  | 'view_versions'
  | 'export_content'
  | 'manage_lock'
  | 'manage_calendar'
  | 'create_event'
  | 'edit_event'
  | 'delete_event';

export const ACTIONS: readonly Action[] = [
  'view',
  'edit_content',
  'create_child',
  'move',
  'comment',
  'delete_own_comment',
  'resolve_comment',
  'hide_comment',
  'soft_delete',
  'delete_permanent',
  'manage_members',
  'manage_share_links',
  'transfer_ownership',
  'download_attachment',
  'view_versions',
  'export_content',
  'manage_lock',
  'manage_calendar',
  'create_event',
  'edit_event',
  'delete_event',
];

export interface Principal {
  id: string;
  globalRole?: GlobalRole;
}

export interface ResourceDescriptor {
  type: ResourceType;
  /** Quyền hiệu lực đã được tính sẵn (null = không có quyền). */
  role: ResourceRole | null;
  /** Nguồn của quyền hiệu lực. */
  via: AccessVia;
  /** true nếu tài nguyên là nội dung con của một folder (note.folder_id != null / folder.parent_id != null). */
  isContainerChild?: boolean;
  /** Chỉ dùng cho note: OWNER cho phép VIEWER tải file đính kèm hay không. */
  viewerDownloadEnabled?: boolean;
  /** Chỉ dùng cho note: note đang khóa. */
  isLocked?: boolean;
  /** Chỉ dùng cho note: phiên hiện tại đã mở khóa note hay chưa. */
  unlocked?: boolean;
}

/** Các hành động bị chặn khi note đang khóa và phiên chưa mở khóa. */
const LOCK_PROTECTED: ReadonlySet<Action> = new Set<Action>([
  'view',
  'edit_content',
  'comment',
  'view_versions',
  'export_content',
  'download_attachment',
]);

const MEMBER_READ_ACTIONS: ReadonlySet<Action> = new Set<Action>([
  'view',
  'view_versions',
  'export_content',
]);

const NOTE_EDITOR_ACTIONS: ReadonlySet<Action> = new Set<Action>([
  'view',
  'edit_content',
  'create_child',
  'move',
  'comment',
  'delete_own_comment',
  'resolve_comment',
  'download_attachment',
  'view_versions',
  'export_content',
]);

const CALENDAR_EDITOR_ACTIONS: ReadonlySet<Action> = new Set<Action>([
  'view',
  'create_event',
  'edit_event',
  'delete_event',
  'comment',
  'delete_own_comment',
  'resolve_comment',
  'export_content',
]);

const COMMENTER_ACTIONS: ReadonlySet<Action> = new Set<Action>([
  'view',
  'comment',
  'delete_own_comment',
  'resolve_comment',
  'download_attachment',
  'view_versions',
  'export_content',
]);

const OWNER_ONLY_ACTIONS: ReadonlySet<Action> = new Set<Action>([
  'manage_members',
  'manage_share_links',
  'transfer_ownership',
  'delete_permanent',
  'manage_lock',
  'hide_comment',
  'manage_calendar',
]);

/**
 * Kiểm tra quyền: can(user, action, resource) — mặc định từ chối.
 */
export function can(user: Principal, action: Action, resource: ResourceDescriptor): boolean {
  if (!user || !user.id || !resource) return false;
  const role = resource.role;
  if (!role) return false;

  // Note đang khóa: không ai (kể cả OWNER) đọc/sửa nội dung cho tới khi mở khóa trong phiên.
  if (resource.type === 'note' && resource.isLocked === true && resource.unlocked !== true) {
    if (LOCK_PROTECTED.has(action)) return false;
  }

  const isCalendar = resource.type === 'calendar';

  switch (role) {
    case 'OWNER':
      return true;

    case 'EDITOR': {
      if (OWNER_ONLY_ACTIONS.has(action)) return false;
      if (action === 'soft_delete') {
        // EDITOR chỉ được xóa mềm item con nằm trong folder mà quyền EDITOR đến từ folder (kế thừa).
        if (isCalendar) return false;
        return resource.via === 'folder_inherited' && resource.isContainerChild === true;
      }
      if (isCalendar) {
        // delete_event do EDITOR tạo ra? Không: EDITOR calendar được tạo/sửa/xóa event.
        if (action === 'delete_event') return true;
        return CALENDAR_EDITOR_ACTIONS.has(action);
      }
      return NOTE_EDITOR_ACTIONS.has(action);
    }

    case 'COMMENTER': {
      if (isCalendar) return COMMENTER_ACTIONS.has(action) && action !== 'download_attachment';
      return COMMENTER_ACTIONS.has(action);
    }

    case 'VIEWER': {
      if (MEMBER_READ_ACTIONS.has(action)) return true;
      if (action === 'download_attachment') return resource.viewerDownloadEnabled === true;
      return false;
    }

    default:
      return false;
  }
}

/** Tiện ích: tập hành động được phép của một resource (dùng cho FE ẩn/hiện nút). */
export function allowedActions(user: Principal, resource: ResourceDescriptor): Action[] {
  return ACTIONS.filter((a) => can(user, a, resource));
}

/** Resource role nào đủ để thực hiện một hành động trên note/folder thông thường (dùng cho mô tả/help). */
export const ACTION_MIN_ROLE: Partial<Record<Action, ResourceRole>> = {
  view: 'VIEWER',
  edit_content: 'EDITOR',
  create_child: 'EDITOR',
  move: 'EDITOR',
  comment: 'COMMENTER',
  delete_own_comment: 'COMMENTER',
  resolve_comment: 'COMMENTER',
  hide_comment: 'OWNER',
  delete_permanent: 'OWNER',
  manage_members: 'OWNER',
  manage_share_links: 'OWNER',
  transfer_ownership: 'OWNER',
  download_attachment: 'VIEWER',
  view_versions: 'VIEWER',
  export_content: 'VIEWER',
  manage_lock: 'OWNER',
  manage_calendar: 'OWNER',
  create_event: 'EDITOR',
  edit_event: 'EDITOR',
  delete_event: 'EDITOR',
};