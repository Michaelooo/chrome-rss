// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { db, addFolder, getAllFolders, getRootFolders, updateFolder } from './db';
import { buildFolderTree } from '@/lib/utils/folder-tree';

/**
 * 复现「嵌套文件夹在界面上消失」的完整链路：
 * 写入 → 读回 → 构建树 → 检查层级。
 *
 * 单测里 buildFolderTree 已经覆盖了纯逻辑，这里验证的是「真实数据库往返
 * 之后 parentId 是否还在」—— 那是纯函数测不到的部分。
 */
beforeEach(async () => {
  await db.folders.clear();
});

describe('嵌套文件夹的数据往返', () => {
  it('addFolder 传入 parentId 后能正确读回', async () => {
    const parentId = await addFolder({ name: '父文件夹', order: 0, isExpanded: true });
    const childId = await addFolder({
      name: '子文件夹',
      parentId,
      order: 0,
      isExpanded: true,
    });

    const child = await db.folders.get(childId);
    expect(child?.parentId).toBe(parentId);
  });

  it('读回的文件夹能构建出正确的两层树', async () => {
    const parentId = await addFolder({ name: '父文件夹', order: 0, isExpanded: true });
    await addFolder({ name: '子文件夹', parentId, order: 0, isExpanded: true });

    const all = await getAllFolders();
    const tree = buildFolderTree(all);

    expect(tree).toHaveLength(1);
    expect(tree[0].folder.name).toBe('父文件夹');
    expect(tree[0].children).toHaveLength(1);
    expect(tree[0].children[0].folder.name).toBe('子文件夹');
  });

  it('getAllFolders 包含嵌套文件夹，getRootFolders 只返回顶层', async () => {
    const parentId = await addFolder({ name: '父文件夹', order: 0, isExpanded: true });
    const childId = await addFolder({
      name: '子文件夹',
      parentId,
      order: 0,
      isExpanded: true,
    });

    const all = await getAllFolders();
    expect(all.map(folder => folder.id)).toEqual(expect.arrayContaining([parentId, childId]));

    // 这是此前「嵌套文件夹消失」的根因：侧栏的 folders 状态来自 getRootFolders
    const roots = await getRootFolders();
    expect(roots.map(folder => folder.id)).toContain(parentId);
    expect(roots.map(folder => folder.id)).not.toContain(childId);
  });

  it('updateFolder 改变 parentId 后树结构随之更新', async () => {
    const aId = await addFolder({ name: 'A', order: 0, isExpanded: true });
    const bId = await addFolder({ name: 'B', order: 1, isExpanded: true });

    // 初始：两个都是顶层
    let tree = buildFolderTree(await db.folders.toArray());
    expect(tree).toHaveLength(2);

    // 把 B 移到 A 下面
    await updateFolder(bId, { parentId: aId });

    tree = buildFolderTree(await db.folders.toArray());
    expect(tree).toHaveLength(1);
    expect(tree[0].folder.id).toBe(aId);
    expect(tree[0].children[0].folder.id).toBe(bId);
  });

  it('三层嵌套从数据库读回后层级完整', async () => {
    const l1 = await addFolder({ name: 'L1', order: 0, isExpanded: true });
    const l2 = await addFolder({ name: 'L2', parentId: l1, order: 0, isExpanded: true });
    await addFolder({ name: 'L3', parentId: l2, order: 0, isExpanded: true });

    const tree = buildFolderTree(await db.folders.toArray());
    expect(tree[0].children[0].children[0].folder.name).toBe('L3');
  });

  it('把子文件夹拖回顶层（parentId 置空）后回到根', async () => {
    const parentId = await addFolder({ name: '父', order: 0, isExpanded: true });
    const childId = await addFolder({
      name: '子',
      parentId,
      order: 0,
      isExpanded: true,
    });

    await updateFolder(childId, { parentId: undefined });

    const tree = buildFolderTree(await db.folders.toArray());
    expect(tree).toHaveLength(2);
  });

  it('同级 order 按父级分别计算，不会因为嵌套而算错位', async () => {
    const parentId = await addFolder({ name: '父', order: 0, isExpanded: true });
    // 不显式传 order，让 addFolder 自己按同级统计
    await addFolder({ name: '子1', parentId, isExpanded: true } as never);
    await addFolder({ name: '子2', parentId, isExpanded: true } as never);

    const children = (await db.folders.toArray()).filter(f => f.parentId === parentId);
    expect(children.map(f => f.name).sort()).toEqual(['子1', '子2']);
    // 两个子文件夹的 order 应是 0 和 1，而不是被父级的 0 挤在一起
    expect(children.map(f => f.order).sort()).toEqual([0, 1]);
  });
});
