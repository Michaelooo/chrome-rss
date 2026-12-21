import type { Folder } from '@/types';

/**
 * 把扁平的文件夹列表组织成树。
 *
 * 数据层用 parentId 表达层级，但侧栏渲染需要按「父 → 子」顺序遍历。
 *
 * 边界处理：
 * - 父级不存在的孤儿节点上提到顶层，不静默丢弃
 * - 环形引用（A 的父是 B、B 的父是 A）不会导致无限递归或死循环
 * - 同级按 order 排序
 */
export interface FolderTreeNode {
  folder: Folder;
  children: FolderTreeNode[];
}

export function buildFolderTree(folders: Folder[]): FolderTreeNode[] {
  const byId = new Map(folders.map(folder => [folder.id, folder]));

  // 先按父级分桶；父级缺失时挂到根
  const childrenOf = new Map<string | null, Folder[]>();
  for (const folder of folders) {
    const parentKey = folder.parentId && byId.has(folder.parentId) ? folder.parentId : null;
    const list = childrenOf.get(parentKey);
    if (list) list.push(folder);
    else childrenOf.set(parentKey, [folder]);
  }

  const visited = new Set<string>();
  const byOrder = (a: Folder, b: Folder) => (a.order ?? 0) - (b.order ?? 0);

  const build = (parentId: string | null): FolderTreeNode[] => {
    const list = [...(childrenOf.get(parentId) ?? [])].sort(byOrder);
    const nodes: FolderTreeNode[] = [];
    for (const folder of list) {
      // 成环时同一节点只出现一次，避免无限递归
      if (visited.has(folder.id)) continue;
      visited.add(folder.id);
      nodes.push({ folder, children: build(folder.id) });
    }
    return nodes;
  };

  const roots = build(null);

  // 成环时（A 的父是 B、B 的父是 A）两者的父级都存在，谁也进不了 roots，
  // 整棵树会变成空。这里把「未被任何父级收纳」的节点补到顶层，
  // 保证每个文件夹都至少出现一次，不会从侧栏消失。
  const unplaced = folders
    .filter(folder => !visited.has(folder.id))
    .sort(byOrder);
  for (const folder of unplaced) {
    if (visited.has(folder.id)) continue;
    visited.add(folder.id);
    roots.push({ folder, children: build(folder.id) });
  }

  return roots;
}

/**
 * 某文件夹的完整路径，形如「2026 年番剧 / 新番 2026-7」。
 *
 * 用于删改确认等需要提示上下文的场景；成环时提前终止。
 */
export function folderPath(folders: Folder[], folderId: string): string {
  const byId = new Map(folders.map(folder => [folder.id, folder]));
  const names: string[] = [];
  const seen = new Set<string>();

  let current = byId.get(folderId);
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    names.unshift(current.name);
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }

  return names.join(' / ');
}

/** 某文件夹及其所有子孙文件夹的 id 集合 */
export function collectDescendantFolderIds(folders: Folder[], rootId: string): Set<string> {
  const ids = new Set<string>([rootId]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const folder of folders) {
      if (folder.parentId && ids.has(folder.parentId) && !ids.has(folder.id)) {
        ids.add(folder.id);
        grew = true;
      }
    }
  }
  return ids;
}
