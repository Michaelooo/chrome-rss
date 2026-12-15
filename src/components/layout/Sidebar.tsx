import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import {
  Rss,
  Star,
  Trash2,
  Folder,
  ChevronRight,
  ChevronDown,
  Plus,
  FolderPlus,
  Newspaper,
  Pencil,
  Filter,
  Mail,
  CalendarDays,
  RefreshCw,
  CheckCheck,
  Palette,
  History,
  X,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ContextMenu } from '@/components/ui/ContextMenu';
import { FeedIcon } from '@/components/ui/FeedIcon';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { showToast } from '@/components/ui/Toast';
import { Button } from '@/components/ui/Button';
import { useAppStore } from '@/store';
import { cn, getLocalDateString } from '@/lib/utils';
import type { Feed, Folder as FolderType } from '@/types';
import {
  db,
  updateFeedSortOrders,
  deleteFeed,
  getStarredCount,
  getTodayCount,
  getDigestByDate,
  markScopeArticlesReadStatus,
  restoreArticlesReadStatus,
} from '@/lib/storage/db';
import { updateUnreadBadge } from '@/lib/chrome/badge';
import { subscribeArticleUpdated } from '@/lib/events/articles';
import { AddFolderDialog } from '@/components/feed/AddFolderDialog';
import { AddFeedDialog } from '@/components/feed/AddFeedDialog';
import { FolderRenameDialog } from '@/components/feed/FolderRenameDialog';
import { EditFeedDialog } from '@/components/feed/EditFeedDialog';
import { MoveFeedsDialog } from '@/components/feed/MoveFeedsDialog';
import { ColorPickerDialog } from '@/components/feed/ColorPickerDialog';
import { FeedUpdateOverviewDialog } from '@/components/feed/FeedUpdateOverviewDialog';
import { FilterList } from '@/components/filter/FilterList';
import { readableTextColor } from '@/lib/utils/color';
import { getLatestArticleTimes } from '@/lib/storage/db';
import { formatFeedUpdateAge } from '@/lib/utils/feed-update';
import {
  buildFolderTree,
  collectDescendantFolderIds,
  type FolderTreeNode,
} from '@/lib/utils/folder-tree';

type DragPayload =
  | { type: 'feed'; id: string; feedIds?: string[] }
  | { type: 'folder'; id: string };
type SelectableItem = { key: string; feedIds: string[]; folderId?: string };

/** 文件夹每深一层相对父级的缩进量；也是树状引导线分支的长度基准 */
const FOLDER_INDENT = 20;

/** TEST 实验室：文件夹层级底色，父级最深、子级逐层变浅 */
const FOLDER_DEPTH_TINTS = [
  'sidebar-tree-folder-depth-0',
  'sidebar-tree-folder-depth-1',
  'sidebar-tree-folder-depth-2',
] as const;

const DIGEST_SEEN_STORAGE_KEY = 'rss-digest-last-seen';

function readSeenDigestKey(): string | null {
  try {
    return localStorage.getItem(DIGEST_SEEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeSeenDigestKey(key: string): void {
  try {
    localStorage.setItem(DIGEST_SEEN_STORAGE_KEY, key);
  } catch {
    // ignore storage failures
  }
}

function CountBadge({ count, active = false }: { count: number; active?: boolean }) {
  if (count <= 0) return null;

  return (
    <span
      className={cn(
        'tabular-nums flex-shrink-0 inline-flex min-w-[20px] justify-center px-1.5 py-0.5 text-[11px] font-medium rounded-full',
        active
          ? 'bg-editorial-accent/15 text-editorial-accent'
          : 'text-ink-muted'
      )}
    >
      {count > 999 ? '999+' : count}
    </span>
  );
}

export const Sidebar: React.FC = () => {
  const { t } = useTranslation();
  const {
    feeds,
    folders,
    filters,
    uiState,
    settings,
    setUIState,
    loadFeeds,
    loadFolders,
    loadFilters,
    updateFeedLocal,
    updateFolder,
    deleteFolder,
    moveFeedToFolder,
    addFilter,
    updateFilter,
    removeFilter,
  } = useAppStore();

  const [orderedFolders, setOrderedFolders] = useState<FolderType[]>(folders);
  const [orderedFeedsByFolder, setOrderedFeedsByFolder] = useState<Map<string | 'root', Feed[]>>(
    new Map()
  );
  const [dragging, setDragging] = useState<DragPayload | null>(null);
  const [dropTarget, setDropTarget] = useState<{ type: 'folder' | 'root'; id?: string } | null>(
    null
  );
  const [starredCount, setStarredCount] = useState<number>(0);
  const [todayCount, setTodayCount] = useState<number>(0);
  const [todayDigestMeta, setTodayDigestMeta] = useState<{
    date: string;
    generatedAt: number;
    count: number;
    unread: boolean;
  } | null>(null);
  const [showAddFolder, setShowAddFolder] = useState(false);
  const [addSubfolderParent, setAddSubfolderParent] = useState<string | undefined>(undefined);
  const [selectedFeedIds, setSelectedFeedIds] = useState<Set<string>>(() => new Set());
  const [selectedFolderIds, setSelectedFolderIds] = useState<Set<string>>(() => new Set());
  const [showMoveFeeds, setShowMoveFeeds] = useState(false);
  const [showBatchDelete, setShowBatchDelete] = useState(false);
  const [showUpdateOverview, setShowUpdateOverview] = useState(false);
  const [colorTarget, setColorTarget] = useState<{
    feedIds?: string[];
    folderIds?: string[];
    title: string;
    value?: string;
    textValue?: string;
  } | null>(null);
  const [latestTimes, setLatestTimes] = useState<Map<string, number>>(new Map());
  const [showAddFeed, setShowAddFeed] = useState(false);
  const [renameFolder, setRenameFolder] = useState<FolderType | null>(null);
  const [editingFeed, setEditingFeed] = useState<Feed | null>(null);
  const [showFilters, setShowFilters] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<
    { type: 'feed'; id: string; name: string } | { type: 'folder'; id: string; name: string } | null
  >(null);
  const droppedRef = useRef(false);
  const lastSelectionKeyRef = useRef<string | null>(null);
  const suppressClickRef = useRef(false);

  const showFeedIcons = settings?.showFeedIcons !== false;
  const experimentalSidebarTree = settings?.experimentalSidebarTree === true;
  const experimentalSidebarColors = settings?.experimentalSidebarColors === true;

  const rootFeeds = useMemo(
    () =>
      feeds
        .filter(f => !f.folderId)
        .sort((a, b) => (a.sortOrder ?? a.createdAt) - (b.sortOrder ?? b.createdAt)),
    [feeds]
  );
  const feedUnreadById = useMemo(
    () => new Map(feeds.map(feed => [feed.id, feed.unreadCount || 0])),
    [feeds]
  );

  // 侧栏按 parentId 组织成树，支持多层嵌套。
  const folderTree = useMemo(() => buildFolderTree(orderedFolders), [orderedFolders]);

  const feedsByFolderId = useMemo(() => {
    const map = new Map<string, Feed[]>();
    for (const feed of feeds) {
      if (feed.folderId) {
        const list = map.get(feed.folderId) || [];
        list.push(feed);
        map.set(feed.folderId, list);
      }
    }
    for (const list of map.values()) {
      list.sort((a, b) => (a.sortOrder ?? a.createdAt) - (b.sortOrder ?? b.createdAt));
    }
    return map;
  }, [feeds]);

  // 每个文件夹包含的全部订阅源（含子文件夹）；文件夹角标和批量操作都用它。
  const folderFeedIds = useMemo(() => {
    const result = new Map<string, string[]>();
    const visit = (node: FolderTreeNode): string[] => {
      const ids = (orderedFeedsByFolder.get(node.folder.id) ?? []).map(feed => feed.id);
      for (const child of node.children) ids.push(...visit(child));
      result.set(node.folder.id, ids);
      return ids;
    };
    for (const node of folderTree) visit(node);
    return result;
  }, [folderTree, orderedFeedsByFolder]);

  // 当前展开状态下侧栏的可见选择单元，Shift 连选按这个顺序取区间
  const selectableItems = useMemo(() => {
    const items: SelectableItem[] = [];
    const walk = (nodes: FolderTreeNode[]) => {
      for (const node of nodes) {
        items.push({
          key: `folder:${node.folder.id}`,
          feedIds: folderFeedIds.get(node.folder.id) ?? [],
          folderId: node.folder.id,
        });
        if (node.folder.isExpanded ?? true) {
          walk(node.children);
          for (const feed of orderedFeedsByFolder.get(node.folder.id) ?? []) {
            items.push({ key: `feed:${feed.id}`, feedIds: [feed.id] });
          }
        }
      }
    };
    walk(folderTree);
    for (const feed of rootFeeds) items.push({ key: `feed:${feed.id}`, feedIds: [feed.id] });
    return items;
  }, [folderTree, folderFeedIds, orderedFeedsByFolder, rootFeeds]);

  const feedFetchTimesKey = useMemo(
    () => feeds.map(feed => `${feed.id}:${feed.lastFetchTime}`).join('|'),
    [feeds]
  );
  useEffect(() => {
    let cancelled = false;
    getLatestArticleTimes()
      .then(map => {
        if (!cancelled) setLatestTimes(map);
      })
      .catch(error => console.error('Failed to load latest article times:', error));
    return () => {
      cancelled = true;
    };
  }, [feedFetchTimesKey]);

  useEffect(() => {
    setOrderedFolders(folders);
  }, [folders]);

  useEffect(() => {
    const next = new Map<string | 'root', Feed[]>();
    next.set('root', rootFeeds);
    for (const [folderId, list] of feedsByFolderId) {
      next.set(folderId, list);
    }
    setOrderedFeedsByFolder(next);
  }, [rootFeeds, feedsByFolderId]);

  useEffect(() => {
    let isMounted = true;
    const fetchCounts = async () => {
      try {
        const [starred, today] = await Promise.all([getStarredCount(), getTodayCount()]);
        if (isMounted) {
          setStarredCount(starred);
          setTodayCount(today);
        }
      } catch (error) {
        console.error('Failed to count smart views:', error);
      }
    };
    const fetchDigestMeta = async () => {
      try {
        const today = getLocalDateString();
        const digest = await getDigestByDate(today);
        if (!isMounted) return;
        if (digest && digest.items.length > 0) {
          const seenKey = `${digest.date}:${digest.generatedAt}`;
          const isSeen = readSeenDigestKey() === seenKey;
          setTodayDigestMeta({
            date: digest.date,
            generatedAt: digest.generatedAt,
            count: digest.items.length,
            unread: !isSeen,
          });
        } else {
          setTodayDigestMeta(null);
        }
      } catch (error) {
        console.error('Failed to inspect today digest:', error);
      }
    };
    void fetchCounts();
    void fetchDigestMeta();
    const unsubscribe = subscribeArticleUpdated(detail => {
      if (typeof detail.updates.isStarred === 'boolean') {
        void getStarredCount().then(count => isMounted && setStarredCount(count));
      }
    });
    const onMessage = (message: { type?: string }) => {
      if (message?.type === 'FEEDS_UPDATED') {
        void fetchCounts();
      } else if (message?.type === 'DIGEST_UPDATED') {
        void fetchDigestMeta();
      }
    };
    const onDigestEvent = () => {
      void fetchDigestMeta();
    };
    chrome.runtime?.onMessage?.addListener(onMessage);
    window.addEventListener('chrome-rss-digest-updated', onDigestEvent);
    window.addEventListener('chrome-rss-digest-viewed', onDigestEvent);
    return () => {
      isMounted = false;
      unsubscribe();
      chrome.runtime?.onMessage?.removeListener(onMessage);
      window.removeEventListener('chrome-rss-digest-updated', onDigestEvent);
      window.removeEventListener('chrome-rss-digest-viewed', onDigestEvent);
    };
  }, []);

  const totalUnread = useMemo(
    () => feeds.reduce((sum, feed) => sum + (feed.unreadCount || 0), 0),
    [feeds]
  );

  const isAllItemsSelected =
    !uiState.specialView &&
    uiState.filterBy === 'all' &&
    !uiState.selectedFeedId &&
    !uiState.selectedFolderId;
  const isTodaySelected =
    !uiState.specialView &&
    uiState.filterBy === 'today' &&
    !uiState.selectedFeedId &&
    !uiState.selectedFolderId;
  const isUnreadSelected =
    !uiState.specialView &&
    uiState.filterBy === 'unread' &&
    !uiState.selectedFeedId &&
    !uiState.selectedFolderId;
  const isStarredSelected =
    !uiState.specialView &&
    uiState.filterBy === 'starred' &&
    !uiState.selectedFeedId &&
    !uiState.selectedFolderId;
  const isDigestSelected = uiState.specialView === 'digest';

  const handleFeedClick = (feedId: string) => {
    // Preserve active 'unread' or 'all' preference instead of resetting to 'all'
    const nextFilter =
      uiState.specialView === 'digest' || uiState.filterBy === 'starred' || uiState.filterBy === 'today'
        ? settings?.defaultArticleFilter ?? 'all'
        : uiState.filterBy;
    setUIState({
      selectedFeedId: feedId,
      selectedFolderId: undefined,
      selectedArticleId: undefined,
      specialView: undefined,
      filterBy: nextFilter,
    });
  };

  const handleFolderClick = (folderId: string) => {
    const nextFilter =
      uiState.specialView === 'digest' || uiState.filterBy === 'starred' || uiState.filterBy === 'today'
        ? settings?.defaultArticleFilter ?? 'all'
        : uiState.filterBy;
    setUIState({
      selectedFolderId: folderId,
      selectedFeedId: undefined,
      selectedArticleId: undefined,
      specialView: undefined,
      filterBy: nextFilter,
    });
  };

  const clearFeedSelection = () => {
    setSelectedFeedIds(new Set());
    setSelectedFolderIds(new Set());
    lastSelectionKeyRef.current = null;
  };

  const applySelectionClick = (
    event: React.MouseEvent,
    key: string,
    feedIds: string[],
    folderIds: string[] = []
  ) => {
    const isToggle = event.ctrlKey || event.metaKey;
    const isRange = event.shiftKey;
    const anchor = lastSelectionKeyRef.current;
    const anchorItem = anchor ? selectableItems.find(item => item.key === anchor) : undefined;

    let rangeItems: SelectableItem[] | null = null;
    if (isRange && anchorItem) {
      const anchorIndex = selectableItems.findIndex(item => item.key === anchor);
      const currentIndex = selectableItems.findIndex(item => item.key === key);
      if (anchorIndex >= 0 && currentIndex >= 0) {
        const [start, end] =
          anchorIndex < currentIndex
            ? [anchorIndex, currentIndex]
            : [currentIndex, anchorIndex];
        rangeItems = selectableItems.slice(start, end + 1);
      }
    }

    setSelectedFeedIds(prev => {
      const next = new Set(prev);
      if (rangeItems) {
        if (!isToggle) next.clear();
        rangeItems.forEach(item => item.feedIds.forEach(id => next.add(id)));
        return next;
      }
      if (isToggle && prev.size === 0 && anchor && anchor !== key && anchorItem) {
        anchorItem.feedIds.forEach(id => next.add(id));
      }
      const allSelected = feedIds.length > 0 && feedIds.every(id => next.has(id));
      if (allSelected) feedIds.forEach(id => next.delete(id));
      else feedIds.forEach(id => next.add(id));
      return next;
    });

    setSelectedFolderIds(prev => {
      const next = new Set(prev);
      if (rangeItems) {
        if (!isToggle) next.clear();
        rangeItems.forEach(item => {
          if (item.folderId) next.add(item.folderId);
        });
        return next;
      }
      if (isToggle && prev.size === 0 && anchor && anchor !== key && anchorItem?.folderId) {
        next.add(anchorItem.folderId);
      }
      if (folderIds.length > 0) {
        const allSelected = folderIds.every(id => next.has(id));
        if (allSelected) folderIds.forEach(id => next.delete(id));
        else folderIds.forEach(id => next.add(id));
      }
      return next;
    });

    lastSelectionKeyRef.current = key;
  };

  const handleFeedClickWithSelection = (event: React.MouseEvent, feedId: string) => {
    const key = `feed:${feedId}`;
    if (!event.ctrlKey && !event.metaKey && !event.shiftKey) {
      clearFeedSelection();
      lastSelectionKeyRef.current = key;
      handleFeedClick(feedId);
      return;
    }
    applySelectionClick(event, key, [feedId]);
  };

  const handleFolderClickWithSelection = (
    event: React.MouseEvent,
    folderId: string,
    feedIds: string[]
  ) => {
    const key = `folder:${folderId}`;
    if (!event.ctrlKey && !event.metaKey && !event.shiftKey) {
      clearFeedSelection();
      lastSelectionKeyRef.current = key;
      handleFolderClick(folderId);
      return;
    }
    applySelectionClick(event, key, feedIds, [folderId]);
  };

  const openFeedColor = (feed: Feed) => {
    setColorTarget({
      feedIds: [feed.id],
      title: t('sidebar.setColorForFeed', { name: feed.title }),
      value: feed.color,
      textValue: feed.textColor,
    });
  };

  const openFolderColor = (folder: FolderType) => {
    setColorTarget({
      folderIds: [folder.id],
      title: t('sidebar.setColorForFolder', { name: folder.name }),
      value: folder.color,
      textValue: folder.textColor,
    });
  };

  const openSelectionColor = () => {
    setColorTarget({
      feedIds: Array.from(selectedFeedIds),
      folderIds: Array.from(selectedFolderIds),
      title: t('sidebar.setColorForSelection', {
        count: selectedFeedIds.size + selectedFolderIds.size,
      }),
    });
  };

  const applyColor = async (color?: string, textColor?: string) => {
    if (!colorTarget) return;
    for (const feedId of colorTarget.feedIds ?? []) {
      await db.feeds.update(feedId, { color, textColor, updatedAt: Date.now() });
    }
    for (const folderId of colorTarget.folderIds ?? []) {
      await db.folders.update(folderId, { color, textColor, updatedAt: Date.now() });
    }
    setColorTarget(null);
    await loadFeeds();
    await loadFolders();
  };

  const handleRefreshSelected = () => {
    if (selectedFeedIds.size === 0) return;
    chrome.runtime?.sendMessage(
      { type: 'UPDATE_FEEDS', feedIds: Array.from(selectedFeedIds) },
      (response?: { success?: boolean; error?: string }) => {
        if (chrome.runtime.lastError) {
          console.error('Failed to refresh selected feeds:', chrome.runtime.lastError.message);
          showToast({ title: t('toolbar.refreshFailed'), variant: 'error' });
          return;
        }
        if (response && !response.success) {
          console.error('Failed to refresh selected feeds:', response.error);
          showToast({ title: t('toolbar.refreshFailed'), variant: 'error' });
          return;
        }
        showToast({ title: t('toolbar.refreshCompleted'), variant: 'success' });
        void loadFeeds();
      }
    );
  };

  const handleDeleteSelected = async () => {
    if (selectedFeedIds.size === 0) {
      setShowBatchDelete(false);
      return;
    }
    for (const feedId of Array.from(selectedFeedIds)) {
      await deleteFeed(feedId);
    }
    setShowBatchDelete(false);
    clearFeedSelection();
    await loadFeeds();
    await updateUnreadBadge();
  };

  const handleToggleFolderExpand = async (folder: FolderType) => {
    await updateFolder(folder.id, { isExpanded: !folder.isExpanded });
  };

  const selectSmartView = (filterBy: 'all' | 'today' | 'unread' | 'starred') => {
    setUIState({
      selectedFeedId: undefined,
      selectedFolderId: undefined,
      selectedArticleId: undefined,
      filterBy,
      specialView: undefined,
    });
  };

  const handleDigestClick = () => {
    if (todayDigestMeta) {
      writeSeenDigestKey(`${todayDigestMeta.date}:${todayDigestMeta.generatedAt}`);
      setTodayDigestMeta(prev => (prev ? { ...prev, unread: false } : prev));
      window.dispatchEvent(new CustomEvent('chrome-rss-digest-viewed'));
    }
    setUIState({
      selectedFeedId: undefined,
      selectedFolderId: undefined,
      selectedArticleId: undefined,
      specialView: 'digest',
    });
  };

  const handleRefreshSingleFeed = (feed: Feed) => {
    chrome.runtime?.sendMessage({ type: 'UPDATE_FEED', feedId: feed.id }, () => {
      void loadFeeds();
      showToast({ title: `${t('sidebar.feedRefreshed')} · ${feed.title}`, variant: 'success' });
    });
  };

  const handleRefreshFolder = (folder: FolderType) => {
    chrome.runtime?.sendMessage({ type: 'UPDATE_FOLDER_FEEDS', folderId: folder.id }, () => {
      void loadFeeds();
      showToast({ title: `${t('sidebar.folderRefreshed')} · ${folder.name}`, variant: 'success' });
    });
  };

  const handleMarkScopeRead = async (scope: { feedId?: string; folderId?: string }) => {
    const { changedIds, feedUnreadCounts } = await markScopeArticlesReadStatus(
      { ...scope, filterBy: 'all' },
      true
    );
    if (changedIds.length === 0) return;

    feedUnreadCounts.forEach((count, feedId) => updateFeedLocal(feedId, { unreadCount: count }));
    await updateUnreadBadge();
    window.dispatchEvent(new CustomEvent('chrome-rss-reload-list'));

    showToast({
      title: t('articleList.markedReadToast', { count: changedIds.length }),
      variant: 'success',
      action: {
        label: t('common.undo'),
        onClick: async () => {
          const restored = await restoreArticlesReadStatus(changedIds, false);
          restored.forEach((count, feedId) => updateFeedLocal(feedId, { unreadCount: count }));
          await updateUnreadBadge();
          window.dispatchEvent(new CustomEvent('chrome-rss-reload-list'));
          showToast({ title: t('articleList.restoredToast') });
        },
      },
    });
  };

  const handleConfirmDelete = async () => {
    if (!pendingDelete) return;
    const target = pendingDelete;
    setPendingDelete(null);

    try {
      if (target.type === 'feed') {
        await deleteFeed(target.id);
        if (uiState.selectedFeedId === target.id) {
          setUIState({ selectedFeedId: undefined, selectedArticleId: undefined });
        }
        await loadFeeds();
        await updateUnreadBadge();
      } else {
        await deleteFolder(target.id);
        if (uiState.selectedFolderId === target.id) {
          setUIState({ selectedFolderId: undefined, selectedArticleId: undefined });
        }
        await loadFeeds();
        await loadFolders();
      }
    } catch (error) {
      console.error('Delete failed:', error);
      showToast({
        title: target.type === 'feed' ? t('sidebar.deleteFeedFailed') : t('sidebar.deleteFolderFailed'),
        variant: 'error',
      });
    }
  };

  const handleDragStart = (e: React.DragEvent, payload: DragPayload) => {
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('application/json', JSON.stringify(payload));
    e.dataTransfer.setData('text/plain', payload.id);
    setDragging(payload);
  };

  const handleDragOver = (e: React.DragEvent, target: { type: 'folder' | 'root' | 'feed'; id?: string }) => {
    e.preventDefault();
    e.stopPropagation();
    if (!dragging) return;

    if (dragging.type === 'folder') {
      if (target.type === 'folder' && target.id) {
        setDropTarget({ type: 'folder', id: target.id });
      } else if (target.type === 'root') {
        setDropTarget({ type: 'root' });
      }
      return;
    }

    if (target.type === 'folder' && target.id) {
      setDropTarget({ type: 'folder', id: target.id });
    } else if (target.type === 'root') {
      setDropTarget({ type: 'root' });
    } else if (target.type === 'feed' && target.id && dragging.id !== target.id) {
      setDropTarget(null);
      const sourceFeed = feeds.find(f => f.id === dragging.id);
      const targetFeed = feeds.find(f => f.id === target.id);
      if (!sourceFeed || !targetFeed) return;
      const sameFolder = (sourceFeed.folderId ?? 'root') === (targetFeed.folderId ?? 'root');
      if (sameFolder) {
        const list = orderedFeedsByFolder.get(sourceFeed.folderId ?? 'root') ?? [];
        const srcIdx = list.findIndex(f => f.id === dragging.id);
        const tgtIdx = list.findIndex(f => f.id === target.id);
        if (srcIdx === -1 || tgtIdx === -1) return;
        const next = [...list];
        const [moved] = next.splice(srcIdx, 1);
        next.splice(tgtIdx, 0, moved);
        const key = sourceFeed.folderId ?? 'root';
        setOrderedFeedsByFolder(prev => new Map(prev).set(key, next));
      }
    }
  };

  const handleDragLeave = () => setDropTarget(null);

  const handleDrop = async (e: React.DragEvent, target: { type: 'folder' | 'root'; id?: string }) => {
    e.preventDefault();
    e.stopPropagation();
    setDropTarget(null);
    droppedRef.current = true;

    let payload: DragPayload | null = null;
    try {
      const raw = e.dataTransfer.getData('application/json');
      if (raw) payload = JSON.parse(raw) as DragPayload;
    } catch {
      const id = e.dataTransfer.getData('text/plain');
      if (id) payload = { type: 'feed', id };
    }

    if (!payload) {
      setDragging(null);
      return;
    }

    if (payload.type === 'feed') {
      const feedIds = payload.feedIds?.length ? payload.feedIds : [payload.id];
      if (target.type === 'folder' && target.id) {
        for (const feedId of feedIds) await moveFeedToFolder(feedId, target.id);
      } else if (target.type === 'root') {
        for (const feedId of feedIds) await moveFeedToFolder(feedId, undefined);
      }
      if (feedIds.length > 1) clearFeedSelection();
    } else if (payload.type === 'folder' && target.type === 'folder' && target.id) {
      // 拖到另一个文件夹上 = 成为它的子文件夹；禁止拖进自身或自己的子孙下
      const descendants = collectDescendantFolderIds(orderedFolders, payload.id);
      if (descendants.has(target.id)) {
        setDragging(null);
        return;
      }
      await updateFolder(payload.id, { parentId: target.id });
      await loadFolders();
    } else if (payload.type === 'folder' && target.type === 'root') {
      // 拖到根区域 = 移出父级，回到最外层
      await updateFolder(payload.id, { parentId: undefined });
      await loadFolders();
    }

    setDragging(null);
  };

  const handleDragEnd = async () => {
    if (droppedRef.current) {
      droppedRef.current = false;
      setDragging(null);
      return;
    }

    if (!dragging || dragging.type !== 'feed') {
      setDragging(null);
      return;
    }

    const feed = feeds.find(f => f.id === dragging.id);
    if (!feed) {
      setDragging(null);
      return;
    }

    const key = feed.folderId ?? 'root';
    const currentList = orderedFeedsByFolder.get(key);
    if (currentList && currentList.length > 0) {
      const updates = currentList.map((f, i) => ({ id: f.id, sortOrder: i + 1 }));
      await updateFeedSortOrders(updates);
      await loadFeeds();
    }

    setDragging(null);
  };

  const renderFeedItem = (feed: Feed, indent = false) => {
    const isSelected = uiState.selectedFeedId === feed.id && !uiState.specialView;
    const hasError = feed.lastFetchStatus === 'error';
    const errorTooltip = hasError
      ? `${t('sidebar.fetchErrorPrefix')}${feed.lastFetchError || 'Unknown error'}`
      : undefined;
    const updateHint = t('feedUpdate.hoverHint', {
      time: latestTimes.has(feed.id)
        ? formatFeedUpdateAge(latestTimes.get(feed.id), t)
        : t('feedUpdate.never'),
    });

    return (
      <ContextMenu
        key={feed.id}
        items={[
          {
            label: t('sidebar.refreshFeed'),
            icon: <RefreshCw className="w-3.5 h-3.5" />,
            onClick: () => handleRefreshSingleFeed(feed),
          },
          {
            label: t('sidebar.markFeedRead'),
            icon: <CheckCheck className="w-3.5 h-3.5" />,
            onClick: () => void handleMarkScopeRead({ feedId: feed.id }),
            disabled: (feed.unreadCount ?? 0) === 0,
          },
          ...(experimentalSidebarColors
            ? [
                {
                  label: t('sidebar.setColor'),
                  icon: <Palette className="w-3.5 h-3.5" />,
                  onClick: () => openFeedColor(feed),
                },
              ]
            : []),
          {
            label: t('sidebar.edit'),
            icon: <Pencil className="w-3.5 h-3.5" />,
            onClick: () => setEditingFeed(feed),
            dividerBefore: true,
          },
          {
            label: t('sidebar.deleteFeed'),
            icon: <Trash2 className="w-3.5 h-3.5" />,
            onClick: () => setPendingDelete({ type: 'feed', id: feed.id, name: feed.title }),
            variant: 'destructive',
          },
        ]}
      >
        <button
          type="button"
          draggable
          onDragStart={e =>
            handleDragStart(e, {
              type: 'feed',
              id: feed.id,
              feedIds: selectedFeedIds.has(feed.id)
                ? Array.from(selectedFeedIds)
                : [feed.id],
            })
          }
          onDragOver={e => handleDragOver(e, { type: 'feed', id: feed.id })}
          onDragEnd={handleDragEnd}
          onDrop={e => e.preventDefault()}
          onMouseDown={event => {
            if (event.shiftKey || event.ctrlKey || event.metaKey) {
              suppressClickRef.current = true;
              window.setTimeout(() => {
                suppressClickRef.current = false;
              }, 1000);
              handleFeedClickWithSelection(event, feed.id);
            }
          }}
          onClick={event => {
            if (suppressClickRef.current) {
              suppressClickRef.current = false;
              return;
            }
            handleFeedClickWithSelection(event, feed.id);
          }}
          title={updateHint || errorTooltip || feed.title}
          style={
            feed.color
              ? {
                  backgroundColor: feed.color,
                  color: feed.textColor || readableTextColor(feed.color),
                }
              : undefined
          }
          className={cn(
            'w-full max-w-full min-w-0 flex items-center gap-2 rounded-md transition-colors',
            experimentalSidebarTree
              ? cn('min-h-[30px] py-1 text-xs', indent ? 'pl-8 pr-3' : 'px-3 pr-8')
              : cn('px-2.5 py-1.5 text-[13px]', indent && 'pl-7'),
            isSelected
              ? 'bg-editorial-accent-soft text-editorial-accent font-medium'
              : cn(
                  'text-ink-secondary hover:text-ink-primary',
                  !experimentalSidebarTree && 'hover:bg-surface-hover'
                ),
            experimentalSidebarTree &&
              !isSelected &&
              'sidebar-tree-feed rounded-md',
            selectedFeedIds.has(feed.id) &&
              'sidebar-multi-select',
            dragging?.type === 'feed' && dragging.id === feed.id && 'opacity-50'
          )}
        >
          {showFeedIcons && (
            <FeedIcon
              favicon={feed.favicon}
              title={feed.title}
              size="sm"
              showErrorDot={hasError}
              errorTooltip={errorTooltip}
            />
          )}
          <span className="min-w-0 flex-1 text-left truncate">{feed.title}</span>
          <CountBadge count={feed.unreadCount ?? 0} active={isSelected} />
        </button>
      </ContextMenu>
    );
  };

  const renderFolder = (node: FolderTreeNode, depth = 0) => {
    const { folder } = node;
    const folderFeeds = orderedFeedsByFolder.get(folder.id) ?? [];
    const folderUnread = (folderFeedIds.get(folder.id) ?? []).reduce(
      (sum, feedId) => sum + (feedUnreadById.get(feedId) || 0),
      0
    );
    const isExpanded = folder.isExpanded ?? true;
    const isSelected = uiState.selectedFolderId === folder.id && !uiState.specialView;
    const isDropTarget = dropTarget?.type === 'folder' && dropTarget.id === folder.id;
    const indentStyle = depth === 0
      ? undefined
      : experimentalSidebarTree
        ? {
            marginLeft: `${FOLDER_INDENT}px`,
            width: `calc(100% - ${FOLDER_INDENT}px)`,
          }
        : {
            marginLeft: `${depth * 14}px`,
            width: `calc(100% - ${depth * 14}px)`,
          };
    const childItems: Array<
      | { type: 'folder'; node: FolderTreeNode }
      | { type: 'feed'; feed: Feed }
    > = [
      ...node.children.map(child => ({ type: 'folder' as const, node: child })),
      ...folderFeeds.map(feed => ({ type: 'feed' as const, feed })),
    ];
    const folderTint = FOLDER_DEPTH_TINTS[Math.min(depth, FOLDER_DEPTH_TINTS.length - 1)];
    return (
      <div key={folder.id} style={indentStyle} className="w-full max-w-full overflow-hidden">
        <ContextMenu
          items={[
            {
              label: t('sidebar.addSubfolder'),
              icon: <FolderPlus className="w-3.5 h-3.5" />,
              onClick: () => {
                setAddSubfolderParent(folder.id);
                setShowAddFolder(true);
              },
            },
            {
              label: t('sidebar.refreshFolderFeeds'),
              icon: <RefreshCw className="w-3.5 h-3.5" />,
              onClick: () => handleRefreshFolder(folder),
            },
            {
              label: t('sidebar.markFolderRead'),
              icon: <CheckCheck className="w-3.5 h-3.5" />,
              onClick: () => void handleMarkScopeRead({ folderId: folder.id }),
              disabled: folderUnread === 0,
            },
            ...(experimentalSidebarColors
              ? [
                  {
                    label: t('sidebar.setColor'),
                    icon: <Palette className="w-3.5 h-3.5" />,
                    onClick: () => openFolderColor(folder),
                    dividerBefore: true,
                  },
                ]
              : []),
            {
              label: t('sidebar.editInfo'),
              icon: <Pencil className="w-3.5 h-3.5" />,
              onClick: () => setRenameFolder(folder),
            },
            {
              label: t('sidebar.deleteFolder'),
              icon: <Trash2 className="w-3.5 h-3.5" />,
              onClick: () => setPendingDelete({ type: 'folder', id: folder.id, name: folder.name }),
              variant: 'destructive',
            },
          ]}
        >
          <div
            draggable
            onDragStart={e => handleDragStart(e, { type: 'folder', id: folder.id })}
            onDragOver={e => handleDragOver(e, { type: 'folder', id: folder.id })}
            onDragLeave={handleDragLeave}
            onDrop={e => handleDrop(e, { type: 'folder', id: folder.id })}
            onDragEnd={() => dragging?.type === 'folder' && setDragging(null)}
            style={
              folder.color
                ? {
                    backgroundColor: folder.color,
                    color: folder.textColor || readableTextColor(folder.color),
                  }
                : undefined
            }
            className={cn(
              'flex w-full max-w-full min-w-0 items-center overflow-hidden rounded-md transition-colors',
              experimentalSidebarTree ? 'min-h-9 gap-1 text-sm font-semibold' : 'text-[13px]',
              isSelected
                ? 'bg-editorial-accent-soft text-editorial-accent font-medium'
                : cn('text-ink-primary', !experimentalSidebarTree && 'hover:bg-surface-hover'),
              experimentalSidebarTree && !isSelected && cn('sidebar-tree-folder', folderTint),
              selectedFolderIds.has(folder.id) &&
                'sidebar-multi-select',
              isDropTarget && 'sidebar-drop-target'
            )}
          >
            <button
              type="button"
              aria-label={isExpanded ? 'Collapse folder' : 'Expand folder'}
              onClick={e => {
                e.stopPropagation();
                void handleToggleFolderExpand(folder);
              }}
              className={cn(
                'text-ink-muted hover:text-ink-primary',
                experimentalSidebarTree
                  ? 'flex w-6 items-center justify-center self-stretch rounded-l-md p-1 hover:bg-surface-hover'
                  : 'rounded p-1.5'
              )}
            >
              {isExpanded ? (
                <ChevronDown className={experimentalSidebarTree ? 'h-4 w-4' : 'h-3.5 w-3.5'} />
              ) : (
                <ChevronRight className={experimentalSidebarTree ? 'h-4 w-4' : 'h-3.5 w-3.5'} />
              )}
            </button>
            <button
              type="button"
              onMouseDown={event => {
                if (event.shiftKey || event.ctrlKey || event.metaKey) {
                  suppressClickRef.current = true;
                  window.setTimeout(() => {
                    suppressClickRef.current = false;
                  }, 1000);
                  handleFolderClickWithSelection(
                    event,
                    folder.id,
                    folderFeedIds.get(folder.id) ?? []
                  );
                }
              }}
              onClick={event => {
                if (suppressClickRef.current) {
                  suppressClickRef.current = false;
                  return;
                }
                handleFolderClickWithSelection(
                  event,
                  folder.id,
                  folderFeedIds.get(folder.id) ?? []
                );
              }}
              className={cn(
                'flex-1 min-w-0 flex items-center gap-2 text-left',
                experimentalSidebarTree ? 'min-h-9 py-1.5 pl-1 pr-3' : 'py-1.5 pr-2.5'
              )}
            >
              <Folder
                className={cn(
                  'flex-shrink-0 opacity-75',
                  experimentalSidebarTree ? 'h-4 w-4' : 'h-3.5 w-3.5'
                )}
              />
              <span className="min-w-0 flex-1 truncate">{folder.name}</span>
              <CountBadge count={folderUnread} active={isSelected} />
            </button>
          </div>
        </ContextMenu>
        {isExpanded && (
          experimentalSidebarTree ? (
            <div className="relative w-full max-w-full overflow-hidden space-y-0">
              {childItems.map((item, index) => {
              const isLast = index === childItems.length - 1;
              // 文件夹行 36px、订阅源行 30px；分支落在各自行的垂直中心
              const rowMid = item.type === 'folder' ? 18 : 15;
              const previousItem = index > 0 ? childItems[index - 1] : null;
              // 组与组之间留 8px，同一组内的订阅源之间留 4px
              const itemPad =
                index === 0 || item.type === 'folder' || previousItem?.type === 'folder'
                  ? 8
                  : 4;

              return (
                <div
                  key={item.type === 'folder' ? item.node.folder.id : item.feed.id}
                  className="relative"
                  style={itemPad ? { paddingTop: `${itemPad}px` } : undefined}
                >
                  {/* 竖线从父级下箭头位置往下走；最后一项只画到自身中线，避免小尾巴 */}
                  <span
                    aria-hidden="true"
                    className="sidebar-tree-branch pointer-events-none absolute left-3 top-0 w-0.5"
                    style={isLast ? { height: `${itemPad + rowMid}px` } : { bottom: 0 }}
                  />
                  <span
                    aria-hidden="true"
                    className="sidebar-tree-branch pointer-events-none absolute left-3 h-0.5 w-2"
                    style={{ top: `${itemPad + rowMid}px` }}
                  />
                  {item.type === 'folder' ? (
                    renderFolder(item.node, depth + 1)
                  ) : (
                    <div className="ml-5">{renderFeedItem(item.feed, true)}</div>
                  )}
                </div>
              );
              })}
            </div>
          ) : (
            <div className="mt-0.5 space-y-0.5">
              {node.children.map(child => renderFolder(child, depth + 1))}
              {folderFeeds.map(feed => renderFeedItem(feed, true))}
            </div>
          )
        )}
      </div>
    );
  };

  const navItemClass = (active: boolean) =>
    cn(
      'w-full max-w-full min-w-0 flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-[13px] transition-colors',
      active
        ? 'bg-editorial-accent-soft text-editorial-accent font-medium'
        : 'text-ink-secondary hover:bg-surface-hover hover:text-ink-primary'
    );

  return (
    <div className="sidebar-tree-focus h-full w-full max-w-full min-w-0 overflow-hidden flex flex-col">
      <div className="px-3 py-2.5 border-b border-hairline flex items-center justify-between">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
          {t('sidebar.feeds')}
        </span>
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={() => {
              void loadFilters();
              setShowFilters(true);
            }}
            className="p-1 rounded-md text-ink-muted hover:bg-surface-hover hover:text-ink-primary transition-colors"
            title={t('sidebar.filterRules')}
          >
            <Filter className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setShowUpdateOverview(true)}
            className="p-1 rounded-md text-ink-muted hover:bg-surface-hover hover:text-ink-primary transition-colors"
            title={t('sidebar.updateOverview')}
            aria-label={t('sidebar.updateOverview')}
          >
            <History className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setShowAddFeed(true)}
            className="p-1 rounded-md text-ink-muted hover:bg-surface-hover hover:text-ink-primary transition-colors"
            title={t('sidebar.addFeed')}
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => {
              setAddSubfolderParent(undefined);
              setShowAddFolder(true);
            }}
            className="p-1 rounded-md text-ink-muted hover:bg-surface-hover hover:text-ink-primary transition-colors"
            title={t('sidebar.addFolder')}
          >
            <FolderPlus className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      <div className="w-full min-w-0 flex-1 overflow-y-auto overflow-x-hidden editorial-scroll">
        <div className="w-full space-y-4 p-2">
          <nav className="space-y-0.5" aria-label="Smart views">
            <button type="button" onClick={() => selectSmartView('all')} className={navItemClass(isAllItemsSelected)}>
              <Rss className="w-4 h-4 flex-shrink-0 opacity-80" />
              <span className="min-w-0 flex-1 text-left truncate">{t('sidebar.allItems')}</span>
            </button>

            <button type="button" onClick={() => selectSmartView('today')} className={navItemClass(isTodaySelected)}>
              <CalendarDays className="w-4 h-4 flex-shrink-0 opacity-80" />
              <span className="min-w-0 flex-1 text-left truncate">{t('sidebar.today')}</span>
              <CountBadge count={todayCount} active={isTodaySelected} />
            </button>

            <button type="button" onClick={() => selectSmartView('unread')} className={navItemClass(isUnreadSelected)}>
              <Mail className="w-4 h-4 flex-shrink-0 opacity-80" />
              <span className="min-w-0 flex-1 text-left truncate">{t('sidebar.myUnread')}</span>
              <CountBadge count={totalUnread} active={isUnreadSelected} />
            </button>

            <button type="button" onClick={() => selectSmartView('starred')} className={navItemClass(isStarredSelected)}>
              <Star className="w-4 h-4 flex-shrink-0 opacity-80" />
              <span className="min-w-0 flex-1 text-left truncate">{t('sidebar.myStarred')}</span>
              <CountBadge count={starredCount} active={isStarredSelected} />
            </button>

            {!settings?.disableDailyDigest && (
              <button
                type="button"
                onClick={handleDigestClick}
                title={todayDigestMeta?.unread ? '今日简报已生成' : undefined}
                className={navItemClass(isDigestSelected)}
              >
                <Newspaper className="w-4 h-4 flex-shrink-0 opacity-80" />
                <span className="min-w-0 flex-1 text-left truncate">{t('sidebar.dailyDigest')}</span>
                {todayDigestMeta && (
                  todayDigestMeta.unread && !isDigestSelected ? (
                    <span className="inline-flex items-center gap-1 flex-shrink-0">
                      <span
                        aria-label="今日简报未读"
                        className="h-1.5 w-1.5 rounded-full bg-editorial-accent"
                      />
                      <span className="tabular-nums inline-flex min-w-[20px] justify-center rounded-full bg-editorial-accent-soft px-1.5 py-0.5 text-[11px] font-medium text-editorial-accent">
                        {todayDigestMeta.count}
                      </span>
                    </span>
                  ) : (
                    <CountBadge count={todayDigestMeta.count} active={isDigestSelected} />
                  )
                )}
              </button>
            )}
          </nav>

          <div className="border-t border-hairline pt-3 space-y-1">
            {folderTree.map(node => renderFolder(node))}

            {dragging && (
              <div
                onDragOver={e => handleDragOver(e, { type: 'root' })}
                onDragLeave={handleDragLeave}
                onDrop={e => handleDrop(e, { type: 'root' })}
                className={cn(
                  'rounded-lg border border-dashed py-2 px-2.5 text-xs text-ink-muted text-center transition-colors',
                  dropTarget?.type === 'root'
                    ? 'border-editorial-accent bg-editorial-accent-soft text-editorial-accent'
                    : 'border-hairline-strong'
                )}
              >
                {t('sidebar.dropToUncategorized')}
              </div>
            )}

            {rootFeeds.length > 0 && orderedFolders.length > 0 && (
              <div className="px-2.5 pt-2 pb-0.5 text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
                {t('sidebar.uncategorized')}
              </div>
            )}

            <div className="space-y-0.5">
              {rootFeeds.map(feed => renderFeedItem(feed))}
            </div>
          </div>
        </div>
      </div>

      {selectedFeedIds.size + selectedFolderIds.size > 1 && (
        <div className="flex flex-wrap items-center gap-2 border-t border-hairline bg-surface-rail/80 p-2">
          <span className="shrink-0 text-xs text-ink-muted">
            {t('sidebar.selectedCount', {
              count: selectedFeedIds.size + selectedFolderIds.size,
            })}
          </span>
          <div className="ml-auto flex items-center gap-1">
            <Button
              variant="ghost"
              size="sm"
              className="px-2"
              onClick={handleRefreshSelected}
              title={t('sidebar.refreshSelected')}
              aria-label={t('sidebar.refreshSelected')}
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </Button>
            {experimentalSidebarColors && (
              <Button
                variant="ghost"
                size="sm"
                className="px-2"
                onClick={openSelectionColor}
                title={t('sidebar.setColor')}
                aria-label={t('sidebar.setColor')}
              >
                <Palette className="h-3.5 w-3.5" />
              </Button>
            )}
            <Button
              variant="ghost"
              size="sm"
              className="px-2"
              onClick={() => setShowMoveFeeds(true)}
              title={t('sidebar.moveSelected')}
              aria-label={t('sidebar.moveSelected')}
            >
              <Folder className="h-3.5 w-3.5" />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="px-2 text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-900/20"
              onClick={() => setShowBatchDelete(true)}
              title={t('sidebar.deleteSelected')}
              aria-label={t('sidebar.deleteSelected')}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="px-2 text-xs text-ink-muted"
              onClick={clearFeedSelection}
            >
              {t('sidebar.clearSelection')}
            </Button>
          </div>
        </div>
      )}

      <AddFolderDialog
        open={showAddFolder}
        onOpenChange={open => {
          setShowAddFolder(open);
          if (!open) setAddSubfolderParent(undefined);
        }}
        onFolderAdded={loadFolders}
        defaultParentId={addSubfolderParent}
      />
      <AddFeedDialog open={showAddFeed} onOpenChange={setShowAddFeed} onFeedAdded={loadFeeds} />
      <FolderRenameDialog
        open={!!renameFolder}
        onOpenChange={open => !open && setRenameFolder(null)}
        folder={renameFolder}
        onRenamed={() => setRenameFolder(null)}
      />
      <EditFeedDialog
        open={!!editingFeed}
        onOpenChange={open => !open && setEditingFeed(null)}
        feed={editingFeed}
        onSaved={() => {
          setEditingFeed(null);
          void loadFeeds();
        }}
      />
      <MoveFeedsDialog
        open={showMoveFeeds}
        onOpenChange={setShowMoveFeeds}
        feedIds={Array.from(selectedFeedIds)}
        onMoved={() => {
          clearFeedSelection();
          void loadFeeds();
        }}
      />
      <ColorPickerDialog
        open={!!colorTarget}
        onOpenChange={open => !open && setColorTarget(null)}
        title={colorTarget?.title ?? t('sidebar.setColor')}
        value={colorTarget?.value}
        textValue={colorTarget?.textValue}
        onSelect={(color, textColor) => void applyColor(color, textColor)}
      />
      <FeedUpdateOverviewDialog
        open={showUpdateOverview}
        onOpenChange={setShowUpdateOverview}
      />

      {/* Accessible Radix Dialog for Filter Rules */}
      <Dialog.Root open={showFilters} onOpenChange={setShowFilters}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[2px]" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-full max-w-lg max-h-[80vh] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl border border-hairline-strong bg-surface-elevated p-6 shadow-2xl editorial-scroll focus:outline-none">
            <div className="flex items-center justify-between mb-4 pb-3 border-b border-hairline">
              <Dialog.Title className="text-base font-semibold text-ink-primary">
                {t('sidebar.filterRules')}
              </Dialog.Title>
              <Dialog.Close asChild>
                <button
                  type="button"
                  aria-label={t('common.close')}
                  className="rounded-lg p-1 text-ink-muted hover:bg-surface-hover hover:text-ink-primary"
                >
                  <X className="h-4 w-4" />
                </button>
              </Dialog.Close>
            </div>
            <Dialog.Description className="sr-only">{t('sidebar.filterRules')}</Dialog.Description>
            <FilterList
              filters={filters}
              feedOptions={feeds.map(f => ({ id: f.id, title: f.title }))}
              onAdd={addFilter}
              onUpdate={updateFilter}
              onDelete={removeFilter}
              onToggle={(id, enabled) => updateFilter(id, { enabled })}
            />
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <ConfirmDialog
        open={showBatchDelete}
        onOpenChange={setShowBatchDelete}
        title={t('sidebar.deleteSelected')}
        description={t('sidebar.confirmDeleteFeeds', { count: selectedFeedIds.size })}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        destructive
        onConfirm={handleDeleteSelected}
      />

      <ConfirmDialog
        open={!!pendingDelete}
        onOpenChange={open => !open && setPendingDelete(null)}
        title={pendingDelete?.type === 'feed' ? t('sidebar.deleteFeed') : t('sidebar.deleteFolder')}
        description={
          pendingDelete?.type === 'feed'
            ? t('sidebar.confirmDeleteFeed')
            : t('sidebar.confirmDeleteFolder')
        }
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        destructive
        onConfirm={handleConfirmDelete}
      />
    </div>
  );
};
