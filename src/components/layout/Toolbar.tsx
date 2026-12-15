import React, { useEffect, useRef, useState } from 'react';
import {
  RefreshCw,
  Settings,
  Search,
  Upload,
  HardDrive,
  PanelLeft,
  Maximize2,
  Keyboard,
  X,
  Command,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { ImportExportDialog } from '@/components/feed/ImportExportDialog';
import { StorageManagementDialog } from '@/components/feed/StorageManagementDialog';
import { useAppStore } from '@/store';
import { dispatchAppCommand, subscribeAppCommand } from '@/lib/keyboard';
import { cn, GITHUB_REPO_URL } from '@/lib/utils';

export const Toolbar: React.FC = () => {
  const { t } = useTranslation();
  const { uiState, setUIState, loadFeeds, loadFolders, refreshProgress } = useAppStore();
  const [showImportDialog, setShowImportDialog] = useState(false);
  const [showStorageDialog, setShowStorageDialog] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [draftQuery, setDraftQuery] = useState(uiState.searchQuery);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  // Sync external clears (e.g., empty state "Clear search" button)
  useEffect(() => {
    setDraftQuery(uiState.searchQuery);
  }, [uiState.searchQuery]);

  // 150ms debounced sync from input to store for 60fps typing
  useEffect(() => {
    if (draftQuery === uiState.searchQuery) return;
    const timer = window.setTimeout(() => {
      setUIState({ searchQuery: draftQuery });
    }, 150);
    return () => window.clearTimeout(timer);
  }, [draftQuery, uiState.searchQuery, setUIState]);

  const handleRefresh = () => {
    if (refreshing) return;
    setRefreshing(true);
    chrome.runtime?.sendMessage({ type: 'UPDATE_ALL_FEEDS', force: true }, () => {
      setRefreshing(false);
      if (chrome.runtime?.lastError) {
        console.error(chrome.runtime.lastError.message);
      }
      void loadFeeds();
    });
  };

  useEffect(() => {
    return subscribeAppCommand(command => {
      if (command === 'refresh-all') {
        handleRefresh();
      } else if (command === 'focus-search') {
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshing]);

  const handleImportCompleted = () => {
    void loadFeeds();
    void loadFolders();
  };

  const progressText =
    refreshProgress && !refreshProgress.done && refreshProgress.total > 0
      ? t('toolbar.refreshingProgress', {
          completed: refreshProgress.completed,
          total: refreshProgress.total,
        })
      : null;

  return (
    <>
      <header className="h-11 flex-shrink-0 border-b border-hairline bg-surface-paper/95 backdrop-blur-sm flex items-center px-3 gap-2">
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setUIState({ sidebarCollapsed: !uiState.sidebarCollapsed })}
            title={t('toolbar.toggleSidebar')}
            aria-label={t('toolbar.toggleSidebar')}
            className="h-7 w-7 px-0"
          >
            <PanelLeft className="w-4 h-4" />
          </Button>

          <Button
            variant="ghost"
            size="sm"
            onClick={handleRefresh}
            title={t('toolbar.refresh')}
            disabled={refreshing}
            className={cn('h-7 gap-1.5 px-2', progressText && 'text-editorial-accent')}
          >
            <RefreshCw className={cn('w-3.5 h-3.5', refreshing && 'animate-spin')} />
            {progressText && (
              <span className="tabular-nums text-[11px] font-medium">{progressText}</span>
            )}
          </Button>
        </div>

        <div className="flex-1 max-w-md mx-auto">
          <div className="relative flex items-center">
            <Search className="pointer-events-none absolute left-2.5 w-3.5 h-3.5 text-ink-muted" />
            <input
              ref={searchInputRef}
              type="text"
              placeholder={t('toolbar.searchPlaceholder')}
              value={draftQuery}
              onChange={e => setDraftQuery(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Escape') {
                  setDraftQuery('');
                  setUIState({ searchQuery: '' });
                  searchInputRef.current?.blur();
                }
              }}
              className="h-7 w-full rounded-lg border border-hairline bg-surface-rail/80 pl-8 pr-16 text-xs text-ink-primary placeholder:text-ink-muted transition-colors focus:border-editorial-accent focus:bg-surface-elevated focus:outline-none focus:ring-2 focus:ring-editorial-accent/25"
            />
            <div className="absolute right-1.5 flex items-center gap-1">
              {draftQuery && (
                <button
                  type="button"
                  aria-label={t('articleList.clearSearch')}
                  onClick={() => {
                    setDraftQuery('');
                    setUIState({ searchQuery: '' });
                  }}
                  className="rounded p-0.5 text-ink-muted hover:bg-surface-hover hover:text-ink-primary"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
              <button
                type="button"
                onClick={() => dispatchAppCommand('open-command-palette')}
                title={`${t('toolbar.commandPalette')} (⌘K)`}
                className="inline-flex items-center gap-0.5 rounded border border-hairline-strong bg-surface-elevated px-1.5 py-0.5 text-[10px] font-mono text-ink-muted transition-colors hover:border-editorial-accent/50 hover:text-ink-primary"
              >
                <Command className="h-2.5 w-2.5" />K
              </button>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setUIState({ zenMode: !uiState.zenMode })}
            title={`${t('toolbar.zenMode')} (z)`}
            className="h-7 w-7 px-0"
          >
            <Maximize2 className="w-3.5 h-3.5" />
          </Button>

          <Button
            variant="ghost"
            size="sm"
            onClick={() => dispatchAppCommand('open-shortcuts')}
            title={`${t('toolbar.shortcuts')} (?)`}
            className="h-7 w-7 px-0"
          >
            <Keyboard className="w-3.5 h-3.5" />
          </Button>

          <Button
            variant="ghost"
            size="sm"
            onClick={() => setShowStorageDialog(true)}
            title={t('toolbar.storageManagement')}
            className="h-7 w-7 px-0"
          >
            <HardDrive className="w-3.5 h-3.5" />
          </Button>

          <Button
            variant="ghost"
            size="sm"
            onClick={() => setShowImportDialog(true)}
            title={t('toolbar.importExport')}
            className="h-7 w-7 px-0"
          >
            <Upload className="w-3.5 h-3.5" />
          </Button>

          <Button
            variant="ghost"
            size="sm"
            onClick={() => chrome.runtime.openOptionsPage()}
            title={t('toolbar.settings')}
            className="h-7 w-7 px-0"
          >
            <Settings className="w-3.5 h-3.5" />
          </Button>

          <span className="mx-0.5 h-4 w-px bg-hairline" />

          <a
            href={GITHUB_REPO_URL}
            target="_blank"
            rel="noopener noreferrer"
            title={t('toolbar.githubRepo')}
            aria-label={t('toolbar.githubRepo')}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink-primary"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M12 .5C5.73.5.5 5.73.5 12a11.5 11.5 0 0 0 7.86 10.92c.58.1.79-.25.79-.56v-2c-3.2.7-3.88-1.37-3.88-1.37-.53-1.34-1.29-1.7-1.29-1.7-1.05-.72.08-.7.08-.7 1.16.08 1.77 1.2 1.77 1.2 1.03 1.77 2.7 1.26 3.36.96.1-.75.4-1.26.73-1.55-2.56-.29-5.25-1.28-5.25-5.7 0-1.26.45-2.29 1.2-3.1-.12-.3-.52-1.48.11-3.08 0 0 .97-.31 3.18 1.18a11 11 0 0 1 5.79 0c2.2-1.49 3.18-1.18 3.18-1.18.63 1.6.23 2.78.11 3.08.75.81 1.2 1.84 1.2 3.1 0 4.43-2.7 5.4-5.27 5.69.41.36.78 1.06.78 2.14v3.17c0 .31.21.67.8.56A11.5 11.5 0 0 0 23.5 12C23.5 5.73 18.27.5 12 .5z" />
            </svg>
          </a>
        </div>
      </header>

      <ImportExportDialog
        open={showImportDialog}
        onOpenChange={setShowImportDialog}
        onCompleted={handleImportCompleted}
      />

      <StorageManagementDialog
        open={showStorageDialog}
        onOpenChange={setShowStorageDialog}
        onCompleted={handleImportCompleted}
      />
    </>
  );
};
