import type { AccessVia, ResourceRole } from './types';

export interface FolderLike {
  id: string;
  parentId: string | null;
  name: string;
  createdAt?: string;
}

export interface FolderTreeNode<T extends FolderLike> {
  folder: T;
  children: FolderTreeNode<T>[];
  depth: number;
}

function compareFolders(a: FolderLike, b: FolderLike): number {
  const byName = a.name.localeCompare(b.name, 'vi', { sensitivity: 'base' });
  if (byName !== 0) return byName;
  return (a.createdAt ?? '').localeCompare(b.createdAt ?? '');
}

/**
 * Dựng cây thư mục từ danh sách phẳng (parentId). Thư mục mồ côi (cha không có trong danh sách)
 * được xem như thư mục gốc; nút không thể đi tới do chu trình bị bỏ qua.
 */
export function buildFolderTree<T extends FolderLike>(folders: T[]): FolderTreeNode<T>[] {
  const byId = new Map<string, T>();
  for (const folder of folders) byId.set(folder.id, folder);

  const childrenByParent = new Map<string | null, T[]>();
  for (const folder of folders) {
    const parentKey =
      folder.parentId && folder.parentId !== folder.id && byId.has(folder.parentId) ? folder.parentId : null;
    const bucket = childrenByParent.get(parentKey) ?? [];
    bucket.push(folder);
    childrenByParent.set(parentKey, bucket);
  }

  const visited = new Set<string>();
  const build = (parentKey: string | null, depth: number): FolderTreeNode<T>[] => {
    const bucket = (childrenByParent.get(parentKey) ?? []).slice().sort(compareFolders);
    const nodes: FolderTreeNode<T>[] = [];
    for (const folder of bucket) {
      if (visited.has(folder.id)) continue;
      visited.add(folder.id);
      nodes.push({ folder, children: build(folder.id, depth + 1), depth });
    }
    return nodes;
  };

  return build(null, 0);
}

/** Làm phẳng cây thư mục theo thứ tự hiển thị (dùng cho <select> chọn thư mục đích). */
export function flattenFolderTree<T extends FolderLike>(
  nodes: FolderTreeNode<T>[],
): Array<{ folder: T; depth: number }> {
  const out: Array<{ folder: T; depth: number }> = [];
  const walk = (list: FolderTreeNode<T>[]) => {
    for (const node of list) {
      out.push({ folder: node.folder, depth: node.depth });
      walk(node.children);
    }
  };
  walk(nodes);
  return out;
}

/**
 * Quyền xóa mềm thư mục trên giao diện: OWNER, hoặc EDITOR có quyền kế thừa từ thư mục cha
 * (via === 'folder_inherited').
 */
export function canDeleteFolder(folder: { role: ResourceRole | null; via: AccessVia | null }): boolean {
  if (!folder.role) return false;
  return folder.role === 'OWNER' || (folder.via === 'folder_inherited' && folder.role === 'EDITOR');
}

/** Có thể tạo thư mục con trong thư mục này không (OWNER hoặc EDITOR). */
export function canCreateChild(folder: { role: ResourceRole | null }): boolean {
  return folder.role === 'OWNER' || folder.role === 'EDITOR';
}

/** Người dùng có quyền chỉnh sửa nội dung ghi chú không. */
export function canEditContent(role: ResourceRole | null | undefined): boolean {
  return role === 'OWNER' || role === 'EDITOR';
}

/** Tìm tên thư mục theo id trong danh sách. */
export function folderName(folders: Array<{ id: string; name: string }>, id: string | null | undefined): string | null {
  if (!id) return null;
  return folders.find((f) => f.id === id)?.name ?? null;
}
