import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import {
  Search,
  RefreshCw,
  Rss,
  Folder,
  Star,
  Mail,
  Newspaper,
  Sun,
  Moon,
  BookOpen,
  Maximize2,
  Settings,
  CheckCheck,
  CalendarDays,
  LayoutList,
  Rows3,
  LayoutGrid,
  Keyboard,
  ExternalLink,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useAppStore } from '@/store';
import { FeedIcon } from '@/components/ui/FeedIcon';
import { dispatchAppCommand } from '@/lib/keyboard';
import { cn, GITHUB_REPO_URL } from '@/lib/utils';

interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

interface PaletteEntry {
  id: string;
  group: 'actions' | 'views' | 'folders' | 'feeds';
  label: string;
  subtitle?: string;
  badge?: number;
  icon: React.ReactNode;
  keywords: string;
  onSelect: () => void;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({ open, onOpenChange }) => {
  const { t } = useTranslation();
  const { feeds, folders, uiState, setUIState, updateSettings } = useAppStore();
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const itemRefs = useRef<Map<number, HTMLButtonElement>>(new Map());

  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIndex(0);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  const runAndClose = (fn: () => void) => {
    onOpenChange(false);
    fn();
  };

  const entries = useMemo<PaletteEntry[]>(() => {
    const actions: PaletteEntry[] = [
      {
        id: 'action-refresh',
        group: 'actions',
        label: t('toolbar.refresh'),
        subtitle: 'r',
        icon: <RefreshCw className="h-4 w-4" />,
        keywords: 'refresh reload update 刷新 更新',
        onSelect: () => dispatchAppCommand('refresh-all'),
      },
      {
        id: 'action-mark-all-read',
        group: 'actions',
        label: t('articleList.markAllRead'),
        icon: <CheckCheck className="h-4 w-4" />,
        keywords: 'mark all read 全部已读 标记',
        onSelect: () => dispatchAppCommand('mark-all-read'),
      },
      {
        id: 'action-zen',
        group: 'actions',
        label: uiState.zenMode ? t('toolbar.exitZenMode') : t('toolbar.zenMode'),
        subtitle: 'z',
        icon: <Maximize2 className="h-4 w-4" />,
        keywords: 'zen focus distraction free 禅 专注 沉浸',
        onSelect: () => setUIState({ zenMode: !uiState.zenMode }),
      },
      {
        id: 'action-theme-light',
        group: 'actions',
        label: `${t('settings.theme')} · ${t('settings.themeLight')}`,
        icon: <Sun className="h-4 w-4" />,
        keywords: 'theme light paper 主题 浅色 日光 纸感',
        onSelect: () => void updateSettings({ theme: 'light' }),
      },
      {
        id: 'action-theme-sepia',
        group: 'actions',
        label: `${t('settings.theme')} · ${t('settings.themeSepia')}`,
        icon: <BookOpen className="h-4 w-4" />,
        keywords: 'theme sepia warm book 主题 羊皮纸 护眼 暖色',
        onSelect: () => void updateSettings({ theme: 'sepia' }),
      },
      {
        id: 'action-theme-dark',
        group: 'actions',
        label: `${t('settings.theme')} · ${t('settings.themeDark')}`,
        icon: <Moon className="h-4 w-4" />,
        keywords: 'theme dark night ink 主题 深色 夜读',
        onSelect: () => void updateSettings({ theme: 'dark' }),
      },
      {
        id: 'action-view-list',
        group: 'actions',
        label: `${t('articleList.viewList')}`,
        icon: <LayoutList className="h-4 w-4" />,
        keywords: 'view mode list 视图 列表',
        onSelect: () => setUIState({ viewMode: 'list' }),
      },
      {
        id: 'action-view-compact',
        group: 'actions',
        label: `${t('articleList.viewCompact')}`,
        icon: <Rows3 className="h-4 w-4" />,
        keywords: 'view mode compact dense 视图 紧凑',
        onSelect: () => setUIState({ viewMode: 'compact' }),
      },
      {
        id: 'action-view-card',
        group: 'actions',
        label: `${t('articleList.viewCard')}`,
        icon: <LayoutGrid className="h-4 w-4" />,
        keywords: 'view mode card magazine 视图 卡片',
        onSelect: () => setUIState({ viewMode: 'card' }),
      },
      {
        id: 'action-shortcuts',
        group: 'actions',
        label: t('shortcuts.title'),
        subtitle: '?',
        icon: <Keyboard className="h-4 w-4" />,
        keywords: 'shortcuts keyboard help 快捷键 帮助',
        onSelect: () => dispatchAppCommand('open-shortcuts'),
      },
      {
        id: 'action-settings',
        group: 'actions',
        label: t('toolbar.settings'),
        icon: <Settings className="h-4 w-4" />,
        keywords: 'settings options preferences 设置 偏好',
        onSelect: () => chrome.runtime?.openOptionsPage?.(),
      },
      {
        id: 'action-github',
        group: 'actions',
        label: t('toolbar.githubRepo'),
        icon: <ExternalLink className="h-4 w-4" />,
        keywords: 'github repo repository source open source issue star 仓库 源码 开源',
        onSelect: () => window.open(GITHUB_REPO_URL, '_blank', 'noopener,noreferrer'),
      },
    ];

    const views: PaletteEntry[] = [
      {
        id: 'view-all',
        group: 'views',
        label: t('sidebar.allItems'),
        subtitle: '1',
        icon: <Rss className="h-4 w-4" />,
        keywords: 'all articles 全部文章',
        onSelect: () =>
          setUIState({
            selectedFeedId: undefined,
            selectedFolderId: undefined,
            selectedArticleId: undefined,
            specialView: undefined,
            filterBy: 'all',
          }),
      },
      {
        id: 'view-today',
        group: 'views',
        label: t('sidebar.today'),
        icon: <CalendarDays className="h-4 w-4" />,
        keywords: 'today 今日 今天',
        onSelect: () =>
          setUIState({
            selectedFeedId: undefined,
            selectedFolderId: undefined,
            selectedArticleId: undefined,
            specialView: undefined,
            filterBy: 'today',
          }),
      },
      {
        id: 'view-unread',
        group: 'views',
        label: t('sidebar.myUnread'),
        subtitle: '2',
        icon: <Mail className="h-4 w-4" />,
        keywords: 'unread 未读',
        onSelect: () =>
          setUIState({
            selectedFeedId: undefined,
            selectedFolderId: undefined,
            selectedArticleId: undefined,
            specialView: undefined,
            filterBy: 'unread',
          }),
      },
      {
        id: 'view-starred',
        group: 'views',
        label: t('sidebar.myStarred'),
        subtitle: '3',
        icon: <Star className="h-4 w-4" />,
        keywords: 'starred bookmarks favorites 收藏 星标',
        onSelect: () =>
          setUIState({
            selectedFeedId: undefined,
            selectedFolderId: undefined,
            selectedArticleId: undefined,
            specialView: undefined,
            filterBy: 'starred',
          }),
      },
      {
        id: 'view-digest',
        group: 'views',
        label: t('sidebar.dailyDigest'),
        icon: <Newspaper className="h-4 w-4" />,
        keywords: 'digest briefing summary 简报 每日',
        onSelect: () =>
          setUIState({
            selectedFeedId: undefined,
            selectedFolderId: undefined,
            selectedArticleId: undefined,
            specialView: 'digest',
          }),
      },
    ];

    const folderEntries: PaletteEntry[] = folders.map(folder => ({
      id: `folder-${folder.id}`,
      group: 'folders',
      label: folder.name,
      icon: <Folder className="h-4 w-4" />,
      keywords: `${folder.name} folder 文件夹`,
      onSelect: () =>
        setUIState({
          selectedFolderId: folder.id,
          selectedFeedId: undefined,
          selectedArticleId: undefined,
          specialView: undefined,
        }),
    }));

    const feedEntries: PaletteEntry[] = feeds.map(feed => ({
      id: `feed-${feed.id}`,
      group: 'feeds',
      label: feed.title,
      badge: feed.unreadCount > 0 ? feed.unreadCount : undefined,
      icon: <FeedIcon favicon={feed.favicon} title={feed.title} size="sm" />,
      keywords: `${feed.title} ${feed.url}`,
      onSelect: () =>
        setUIState({
          selectedFeedId: feed.id,
          selectedFolderId: undefined,
          selectedArticleId: undefined,
          specialView: undefined,
        }),
    }));

    return [...views, ...actions, ...folderEntries, ...feedEntries];
  }, [feeds, folders, uiState.zenMode, setUIState, updateSettings, t]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return entries.slice(0, 30);
    return entries.filter(
      item => item.label.toLowerCase().includes(q) || item.keywords.toLowerCase().includes(q)
    );
  }, [entries, query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    itemRefs.current.get(activeIndex)?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex(i => (filtered.length > 0 ? (i + 1) % filtered.length : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex(i => (filtered.length > 0 ? (i - 1 + filtered.length) % filtered.length : 0));
    } else if (e.key === 'Enter' && filtered[activeIndex]) {
      e.preventDefault();
      runAndClose(filtered[activeIndex].onSelect);
    }
  };

  const groupLabels: Record<PaletteEntry['group'], string> = {
    views: t('commandPalette.groupViews'),
    actions: t('commandPalette.groupActions'),
    folders: t('commandPalette.groupFolders'),
    feeds: t('commandPalette.groupFeeds'),
  };

  let lastGroup: PaletteEntry['group'] | null = null;

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[2px]" />
        <Dialog.Content
          onKeyDown={handleKeyDown}
          className="fixed left-1/2 top-[16vh] z-50 w-full max-w-xl -translate-x-1/2 overflow-hidden rounded-2xl border border-hairline-strong bg-surface-elevated shadow-2xl focus:outline-none"
        >
          <Dialog.Title className="sr-only">{t('toolbar.commandPalette')}</Dialog.Title>
          <Dialog.Description className="sr-only">{t('commandPalette.placeholder')}</Dialog.Description>

          <div className="flex items-center gap-3 border-b border-hairline px-4 py-3">
            <Search className="h-4 w-4 flex-shrink-0 text-ink-muted" />
            <input
              ref={inputRef}
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder={t('commandPalette.placeholder')}
              className="flex-1 bg-transparent text-sm text-ink-primary placeholder:text-ink-muted focus:outline-none"
            />
            <kbd className="rounded border border-hairline-strong bg-surface-rail px-1.5 py-0.5 text-[11px] font-mono text-ink-muted">
              ESC
            </kbd>
          </div>

          <div className="max-h-[55vh] overflow-y-auto p-2 editorial-scroll">
            {filtered.length === 0 ? (
              <p className="py-10 text-center text-sm text-ink-muted">{t('commandPalette.empty')}</p>
            ) : (
              filtered.map((entry, idx) => {
                const showGroup = entry.group !== lastGroup;
                lastGroup = entry.group;
                const isActive = idx === activeIndex;
                return (
                  <React.Fragment key={entry.id}>
                    {showGroup && (
                      <div className="px-2.5 pb-1 pt-2.5 text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
                        {groupLabels[entry.group]}
                      </div>
                    )}
                    <button
                      ref={node => {
                        if (node) itemRefs.current.set(idx, node);
                        else itemRefs.current.delete(idx);
                      }}
                      type="button"
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={() => runAndClose(entry.onSelect)}
                      className={cn(
                        'flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left text-sm transition-colors',
                        isActive
                          ? 'bg-editorial-accent-soft text-editorial-accent'
                          : 'text-ink-primary hover:bg-surface-hover'
                      )}
                    >
                      <span className="flex-shrink-0 opacity-85">{entry.icon}</span>
                      <span className="min-w-0 flex-1 truncate font-medium">{entry.label}</span>
                      {entry.badge !== undefined && (
                        <span className="tabular-nums rounded-full bg-surface-rail px-2 py-0.5 text-[11px] font-medium text-ink-secondary">
                          {entry.badge}
                        </span>
                      )}
                      {entry.subtitle && (
                        <kbd className="rounded border border-hairline bg-surface-rail px-1.5 py-0.5 text-[11px] font-mono text-ink-muted">
                          {entry.subtitle}
                        </kbd>
                      )}
                    </button>
                  </React.Fragment>
                );
              })
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};
