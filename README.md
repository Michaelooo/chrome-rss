<div align="center">

<img src="docs/assets/icon.svg" alt="Chrome RSS Reader" width="64" height="64" />

# Chrome RSS Reader

一个**本地优先、隐私优先**的现代化 Chrome RSS 阅读器扩展，灵感来自 [Feedbro](https://nodetics.com/feedbro/)，基于 Manifest V3 构建。

[![Manifest V3](https://img.shields.io/badge/Chrome-Manifest%20V3-b84a24?style=flat-square)](https://developer.chrome.com/docs/extensions/develop/migrate/what-is-mv3)
[![License: MIT](https://img.shields.io/badge/License-MIT-2f6f5e?style=flat-square)](LICENSE)
[![Website](https://img.shields.io/badge/Website-在线介绍页-3b82f6?style=flat-square)](https://michaelooo.github.io/chrome-rss/)
[![Releases](https://img.shields.io/github/v/release/Michaelooo/chrome-rss?style=flat-square&color=575049)](https://github.com/Michaelooo/chrome-rss/releases)

[在线介绍页](https://michaelooo.github.io/chrome-rss/) · [功能特性](#功能特性) · [安装说明](#安装说明) · [使用指南](#使用指南) · [致谢](#致谢)

<br />

![Chrome RSS Reader Showcase](docs/assets/hero-banner.jpg)

</div>

---

## 功能特性

### 编辑级三栏阅读体验
- **三栏可调布局**：侧边栏（订阅源与文件夹） / 文章列表 / 阅读器三栏联动，支持 120fps 拖拽调宽并持久化到本地
- **三套阅读主题**：日光纸感（Light）、暖羊皮纸（Sepia）、深墨夜读（Dark），支持跟随系统即时切换
- **排版外观定制**：阅读器内可实时切换衬线 / 无衬线 / 等宽字体、4 档字号（S–XL）与 4 档正文栏宽
- **多视图与虚拟滚动**：支持列表 / 紧凑 / 卡片三种文章列表视图，基于 [react-virtuoso](https://virtuoso.dev/) 流畅承载海量文章
- **专注阅读与全局指令**：支持 Zen 专注模式（`z`）、`⌘K` 全局命令面板与完整键盘快捷键（`j`/`k`/`m`/`s`/`f`/`t`/`a`/`r`）

### 深度正文阅读优化
- **长文导航**：自动提取文章目录大纲（TOC）并随阅读滚动同步高亮；顶部阅读进度条与吸顶文章标题；右下角「回到顶部」悬浮按钮
- **媒体与代码块**：内置图片灯箱支持全屏缩放与防盗链 Referer 自动回退；智能识别徽章/内联小图不误入灯箱；代码块语言徽章识别与一键复制
- **智能正文清洗**：自动恢复懒加载图片（`data-src` / `data-actualsrc` / `noscript`）、剔除 `1×1` 追踪像素与信标、去重重复首行标题、清理空占位行、为宽表格包裹可键盘滚动的粘性表头容器、修复文内 `#anchor` 锚点跳转，并为 HelloGitHub 月刊等页面提供结构化全文提取

### AI 阅读增强
- **文章摘要与阅读洞察**：生成结构化摘要、关键词标签、重点原文依据高亮、文章质量评估与阅读时长建议
- **双引擎全文与标题翻译**：支持 AI 分段翻译与 Google 翻译，可一键切换「原文 / 译文 / 双语」三种视图
- **每日简报**：自动汇总近 24 小时文章，按重要性（高 / 中 / 低）分类整理
- **多服务商容错**：配置一个主服务商和多个有序备用服务商；遇到网络错误、超时、限流、服务端错误或无效响应时按顺序尝试备用服务，鉴权和其他不可重试错误不会自动切换
- **服务商基准测试与快速切换**：使用固定的摘要与翻译样本比较各服务商的响应耗时、结构完整度、事实/术语锚点和 JSON 格式，支持一键将已启用的备用服务商设为主服务商

### 过滤规则与本地优先数据管理
- **过滤规则引擎**：按标题 / 内容 / 作者 / 链接设置条件，支持正则表达式匹配与 AND / OR 逻辑组合，命中后可执行标记已读、加星、删除、添加标签；支持全局规则与按订阅源规则
- **本地优先存储**：全部数据保存在本地 IndexedDB，无云端同步；自研轻量 RSS/Atom/RDF 解析器，支持 `ETag` / `Last-Modified` 304 条件刷新与事务化未读计数
- **OPML 导入导出与内置预设**：支持带文件夹结构的 OPML 导入导出，并内置「导入预设配置」下拉菜单（含 **作者预设 🔥 推荐** 与 **默认订阅配置**）
- **存储管理与自动清理**：可配置更新间隔、文章保留天数与每源保留上限，定期自动清理并释放关联缓存

## 技术栈

- **前端框架**：[React 18](https://react.dev/) + [TypeScript](https://www.typescriptlang.org/)
- **构建工具**：[Vite](https://vite.dev/) + [@crxjs/vite-plugin](https://crxjs.dev/vite-plugin)（Manifest V3）
- **样式与图标**：[Tailwind CSS](https://tailwindcss.com/) + [Lucide](https://lucide.dev/)
- **状态与存储**：[Zustand](https://zustand-demo.pmnd.rs/) + [Dexie.js](https://dexie.org/)（IndexedDB）
- **交互与虚拟列表**：[Radix UI](https://www.radix-ui.com/) + [react-virtuoso](https://virtuoso.dev/)
- **正文提取与安全**：[@mozilla/readability](https://github.com/mozilla/readability) + [DOMPurify](https://github.com/cure53/DOMPurify)
- **国际化**：[i18next](https://www.i18next.com/)（简体中文 / English）

## 安装说明

### 开发环境

1. 克隆仓库并安装依赖：
```bash
git clone git@github.com:Michaelooo/chrome-rss.git
cd chrome-rss
pnpm install
```

2. 开发模式（基于 `@crxjs/vite-plugin` 的热更新）：
```bash
pnpm dev
```
   - React 页面（main / popup / options）支持模块热替换（HMR），状态保留
   - 修改 Service Worker 或 `manifest.json` 时扩展会自动 reload，无需手动刷新

3. 构建生产版本：
```bash
pnpm build
```

### 加载到 Chrome

#### 开发模式
1. 运行 `pnpm dev`，等待首次写入 `dist/`
2. 打开 `chrome://extensions/`，开启「开发者模式」
3. 点击「加载已解压的扩展程序」，选择 `dist/` 目录（只需加载一次）
4. 之后改代码会自动同步到扩展，无需重复加载

#### 生产模式
1. 构建项目：`pnpm build`
2. 在 `chrome://extensions/` 中加载 `dist/` 目录

## 使用指南

### 添加与导入订阅
- 点击侧边栏 ➕ 按钮，输入 RSS / Atom Feed URL 添加单个订阅
- 点击顶部工具栏的导入/导出按钮，可选择本地 OPML 文件导入，或通过「导入预设配置」一键导入 **作者预设** / **默认订阅配置**

### 阅读与快捷导航
- 左侧边栏选择订阅源或智能视图（全部文章 / 今天 / 我的未读 / 我的收藏 / 今日简报）→ 中间栏点击文章 → 右侧阅读器阅读正文
- 按 `⌘K` 呼出命令面板，按 `?` 查看全部快捷键，点击工具栏右上角 GitHub 图标或在命令面板中搜索 `GitHub` 可直达源码仓库

### 过滤规则
侧边栏点击漏斗图标创建过滤规则。支持按标题、内容、作者、链接设置条件，支持正则和逻辑组合。

### 设置
点击工具栏设置按钮。设置页按「通用」「订阅与存储」「阅读体验」「翻译与洞察」「AI 服务」分类；桌面端使用左侧导航，移动端使用顶部分类栏，并支持通过页面锚点直接定位。

### 服务商基准测试
在「AI 服务」中可选择快速或标准测试：快速模式对每个服务商执行 1 次摘要和 1 次翻译，标准模式各执行 3 次。请求串行执行且启动间隔至少 3 秒；每个服务商独立测试，不会触发备用服务回退。

测试分数基于固定样本，只检查 JSON、字段/块完整度、事实锚点和术语保留，不代表模型在所有任务上的准确率、安全性或生产稳定性。结果和最多 1000 字符的输出预览仅保留在当前设置页会话中，关闭或刷新页面后消失；服务商自身仍可能按其政策记录请求。

## 数据存储与外部服务

- 订阅、文章、文件夹、规则、AI 产物、设置和 AI API Key 保存在扩展本地的 IndexedDB 中，不使用项目自建的云端同步。
- API Key 在 IndexedDB 中没有应用层加密。本地持久化不等于不会发生网络传输，请只在可信设备上使用。
- 使用 AI 摘要、翻译、阅读分析或简报时，可能包含文章标题和正文的请求内容，以及对应 API Key，会发送到你配置的 OpenAI 兼容第三方 Endpoint。请查阅该服务商的隐私和数据留存政策。
- 使用 Google 翻译时，待翻译文本会发送给 Google 的翻译服务。
- 远程 AI 服务建议只使用可信的 HTTPS Endpoint。不要通过远程明文 HTTP Endpoint 发送敏感 API Key 或文章内容。

## 项目结构

```
src/
├── background/            # Service Worker（后台抓取、定时任务与消息分发）
├── components/
│   ├── layout/            # 三栏布局、文章列表、阅读器、目录大纲、图片灯箱、命令面板
│   ├── feed/              # 订阅管理、文件夹、OPML 导入导出与存储管理弹窗
│   ├── filter/            # 过滤规则编辑器
│   └── ui/                # 通用 UI 基础组件
├── lib/
│   ├── ai/                # AI 客户端、提示词、容错切换与基准测试
│   ├── content/           # 懒加载媒体恢复、HTML 清洗与正文结构化管线
│   ├── fetcher/           # Feed 条件抓取与 Readability / 站点全文提取
│   ├── filter/            # 过滤规则引擎
│   ├── parser/            # 自研轻量 RSS/Atom/RDF 解析器
│   ├── storage/           # IndexedDB 数据库（Dexie.js）
│   └── i18n/              # 国际化（简体中文 / English）
├── pages/
│   ├── main/              # 主阅读界面
│   ├── popup/             # 浏览器弹出窗口
│   └── options/           # 独立设置页面
├── store/                 # Zustand 状态管理
└── types/                 # TypeScript 类型定义
```

## 常见问题

### Q: 支持哪些 Feed 格式？
A: 支持 RSS 2.0、Atom 1.0 以及 RDF 格式。

### Q: 数据和 AI API Key 存储在哪里？
A: 订阅、文章、设置和 AI API Key 保存在扩展本地的 IndexedDB 中，不使用项目自建的云端同步。API Key 在本地没有应用层加密；启用 AI 或 Google 翻译功能时，完成操作所需的内容会发送到对应第三方服务。

### Q: AI 功能如何使用？
A: 在设置页的「AI 服务」中配置 OpenAI 兼容的 API 地址、Key 和模型。可添加有序备用服务商，并运行固定样本基准测试；基准测试单独调用每个服务商，不会自动回退到其他服务商。远程服务请优先使用 HTTPS Endpoint。

## 贡献指南

欢迎提交 [Issue](https://github.com/Michaelooo/chrome-rss/issues) 和 [Pull Request](https://github.com/Michaelooo/chrome-rss/pulls)！

## 许可证

[MIT License](LICENSE)

## 致谢

本项目灵感来自出色的开源/免费浏览器 RSS 阅读器 **[Feedbro](https://nodetics.com/feedbro/)**，在此向 Feedbro 作者 [Nodetics](https://nodetics.com/) 以及 [Readability](https://github.com/mozilla/readability)、[DOMPurify](https://github.com/cure53/DOMPurify)、[Dexie.js](https://dexie.org/)、[Radix UI](https://www.radix-ui.com/)、[react-virtuoso](https://virtuoso.dev/) 等优秀开源项目的贡献者致以诚挚感谢。
