# Chrome RSS Reader — 极速性能、杂志审美与全量修复实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans or superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 将 `chrome-rss` 重构为底层热点提速 10x–100x+、具备 Editorial Craft 杂志纸感审美与全键盘交互、且清零 20 项已知缺陷的 Chrome RSS 阅读器。

**Architecture:** 自底向上分 8 个独立可验证任务推进：先落地零 DOM 文本提取与 DB v10 索引化分页/保留引擎，再升级解析器/304 抓源/后台 Worker 与阅读器 LRU 缓存，随后建立纸感三主题设计系统与无障碍 UI 原语，最后完成主框架、文章列表、阅读器及 Popup/Options 全链路体验重构。

**Tech Stack:** React 18, TypeScript, TailwindCSS 3, Zustand 5, Dexie 4 (IndexedDB), React Virtuoso, Radix UI (`dialog`/`dropdown-menu`/`scroll-area`/`switch`/`tabs`/`toast`/`tooltip`), Lucide React, DOMPurify, Mozilla Readability, i18next, Vitest + fast-check.

**Spec:** `docs/superpowers/specs/2026-12-10-editorial-performance-overhaul-design.md`

## Global Constraints

- 零新增 npm 依赖，保持 `pnpm-lock.yaml` 冻结模式通过测试。
- `setupUpdateAlarm()` 仅创建 `feedUpdate`（15 分钟）与 `dailyDigest`（1440 分钟）两个 alarm。
- `refreshFeeds` 跨源最大并发 4、同 origin 间隔 >= 1000ms、单批一次 `FEEDS_UPDATED`（通过 `chrome.runtime.sendMessage`），刷新进度通过 `BroadcastChannel('chrome-rss-events')` 推送。
- `FeedFetcher.fetchFeed` 编码优先级：`HTTP Content-Type charset > XML prolog encoding > UTF-8`。
- IndexedDB v1–v9 schema 定义保持冻结；v10 仅新增基于已有字段的 `starredAt` 与 `[feedId+guid]` 索引，不在 `upgrade()` 中修改 `feeds.unreadCount`。
- 保留组件测试契约：`Toolbar` 刷新按钮保留 `title={t('toolbar.refresh')}` 并发送 `{ type: 'UPDATE_ALL_FEEDS', force: true }`；`ArticleList` 保留 `articleList.markAllRead` 与外部 DB 写入兼容；`Options` 保留含 `auto`/`light`/`dark` 的主题 `<select>`（新增 `sepia`）；`useTheme` 保留 `matchMedia('(prefers-color-scheme: dark)')` 与 `.dark` 类契约。
- 禁止新增阻塞式 `window.alert` / `window.confirm`，禁止运行 `pnpm build`（仅执行 `pnpm type-check` 与 `pnpm test` 验证，除非用户明确要求构建）。
- 不主动执行 `git commit` / `git push`（仅在用户明确要求时提交）。

## Review Focus

1. **旧版 DB 升级迁移与未读计数漂移**：v1–v9 历史数据库升级到 v10 后，既有未加星文章行字段完全不变、已加星历史行补齐 `starredAt`、且首次启动校准一次 `unreadCount`（由 Task 2 覆盖测试）。
2. **快速切源/切篇异步竞态**：连续快速切换不同订阅源或文章时，较晚返回的旧异步响应绝不能覆盖最新选中的列表或正文（由 Task 6、Task 7 覆盖测试）。
3. **译文/双语/抓取全文视图下的 DOM 增强**：切换翻译模式或抓取全文后，图片灯箱点击、外链属性与代码块复制按钮仍全部生效（由 Task 7 覆盖测试）。
4. **慢更新源的旧文保留与循环重导**：`enforceRetentionPolicy` 仅清理已读未收藏旧文，且增量刷新跳过早于保留期的旧条目，不重新当作新未读入库（由 Task 2、Task 3 覆盖测试）。
5. **键盘快捷键输入抑制与空列表筛选恢复**：输入框/弹窗聚焦时单键快捷键不误触发；筛选结果为空时顶部筛选栏始终可用可切回“全部”（由 Task 5、Task 6 覆盖测试）。

---

### Task 1: 类型扩展、零 DOM 文本工具与 BroadcastChannel 通道

**Files:**
- Modify: `src/types/index.ts`
- Modify: `src/lib/utils/index.ts`
- Create: `src/lib/events/broadcast.ts`
- Create: `src/lib/utils/index.test.ts`

**Interfaces:**
- Produces:
  - `Feed` 新增 `etag?: string; lastModified?: string;`
  - `Article` 新增 `tags?: string[];`
  - `ArticleDocument` 新增 `rawLength?: number; rawSignature?: string;`
  - `Settings['theme']` 扩展为 `'light' | 'dark' | 'auto' | 'sepia'`
  - `UIState` 新增 `zenMode?: boolean; sidebarCollapsed?: boolean;`
  - `stripHtml(html: string): string`（零 DOM）
  - `extractExcerpt(html: string, maxLength?: number): string`
  - `extractFirstImageUrl(html: string, baseUrl?: string): string | undefined`
  - `getLocalDateString(date?: Date): string`
  - `estimateReadingMinutes(textLength: number): number`
  - `LruCache<K, V>`（`get`/`set`/`has`/`delete`/`clear`）
  - `broadcastRefreshProgress(progress: RefreshProgressEvent)` / `subscribeRefreshProgress(cb)`

- [ ] **Step 1: 编写工具函数测试 `src/lib/utils/index.test.ts`**
  覆盖：纯文本 `stripHtml`（不依赖 DOM、去除 `<script>/<style>`、解码常见与数字实体）、`extractExcerpt`、`extractFirstImageUrl`（过滤 `javascript:`、1x1 像素、spacer 占位图）、`getLocalDateString`、`formatDate` 未来时间钳位与中英本地化、`LruCache` 淘汰策略。
- [ ] **Step 2: 运行单测确认初始失败**
  Run: `pnpm test src/lib/utils/index.test.ts`
- [ ] **Step 3: 实现类型扩展、零 DOM 工具与 `src/lib/events/broadcast.ts`**
- [ ] **Step 4: 运行测试与类型检查通过**
  Run: `pnpm test src/lib/utils/index.test.ts && pnpm type-check`

---

### Task 2: IndexedDB v10、分页查询、范围已读/撤销、保留策略与 Store 去全表扫

**Files:**
- Modify: `src/lib/storage/db.ts`
- Modify: `src/lib/filter/engine.ts`
- Modify: `src/store/index.ts`
- Modify: `tests/storage-properties.test.js`
- Create: `tests/db-performance-retention.test.ts`

**Interfaces:**
- Consumes: Task 1 的 `stripHtml`, `extractExcerpt`, `getLocalDateString`, 扩展后的 `Feed`/`Article`/`Settings`/`UIState`。
- Produces:
  - `ArticleQueryScope`: `{ feedId?: string; folderId?: string; feedIds?: string[]; filterBy: FilterBy; sortBy?: SortBy; searchQuery?: string; feedTitleMap?: Map<string, string>; }`
  - `queryArticles(scope: ArticleQueryScope, pagination: { offset?: number; limit?: number }): Promise<{ items: Article[]; hasMore: boolean }>`
  - `getStarredCount(): Promise<number>`
  - `getTodayCount(): Promise<number>`
  - `getStorageSummary(): Promise<{ totalArticles: number; starredArticles: number; estimatedBytes: number; oldestPubDate?: number; newestPubDate?: number }>`
  - `markScopeArticlesReadStatus(scope: ArticleQueryScope, isRead: boolean): Promise<{ changedIds: string[]; feedUnreadCounts: Map<string, number> }>`
  - `restoreArticlesReadStatus(articleIds: string[], isRead: boolean): Promise<Map<string, number>>`
  - `deleteOldArticles(retentionDays: number, options?: { keepUnread?: boolean }): Promise<number>`
  - `enforceRetentionPolicy(): Promise<number>`
  - `reconcileUnreadCountsOnce(): Promise<boolean>`
  - `useAppStore` 无全表 `db.articles.toArray()`，新增 `refreshProgress` 与 `viewMode`/`sortBy` 持久化。

- [ ] **Step 1: 编写 `tests/db-performance-retention.test.ts`**
  覆盖：`queryArticles` 分页/排序/`today`/`starred`/搜索、`getStarredCount`、`getStorageSummary`、`markScopeArticlesReadStatus` + `restoreArticlesReadStatus` 精准撤销、`deleteOldArticles` 级联清理关联表并重算未读数、`enforceRetentionPolicy` 仅清理已读未收藏旧文、`applyFilters` `add-tag` 落库。
- [ ] **Step 2: 升级 `db.ts` 到 v10，实现新查询/批量已读/级联清理/保留策略，完善 `filter/engine.ts` 与 `store/index.ts`**
- [ ] **Step 3: 更新 `tests/storage-properties.test.js` 的 v10 目标 schema（保留 v1–v9 fixture 冻结不变）**
- [ ] **Step 4: 运行全量存储与回归测试**
  Run: `pnpm test tests/storage-properties.test.js tests/db-performance-retention.test.ts && pnpm type-check`

---

### Task 3: RSS 解析器加固、304 条件抓取、超时保护、后台解耦与文档缓存

**Files:**
- Modify: `src/lib/parser/rss-parser.ts`
- Modify: `src/lib/fetcher/feed-fetcher.ts`
- Modify: `src/lib/fetcher/full-content-fetcher.ts`
- Modify: `src/background/index.ts`
- Modify: `src/lib/content/article-document.ts`
- Create: `src/lib/parser/rss-parser.test.ts`
- Create: `tests/fetcher-and-document.test.ts`

**Interfaces:**
- Consumes: Task 1 的 `LruCache`/`getLocalDateString`/`broadcastRefreshProgress`；Task 2 的 `enforceRetentionPolicy` 与 `[feedId+guid]` 索引。
- Produces:
  - `getOrBuildArticleDocument(article: Article): Promise<ArticleDocument | null>`（LRU + IndexedDB 复用，并行块哈希）
  - `prefetchArticleDocument(articleId: string): Promise<void>`
  - `invalidateArticleDocumentCache(articleId: string): void`
  - `FeedFetcher.fetchFeed(url, conditional?)` 支持 304 与 15s 超时
  - Background 新增 `UPDATE_FOLDER_FEEDS` 消息，支持单源更新广播 `FEEDS_UPDATED`、异步非阻塞 `autoSummarizeNewArticles`、本地日期每日简报、定时 24h 节流执行 `enforceRetentionPolicy`。

- [ ] **Step 1: 编写 `src/lib/parser/rss-parser.test.ts` 与 `tests/fetcher-and-document.test.ts`**
  覆盖：畸形未闭合标签容错、CDATA 代码块不二次解码、RSS 1.0、`media:content`/`enclosure`、304 Not Modified、增量刷新跳过超期老条目、`getOrBuildArticleDocument` 命中缓存与变更失效。
- [ ] **Step 2: 实现解析器、抓取器、全文超时、后台 Worker 与文档缓存优化**
- [ ] **Step 3: 运行测试确认现有与新增测试全通过**
  Run: `pnpm test src/lib/parser/rss-parser.test.ts tests/fetcher-and-document.test.ts tests/refresh.test.js tests/history.test.js src/lib/content/article-document.test.ts && pnpm type-check`

---

### Task 4: Editorial Craft 设计系统、三套主题、共享 UI 原语与 i18n

**Files:**
- Modify: `src/index.css`
- Modify: `tailwind.config.js`
- Modify: `src/lib/use-theme.ts`
- Modify: `src/components/ui/Button.tsx`
- Modify: `src/components/ui/Input.tsx`
- Modify: `src/components/ui/ScrollArea.tsx`
- Modify: `src/components/ui/ContextMenu.tsx`
- Create: `src/components/ui/Toast.tsx`
- Create: `src/components/ui/ConfirmDialog.tsx`
- Create: `src/components/ui/FeedIcon.tsx`
- Modify: `src/lib/i18n/zh.json`
- Modify: `src/lib/i18n/en.json`

**Interfaces:**
- Produces:
  - CSS 语义 Token（`--surface-rail`/`--surface-list`/`--surface-paper`/`--ink-primary`/`--ink-muted`/`--border-subtle`/`--accent`/`--accent-soft`）支持 `light`/`sepia`/`dark`
  - `useTheme()` 支持 `'light' | 'sepia' | 'dark' | 'auto'`，设置 `data-theme` 与 `.dark` 类
  - `ToastProvider` + `showToast({ title, description?, variant?, action?: { label, onClick } })`
  - `ConfirmDialog`（受控 Radix Dialog）
  - `FeedIcon`（含破图首字母回退与错误状态点）
  - `ScrollArea` 支持透传 `viewportRef` 用于切篇回顶与阅读进度监听

- [ ] **Step 1: 实现 `index.css`、`tailwind.config.js` 纸感设计系统（删除前 12 段 `!important` 规则）与 `use-theme.ts`**
- [ ] **Step 2: 升级 `Button`/`Input`/`ScrollArea`（透传 `viewportRef`）/修复 `ContextMenu` 滚动监听泄漏，新增 `Toast`/`ConfirmDialog`/`FeedIcon`**
- [ ] **Step 3: 同步补全 `zh.json` 与 `en.json` 文案**
- [ ] **Step 4: 运行主题测试与类型检查**
  Run: `pnpm test tests/theme.test.jsx && pnpm type-check`

---

### Task 5: 120fps 主框架、键盘流引擎、命令面板与升级版 Toolbar / Sidebar

**Files:**
- Create: `src/lib/keyboard.ts`
- Create: `src/components/layout/CommandPalette.tsx`
- Create: `src/components/layout/ShortcutsDialog.tsx`
- Modify: `src/components/layout/MainLayout.tsx`
- Modify: `src/components/layout/Toolbar.tsx`
- Modify: `src/components/layout/Sidebar.tsx`

**Interfaces:**
- Consumes: Task 1–4 全部基础设施。
- Produces:
  - 自定义窗口事件通道：`rss-command`（列表上下导航、刷新、搜索聚焦、阅读器快捷动作），由 `keyboard.ts` 统一分发并负责输入框抑制；
  - `MainLayout` 支持 CSS 变量 120fps 分栏拖拽、禅模式、`#article=<id>` 深链、Toast 容器与命令面板；
  - `Sidebar` 支持智能视图「今天」、右键单源/文件夹刷新与全部已读（含撤销 Toast）、Radix Filter 对话框、无阻塞删除确认。

- [ ] **Step 1: 实现 `keyboard.ts`、`CommandPalette.tsx` 与 `ShortcutsDialog.tsx`**
- [ ] **Step 2: 重构 `MainLayout.tsx`、`Toolbar.tsx` 与 `Sidebar.tsx`**
- [ ] **Step 3: 运行相关测试与类型检查**
  Run: `pnpm test tests/theme.test.jsx tests/reader-refresh.test.jsx && pnpm type-check`

---

### Task 6: 分页虚拟化 ArticleList（三视图、排序、零重排滚动标已读、精准撤销）

**Files:**
- Modify: `src/components/layout/ArticleList.tsx`

**Interfaces:**
- Consumes: `queryArticles`, `markScopeArticlesReadStatus`, `restoreArticlesReadStatus`, `extractExcerpt`, `extractFirstImageUrl`, `prefetchArticleDocument`, `FeedIcon`, `showToast`, `rss-command` 键盘事件。
- Produces: 常驻筛选与工具栏头部、三视图（`list`/`compact`/`card`）、四向排序、120 篇无限滚动分页、零重排 `rangeChanged` 批量滚动标已读、空闲预热下 2 篇、单调 `loadSeqRef` 竞态防护。

- [ ] **Step 1: 重构 `ArticleList.tsx` 为投影式 memo 列表 + 分页 + 三视图 + 排序 + 键盘联动**
- [ ] **Step 2: 运行 `tests/reader-refresh.test.jsx` 验证刷新与标全已读契约**
  Run: `pnpm test tests/reader-refresh.test.jsx && pnpm type-check`

---

### Task 7: 杂志级 ArticleReader、外观浮层、大纲 TOC、灯箱画廊与 DigestView

**Files:**
- Create: `src/components/layout/ReaderAppearancePopover.tsx`
- Create: `src/components/layout/ArticleToc.tsx`
- Create: `src/components/layout/ImageLightbox.tsx`
- Modify: `src/components/layout/ArticleReader.tsx`
- Modify: `src/components/layout/DigestView.tsx`

**Interfaces:**
- Consumes: `getOrBuildArticleDocument`, `invalidateArticleDocumentCache`, `estimateReadingMinutes`, `getLocalDateString`, `ScrollArea(viewportRef)`, `FeedIcon`, `showToast`, `rss-command`。
- Produces: 2px 阅读进度条、44px 极简工具条、外观浮层 `Aa`、长文自动大纲 TOC、画廊灯箱、修复 DOM 增强依赖与切篇回顶、本地日期简报。

- [ ] **Step 1: 创建 `ReaderAppearancePopover.tsx`、`ArticleToc.tsx`、`ImageLightbox.tsx`**
- [ ] **Step 2: 重构 `ArticleReader.tsx` 与 `DigestView.tsx`**
- [ ] **Step 3: 运行类型检查与现有测试**
  Run: `pnpm type-check && pnpm test`

---

### Task 8: 并发 OPML 导入、存储管理弹窗、Popup & Options 统一与全量回归测试

**Files:**
- Modify: `src/components/feed/ImportExportDialog.tsx`
- Modify: `src/components/feed/StorageManagementDialog.tsx`
- Modify: `src/pages/popup/index.tsx`
- Modify: `src/pages/options/index.tsx`
- Create: `tests/ui-overhaul.test.jsx`

**Interfaces:**
- 完成 OPML 4 并发导入+进度条+复用同名文件夹；
- `StorageManagementDialog` 迁移 Radix Dialog + `ConfirmDialog` + `Toast` + `getStorageSummary()`；
- `Popup` 升级为 Editorial 主题 + `force: true` 刷新 + 直达主阅读器 `#article=<id>`；
- `Options` 升级 Editorial 主题 + `sepia` 选项 + 补齐字体/紧凑/图标/快捷键/新标签页设置 + `NaN` 钳位。

- [ ] **Step 1: 重构 `ImportExportDialog.tsx`、`StorageManagementDialog.tsx`、`popup/index.tsx`、`options/index.tsx`**
- [ ] **Step 2: 编写 `tests/ui-overhaul.test.jsx`**
  覆盖：空列表头部常驻、视图与排序切换、键盘导航与输入抑制、`ArticleReader` 译文视图 DOM 增强生效与切篇防串台、Sepia 主题切换同步。
- [ ] **Step 3: 运行全量测试与类型检查，确认 0 错误 0 警告**
  Run: `pnpm type-check && pnpm test`
