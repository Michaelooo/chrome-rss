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
  MailOpen,
  CalendarDays,
  RefreshCw,
  CheckCheck,
  History,
  X,
  Undo2,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ContextMenu, type ContextMenuItem } from '@/components/ui/ContextMenu';
import { FeedIcon } from '@/components/ui/FeedIcon';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { showToast } from '@/components/ui/Toast';
import { Button } from '@/components/ui/Button';
import { QuickTipProvider, ToolButton } from '@/components/ui/QuickTip';
import { useAppStore } from '@/store';
import { cn, getLocalDateString } from '@/lib/utils';
import type { Feed, Folder as FolderType } from '@/types';
import {
  moveFolder,
  updateFeedSortOrders,
  deleteFeed,
  deleteFeeds,
  deleteFolders,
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
import { FeedUpdateOverviewDialog } from '@/components/feed/FeedUpdateOverviewDialog';
import { FilterList } from '@/components/filter/FilterList';
import {
  buildFolderTree,
  type FolderTreeNode,
} from '@/lib/utils/folder-tree';

type FolderDropPosition = 'before' | 'inside' | 'after';

function folderDropPosition(event: React.DragEvent): FolderDropPosition {
  const { top, height } = event.currentTarget.getBoundingClientRect();
  const offset = (event.clientY - top) / height;
  if (offset < 0.25) return 'before';
  if (offset > 0.75) return 'after';
  return 'inside';
}

type DragPayload =
  | { type: 'feed'; id: string; feedIds?: string[] }
  | { type: 'folder'; id: string };
type SelectableItem = { type: 'feed' | 'folder'; id: string; key: string };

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

function UnreadActionBadge({
  count,
  active = false,
  onMarkAllRead,
  onMarkAllUnread,
}: {
  count: number;
  active?: boolean;
  onMarkAllRead: () => Promise<(() => Promise<void>) | undefined>;
  onMarkAllUnread: () => Promise<(() => Promise<void>) | undefined>;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [undo, setUndo] = useState<(() => Promise<void>) | null>(null);
  const timerRef = useRef<number | null>(null);

  useEffect(() => () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
  }, []);

  const run = async (action: () => Promise<(() => Promise<void>) | undefined>) => {
    if (busy || undo) return;
    setBusy(true);
    try {
      const undoAction = await action();
      if (!undoAction) return;
      setUndo(() => undoAction);
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => {
        setUndo(null);
        timerRef.current = null;
      }, 3000);
    } finally {
      setBusy(false);
    }
  };

  const handleUndo = async () => {
    const action = undo;
    setUndo(null);
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (action) await action();
  };

  return (
    <span className="group/unread relative flex h-6 w-6 flex-shrink-0 items-center justify-center">
      {undo ? (
        <button
          type="button"
          onClick={event => {
            event.stopPropagation();
            void handleUndo();
          }}
          title={t('common.undo')}
          aria-label={t('common.undo')}
          className="absolute inset-0 flex items-center justify-center rounded-full text-editorial-accent transition-colors hover:bg-surface-hover"
        >
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            fill="none"
            className="undo-countdown-ring pointer-events-none absolute inset-0 h-6 w-6 -rotate-90"
          >
            <circle
              cx="12"
              cy="12"
              r="10"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              pathLength={100}
              strokeDasharray="100"
              strokeDashoffset="0"
            />
          </svg>
          <Undo2 className="relative h-4 w-4" />
        </button>
      ) : count > 0 ? (
        <>
          <span className="group-hover/unread:hidden">
            <CountBadge count={count} active={active} />
          </span>
          <button
            type="button"
            onClick={event => {
              event.stopPropagation();
              void run(onMarkAllRead);
            }}
            disabled={busy}
            title={t('sidebar.markAllRead')}
            aria-label={t('sidebar.markAllRead')}
            className="absolute inset-0 flex items-center justify-center rounded-full opacity-0 transition-opacity group-hover/unread:opacity-100 pointer-events-none group-hover/unread:pointer-events-auto disabled:opacity-50"
          >
            <Mail className="h-4 w-4 text-editorial-accent" />
          </button>
        </>
      ) : (
        <button
          type="button"
          onClick={event => {
            event.stopPropagation();
            void run(onMarkAllUnread);
          }}
          disabled={busy}
          title={t('sidebar.markAllUnread')}
          aria-label={t('sidebar.markAllUnread')}
          className="absolute inset-0 flex items-center justify-center rounded-full opacity-0 transition-opacity group-hover/unread:opacity-100 pointer-events-none group-hover/unread:pointer-events-auto disabled:opacity-50"
        >
          <MailOpen className="h-4 w-4 text-ink-muted" />
        </button>
      )}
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

  const [orderedFeedsByFolder, setOrderedFeedsByFolder] = useState<Map<string | 'root', Feed[]>>(
    new Map()
  );
  const [dragging, setDragging] = useState<DragPayload | null>(null);
  // 拖拽高亮直接写 DOM 样式，避免每个 dragover 都触发整个侧栏重渲染
  const dragHighlightRef = useRef<HTMLElement | null>(null);
  const folderDragRectRef = useRef<{ id: string; top: number; height: number } | null>(null);
  const lastFeedDragTargetRef = useRef<string | null>(null);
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
  const [deleting, setDeleting] = useState(false);
  const [showUpdateOverview, setShowUpdateOverview] = useState(false);
  const [showAddFeed, setShowAddFeed] = useState(false);
  const [renameFolder, setRenameFolder] = useState<FolderType | null>(null);
  const [editingFeed, setEditingFeed] = useState<Feed | null>(null);
  const [showFilters, setShowFilters] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<
    { type: 'feed'; id: string; name: string } | { type: 'folder'; id: string; name: string } | null
  >(null);
  const droppedRef = useRef(false);
  const lastSelectionKeyRef = useRef<string | null>(null);
  const anchorFromPlainClickRef = useRef(false);

  const showFeedIcons = settings?.showFeedIcons !== false;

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
  const folderTree = useMemo(() => buildFolderTree(folders), [folders]);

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
          type: 'folder',
          id: node.folder.id,
          key: `folder:${node.folder.id}`,
        });
        if (node.folder.isExpanded ?? true) {
          walk(node.children);
          for (const feed of orderedFeedsByFolder.get(node.folder.id) ?? []) {
            items.push({ type: 'feed', id: feed.id, key: `feed:${feed.id}` });
          }
        }
      }
    };
    walk(folderTree);
    for (const feed of rootFeeds) {
      items.push({ type: 'feed', id: feed.id, key: `feed:${feed.id}` });
    }
    return items;
  }, [folderTree, orderedFeedsByFolder, rootFeeds]);

  const feedIdSet = useMemo(() => new Set(feeds.map(feed => feed.id)), [feeds]);
  const folderIdSet = useMemo(() => new Set(folders.map(folder => folder.id)), [folders]);
  const activeSelectedFeedIds = useMemo(
    () => new Set([...selectedFeedIds].filter(id => feedIdSet.has(id))),
    [selectedFeedIds, feedIdSet]
  );
  const activeSelectedFolderIds = useMemo(
    () => new Set([...selectedFolderIds].filter(id => folderIdSet.has(id))),
    [selectedFolderIds, folderIdSet]
  );
  const totalSelectedItems = activeSelectedFeedIds.size + activeSelectedFolderIds.size;
  const hasSelection = totalSelectedItems > 0;
  const effectiveFeedIds = useMemo(() => {
    const ids = new Set<string>(activeSelectedFeedIds);
    for (const folderId of activeSelectedFolderIds) {
      for (const feedId of folderFeedIds.get(folderId) ?? []) {
        ids.add(feedId);
      }
    }
    return Array.from(ids);
  }, [activeSelectedFeedIds, activeSelectedFolderIds, folderFeedIds]);
  const effectiveHasUnread = useMemo(
    () => effectiveFeedIds.some(id => (feedUnreadById.get(id) ?? 0) > 0),
    [effectiveFeedIds, feedUnreadById]
  );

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
    anchorFromPlainClickRef.current = false;
  };

  const applySelectionClick = (event: React.MouseEvent, target: SelectableItem) => {
    const isToggle = event.ctrlKey || event.metaKey;
    const isRange = event.shiftKey;
    const anchor = lastSelectionKeyRef.current;
    const anchorItem = anchor ? selectableItems.find(item => item.key === anchor) : undefined;

    let rangeItems: SelectableItem[] | null = null;
    if (isRange && anchorItem) {
      const anchorIndex = selectableItems.findIndex(item => item.key === anchor);
      const currentIndex = selectableItems.findIndex(item => item.key === target.key);
      if (anchorIndex >= 0 && currentIndex >= 0) {
        const [start, end] =
          anchorIndex < currentIndex
            ? [anchorIndex, currentIndex]
            : [currentIndex, anchorIndex];
        rangeItems = selectableItems.slice(start, end + 1);
      }
    }

    const nextFeeds = new Set(activeSelectedFeedIds);
    const nextFolders = new Set(activeSelectedFolderIds);

    if (rangeItems && anchorItem) {
      if (!isToggle) {
        nextFeeds.clear();
        nextFolders.clear();
      }
      if (anchorItem.type === target.type) {
        rangeItems.forEach(item => {
          if (item.type !== target.type) return;
          if (item.type === 'feed') nextFeeds.add(item.id);
          else nextFolders.add(item.id);
        });
      } else {
        // Passing over a non-empty folder header must not pull hidden or out-of-range feeds in.
        rangeItems.forEach(item => {
          const isEndpoint = item.key === anchorItem.key || item.key === target.key;
          if (item.type === 'feed') {
            nextFeeds.add(item.id);
          } else if (isEndpoint || (folderFeedIds.get(item.id) ?? []).length === 0) {
            nextFolders.add(item.id);
          }
        });
      }
    } else {
      if (
        isToggle &&
        nextFeeds.size === 0 &&
        nextFolders.size === 0 &&
        anchorFromPlainClickRef.current &&
        anchorItem &&
        anchorItem.key !== target.key
      ) {
        if (anchorItem.type === 'feed') nextFeeds.add(anchorItem.id);
        else nextFolders.add(anchorItem.id);
      }

      if (target.type === 'feed') {
        if (nextFeeds.has(target.id)) nextFeeds.delete(target.id);
        else nextFeeds.add(target.id);
      } else if (nextFolders.has(target.id)) {
        nextFolders.delete(target.id);
      } else {
        nextFolders.add(target.id);
      }

      lastSelectionKeyRef.current = target.key;
    }

    setSelectedFeedIds(nextFeeds);
    setSelectedFolderIds(nextFolders);
    anchorFromPlainClickRef.current = false;
  };

  const handleFeedClickWithSelection = (event: React.MouseEvent, feedId: string) => {
    const key = `feed:${feedId}`;
    if (!event.ctrlKey && !event.metaKey && !event.shiftKey) {
      clearFeedSelection();
      lastSelectionKeyRef.current = key;
      anchorFromPlainClickRef.current = true;
      handleFeedClick(feedId);
      return;
    }
    applySelectionClick(event, { type: 'feed', id: feedId, key });
  };

  const handleFolderClickWithSelection = (event: React.MouseEvent, folderId: string) => {
    const key = `folder:${folderId}`;
    if (!event.ctrlKey && !event.metaKey && !event.shiftKey) {
      clearFeedSelection();
      lastSelectionKeyRef.current = key;
      anchorFromPlainClickRef.current = true;
      handleFolderClick(folderId);
      return;
    }
    applySelectionClick(event, { type: 'folder', id: folderId, key });
  };

  const handleRefreshFeeds = (feedIds: string[]) => {
    if (feedIds.length === 0) return;
    chrome.runtime?.sendMessage(
      { type: 'UPDATE_FEEDS', feedIds },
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

  const handleRefreshSelected = () => handleRefreshFeeds(effectiveFeedIds);

  const handleDeleteSelected = async () => {
    const feedIdsToDelete = Array.from(activeSelectedFeedIds);
    const folderIdsToDelete = Array.from(activeSelectedFolderIds);
    if (feedIdsToDelete.length === 0 && folderIdsToDelete.length === 0) {
      setShowBatchDelete(false);
      return;
    }
    setDeleting(true);
    try {
      if (feedIdsToDelete.length > 0) {
        await deleteFeeds(feedIdsToDelete);
      }
      if (folderIdsToDelete.length > 0) {
        await deleteFolders(folderIdsToDelete);
      }
      const uiUpdates: Partial<typeof uiState> = {};
      if (uiState.selectedFeedId && activeSelectedFeedIds.has(uiState.selectedFeedId)) {
        uiUpdates.selectedFeedId = undefined;
        uiUpdates.selectedArticleId = undefined;
      }
      if (uiState.selectedFolderId && activeSelectedFolderIds.has(uiState.selectedFolderId)) {
        uiUpdates.selectedFolderId = undefined;
        uiUpdates.selectedArticleId = undefined;
      }
      if (Object.keys(uiUpdates).length > 0) {
        setUIState(uiUpdates);
      }
      setShowBatchDelete(false);
      clearFeedSelection();
      await loadFeeds();
      if (folderIdsToDelete.length > 0) {
        await loadFolders();
      }
      if (feedIdsToDelete.length > 0) {
        await updateUnreadBadge();
      }
    } catch {
      showToast({
        title: feedIdsToDelete.length === 0
          ? t('sidebar.deleteFolderFailed')
          : t('sidebar.deleteFeedFailed'),
        variant: 'error',
      });
    } finally {
      setDeleting(false);
    }
  };

  const handleToggleFolderExpand = async (folder: FolderType) => {
    await updateFolder(folder.id, { isExpanded: !folder.isExpanded });
  };

  const selectSmartView = (filterBy: 'all' | 'today' | 'unread' | 'starred') => {
    clearFeedSelection();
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
    clearFeedSelection();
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

  const buildBatchContextMenuItems = (): ContextMenuItem[] => {
    const items: ContextMenuItem[] = [];
    if (effectiveFeedIds.length > 0) {
      items.push(
        {
          label: t('sidebar.refreshSelectedFeeds'),
          icon: <RefreshCw className="w-3.5 h-3.5" />,
          onClick: () => handleRefreshFeeds(effectiveFeedIds),
        },
        {
          label: t('sidebar.markSelectedRead'),
          icon: <CheckCheck className="w-3.5 h-3.5" />,
          onClick: () => void handleMarkScopeRead({ feedIds: effectiveFeedIds }),
          disabled: !effectiveHasUnread,
        },
        {
          label: t('sidebar.moveSelectedFeeds'),
          icon: <Folder className="w-3.5 h-3.5" />,
          onClick: () => setShowMoveFeeds(true),
        }
      );
    }
    items.push(
      {
        label: t('sidebar.deleteSelectedItems'),
        icon: <Trash2 className="w-3.5 h-3.5" />,
        onClick: () => setShowBatchDelete(true),
        variant: 'destructive',
        dividerBefore: items.length > 0,
      },
      {
        label: t('sidebar.clearSelection'),
        icon: <X className="w-3.5 h-3.5" />,
        onClick: clearFeedSelection,
      }
    );
    return items;
  };

  const applyScopeReadStatus = async (
    scope: { feedId?: string; feedIds?: string[]; folderId?: string },
    isRead = true
  ): Promise<{ undo: () => Promise<void>; changedCount: number } | undefined> => {
    const { changedIds, feedUnreadCounts } = await markScopeArticlesReadStatus(
      { ...scope, filterBy: 'all' },
      isRead
    );
    if (changedIds.length === 0) return undefined;

    feedUnreadCounts.forEach((count, feedId) => updateFeedLocal(feedId, { unreadCount: count }));
    await updateUnreadBadge();
    window.dispatchEvent(new CustomEvent('chrome-rss-reload-list'));

    return {
      changedCount: changedIds.length,
      undo: async () => {
        const restored = await restoreArticlesReadStatus(changedIds, !isRead);
        restored.forEach((count, feedId) => updateFeedLocal(feedId, { unreadCount: count }));
        await updateUnreadBadge();
        window.dispatchEvent(new CustomEvent('chrome-rss-reload-list'));
      },
    };
  };

  const handleMarkScopeRead = async (
    scope: { feedId?: string; feedIds?: string[]; folderId?: string },
    isRead = true
  ) => {
    const result = await applyScopeReadStatus(scope, isRead);
    if (!result) return;

    showToast({
      title: isRead
        ? t('articleList.markedReadToast', { count: result.changedCount })
        : t('articleList.markedUnreadToast', { count: result.changedCount }),
      variant: 'success',
      duration: 3000,
      action: {
        label: t('common.undo'),
        icon: <Undo2 className="h-3.5 w-3.5" />,
        onClick: async () => {
          await result.undo();
          showToast({ title: t('articleList.restoredToast') });
        },
      },
    });
  };

  const markScopeForBadge = async (
    scope: { feedId?: string; feedIds?: string[]; folderId?: string },
    isRead = true
  ) => (await applyScopeReadStatus(scope, isRead))?.undo;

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
    droppedRef.current = false;
    clearDragHighlight();
    folderDragRectRef.current = null;
    lastFeedDragTargetRef.current = null;
    setDragging(payload);
  };

  const clearDragHighlight = () => {
    const element = dragHighlightRef.current;
    if (!element) return;
    element.style.boxShadow = '';
    element.style.backgroundColor = '';
    element.style.color = '';
    element.style.borderColor = '';
    dragHighlightRef.current = null;
  };

  const highlightDragTarget = (
    element: HTMLElement,
    kind: 'folder' | 'root',
    position?: FolderDropPosition
  ) => {
    if (dragHighlightRef.current !== element) clearDragHighlight();
    dragHighlightRef.current = element;
    if (kind === 'root') {
      element.style.boxShadow = 'inset 0 0 0 2px color-mix(in srgb, var(--accent) 60%, transparent)';
      element.style.backgroundColor = 'var(--accent-soft)';
      element.style.color = 'var(--accent)';
      element.style.borderColor = 'var(--accent)';
      return;
    }
    if (position === 'before') {
      element.style.boxShadow = 'inset 0 2px 0 var(--accent)';
    } else if (position === 'after') {
      element.style.boxShadow = 'inset 0 -2px 0 var(--accent)';
    } else {
      element.style.boxShadow = 'inset 0 0 0 2px color-mix(in srgb, var(--accent) 60%, transparent)';
      element.style.backgroundColor = 'var(--accent-soft)';
    }
  };

  const handleDragOver = (e: React.DragEvent, target: { type: 'folder' | 'root' | 'feed'; id?: string }) => {
    e.preventDefault();
    e.stopPropagation();
    if (!dragging) return;

    if (dragging.type === 'folder') {
      if (target.type === 'folder' && target.id) {
        let rect = folderDragRectRef.current;
        if (!rect || rect.id !== target.id) {
          const bounds = e.currentTarget.getBoundingClientRect();
          rect = { id: target.id, top: bounds.top, height: bounds.height };
          folderDragRectRef.current = rect;
        }
        const offset = rect.height > 0 ? (e.clientY - rect.top) / rect.height : 0.5;
        const position: FolderDropPosition =
          offset < 0.25 ? 'before' : offset > 0.75 ? 'after' : 'inside';
        highlightDragTarget(e.currentTarget as HTMLElement, 'folder', position);
      } else if (target.type === 'root') {
        highlightDragTarget(e.currentTarget as HTMLElement, 'root');
      }
      return;
    }

    if (target.type === 'folder' && target.id) {
      highlightDragTarget(e.currentTarget as HTMLElement, 'folder');
    } else if (target.type === 'root') {
      highlightDragTarget(e.currentTarget as HTMLElement, 'root');
    } else if (target.type === 'feed' && target.id && dragging.id !== target.id) {
      clearDragHighlight();
      // 多选拖拽不支持在列表内重排（与旧版行为一致），避免大量源互相反复排序
      if (dragging.feedIds && dragging.feedIds.length > 1) return;
      if (lastFeedDragTargetRef.current === target.id) return;
      lastFeedDragTargetRef.current = target.id;
      const sourceFeed = feeds.find(f => f.id === dragging.id);
      const targetFeed = feeds.find(f => f.id === target.id);
      if (!sourceFeed || !targetFeed) return;
      const sameFolder = (sourceFeed.folderId ?? 'root') === (targetFeed.folderId ?? 'root');
      if (sameFolder) {
        const list = orderedFeedsByFolder.get(sourceFeed.folderId ?? 'root') ?? [];
        const srcIdx = list.findIndex(f => f.id === dragging.id);
        const tgtIdx = list.findIndex(f => f.id === target.id);
        if (srcIdx === -1 || tgtIdx === -1 || srcIdx === tgtIdx) return;
        const next = [...list];
        const [moved] = next.splice(srcIdx, 1);
        next.splice(tgtIdx, 0, moved);
        const key = sourceFeed.folderId ?? 'root';
        setOrderedFeedsByFolder(prev => new Map(prev).set(key, next));
      }
    }
  };

  const handleDragLeave = (e: React.DragEvent) => {
    const next = e.relatedTarget;
    if (next instanceof Node && (e.currentTarget as HTMLElement).contains(next)) return;
    clearDragHighlight();
  };

  const handleDrop = async (e: React.DragEvent, target: { type: 'folder' | 'root'; id?: string }) => {
    e.preventDefault();
    e.stopPropagation();
    clearDragHighlight();
    const payload = dragging;
    droppedRef.current = payload?.type === 'feed';
    if (!payload) return;

    if (payload.type === 'feed') {
      const feedIds = payload.feedIds?.length ? payload.feedIds : [payload.id];
      try {
        await moveFeedToFolder(feedIds, target.id);
        clearFeedSelection();
      } catch {
        showToast({ title: t('moveFeeds.failed'), variant: 'error' });
      }
    } else {
      const position = target.type === 'folder' ? folderDropPosition(e) : 'inside';
      try {
        await moveFolder(payload.id, target.id, position);
        await loadFolders();
      } catch {
        showToast({ title: t('sidebar.moveFolderFailed'), variant: 'error' });
      }
    }
    setDragging(null);
  };

  const handleDragEnd = async () => {
    clearDragHighlight();
    folderDragRectRef.current = null;
    lastFeedDragTargetRef.current = null;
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
    const isMultiSelected = activeSelectedFeedIds.has(feed.id);
    const isBatchContext = isMultiSelected && totalSelectedItems > 1;
    const hasError = feed.lastFetchStatus === 'error';
    const errorTooltip = hasError
      ? `${t('sidebar.fetchErrorPrefix')}${feed.lastFetchError || 'Unknown error'}`
      : undefined;
    const contextMenuItems: ContextMenuItem[] = isBatchContext
      ? buildBatchContextMenuItems()
      : [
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
        ];

    return (
      <ContextMenu
        key={feed.id}
        items={contextMenuItems}
      >
        <button
          type="button"
          draggable
          aria-pressed={isMultiSelected}
          onDragStart={e =>
            handleDragStart(e, {
              type: 'feed',
              id: feed.id,
              feedIds: isMultiSelected && effectiveFeedIds.length > 0
                ? effectiveFeedIds
                : [feed.id],
            })
          }
          onDragOver={e => handleDragOver(e, { type: 'feed', id: feed.id })}
          onDragEnd={handleDragEnd}
          onDrop={e => e.preventDefault()}
          onClick={event => handleFeedClickWithSelection(event, feed.id)}
          title={errorTooltip || feed.title}
          className={cn(
            'w-full max-w-full min-w-0 flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-[13px] transition-colors',
            indent && 'pl-7',
            isSelected
              ? 'bg-editorial-accent-soft text-editorial-accent font-medium'
              : 'text-ink-secondary hover:bg-surface-hover hover:text-ink-primary',
            isMultiSelected &&
              'ring-1 ring-inset ring-editorial-accent/60 bg-editorial-accent-soft/50',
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
          <UnreadActionBadge
            count={feed.unreadCount ?? 0}
            active={isSelected}
            onMarkAllRead={() => markScopeForBadge({ feedId: feed.id })}
            onMarkAllUnread={() => markScopeForBadge({ feedId: feed.id }, false)}
          />
        </button>
      </ContextMenu>
    );
  };

  const renderFolder = (node: FolderTreeNode, depth = 0) => {
    const { folder } = node;
    const folderFeeds = orderedFeedsByFolder.get(folder.id) ?? [];
    const descendantFeedIds = folderFeedIds.get(folder.id) ?? [];
    const folderUnread = descendantFeedIds.reduce(
      (sum, feedId) => sum + (feedUnreadById.get(feedId) || 0),
      0
    );
    const isMultiSelected = activeSelectedFolderIds.has(folder.id);
    const isBatchContext = isMultiSelected && totalSelectedItems > 1;
    const isExpanded = folder.isExpanded ?? true;
    const isSelected = uiState.selectedFolderId === folder.id && !uiState.specialView;
    const indentStyle = depth > 0
      ? { marginLeft: 14, width: 'calc(100% - 14px)' }
      : undefined;
    const contextMenuItems: ContextMenuItem[] = isBatchContext
      ? buildBatchContextMenuItems()
      : [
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
        ];

    return (
      <div key={folder.id} style={indentStyle} className="w-full max-w-full overflow-hidden">
        <ContextMenu items={contextMenuItems}>
          <div
            draggable
            onDragStart={e => handleDragStart(e, { type: 'folder', id: folder.id })}
            onDragOver={e => handleDragOver(e, { type: 'folder', id: folder.id })}
            onDragLeave={handleDragLeave}
            onDrop={e => handleDrop(e, { type: 'folder', id: folder.id })}
            onDragEnd={() => dragging?.type === 'folder' && setDragging(null)}
            className={cn(
              'flex w-full max-w-full min-w-0 items-center rounded-lg text-[13px] transition-colors',
              isSelected
                ? 'bg-editorial-accent-soft text-editorial-accent font-medium'
                : 'text-ink-primary hover:bg-surface-hover',
              isMultiSelected &&
                'ring-1 ring-inset ring-editorial-accent/60 bg-editorial-accent-soft/50'
            )}
          >
            <button
              type="button"
              aria-label={isExpanded ? 'Collapse folder' : 'Expand folder'}
              onClick={e => {
                e.stopPropagation();
                void handleToggleFolderExpand(folder);
              }}
              className="p-1.5 text-ink-muted hover:text-ink-primary"
            >
              {isExpanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
            </button>
            <button
              type="button"
              aria-pressed={isMultiSelected}
              onClick={event => handleFolderClickWithSelection(event, folder.id)}
              className="flex-1 min-w-0 flex items-center gap-2 py-1.5 pr-2.5 text-left"
            >
              <Folder className="w-3.5 h-3.5 flex-shrink-0 opacity-75" />
              <span className="min-w-0 flex-1 truncate">{folder.name}</span>
              <UnreadActionBadge
                count={folderUnread}
                active={isSelected}
                onMarkAllRead={() => markScopeForBadge({ folderId: folder.id })}
                onMarkAllUnread={() => markScopeForBadge({ folderId: folder.id }, false)}
              />
            </button>
          </div>
        </ContextMenu>
        {isExpanded && (
          <div className="mt-0.5 space-y-0.5">
            {node.children.map(child => renderFolder(child, depth + 1))}
            {folderFeeds.map(feed => renderFeedItem(feed, true))}
          </div>
        )}
      </div>
    );
  };

  const selectionSummaryLabel =
    activeSelectedFeedIds.size > 0 && activeSelectedFolderIds.size > 0
      ? t('sidebar.selectedMixedCount', {
          feedCount: activeSelectedFeedIds.size,
          folderCount: activeSelectedFolderIds.size,
        })
      : activeSelectedFolderIds.size > 0
        ? t('sidebar.selectedFoldersCount', { count: activeSelectedFolderIds.size })
        : t('sidebar.selectedCount', { count: activeSelectedFeedIds.size });

  const batchDeleteDescription =
    activeSelectedFeedIds.size > 0 && activeSelectedFolderIds.size > 0
      ? t('sidebar.confirmDeleteMixed', {
          feedCount: activeSelectedFeedIds.size,
          folderCount: activeSelectedFolderIds.size,
        })
      : activeSelectedFolderIds.size > 0
        ? t('sidebar.confirmDeleteFolders', { count: activeSelectedFolderIds.size })
        : t('sidebar.confirmDeleteFeeds', { count: activeSelectedFeedIds.size });

  const navItemClass = (active: boolean) =>
    cn(
      'w-full max-w-full min-w-0 flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-[13px] transition-colors',
      active
        ? 'bg-editorial-accent-soft text-editorial-accent font-medium'
        : 'text-ink-secondary hover:bg-surface-hover hover:text-ink-primary'
    );

  return (
    <div className="h-full w-full max-w-full min-w-0 overflow-hidden flex flex-col">
      <div className="px-3 py-2.5 border-b border-hairline flex items-center justify-between">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
          {t('sidebar.feeds')}
        </span>
        <div className="flex items-center gap-0.5">
          <QuickTipProvider>
            <ToolButton
              onClick={() => {
                void loadFilters();
                setShowFilters(true);
              }}
              className="h-6 w-6 rounded-md p-0 text-ink-muted"
              label={t('sidebar.filterRules')}
            >
              <Filter className="w-3.5 h-3.5" />
            </ToolButton>
            <ToolButton
              onClick={() => setShowUpdateOverview(true)}
              className="h-6 w-6 rounded-md p-0 text-ink-muted"
              label={t('sidebar.updateOverview')}
            >
              <History className="w-3.5 h-3.5" />
            </ToolButton>
            <ToolButton
              onClick={() => setShowAddFeed(true)}
              className="h-6 w-6 rounded-md p-0 text-ink-muted"
              label={t('sidebar.addFeed')}
            >
              <Plus className="w-3.5 h-3.5" />
            </ToolButton>
            <ToolButton
              onClick={() => {
                setAddSubfolderParent(undefined);
                setShowAddFolder(true);
              }}
              className="h-6 w-6 rounded-md p-0 text-ink-muted"
              label={t('sidebar.addFolder')}
            >
              <FolderPlus className="w-3.5 h-3.5" />
            </ToolButton>
          </QuickTipProvider>
        </div>
      </div>

      <div className="w-full min-w-0 flex-1 overflow-y-auto overflow-x-hidden editorial-scroll">
        <div className="flex min-h-full w-full flex-col space-y-4 p-2">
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
          </nav>

          <div className="border-t border-hairline pt-3 space-y-1">
            {folderTree.map(node => renderFolder(node))}

            {rootFeeds.length > 0 && folders.length > 0 && (
              <div className="px-2.5 pt-2 pb-0.5 text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
                {t('sidebar.uncategorized')}
              </div>
            )}

            <div className="space-y-0.5">
              {rootFeeds.map(feed => renderFeedItem(feed))}
            </div>
          </div>

          {/* 底部空白投放区：视觉沿用新版样式，判定范围仍占满列表下方剩余空间 */}
          {dragging && (
            <div
              data-root-drop-zone="true"
              onDragOver={e => handleDragOver(e, { type: 'root' })}
              onDragLeave={handleDragLeave}
              onDrop={e => handleDrop(e, { type: 'root' })}
              className={cn(
                'mt-1 flex min-h-[48px] flex-1 items-center justify-center rounded-lg border border-dashed px-2.5 py-2 text-xs transition-colors',
                'border-hairline-strong text-ink-muted'
              )}
            >
              {t('sidebar.dropToUncategorized')}
            </div>
          )}
        </div>
      </div>

      {hasSelection && (
        <div className="flex flex-wrap items-center gap-2 border-t border-hairline bg-surface-rail/80 p-2">
          <span className="shrink-0 text-xs text-ink-muted">
            {selectionSummaryLabel}
          </span>
          <div className="ml-auto flex flex-wrap items-center gap-1">
            <QuickTipProvider>
              {effectiveFeedIds.length > 0 && (
                <>
                  <ToolButton
                    className="px-2 text-xs"
                    onClick={handleRefreshSelected}
                    label={t('sidebar.refreshSelected')}
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                  </ToolButton>
                  <ToolButton
                    className="px-2 text-xs"
                    onClick={() => setShowMoveFeeds(true)}
                    label={t('sidebar.moveSelected')}
                  >
                    <Folder className="h-3.5 w-3.5" />
                  </ToolButton>
                </>
              )}
              <ToolButton
                className="px-2 text-xs text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-900/20"
                onClick={() => setShowBatchDelete(true)}
                label={t('sidebar.deleteSelected')}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </ToolButton>
            </QuickTipProvider>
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
        feedIds={effectiveFeedIds}
        onMoved={() => {
          clearFeedSelection();
        }}
      />
      <FeedUpdateOverviewDialog
        open={showUpdateOverview}
        onOpenChange={setShowUpdateOverview}
        onSelect={feedId => {
          clearFeedSelection();
          handleFeedClick(feedId);
        }}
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
        description={batchDeleteDescription}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        destructive
        loading={deleting}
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
