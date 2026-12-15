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
  X,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ContextMenu } from '@/components/ui/ContextMenu';
import { FeedIcon } from '@/components/ui/FeedIcon';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { showToast } from '@/components/ui/Toast';
import { useAppStore } from '@/store';
import { cn, getLocalDateString } from '@/lib/utils';
import type { Feed, Folder as FolderType } from '@/types';
import {
  updateFeedSortOrders,
  deleteFeed,
  reorderFolders,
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
import { FilterList } from '@/components/filter/FilterList';

type DragPayload = { type: 'feed'; id: string } | { type: 'folder'; id: string };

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
  const [showAddFeed, setShowAddFeed] = useState(false);
  const [renameFolder, setRenameFolder] = useState<FolderType | null>(null);
  const [editingFeed, setEditingFeed] = useState<Feed | null>(null);
  const [showFilters, setShowFilters] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<
    { type: 'feed'; id: string; name: string } | { type: 'folder'; id: string; name: string } | null
  >(null);
  const droppedRef = useRef(false);

  const showFeedIcons = settings?.showFeedIcons !== false;

  const rootFeeds = useMemo(
    () =>
      feeds
        .filter(f => !f.folderId)
        .sort((a, b) => (a.sortOrder ?? a.createdAt) - (b.sortOrder ?? b.createdAt)),
    [feeds]
  );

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
      if (target.type === 'folder' && target.id) {
        await moveFeedToFolder(payload.id, target.id);
      } else if (target.type === 'root') {
        await moveFeedToFolder(payload.id, undefined);
      }
    } else if (payload.type === 'folder' && target.type === 'folder' && target.id) {
      const srcIdx = orderedFolders.findIndex(f => f.id === payload!.id);
      const tgtIdx = orderedFolders.findIndex(f => f.id === target.id);
      if (srcIdx === -1 || tgtIdx === -1) return;
      const next = [...orderedFolders];
      const [moved] = next.splice(srcIdx, 1);
      next.splice(tgtIdx, 0, moved);
      setOrderedFolders(next);
      await reorderFolders(next.map(f => f.id));
    } else if (payload.type === 'folder' && target.type === 'root') {
      const srcIdx = orderedFolders.findIndex(f => f.id === payload!.id);
      if (srcIdx === -1) return;
      const next = [...orderedFolders];
      const [moved] = next.splice(srcIdx, 1);
      next.push(moved);
      setOrderedFolders(next);
      await reorderFolders(next.map(f => f.id));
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
          onDragStart={e => handleDragStart(e, { type: 'feed', id: feed.id })}
          onDragOver={e => handleDragOver(e, { type: 'feed', id: feed.id })}
          onDragEnd={handleDragEnd}
          onDrop={e => e.preventDefault()}
          onClick={() => handleFeedClick(feed.id)}
          title={errorTooltip || feed.title}
          className={cn(
            'w-full max-w-full min-w-0 flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-[13px] transition-colors',
            indent && 'pl-7',
            isSelected
              ? 'bg-editorial-accent-soft text-editorial-accent font-medium'
              : 'text-ink-secondary hover:bg-surface-hover hover:text-ink-primary',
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

  const renderFolder = (folder: FolderType) => {
    const folderFeeds = orderedFeedsByFolder.get(folder.id) ?? [];
    const folderUnread = folderFeeds.reduce((sum, f) => sum + (f.unreadCount || 0), 0);
    const isExpanded = folder.isExpanded ?? true;
    const isSelected = uiState.selectedFolderId === folder.id && !uiState.specialView;
    const isDropTarget = dropTarget?.type === 'folder' && dropTarget.id === folder.id;

    return (
      <div key={folder.id} className="w-full max-w-full overflow-hidden">
        <ContextMenu
          items={[
            {
              label: t('sidebar.refreshFolder'),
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
              label: t('sidebar.rename'),
              icon: <Pencil className="w-3.5 h-3.5" />,
              onClick: () => setRenameFolder(folder),
              dividerBefore: true,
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
            className={cn(
              'flex w-full max-w-full min-w-0 items-center rounded-lg text-[13px] transition-colors',
              isSelected
                ? 'bg-editorial-accent-soft text-editorial-accent font-medium'
                : 'text-ink-primary hover:bg-surface-hover',
              isDropTarget && 'ring-2 ring-editorial-accent/60'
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
              onClick={() => handleFolderClick(folder.id)}
              className="flex-1 min-w-0 flex items-center gap-2 py-1.5 pr-2.5 text-left"
            >
              <Folder className="w-3.5 h-3.5 flex-shrink-0 opacity-75" />
              <span className="min-w-0 flex-1 truncate">{folder.name}</span>
              <CountBadge count={folderUnread} active={isSelected} />
            </button>
          </div>
        </ContextMenu>
        {isExpanded && (
          <div className="mt-0.5 space-y-0.5">
            {folderFeeds.map(feed => renderFeedItem(feed, true))}
          </div>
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
    <div className="h-full w-full max-w-full min-w-0 overflow-hidden flex flex-col">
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
            onClick={() => setShowAddFeed(true)}
            className="p-1 rounded-md text-ink-muted hover:bg-surface-hover hover:text-ink-primary transition-colors"
            title={t('sidebar.addFeed')}
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setShowAddFolder(true)}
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
            {orderedFolders.map(folder => renderFolder(folder))}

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

      <AddFolderDialog open={showAddFolder} onOpenChange={setShowAddFolder} onFolderAdded={loadFolders} />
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
