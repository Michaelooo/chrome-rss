# Chrome RSS Reader — 极致性能、杂志审美与全量体验重构设计文档

- **日期**：2026-12-10
- **状态**：待确认
- **方案选型**：方案 A（一体做透：极速引擎 + Editorial Craft 杂志编辑纸感审美 + 全量 Bug 清零）

---

## 1. 意图与目标

### 1.1 背景与目标
当前 `chrome-rss` 功能面已覆盖订阅管理、三栏阅读、全文抓取、AI 摘要/重点/翻译、每日简报与过滤规则，但在性能、交互质感、审美统一性和稳定性上存在结构性短板：
- **性能**：核心路径存在多处 O(N) 全表反序列化、无效的 IndexedDB 布尔索引、`div.innerHTML` 渲染期解析、滚动期每像素重排与写入风暴、重复跑 DOMPurify + 串行 SHA-256、无超时与无 304 缓存的抓源逻辑。
- **体验与审美**：默认 Tailwind 灰蓝模板感重，文章头部堆砌调试胶囊与杂乱按钮，缺少键盘流与命令面板，空状态隐藏筛选栏，视图/排序/主题/快捷键等设置项处于半成品断链状态。
- **缺陷**：存在异步切篇串台、翻译视图 DOM 增强失效、右键菜单监听泄漏、UTC 简报错日、旧文清理漏删关联表与未读数漂移等 20 项明确缺陷。

本次重构的目标是将产品打造为 **桌面级出版审美 + 瞬时响应** 的 Chrome RSS 阅读器（对标 Reeder / Readwise Reader）：
1. **核心热点路径实现数量级（10x–100x+）速度提升**，万篇规模下列表滚动、搜索、切篇、分栏拖拽保持 60/120fps 零卡顿。
2. **Editorial Craft（纸感编辑）视觉与交互体系**，提供日光纸感 / 暖羊皮纸 / 深墨夜读三套主题，完备键盘流、`Cmd/Ctrl+K` 命令面板、禅模式、阅读进度与大纲、三视图与排序、非阻塞 Toast（支持撤销）。
3. **清零全部已审计的体验 Bug 与半成品断链设置**，并保证 65 个现有测试 + 新增属性/单元/组件测试全绿。

### 1.2 非目标与反目标
- **非目标**：不引入云同步服务端、不更改 Manifest V3 权限范围、不新增第三方 npm 依赖（保持 `pnpm-lock.yaml` 冻结可用）。
- **反目标**：
  - 不为追求炫技加入喧宾夺主的霓虹渐变或阻断阅读的重动画；
  - 不破坏 v1–v9 历史用户 IndexedDB 数据升级路径；
  - 不破坏单域名抓取礼貌延迟（>= 1000ms）与最大并发（<= 4）约束。

---

## 2. 备选方案与权衡

- **方案 A（已选）：一体做透（极速引擎 + Editorial Craft 审美重构 + 全量 Bug 清零）**
  - 按清晰的底层到上层里程碑推进：存储与抓取引擎 → 渲染与交互核心 → 视觉体系与高级阅读能力 → Popup/Options 统一与全量回归验证。
  - *权衡*：改动覆盖面广，需分里程碑严格验收，但架构、视觉和交互一次对齐，避免二次返工。
- **方案 B（未选）：两阶段拆分（先引擎和修 Bug，后改视觉和交互）**
  - *权衡*：首阶段改动面更小，但大量组件（`ArticleList`、`ArticleReader`、`Sidebar`、`Toolbar`）会经历两轮大改，总成本更高。

---

## 3. 硬性约束与兼容契约

1. **零新增依赖**：复用已有 Radix UI（`dialog`/`dropdown-menu`/`scroll-area`/`select`/`separator`/`switch`/`tabs`/`toast`/`tooltip`）、`lucide-react`、`react-virtuoso`、`dexie`、`dompurify`、`@mozilla/readability`、`i18next`、`zustand`。
2. **Alarm 契约**：`setupUpdateAlarm()` 仅注册 `feedUpdate`（15m）与 `dailyDigest`（1440m）两个闹钟名称；每日自动清理复用 `dailyDigest` / 后台时间戳节流触发，不新增第三个 alarm。
3. **抓源并发与礼貌契约**：`refreshFeeds` 跨源最大并发 4，同 origin 串行间隔 >= 1000ms；支持并发合并（coalescing）与每批单次 `FEEDS_UPDATED` 广播。
4. **编码优先级契约**：`FeedFetcher.fetchFeed` 严格遵守 `HTTP Content-Type charset > XML prolog encoding > UTF-8`。
5. **IndexedDB 升级契约**：v1–v9 schema 定义保持冻结不变；新增 v10 索引仅基于已有字段（`starredAt`、`[feedId+guid]`），不修改未加星历史文章对象的键集合，确保历史迁移测试零破坏。
6. **组件测试契约**：
   - `Toolbar` 刷新按钮保留 `title={t('toolbar.refresh')}` 并发送 `{ type: 'UPDATE_ALL_FEEDS', force: true }`；
   - `ArticleList` 响应 `FEEDS_UPDATED` 且保留 `articleList.markAllRead` 按钮语义，并兼容测试直接写入 `db.articles`；
   - `Options` 页面主题 `<select>` 保留 `auto`/`light`/`dark` 选项（新增 `sepia`），`useTheme` 保留跨标签页同步与 `matchMedia('(prefers-color-scheme: dark)')` 监听。

---

## 4. 模块设计

### 4.1 极致性能引擎（10x–100x 热点提速）

#### A. IndexedDB v10 与索引化查询（`src/lib/storage/db.ts`, `src/store/index.ts`）
- **Schema v10**：
  - `articles` 索引升级为：
    `id, feedId, pubDate, isRead, isStarred, starredAt, [feedId+isRead], [feedId+pubDate], [isStarred+starredAt], [feedId+guid]`
  - v10 升级脚本：
    1. 仅为 `isStarred === true && starredAt == null` 的历史行补齐 `starredAt = pubDate || Date.now()`（利用 IndexedDB 稀疏索引特性：`starredAt` 仅索引已收藏文章，且不污染未加星历史文章对象）；
    2. 仅为缺少 `guid` 的历史行补齐 `guid = link || id`；
    3. 规范化 settings（**不在 Dexie `upgrade()` 中改动 `feeds.unreadCount`**，确保历史迁移测试中 `feeds` 数据保留断言 100% 通过）。
  - **一次性计数校准（升级后首次启动）**：通过 `chrome.storage.local`（或 `localStorage` 降级）标记 `unreadCountReconciledV10`，在应用首次加载时后台静默执行一次 `recalcAllFeedUnreadCounts()` 校准旧版可能遗留的漂移计数；之后 `loadFeeds()` 无条件信任 `db.feeds.unreadCount`。
- **消除 `store/index.ts` 全表扫**：
  - 删除 `getFeedsWithUnreadCounts()` 中的 `await db.articles.toArray()`；`loadFeeds()`、`replaceFeeds()`、`moveFeedToFolder()` 直接读取 `db.feeds` 事务维护的 `unreadCount`（从 ~500ms 降至 < 1ms）。
- **范围级批量已读与精准撤销接口**：
  - 新增 `markScopeArticlesReadStatus(scope, isRead)`：在单个 rw 事务内按当前范围（`feedId` / `folderId` / `filterBy` / `searchQuery`）扫描 IndexedDB 中**全部匹配条目**（不受 120 篇前端分页截断），仅更新状态实际发生变化的文章，重算受影响源 `unreadCount`，并返回 `{ changedIds: string[], feedUnreadCounts: Map<string, number> }`；
  - 列表头部“全部标为已读”与侧栏右键（单源/文件夹）“全部标为已读”统一调用该接口；
  - Toast“撤销”按钮调用 `restoreArticlesReadStatus(changedIds, !isRead)`，仅精准回滚本次变更的 `changedIds`，绝不误伤原本已读的文章。
- **分页与索引化文章列表查询 `queryArticles(params)`**：
  - 支持参数：`feedId?`, `folderId?`, `feedIds?`, `filterBy: 'all' | 'unread' | 'starred' | 'today'`, `sortBy: 'date-desc' | 'date-asc' | 'title' | 'feed'`, `searchQuery?`, `offset`, `limit`（默认每页 `120` 篇）。
  - 无搜索词时的快速路径：
    - 单源：`where('[feedId+pubDate]').between([feedId, Dexie.minKey], [feedId, Dexie.maxKey])`，按 `date-asc`/`date-desc` 决定是否 `.reverse()`，按需 `.filter(...)` 并 `.offset(offset).limit(limit + 1)` 判断 `hasMore`。
    - 全部收藏：`orderBy('starredAt').reverse().offset(offset).limit(limit + 1)`（稀疏索引，O(pageSize)）。
    - 今日文章：`where('pubDate').aboveOrEqual(startOfLocalDay).reverse()`。
    - 全部 / 全部未读：`orderBy('pubDate').reverse()` 配合 `.filter(a => !a.isRead)` 与 `.offset(offset).limit(limit + 1)`，命中即停。
    - 文件夹：取文件夹下 `feedIds` 后使用 `where('feedId').anyOf(feedIds)` + 过滤排序分页。
  - 有搜索词时：按当前范围流式遍历（`each`），使用纯文本提取与预计算缓存匹配 `title` / `author` / `feedTitle` / `tags` / 纯文本摘要片段，避免把所有全文 HTML 一次性加载到 React 状态。
- **O(1) 计数与存储统计**：
  - `getStarredCount()` 使用 `db.articles.orderBy('starredAt').count()`（不反序列化文章行）。
  - `StorageManagementDialog` 使用 `db.articles.orderBy('pubDate').first()` 与 `.last()` 获取时间范围（2 行替代全表），优先调用 `navigator.storage?.estimate()` 展示真实磁盘占用，退化时再按字符估算。
- **级联清理、防循环重导与自动保留策略**：
  - `deleteOldArticles(retentionDays, options?: { keepUnread?: boolean })`：收集待删 `articleIds`（始终排除 `isStarred === true`，按 `keepUnread` 可选保护未读），在单事务内级联删除 `articles`、`articleDocuments`、`articleArtifacts`、`processingJobs`，并重算受影响订阅源的 `unreadCount` 与浏览器徽章。
  - **后台静默 `enforceRetentionPolicy()`**：按 `articleRetentionDays` 与每源 `maxArticlesPerFeed` 执行清理，**默认仅清理「已读且未收藏」文章**，避免升级后静默清空老用户的超期未读积压（手动在「存储空间管理」清理时仍允许用户明确勾选是否包含未读）。复用 `dailyDigest` 闹钟及 `feedUpdate` 后 24h 时间戳节流（`chrome.storage.local` 的 `lastRetentionCleanupAt`），不新增第三个 alarm。
  - **防旧文循环重导**：在增量刷新 `FeedFetcher.updateFeedArticles()` 中（首次 `subscribe()` 豁免），若启用了 `articleRetentionDays > 0`，对明显早于 `Date.now() - retentionDays * 86400_000` 且已不在库中的历史条目直接跳过，避免慢更新源在清理后每 24 小时把旧文重新当新未读入库弹通知。

#### B. 零 DOM 纯文本提取、轻量列表投影与防抖搜索（`src/lib/utils/index.ts`, `src/components/layout/ArticleList.tsx`）
- **重写 `stripHtml(html)`**：彻底移除 `document.createElement('div'); tmp.innerHTML = html`，改用纯字符/正则解析（去除 `<script>`/`<style>`/`<noscript>`、剥离标签、解码命名与数字 HTML 实体、压缩空白）。收益：零 DOM 分配、杜绝隐蔽 `<img>` 隐私与网络请求泄露、性能提升 50x–200x。
- **摘要与缩略图提取**：
  - `extractExcerpt(html, maxLen = 200)` 仅截断前 `4000` 字符输入再剥离标签，保证超长文章也在 0.05ms 内完成；
  - `extractFirstImageUrl(html, baseUrl?)` 用轻量正则提取首张有效非占位/非 1x1 追踪像素的图片 URL，供 Card 视图展示；
  - 结果缓存在有界 LRU（上限 2000 条）中，按 `article.id + contentLength` 命中。
- **轻量 `ArticleListItem` 投影**：列表 React 状态只保留渲染必需字段（不含 `content`/`fullContent`/`description` 原始大 HTML），`ArticleItem` 使用 `React.memo` + 稳定回调，避免选中单篇或滚动时整列表重渲染。
- **防抖搜索**：Toolbar 搜索框支持即时输入展示，向 Store 同步 `searchQuery` 或在 `ArticleList` 内结合 `150ms` 防抖与 `useDeferredValue`，并携带单调请求序号 `loadSeqRef` 丢弃过期异步查询结果。

#### C. 零重排批量滚动标已读（`src/components/layout/ArticleList.tsx`）
- 移除每条 `ArticleItem` 上的 `IntersectionObserver` 及 `scroll` + `getBoundingClientRect()` 循环。
- 利用 `Virtuoso` 的 `rangeChanged(({ startIndex }) => ...)` 追踪用户在当前列表向下滚动越过顶部的条目索引（仅在用户主动向下滚动后触发，切换源/筛选时重置基准，绝不误标首篇）。
- 越过顶部的未读 ID 写入 `250ms` 防抖批处理队列：UI 立即乐观更新，250ms 后合并执行**单次** `bulkUpdateArticlesReadStatus` 事务 + **单次** `updateUnreadBadge()`。

#### D. 阅读器瞬时切篇（< 10ms）与空闲预热（`src/lib/content/article-document.ts`, `src/components/layout/ArticleReader.tsx`）
- **文章文档缓存命中**：
  - `ArticleDocument` 增加可选字段 `rawLength?: number` 与 `rawSignature?: string`（基于所选源文本头尾与长度的快速指纹）。
  - `ArticleReader` 维护内存 LRU 缓存（容量 24 篇，存 `{ article, document, artifacts, titleHash }`），命中时 0ms 同步渲染。
  - 未命中内存时并行读取 `db.articles.get(id)`、`db.articleDocuments.get(id)`、`getArticleArtifacts(id)`；若已存 `ArticleDocument` 的 `pipelineVersion`、`source` 与快速指纹一致，**直接复用，完全跳过 DOMPurify 与 SHA-256**。
  - 首次构建文档时，`assignBlocks` 改用 `Promise.all` 并行计算所有段落哈希，替代逐段串行 `await`。
- **切篇防串台与回顶**：单调 `loadSeqRef` 丢弃旧异步回包；切换 `selectedArticleId` 时立即将阅读区滚动容器重置到 `scrollTop = 0`。
- **空闲预热**：当前文章渲染完成后，通过 `requestIdleCallback`（降级 `setTimeout(120)`）预热列表中紧邻的下 2 篇文章文档到内存 LRU，键盘 `j` 连续翻篇实现零闪烁秒开。

#### E. 抓源 304 缓存、超时保护、解析器修复与并发导入
- **`Feed` 扩展**：增加可选字段 `etag?: string`、`lastModified?: string`（不更改索引）。
- **`FeedFetcher`**：
  - `fetchFeed(url, conditional?)` 支持 `If-None-Match` / `If-Modified-Since` 与 `15_000ms` 超时中断；HTTP `304` 返回 `{ notModified: true }`，`updateFeedArticles` 仅更新 `lastFetchTime`/`lastFetchStatus` 后直接返回，零 XML 解析与零文章表扫描。
  - `getFeedFavicon` 增加 `5_000ms` 超时；`fetchFullContent` 增加 `20_000ms` 超时。
  - `updateFeedArticles` 事务内使用 `db.articles.where('[feedId+guid]').between([feed.id, Dexie.minKey], [feed.id, Dexie.maxKey]).keys()` 做零正文去重，并原子更新 `unreadCount`（仅当存在无 guid 历史行时才回退补齐）。
- **后台 Worker（`src/background/index.ts`）**：
  - `refreshFeeds` 过程中通过独立 `BroadcastChannel('chrome-rss-events')` 节流广播 `{ type: 'FEED_REFRESH_PROGRESS', completed, total, failed, currentFeedTitle }`（不占用 `chrome.runtime.sendMessage`，保证现有 `refresh.test.js` 对 `FEEDS_UPDATED` 调用次数的精确断言完全不受影响，且在不支持 `BroadcastChannel` 的测试环境优雅降级）；
  - 将 `autoSummarizeNewArticles()` 移出刷新响应关键路径，在 `FEEDS_UPDATED` 后异步执行，彻底解除手动刷新转圈卡死；
  - `updateSingleFeed` 完成后同样广播 `FEEDS_UPDATED`；新增 `UPDATE_FOLDER_FEEDS` 支持按文件夹刷新；
  - `generateDailyDigest` 一次性加载 `db.feeds` 建 `Map`，消除 N+1 查询；日期改为本地日历日 `YYYY-MM-DD`。
- **RSS 解析器修复（`src/lib/parser/rss-parser.ts`）**：
  - 闭标签 `</tag>` 改为在栈顶向上查找最近同名开标签回退，彻底修复正文内未闭合 `<br>`/`<img>` 破坏整棵 XML 树的问题；
  - 仅对 CDATA 外部文本执行 `decodeEntities`，修复代码块中 `&lt;` 二次解码损坏；
  - `getTextContent` 先剥离真实标签再解码实体，避免转义标签被误吞；
  - 支持 RSS 1.0 (`rdf:rdf`) 及 `<media:content>` / `<media:thumbnail>` / `<enclosure type="image/...">` 封面与媒体兜底。
- **OPML 并发导入（`src/components/feed/ImportExportDialog.tsx`）**：
  - 4 并发导入 + 实时进度条（`已完成 X / Y`）；导入前匹配已有同名文件夹直接复用，避免重复创建同名空/重文件夹。
- **120fps 分栏拖拽（`src/components/layout/MainLayout.tsx`）**：
  - 拖拽期间仅通过 `requestAnimationFrame` 更新容器 CSS 自定义属性 `--sidebar-width` / `--article-list-width`，零 React 重渲染与零 `localStorage` 写入；`pointerup` 时一次性提交到 Zustand 与 `localStorage`。增大分隔线可拖热区至 `8px`（视觉保持 `1px` 细线），双击分隔线复位默认宽度。

---

### 4.2 Editorial Craft 视觉与交互设计

#### A. 视觉系统（三套阅读主题 + 出版排印）
- 通过 `document.documentElement` 上的 `data-theme="light" | "sepia" | "dark"` 与 `.dark` 类协同控制（确保 `tests/theme.test.jsx` 中 `.dark` 语义 100% 一致，`sepia` 时不挂 `.dark`）。
- **设计 Token（CSS Variables in `src/index.css`）**：
  - **Paper Light**：侧栏 `#F6F3EC`、列表 `#FBF9F5`、阅读纸面 `#FDFCFA`、主墨 `#1C1917`、次墨 `#6B645B`、细线 `#E7E1D6`、点缀色 `#B84A24`（暖赤陶）与选中底 `#F3E8DF`。
  - **Warm Sepia**：侧栏 `#EAE0C8`、列表 `#F1E8D4`、阅读纸面 `#F5EEDB`、主墨 `#362A1E`、次墨 `#75644E`、细线 `#DDD0B3`、点缀色 `#9A3B1B` 与选中底 `#E8DAC0`。
  - **Deep Ink Dark**：侧栏 `#131210`、列表 `#181715`、阅读纸面 `#1E1D1A`、主墨 `#EAE4D9`、次墨 `#9D9589`、细线 `#2D2B27`、点缀色 `#E57A4D` 与选中底 `#2A241F`。
- **排印体系**：
  - 新增 `fontFamily` 预设：`editorial-serif`（默认正文衬线栈 `"Newsreader", "Source Serif 4", "Songti SC", "Noto Serif SC", Georgia, serif`）、`clean-sans`（无衬线栈）、`literary-mono`（等宽栈）。
  - 删除 `.article-content > p:nth-child(-n+12) { margin: 0.25rem !important }` 全局破坏性样式。
  - 正文采用 `text-wrap: pretty`，标题 `text-wrap: balance`，行高 `1.78`，段落节奏舒朗，表格包裹横向滚动容器防止撑破布局，计数与时间统一使用 `tabular-nums`。
  - 所有过渡动效遵循 `@media (prefers-reduced-motion: reduce)`。

#### B. 三栏与沉浸禅模式布局
```
+-----------------------------------------------------------------------------+
| [≡] [↻ 12/40]      [ 🔍 搜索文章 或 ⌘K 调出命令面板 ... ]    [禅] [存储] [导入] [?] [⚙] |
+-----------------+---------------------------+-------------------------------+
| 智能视图         | 全部未读 (42)  [全|未读|藏] | ═══════ 2px 阅读进度条 ═══════  |
|  全部文章        | [列表|紧凑|卡片] [最新▾] [✓] | [禅] Feed · 12分钟前 · 约4分钟  |
|  今天      14    |---------------------------|        [★][●][全文][译][AI][Aa][≡][↗] |
|  我的未读   42   | ● The Verge · 12分钟前     |                               |
|  我的收藏    8   |   文章标题...              |   文章大标题 (Serif, 30px)     |
|  今日简报        |   两行优雅摘要...          |   作者 · 发布时间 · 查看原文    |
|-----------------|---------------------------|                               |
| 文件夹与订阅源   |   AI Tech · 1小时前        |   [可折叠 AI 摘要与重点卡]      |
|  ▾ 技术精选  28  |   另一篇文章...            |                               |
|    [F] Hacker... |   (卡片模式含精致缩略图)    |   优雅排版的正文段落与图片...    |
|    [!] 异常源 ●  |                           |   (右侧可展开浮动大纲 TOC)      |
+-----------------+---------------------------+-------------------------------+
```
- **禅模式（Zen / Focus Mode，`z` 或 `\`）**：一键隐藏侧栏与文章列表，阅读画布居中全宽沉浸呈现；顶部保留最小返回按钮与上下篇快捷导航。
- **Sidebar 增强**：
  - 智能视图新增「今天（Today）」，补全 `FilterBy = 'today'` 断链；
  - `FeedIcon` 组件：展示 favicon，加载失败时自动回退为基于源名称的首字母色块徽章，遵循 `settings.showFeedIcons`；当 `lastFetchStatus === 'error'` 时展示醒目但克制的琥珀/红点并附 `lastFetchError` 提示；
  - 右键菜单扩展：订阅源支持「立即刷新 / 全部标为已读 / 编辑 / 删除」，文件夹支持「刷新此文件夹 / 全部标为已读 / 重命名 / 删除」；
  - 拖放区仅在拖拽进行中展示引导样式，日常保持零冗余视觉噪音。
- **ArticleList 增强**：
  - 头部筛选栏**永久常驻**（空列表时仅在内容区渲染引导式空状态，彻底修复切不回去的 Bug）；
  - 真正落地 **List / Compact / Card** 三种视图模式（并联动 `settings.compactView`）与 **最新 / 最早 / 标题 / 订阅源** 四种排序；
  - 混合视图（全部/未读/收藏/今天/文件夹）每条卡片显示来源图标与源名，视觉信息层级清晰；
  - 行内悬浮快捷操作（收藏 / 切换已读 / 打开原文），键盘选中项高亮并自动平滑滚入视口；
  - 加载态采用骨架屏替代裸文字，空态提供一键动作（如“显示全部文章”或“导入默认订阅”）。
- **ArticleReader 增强**：
  - 顶部 2px 实时阅读进度条；单行极简粘性工具条（44px）释放垂直阅读空间；
  - 去除无意义的“完整度/来源/图片数”调试胶囊，仅在正文疑似截断（`completeness.level === 'low'` 且未抓取全文）时以一条轻提示引导“正文可能不完整 · 一键抓取全文”；
  - **阅读外观弹出面板（`Aa`）**：即时切换 主题（日光纸/羊皮纸/深墨/跟随系统）、字体（衬线/无衬线/等宽）、字号（S/M/L/XL）、栏宽（窄/标准/宽/超宽）；
  - **文章大纲 TOC**：自动解析正文中 `h1–h3`，当标题 >= 3 个时显示大纲按钮，点击滑出/浮层目录并支持点击跳转与当前章节高亮；
  - **升级图片灯箱**：支持画廊左右切图（`←`/`→` 按钮与键盘）、页码计数、点击放大缩放（`1x`/`2x`）、展示 `alt` 图注与新窗口打开原图；
  - **翻译与全文无缝联动**：DOM 增强 `useEffect` 精确依赖渲染 HTML 字符串，切译文/双语/抓取全文后图片灯箱、防盗链重试、外链安全属性、代码块复制全部正常工作。

#### C. 键盘流、命令面板与非阻塞反馈
- **全局快捷键管理器（`src/lib/keyboard.ts`）**：遵循 `settings.enableKeyboardShortcuts`，在 `input`/`textarea`/`select`/`[contenteditable]` 聚焦或弹窗打开时自动静默（`Escape` 与 `Cmd/Ctrl+K` 除外）：
  - `j` / `k`（或 `↓` / `↑`）：下/上一篇文章
  - `m`：切换当前文章已读/未读
  - `s`：切换星标收藏
  - `v` / `o`：打开原文链接（遵循 `settings.openLinksInNewTab`）
  - `f`：抓取全文
  - `t`：翻译 / 循环切换原文→译文→双语
  - `a`：生成或展开 AI 摘要
  - `r`：刷新订阅源
  - `/`：聚焦搜索框
  - `Cmd/Ctrl + K`：打开命令面板
  - `z` / `\`：切换禅模式
  - `1` / `2` / `3`：切换 全部 / 未读 / 收藏
  - `?`：打开快捷键图鉴弹窗
- **命令面板（`src/components/layout/CommandPalette.tsx`）**：基于 `@radix-ui/react-dialog`，支持键盘上下选与回车执行，模糊检索所有订阅源、文件夹、智能视图与核心动作（刷新、切换主题、切换视图、标全已读、禅模式、导出、打开设置等）。
- **全局 Toast 与确认对话框（`src/components/ui/Toast.tsx`, `src/components/ui/ConfirmDialog.tsx`）**：
  - 基于 `@radix-ui/react-toast` 与 `@radix-ui/react-dialog`，支持撤销按钮（全部标已读一键撤销）；
  - 彻底替换 Sidebar、StorageManagementDialog 中的 `window.confirm()` / `window.alert()` 与手写无焦点管理弹窗。

#### D. Popup 与 Options 页面统一升级
- **Popup（`src/pages/popup/index.tsx`）**：
  - 同步 Paper/Sepia/Dark 纸感主题与 i18n；
  - 修复刷新按钮未传 `force: true` 的 Bug；
  - 每条未读支持两种动作：点击主区域在主阅读器直达该文（`index.html#article=<id>`，由 `MainLayout` 识别并自动选中），右侧小图标直接新标签打开原文，悬浮可快速标已读。
- **Options（`src/pages/options/index.tsx`）**：
  - 同步 Editorial Craft 视觉风格与三套主题（增加 `sepia` 选项）；
  - 暴露此前未接线的设置项：阅读字体（`fontFamily`）、紧凑模式（`compactView`）、显示订阅源图标（`showFeedIcons`）、启用键盘快捷键（`enableKeyboardShortcuts`）、新标签页打开链接（`openLinksInNewTab`）；
  - 修复数字输入清空时产生 `NaN` 的问题（增加合法边界钳位）。

---

### 4.3 全量 Bug 清零清单（20 项）

| # | 问题 | 修复方案 |
|---|---|---|
| 1 | `ArticleList` 空列表时隐藏筛选头部导致切不回“全部” | 头部常驻，空状态仅替换列表内容区 |
| 2 | 快速切换订阅源/文章时异步回包串台 | `ArticleList` 与 `ArticleReader` 均引入单调序号 `loadSeqRef` 丢弃旧回包 |
| 3 | 切换译文/双语/全文后图片灯箱、防盗链、代码复制失效 | `ArticleReader` DOM 增强 `useEffect` 补齐 `activeHtml` 依赖 |
| 4 | 切换文章时阅读区不回顶 | `selectedArticleId` 变化时重置 ScrollArea viewport `scrollTop = 0` |
| 5 | `index.css` 前 12 段 `!important` 压扁所有正常文章排版 | 移除该全局硬编码规则 |
| 6 | `ContextMenu` 滚动事件监听器匿名函数无法解绑造成内存泄漏 | 提取具名处理器（capture 模式）并在 cleanup 正确移除 |
| 7 | Favicon 破图无兜底、失败源无错误态、`showFeedIcons` 无效 | 新增 `FeedIcon` 回退徽章 + 失败红点提示 + 尊重 `showFeedIcons` |
| 8 | 切换单源时强制覆盖用户当前的未读/全部筛选偏好 | 切换单源/文件夹保留当前 `filterBy`（仅退出 digest/starred 时合理切换） |
| 9 | 每日简报使用 UTC 日期致东八区早间错日 | 统一改为本地日期 `getLocalDateString()` |
| 10 | Popup 刷新未传 `force: true` 导致点击无效 | Popup 刷新传入 `force: true` |
| 11 | `formatRelativeTime` 硬编码英文且未处理未来时间 | 按 i18n 当前语言本地化，钳位负时间差 |
| 12 | `stripHtml` 用 `div.innerHTML` 触发隐藏图片请求且极慢 | 替换为零 DOM 纯文本解析器 |
| 13 | `rss-parser` 闭标签错弹栈、CDATA 二次解码、漏支持 RSS 1.0/媒体 | 修复标签栈匹配、隔离 CDATA 解码、兼容 RDF 与 media/enclosure |
| 14 | `deleteOldArticles` 漏删关联文档/产物/任务且未更新未读数 | 单事务级联清理 + 重算受影响源未读数 + 自动执行保留策略 |
| 15 | 过滤规则 `add-tag` 动作空实现 | `Article` 新增可选 `tags?: string[]`，引擎落库且列表/阅读器展示 |
| 16 | `openLinksInNewTab` 设置未被阅读器遵守 | 阅读器原文跳转与正文链接尊重该设置 |
| 17 | Options 页数字输入框清空后保存 `NaN` | 校验并钳位合法正整数范围 |
| 18 | 过滤规则与存储管理弹窗手写蒙层缺少 Esc/焦点管理 | 统一迁移至 `@radix-ui/react-dialog` |
| 19 | 删除源/清理存储使用阻塞式 `alert`/`confirm` | 统一迁移至 Radix `ConfirmDialog` + `Toast` |
| 20 | `updateSingleFeed` 未广播 `FEEDS_UPDATED` 且 `autoSummarize` 阻塞刷新 | 单源更新广播事件；自动摘要移出刷新响应异步执行 |

---

## 5. 测试与验证策略

1. **现有 65 个测试全部保持通过**（其中 `tests/storage-properties.test.js` 冻结 v1–v9 历史 fixture 不变，新增 v10 目标 schema 断言并覆盖 v1–v10 全版本升级）。
2. **新增自动化测试**：
   - 存储性能与正确性：`queryArticles` 分页/排序/今日/收藏、v10 稀疏 `starredAt` 索引与 `[feedId+guid]` 去重、`deleteOldArticles` 级联清理与未读数重算、`enforceRetentionPolicy` 双上限裁剪；
   - 解析器与抓取：`rss-parser` 畸形未闭合标签容错、CDATA 代码块保留、`media:content`/`enclosure`、RSS 1.0、304 Not Modified 与超时中断；
   - 工具函数：纯文本 `stripHtml` 安全性/正确性/性能基准、本地化相对时间、`extractFirstImageUrl`；
   - UI 交互：`ArticleList` 空态常驻头部、视图切换、排序、搜索防抖、键盘导航与快捷键抑制、`ArticleReader` 译文视图 DOM 增强生效与切篇防串台、Sepia 主题同步。
3. **验证命令**：`pnpm type-check` 与 `pnpm test` 全绿（不擅自运行 `pnpm build`，除非用户要求）。

---

## 6. 留给实施阶段的工程细节

- 各组件内部拆分粒度（例如 `ReaderToolbar`、`ReaderAppearancePopover`、`ArticleToc`、`ImageLightbox`、`ShortcutsDialog`）由实施计划按单文件清晰度组织。
- 键盘快捷键文案、Toast 文案、空状态文案同步补齐中英文 `src/lib/i18n/zh.json` 与 `src/lib/i18n/en.json`。
