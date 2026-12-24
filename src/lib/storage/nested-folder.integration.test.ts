// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  db, addFolder, addFeed, getAllFolders, getRootFolders, getFeedsByFolderTree,
  moveFolder, updateFolder, deleteFolder, deleteFolders, moveFeedToFolder, deleteFeeds,
} from './db';
import { buildFolderTree } from '@/lib/utils/folder-tree';

/**
 * 复现「嵌套文件夹在界面上消失」的完整链路：
 * 写入 → 读回 → 构建树 → 检查层级。
 *
 * 单测里 buildFolderTree 已经覆盖了纯逻辑，这里验证的是「真实数据库往返
 * 之后 parentId 是否还在」—— 那是纯函数测不到的部分。
 */
beforeEach(async () => {
  await Promise.all([db.feeds.clear(), db.folders.clear()]);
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

const makeFolder = (name: string, order: number, parentId?: string) =>
  addFolder({ name, parentId, order, isExpanded: true });

it('拖到边缘保留同级排序，中间嵌套，拖回根区域排在最后', async () => {
  const a = await makeFolder('A', 0);
  const b = await makeFolder('B', 1);
  const c = await makeFolder('C', 2);
  const rootIds = async () => (await getRootFolders()).map(f => f.id);

  await moveFolder(c, a, 'before');
  expect(await rootIds()).toEqual([c, a, b]);
  await moveFolder(c, a, 'after');
  expect(await rootIds()).toEqual([a, c, b]);
  await moveFolder(a, b, 'inside');
  await moveFolder(c, a, 'after');
  expect(await rootIds()).toEqual([b]);
  expect((await getAllFolders()).filter(f => f.parentId === b).map(f => f.id)).toEqual([a, c]);
  await expect(moveFolder(b, a, 'inside')).rejects.toThrow();
  await expect(updateFolder(b, { parentId: c })).rejects.toThrow();
  await moveFolder(a, undefined, 'inside');
  expect(await rootIds()).toEqual([b, a]);
});

it('父级查询覆盖子孙，删除中间层会将子文件夹和直属源一起上提', async () => {
  const root = await makeFolder('root', 0);
  const middle = await makeFolder('middle', 0, root);
  const leaf = await makeFolder('leaf', 0, middle);
  const feed = (folderId?: string) => addFeed({
    folderId, title: 'Site', url: 'https://site.test/' + folderId,
    lastFetchTime: 0, lastFetchStatus: 'success', updateInterval: 30, unreadCount: 0,
  });
  const x = await feed(middle);
  const y = await feed(leaf);
  await feed();
  const ids = async () => (await getFeedsByFolderTree(root)).map(f => f.id).sort();
  expect(await ids()).toEqual([x, y].sort());
  await deleteFolder(middle);
  expect((await db.folders.get(leaf))?.parentId).toBe(root);
  expect((await db.feeds.get(x))?.folderId).toBe(root);
  expect(await ids()).toEqual([x, y].sort());
});

it('批量移动与删除仅影响明确选中的订阅源', async () => {
  const folderId = await makeFolder('target', 0);
  const ids = await Promise.all(['A', 'B', 'C'].map(title => addFeed({
    title, url: 'https://example.test/' + title,
    lastFetchTime: 0, lastFetchStatus: 'success', updateInterval: 0, unreadCount: 0,
  })));
  const selected = [ids[0], ids[2]];
  await moveFeedToFolder(selected, folderId);
  expect((await getFeedsByFolderTree(folderId)).map(f => f.id).sort()).toEqual([...selected].sort());
  await expect(moveFeedToFolder(selected, 'missing')).rejects.toThrow();
  expect(await getFeedsByFolderTree(folderId)).toHaveLength(2);
  await deleteFeeds(selected);
  expect(await db.feeds.toCollection().primaryKeys()).toEqual([ids[1]]);
});

it('deleteFolders 可批量删除多个空同级文件夹', async () => {
  const a = await makeFolder('A', 0);
  const b = await makeFolder('B', 1);
  const c = await makeFolder('C', 2);

  await deleteFolders([a, c]);

  expect((await getAllFolders()).map(folder => folder.id)).toEqual([b]);
});

it('deleteFolders 批量删除父子文件夹时不受顺序影响，并上提未删子项', async () => {
  for (const order of ['parent-first', 'child-first'] as const) {
    await Promise.all([db.feeds.clear(), db.folders.clear()]);
    const root = await makeFolder('root', 0);
    const middle = await makeFolder('middle', 0, root);
    const leaf = await makeFolder('leaf', 0, middle);
    const survivingChild = await makeFolder('surviving', 1, leaf);
    const feedId = await addFeed({
      folderId: leaf,
      title: 'Leaf Feed',
      url: `https://example.test/${order}`,
      lastFetchTime: 0,
      lastFetchStatus: 'success',
      updateInterval: 30,
      unreadCount: 0,
    });

    await deleteFolders(order === 'parent-first' ? [middle, leaf] : [leaf, middle]);

    expect((await getAllFolders()).map(folder => folder.id).sort()).toEqual([root, survivingChild].sort());
    expect((await db.folders.get(survivingChild))?.parentId).toBe(root);
    expect((await db.feeds.get(feedId))?.folderId).toBe(root);
  }
});
