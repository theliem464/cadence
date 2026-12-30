import { describe, expect, it } from 'vitest';
import { buildFolderTree, canCreateChild, canDeleteFolder, canEditContent, flattenFolderTree, folderName } from './folders';

type F = { id: string; parentId: string | null; name: string; createdAt?: string };

const folders: F[] = [
  { id: 'work', parentId: null, name: 'Công việc' },
  { id: 'personal', parentId: null, name: 'Cá nhân' },
  { id: 'projects', parentId: 'work', name: 'Dự án' },
  { id: 'q1', parentId: 'projects', name: 'Quý 1' },
  { id: 'ideas', parentId: 'personal', name: 'Ý tưởng' },
];

describe('buildFolderTree', () => {
  it('builds a nested tree from a flat list', () => {
    const tree = buildFolderTree(folders);
    // Theo thứ tự chữ cái tiếng Việt: "Cá nhân" đứng trước "Công việc" (a < o).
    expect(tree.map((n) => n.folder.id)).toEqual(['personal', 'work']);
    const work = tree[1];
    expect(work.depth).toBe(0);
    expect(work.children.map((n) => n.folder.id)).toEqual(['projects']);
    expect(work.children[0].children.map((n) => n.folder.id)).toEqual(['q1']);
    expect(work.children[0].children[0].depth).toBe(2);
    expect(tree[0].children.map((n) => n.folder.id)).toEqual(['ideas']);
  });

  it('sorts siblings by Vietnamese name', () => {
    const tree = buildFolderTree([
      { id: 'b', parentId: null, name: 'Beta' },
      { id: 'a', parentId: null, name: 'Alpha' },
      { id: 'c', parentId: null, name: 'gamma' },
    ]);
    expect(tree.map((n) => n.folder.id)).toEqual(['a', 'b', 'c']);
  });

  it('treats orphan folders as roots', () => {
    const tree = buildFolderTree([{ id: 'child', parentId: 'missing', name: 'Mồ côi' }]);
    expect(tree).toHaveLength(1);
    expect(tree[0].folder.id).toBe('child');
    expect(tree[0].depth).toBe(0);
  });

  it('drops nodes that only form a cycle (never infinite-loops)', () => {
    const tree = buildFolderTree([
      { id: 'x', parentId: 'y', name: 'X' },
      { id: 'y', parentId: 'x', name: 'Y' },
      { id: 'root', parentId: null, name: 'Root' },
    ]);
    expect(tree.map((n) => n.folder.id)).toEqual(['root']);
  });

  it('handles an empty list', () => {
    expect(buildFolderTree([])).toEqual([]);
  });
});

describe('flattenFolderTree', () => {
  it('returns nodes in display order with depths', () => {
    const flat = flattenFolderTree(buildFolderTree(folders));
    expect(flat.map((n) => `${n.depth}:${n.folder.id}`)).toEqual([
      '0:personal',
      '1:ideas',
      '0:work',
      '1:projects',
      '2:q1',
    ]);
  });
});

describe('permission helpers', () => {
  it('allows deleting folders for OWNER or inherited EDITOR only', () => {
    expect(canDeleteFolder({ role: 'OWNER', via: 'owner_field' })).toBe(true);
    expect(canDeleteFolder({ role: 'OWNER', via: 'folder_owner' })).toBe(true);
    expect(canDeleteFolder({ role: 'EDITOR', via: 'folder_inherited' })).toBe(true);
    expect(canDeleteFolder({ role: 'EDITOR', via: 'direct' })).toBe(false);
    expect(canDeleteFolder({ role: 'EDITOR', via: 'owner_field' })).toBe(false);
    expect(canDeleteFolder({ role: 'VIEWER', via: 'folder_inherited' })).toBe(false);
    expect(canDeleteFolder({ role: null, via: null })).toBe(false);
  });

  it('allows creating children for OWNER and EDITOR only', () => {
    expect(canCreateChild({ role: 'OWNER' })).toBe(true);
    expect(canCreateChild({ role: 'EDITOR' })).toBe(true);
    expect(canCreateChild({ role: 'COMMENTER' })).toBe(false);
    expect(canCreateChild({ role: 'VIEWER' })).toBe(false);
  });

  it('allows editing note content for OWNER and EDITOR only', () => {
    expect(canEditContent('OWNER')).toBe(true);
    expect(canEditContent('EDITOR')).toBe(true);
    expect(canEditContent('VIEWER')).toBe(false);
    expect(canEditContent(undefined)).toBe(false);
  });

  it('finds folder names by id', () => {
    expect(folderName(folders, 'work')).toBe('Công việc');
    expect(folderName(folders, 'missing')).toBeNull();
    expect(folderName(folders, null)).toBeNull();
  });
});
