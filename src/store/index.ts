import { create } from 'zustand';
import type { Feed, Article, Folder, Settings, UIState, FeedFilter, ViewMode, SortBy } from '@/types';
import type { RefreshProgressEvent } from '@/lib/events/broadcast';
import {
  getAllFeeds,
  getAllFolders,
  getSettings,
  updateSettings as updateSettingsDb,
  addFolder as addFolderDb,
  updateFolder as updateFolderDb,
  deleteFolder as deleteFolderDb,
  moveFeedToFolder as moveFeedToFolderDb,
  getFilters,
  addFilter as addFilterDb,
  updateFilter as updateFilterDb,
  deleteFilter as deleteFilterDb,
} from '@/lib/storage/db';

interface AppStore {
  // Data
  feeds: Feed[];
  folders: Folder[];
  articles: Article[];
  settings: Settings | null;
  filters: FeedFilter[];

  // UI State
  uiState: UIState;
  refreshProgress: RefreshProgressEvent | null;

  // Loading states
  isLoadingFeeds: boolean;
  isLoadingArticles: boolean;

  // Actions
  loadFeeds: () => Promise<void>;
  loadFolders: () => Promise<void>;
  loadSettings: () => Promise<void>;
  loadFilters: () => Promise<void>;
  setUIState: (updates: Partial<UIState>) => void;
  setRefreshProgress: (progress: RefreshProgressEvent | null) => void;
  updateSettings: (updates: Partial<Settings>) => Promise<void>;
  updateFeedLocal: (feedId: string, updates: Partial<Feed>) => void;
  replaceFeeds: (feeds: Feed[]) => void;
  replaceFolders: (folders: Folder[]) => void;
  addFolder: (folder: Omit<Folder, 'id' | 'createdAt' | 'updatedAt'>) => Promise<string>;
  updateFolder: (id: string, updates: Partial<Folder>) => Promise<void>;
  deleteFolder: (id: string) => Promise<void>;
  moveFeedToFolder: (feedId: string | string[], folderId?: string) => Promise<void>;
  addFilter: (filter: Omit<FeedFilter, 'id' | 'createdAt' | 'updatedAt'>) => Promise<string>;
  updateFilter: (id: string, updates: Partial<FeedFilter>) => Promise<void>;
  removeFilter: (id: string) => Promise<void>;
}

const LAYOUT_STORAGE_KEY = 'rss-layout-widths';
const PREFS_STORAGE_KEY = 'rss-ui-prefs';

function loadLayoutWidths(): { sidebarWidth: number; articleListWidth: number } {
  try {
    const raw = localStorage.getItem(LAYOUT_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        sidebarWidth: Number.isFinite(parsed.sidebarWidth) ? parsed.sidebarWidth : 260,
        articleListWidth: Number.isFinite(parsed.articleListWidth) ? parsed.articleListWidth : 380,
      };
    }
  } catch {
    // ignore
  }
  return { sidebarWidth: 260, articleListWidth: 380 };
}

function saveLayoutWidths(sidebarWidth: number, articleListWidth: number) {
  try {
    localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify({ sidebarWidth, articleListWidth }));
  } catch {
    // ignore
  }
}

function loadUiPrefs(): { viewMode: ViewMode; sortBy: SortBy } {
  try {
    const raw = localStorage.getItem(PREFS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      const viewMode: ViewMode =
        parsed.viewMode === 'compact' || parsed.viewMode === 'card' ? parsed.viewMode : 'list';
      const sortBy: SortBy =
        parsed.sortBy === 'date-asc' || parsed.sortBy === 'title' || parsed.sortBy === 'feed'
          ? parsed.sortBy
          : 'date-desc';
      return { viewMode, sortBy };
    }
  } catch {
    // ignore
  }
  return { viewMode: 'list', sortBy: 'date-desc' };
}

function saveUiPrefs(viewMode: ViewMode, sortBy: SortBy) {
  try {
    localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify({ viewMode, sortBy }));
  } catch {
    // ignore
  }
}

function sortFeeds(feeds: Feed[]): Feed[] {
  return [...feeds].sort((a, b) => {
    const aOrder = a.sortOrder ?? a.createdAt;
    const bOrder = b.sortOrder ?? b.createdAt;
    return aOrder - bOrder;
  });
}

export const useAppStore = create<AppStore>((set) => ({
  // Initial state
  feeds: [],
  folders: [],
  articles: [],
  settings: null,
  filters: [],

  uiState: {
    selectedFeedId: undefined,
    selectedFolderId: undefined,
    selectedArticleId: undefined,
    filterBy: 'unread',
    searchQuery: '',
    specialView: undefined,
    zenMode: false,
    sidebarCollapsed: false,
    ...loadUiPrefs(),
    ...loadLayoutWidths(),
  },
  refreshProgress: null,

  isLoadingFeeds: false,
  isLoadingArticles: false,

  // Actions — zero db.articles.toArray() scans! Feeds carry transactionally maintained unreadCount.
  loadFeeds: async () => {
    set({ isLoadingFeeds: true });
    try {
      const feeds = await getAllFeeds();
      set({ feeds: sortFeeds(feeds) });
    } catch (error) {
      console.error('Failed to load feeds:', error);
    } finally {
      set({ isLoadingFeeds: false });
    }
  },

  loadFolders: async () => {
    try {
      const folders = await getAllFolders();
      set({ folders });
    } catch (error) {
      console.error('Failed to load folders:', error);
    }
  },

  loadSettings: async () => {
    try {
      const settings = await getSettings();
      const hasStoredView = (() => {
        try {
          return !!localStorage.getItem(PREFS_STORAGE_KEY);
        } catch {
          return false;
        }
      })();
      const hasDeepLinkHash =
        typeof window !== 'undefined' &&
        /^#(article|view)=/.test(window.location.hash);
      set((state) => ({
        settings,
        uiState: {
          ...state.uiState,
          filterBy: hasDeepLinkHash ? state.uiState.filterBy : (settings.defaultArticleFilter ?? 'all'),
          viewMode: !hasStoredView && settings.compactView ? 'compact' : state.uiState.viewMode,
        },
      }));
    } catch (error) {
      console.error('Failed to load settings:', error);
    }
  },

  setUIState: (updates) => {
    set((state) => {
      const next = { ...state.uiState, ...updates };
      if (updates.sidebarWidth !== undefined || updates.articleListWidth !== undefined) {
        saveLayoutWidths(next.sidebarWidth, next.articleListWidth);
      }
      if (updates.viewMode !== undefined || updates.sortBy !== undefined) {
        saveUiPrefs(next.viewMode, next.sortBy);
      }
      return { uiState: next };
    });
  },

  setRefreshProgress: (progress) => set({ refreshProgress: progress }),

  updateSettings: async (updates) => {
    try {
      await updateSettingsDb(updates);
      const settings = await getSettings();
      set((state) => ({
        settings,
        uiState:
          updates.compactView !== undefined
            ? {
                ...state.uiState,
                viewMode: updates.compactView
                  ? 'compact'
                  : state.uiState.viewMode === 'compact'
                    ? 'list'
                    : state.uiState.viewMode,
              }
            : state.uiState,
      }));
    } catch (error) {
      console.error('Failed to update settings:', error);
    }
  },

  updateFeedLocal: (feedId, updates) => {
    set((state) => ({
      feeds: state.feeds.map((feed) =>
        feed.id === feedId
          ? { ...feed, ...updates, unreadCount: updates.unreadCount ?? feed.unreadCount }
          : feed
      ),
    }));
  },

  replaceFeeds: (feeds) => {
    set({ feeds: sortFeeds(feeds) });
  },

  replaceFolders: (folders) => {
    set({ folders });
  },

  addFolder: async (folder) => {
    const id = await addFolderDb(folder);
    const folders = await getAllFolders();
    set({ folders });
    return id;
  },

  updateFolder: async (id, updates) => {
    await updateFolderDb(id, updates);
    const folders = await getAllFolders();
    set({ folders });
  },

  deleteFolder: async (id) => {
    await deleteFolderDb(id);
    const folders = await getAllFolders();
    set({ folders });
  },

  moveFeedToFolder: async (feedId, folderId) => {
    await moveFeedToFolderDb(feedId, folderId);
    const feeds = await getAllFeeds();
    set({ feeds: sortFeeds(feeds) });
  },

  loadFilters: async () => {
    try {
      const filters = await getFilters();
      set({ filters });
    } catch (error) {
      console.error('Failed to load filters:', error);
    }
  },

  addFilter: async (filter) => {
    const id = await addFilterDb(filter);
    const filters = await getFilters();
    set({ filters });
    return id;
  },

  updateFilter: async (id, updates) => {
    await updateFilterDb(id, updates);
    const filters = await getFilters();
    set({ filters });
  },

  removeFilter: async (id) => {
    await deleteFilterDb(id);
    const filters = await getFilters();
    set({ filters });
  },
}));
