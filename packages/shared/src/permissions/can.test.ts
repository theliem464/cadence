import { describe, expect, it } from 'vitest';
import {
  ACTIONS,
  RESOURCE_ROLES,
  can,
  type Action,
  type ResourceDescriptor,
  type ResourceRole,
} from './can';

/**
 * Ma trận kỳ vọng cho tài nguyên note/folder "thường":
 * - role: quyền hiệu lực
 * - via: nguồn quyền
 * - isContainerChild: tài nguyên là nội dung con của một folder
 * - viewerDownloadEnabled: chủ tài nguyên cho VIEWER tải file
 */
type MatrixKey = 'OWNER' | 'EDITOR' | 'EDITOR_CHILD' | 'COMMENTER' | 'VIEWER' | 'VIEWER_DOWNLOAD' | 'NONE';

const expected: Record<MatrixKey, Record<Action, boolean>> = {
  OWNER: {
    view: true, edit_content: true, create_child: true, move: true, comment: true, delete_own_comment: true,
    resolve_comment: true, hide_comment: true, soft_delete: true, delete_permanent: true, manage_members: true,
    manage_share_links: true, transfer_ownership: true, download_attachment: true, view_versions: true,
    export_content: true, manage_lock: true, manage_calendar: true, create_event: true, edit_event: true,
    delete_event: true,
  },
  EDITOR: {
    view: true, edit_content: true, create_child: true, move: true, comment: true, delete_own_comment: true,
    resolve_comment: true, hide_comment: false, soft_delete: false, delete_permanent: false, manage_members: false,
    manage_share_links: false, transfer_ownership: false, download_attachment: true, view_versions: true,
    export_content: true, manage_lock: false, manage_calendar: false, create_event: false, edit_event: false,
    delete_event: false,
  },
  EDITOR_CHILD: {
    view: true, edit_content: true, create_child: true, move: true, comment: true, delete_own_comment: true,
    resolve_comment: true, hide_comment: false, soft_delete: true, delete_permanent: false, manage_members: false,
    manage_share_links: false, transfer_ownership: false, download_attachment: true, view_versions: true,
    export_content: true, manage_lock: false, manage_calendar: false, create_event: false, edit_event: false,
    delete_event: false,
  },
  COMMENTER: {
    view: true, edit_content: false, create_child: false, move: false, comment: true, delete_own_comment: true,
    resolve_comment: true, hide_comment: false, soft_delete: false, delete_permanent: false, manage_members: false,
    manage_share_links: false, transfer_ownership: false, download_attachment: true, view_versions: true,
    export_content: true, manage_lock: false, manage_calendar: false, create_event: false, edit_event: false,
    delete_event: false,
  },
  VIEWER: {
    view: true, edit_content: false, create_child: false, move: false, comment: false, delete_own_comment: false,
    resolve_comment: false, hide_comment: false, soft_delete: false, delete_permanent: false, manage_members: false,
    manage_share_links: false, transfer_ownership: false, download_attachment: false, view_versions: true,
    export_content: true, manage_lock: false, manage_calendar: false, create_event: false, edit_event: false,
    delete_event: false,
  },
  VIEWER_DOWNLOAD: {
    view: true, edit_content: false, create_child: false, move: false, comment: false, delete_own_comment: false,
    resolve_comment: false, hide_comment: false, soft_delete: false, delete_permanent: false, manage_members: false,
    manage_share_links: false, transfer_ownership: false, download_attachment: true, view_versions: true,
    export_content: true, manage_lock: false, manage_calendar: false, create_event: false, edit_event: false,
    delete_event: false,
  },
  NONE: Object.fromEntries(ACTIONS.map((a) => [a, false])) as Record<Action, boolean>,
};

const user = { id: 'user-a', globalRole: 'USER' as const };
const admin = { id: 'admin-1', globalRole: 'ADMIN' as const };
const superAdmin = { id: 'root-1', globalRole: 'SUPER_ADMIN' as const };

function noteResource(key: MatrixKey): ResourceDescriptor {
  switch (key) {
    case 'OWNER':
      return { type: 'note', role: 'OWNER', via: 'owner_field', isContainerChild: false };
    case 'EDITOR':
      return { type: 'note', role: 'EDITOR', via: 'direct', isContainerChild: false };
    case 'EDITOR_CHILD':
      return { type: 'note', role: 'EDITOR', via: 'folder_inherited', isContainerChild: true };
    case 'COMMENTER':
      return { type: 'note', role: 'COMMENTER', via: 'direct', isContainerChild: false };
    case 'VIEWER':
      return { type: 'note', role: 'VIEWER', via: 'folder_inherited', isContainerChild: true };
    case 'VIEWER_DOWNLOAD':
      return { type: 'note', role: 'VIEWER', via: 'direct', isContainerChild: false, viewerDownloadEnabled: true };
    case 'NONE':
      return { type: 'note', role: null, via: 'none' };
  }
}

describe('can() — ma trận Resource RBAC đầy đủ (note/folder)', () => {
  for (const key of Object.keys(expected) as MatrixKey[]) {
    for (const action of ACTIONS) {
      it(`role=${key} action=${action} → ${expected[key][action]}`, () => {
        const resource = noteResource(key);
        expect(can(user, action, resource)).toBe(expected[key][action]);
      });
    }
  }
});

describe('can() — quyền hiệu lực không phụ thuộc global role', () => {
  it('ADMIN không có quyền tài nguyên khi không được cấp (không đọc nội dung riêng tư)', () => {
    const resource: ResourceDescriptor = { type: 'note', role: null, via: 'none' };
    expect(can(admin, 'view', resource)).toBe(false);
    expect(can(superAdmin, 'view', resource)).toBe(false);
    expect(can(superAdmin, 'delete_permanent', resource)).toBe(false);
  });

  it('ADMIN chỉ có quyền theo grant tài nguyên như mọi user', () => {
    const resource: ResourceDescriptor = { type: 'note', role: 'VIEWER', via: 'direct' };
    expect(can(admin, 'view', resource)).toBe(true);
    expect(can(admin, 'edit_content', resource)).toBe(false);
  });

  it('từ chối khi role null dù có global role cao', () => {
    for (const p of [user, admin, superAdmin]) {
      for (const a of ACTIONS) {
        expect(can(p, a, { type: 'folder', role: null, via: 'none' })).toBe(false);
      }
    }
  });
});

describe('can() — quy tắc xóa mềm của EDITOR ("chỉ item con")', () => {
  it('EDITOR trực tiếp trên note không được xóa mềm', () => {
    expect(can(user, 'soft_delete', { type: 'note', role: 'EDITOR', via: 'direct', isContainerChild: false })).toBe(false);
  });
  it('EDITOR trực tiếp trên folder không được xóa mềm folder đó', () => {
    expect(can(user, 'soft_delete', { type: 'folder', role: 'EDITOR', via: 'direct', isContainerChild: false })).toBe(false);
  });
  it('EDITOR kế thừa từ folder được xóa mềm note con', () => {
    expect(can(user, 'soft_delete', { type: 'note', role: 'EDITOR', via: 'folder_inherited', isContainerChild: true })).toBe(true);
  });
  it('EDITOR kế thừa từ folder được xóa mềm folder con', () => {
    expect(can(user, 'soft_delete', { type: 'folder', role: 'EDITOR', via: 'folder_inherited', isContainerChild: true })).toBe(true);
  });
  it('EDITOR kế thừa nhưng tài nguyên top-level (không có cha) thì không được xóa mềm', () => {
    expect(can(user, 'soft_delete', { type: 'note', role: 'EDITOR', via: 'folder_inherited', isContainerChild: false })).toBe(false);
  });
  it('OWNER folder (via folder_owner) được xóa mềm mọi nội dung con', () => {
    const r: ResourceDescriptor = { type: 'note', role: 'OWNER', via: 'folder_owner', isContainerChild: true };
    expect(can(user, 'soft_delete', r)).toBe(true);
    expect(can(user, 'delete_permanent', r)).toBe(true);
    expect(can(user, 'transfer_ownership', r)).toBe(true);
  });
  it('không ai xóa vĩnh viễn ngoài OWNER', () => {
    for (const role of ['EDITOR', 'COMMENTER', 'VIEWER'] as ResourceRole[]) {
      for (const via of ['direct', 'folder_inherited', 'folder_owner'] as const) {
        expect(can(user, 'delete_permanent', { type: 'note', role, via, isContainerChild: true })).toBe(false);
      }
    }
  });
});

describe('can() — calendar / event', () => {
  const calendarResource = (role: ResourceRole | null, via: ResourceDescriptor['via'] = 'direct'): ResourceDescriptor => ({
    type: 'calendar',
    role,
    via,
  });

  it('OWNER calendar được mọi quyền', () => {
    for (const a of ACTIONS) expect(can(user, a, calendarResource('OWNER', 'owner_field'))).toBe(true);
  });

  it('EDITOR calendar tạo/sửa/xóa event, bình luận; không quản lý thành viên/calendar và không xóa calendar', () => {
    const r = calendarResource('EDITOR');
    expect(can(user, 'create_event', r)).toBe(true);
    expect(can(user, 'edit_event', r)).toBe(true);
    expect(can(user, 'delete_event', r)).toBe(true);
    expect(can(user, 'comment', r)).toBe(true);
    expect(can(user, 'view', r)).toBe(true);
    expect(can(user, 'manage_members', r)).toBe(false);
    expect(can(user, 'manage_share_links', r)).toBe(false);
    expect(can(user, 'transfer_ownership', r)).toBe(false);
    expect(can(user, 'manage_calendar', r)).toBe(false);
    expect(can(user, 'soft_delete', r)).toBe(false);
    expect(can(user, 'delete_permanent', r)).toBe(false);
    expect(can(user, 'edit_content', r)).toBe(false);
  });

  it('COMMENTER calendar chỉ xem và bình luận', () => {
    const r = calendarResource('COMMENTER');
    expect(can(user, 'view', r)).toBe(true);
    expect(can(user, 'comment', r)).toBe(true);
    expect(can(user, 'delete_own_comment', r)).toBe(true);
    expect(can(user, 'resolve_comment', r)).toBe(true);
    expect(can(user, 'download_attachment', r)).toBe(false);
    expect(can(user, 'create_event', r)).toBe(false);
    expect(can(user, 'edit_event', r)).toBe(false);
    expect(can(user, 'delete_event', r)).toBe(false);
  });

  it('VIEWER calendar chỉ xem/export, không bình luận', () => {
    const r = calendarResource('VIEWER');
    expect(can(user, 'view', r)).toBe(true);
    expect(can(user, 'export_content', r)).toBe(true);
    expect(can(user, 'view_versions', r)).toBe(true);
    expect(can(user, 'comment', r)).toBe(false);
    expect(can(user, 'create_event', r)).toBe(false);
    expect(can(user, 'download_attachment', r)).toBe(false);
    expect(can(user, 'download_attachment', calendarResource('VIEWER'))).toBe(false);
  });
});

describe('can() — note bị khóa', () => {
  const lockedOwner: ResourceDescriptor = {
    type: 'note',
    role: 'OWNER',
    via: 'owner_field',
    isLocked: true,
    unlocked: false,
  };

  it('OWNER không đọc/sửa/xuất/version/bình luận/tải file khi chưa unlock', () => {
    for (const a of ['view', 'edit_content', 'comment', 'view_versions', 'export_content', 'download_attachment'] as Action[]) {
      expect(can(user, a, lockedOwner)).toBe(false);
    }
  });

  it('OWNER vẫn quản lý được khóa, xóa, thành viên khi note đang khóa', () => {
    for (const a of ['manage_lock', 'soft_delete', 'delete_permanent', 'manage_members', 'transfer_ownership'] as Action[]) {
      expect(can(user, a, lockedOwner)).toBe(true);
    }
  });

  it('sau khi unlock trong phiên thì xem/sửa lại bình thường', () => {
    const unlocked = { ...lockedOwner, unlocked: true };
    expect(can(user, 'view', unlocked)).toBe(true);
    expect(can(user, 'edit_content', unlocked)).toBe(true);
  });

  it('VIEWER không được tải file khi bị khóa dù owner cho phép', () => {
    const r: ResourceDescriptor = {
      type: 'note',
      role: 'VIEWER',
      via: 'direct',
      isLocked: true,
      unlocked: false,
      viewerDownloadEnabled: true,
    };
    expect(can(user, 'download_attachment', r)).toBe(false);
    expect(can(user, 'view', r)).toBe(false);
    expect(can(user, 'download_attachment', { ...r, unlocked: true })).toBe(true);
  });

  it('EDITOR không xóa mềm note bị khóa trừ khi là item con kế thừa', () => {
    const direct: ResourceDescriptor = { type: 'note', role: 'EDITOR', via: 'direct', isLocked: true, isContainerChild: false };
    const child: ResourceDescriptor = {
      type: 'note',
      role: 'EDITOR',
      via: 'folder_inherited',
      isLocked: true,
      isContainerChild: true,
      unlocked: false,
    };
    expect(can(user, 'soft_delete', direct)).toBe(false);
    expect(can(user, 'soft_delete', child)).toBe(true);
    expect(can(user, 'edit_content', child)).toBe(false);
    expect(can(user, 'view', child)).toBe(false);
  });
});

describe('can() — tính toàn vẹn của ma trận', () => {
  it('OWNER luôn là superset của mọi role', () => {
    for (const action of ACTIONS) {
      expect(expected.OWNER[action]).toBe(true);
    }
  });

  it('mỗi role đều có ít nhất một hành động', () => {
    for (const role of RESOURCE_ROLES) {
      expect(ACTIONS.some((a) => can(user, a, noteResource(role === 'EDITOR' ? 'EDITOR' : role === 'VIEWER' ? 'VIEWER' : role === 'COMMENTER' ? 'COMMENTER' : 'OWNER')))).toBe(true);
    }
  });

  it('VIEWER không bao giờ có các hành động ghi', () => {
    const r = noteResource('VIEWER_DOWNLOAD');
    for (const a of ['edit_content', 'create_child', 'move', 'comment', 'resolve_comment', 'hide_comment', 'soft_delete', 'delete_permanent', 'manage_members', 'manage_share_links', 'transfer_ownership', 'manage_lock', 'manage_calendar', 'create_event', 'edit_event', 'delete_event'] as Action[]) {
      expect(can(user, a, r)).toBe(false);
    }
  });

  it('không có role nào ngoài OWNER được quản lý thành viên, share link, chuyển quyền sở hữu, xóa vĩnh viễn', () => {
    for (const key of ['EDITOR', 'EDITOR_CHILD', 'COMMENTER', 'VIEWER', 'VIEWER_DOWNLOAD', 'NONE'] as MatrixKey[]) {
      for (const a of ['manage_members', 'manage_share_links', 'transfer_ownership', 'delete_permanent'] as Action[]) {
        expect(can(user, a, noteResource(key))).toBe(false);
      }
    }
  });
});