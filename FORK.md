# T3 Code Personal Fork (`woxQAQ/t3code`)

本仓库是 `pingdotgg/t3code` 的个人长期维护 fork，面向自用 NixOS / macOS（`~/nixos-config`）部署，**不向上游提交 PR**，按上游稳定版发布节奏（`vX.Y.Z` tag）通过 Git 三方 Merge 跟进。

当前上游基线与发布版本见 [`nix/version.nix`](nix/version.nix)。随时可通过以下命令查看相对上游基线的完整差异：

```bash
git diff v0.1.17..HEAD --stat
```

---

## 一、维护不变量（避坑约束）

1. **绝不修改 `pnpm-lock.yaml`、`package.json`、`pnpm-workspace.yaml` 的依赖声明**：上游高频更新 lockfile，保持依赖锁文件与上游零差异可消除绝大多数合并冲突。
2. **第三方包补丁收口在 `fork/`**：需要改写 `node_modules` 的能力不使用 `pnpm.patchedDependencies`（会污染 lockfile），统一放在 [`fork/node-modules/`](fork/node-modules/apply-all.mjs) 中，构建期由 Nix `preBuild` 自动执行，并在 `postInstallCheck` 做硬断言防止静默跳过。
3. **隔离上游 nightly/preview tag**：`upstream` remote 配置了 `tagOpt = --no-tags` 和 `pushurl = DISABLED`，配合 `rerere.enabled = true` 与 `merge.conflictstyle = zdiff3`，每次仅按需拉取单个稳定版 tag。
4. **Fork SQLite 表不占用上游编号迁移**：绝不向上游 `apps/server/src/persistence/Migrations/` 序列追加新编号，所有 fork 专属建表逻辑统一放在 [`apps/server/src/persistence/reconcileForkMigrations.ts`](apps/server/src/persistence/reconcileForkMigrations.ts) 的幂等 `ensureForkSchema` 中（同时兼容清理早期 `v0.1.16` 遗留的 `136..138` 迁移记录），彻底避免追上游时撞号。

---

## 二、相对上游的功能改动

### 1. Markdown 表格与外链增强

- **目的**：优化聊天气泡与预览中的 Markdown 表格排版（横向滚动、单元格可读性）及外部链接展示与交互。
- **涉及位置**：
  - `apps/web/src/components/chat/MarkdownTable.tsx`
  - `apps/web/src/components/chat/MarkdownExternalLink.tsx`
  - `apps/web/src/index.css`

### 2. Markdown 文档内锚点跳转与浏览历史

- **目的**：在右侧文件预览面板阅读 Markdown 文档时支持：
  - 点击 `#heading` 锚点或相对路径链接（含 `#fragment` / `:line`）在当前标签页内原地跳转，或中键/修饰键新标签打开；
  - 维护每标签页的前进/后退历史栈（支持滚动位置恢复与鼠标侧键导航）；
  - 分块虚拟化 Markdown（`ChunkedMarkdown`）下的跨块标题锚点定位复用上游的文档级 fragment 索引。
- **涉及位置**：
  - `apps/web/src/components/ChatMarkdown.tsx`
  - `apps/web/src/components/chat/markdownFragments.ts`
  - `apps/web/src/components/chat/RightPanelSurfaceContent.tsx`
  - `apps/web/src/components/files/ChunkedMarkdown.tsx`
  - `apps/web/src/components/files/FileMarkdownPreview.tsx`
  - `apps/web/src/components/files/FilePreviewPanel.tsx`
  - `apps/web/src/components/files/LargeFilePreview.tsx`
  - `apps/web/src/markdown-links.ts`
  - `apps/web/src/rightPanelStore.ts`
  - `packages/shared/src/markdownLinks.ts`

### 3. Nushell（`.nu` / `.nuon`）语法高亮

- **目的**：为 `@pierre/highlights` 注入 Nushell 词法分析器，并在代码块、文件预览与命令工作日志（`nu -c` / `--commands`）中支持 `nushell` / `nu` / `nuon`。
- **涉及位置**：
  - 源码钩子：
    - `apps/web/src/components/chat/MarkdownCodeBlock.tsx`
    - `apps/web/src/composer-code-languages.ts`
    - `packages/client-runtime/src/highlightingExtensions.ts`
    - `packages/client-runtime/src/work-log/embeddedScripts.ts`
  - `node_modules` 补丁：
    - `fork/node-modules/nushell.js`
    - `fork/node-modules/patch-pierre-highlights.mjs`（同时为 `@pierre/diffs` 注册 `.nuon` 扩展名）

### 4. 代码 / Markdown / PR 范围选区评论

- **目的**：
  - 在上游 `FileSelectionToolbar` 的基础上为只读源码预览补充 `Comment`，支持按行范围添加评论并回显行内批注；
  - 在渲染态 Markdown 预览中选中文本直接映射回源文行范围并发起评论；
  - 统一向上拖拽选区的归一化处理，并在 PR Review（GitHub GraphQL & GitLab MR）中支持多行范围锚点与宿主不支持范围评论时的降级提示。
- **涉及位置**：
  - `apps/web/src/components/files/FileSelectionToolbar.tsx`（上游组件）
  - `apps/web/src/components/files/MarkdownSelectionCommentLayer.tsx`（新增）
  - `apps/web/src/components/files/markdownSelectionRange.ts` / `.test.ts`（新增）
  - `apps/web/src/components/files/FilePreviewPanel.tsx`
  - `apps/web/src/components/files/ReadOnlySourcePreview.tsx`
  - `apps/web/src/components/files/LargeFilePreview.tsx`
  - `apps/web/src/components/files/ChunkedMarkdown.tsx`
  - `apps/web/src/components/files/sourceSelection.ts`
  - `apps/web/src/components/diffs/AnnotatableCodeView.tsx`
  - `apps/web/src/components/diffs/DiffCommentAnnotation.tsx`
  - `apps/web/src/reviewCommentContext.ts` / `.test.ts`
  - `apps/web/src/components/pullRequest/{PullRequestCodeTab,PullRequestReviewAnnotation}.tsx`
  - `apps/web/src/components/pullRequest/guide/{GuideExcerpt,GuideFileDiff}.tsx`
  - `packages/contracts/src/pullRequest.ts`
  - `packages/source-control-github/src/server/{OriginPullRequestProvider.ts,gitHubPullRequestJson.ts,pullRequestReviews.graphql*}`
  - `packages/source-control-gitlab/src/server/gitLabMergeRequestJson.ts`

### 5. 语法高亮可读性与主题联动配色

- **目的**：
  - 将 `t3-light` / `t3-dark` 重构为基于 `--t3-syntax-*` CSS 变量的 Zed/Highlights 主题，为内置主题（如 Catppuccin、Gruvbox 等）与自定义主题自动派生满足对比度下限的语法色板，同时保留编辑器选区（`editor-selection`）、当前行高亮（`editor-active-line`）和光标色（`editor-cursor`）；
  - 与上游 `v0.1.15` 原生 `ThemeSyntax` 体系兼容：导入的 VS Code / Open VSX 主题走上游原生 `ThemeDefinition.syntax` 解析与渲染，不再额外分叉 `openVsxThemes.ts` / `vscodeThemeImport.ts`。
- **涉及位置**：
  - `apps/web/src/lib/appSyntaxPalette.ts` / `.test.ts`（新增）
  - `apps/web/src/lib/readableSyntaxTheme.ts`
  - `apps/web/src/lib/diffRendering.ts`
  - `apps/web/src/themePalette.ts`
  - `packages/shared/src/themePalettes.ts`

### 6. Material Design 文件与文件夹图标主题

- **目的**：替换默认文件树图标为 `vscode-material-icon-theme` 资产，支持亮/暗模式切换、自定义文件夹展开/折叠图标，并内置 Nix（`.nix`）和 Nushell（`.nu` / `.nuon`）专属图标。
- **涉及位置**：
  - 源码适配：
    - `apps/web/src/pierre-icons.ts`
    - `apps/web/src/pierre-tree-theme.ts`
    - `apps/web/src/components/chat/PierreEntryIcon.tsx`
    - `apps/web/src/components/files/FileBrowserPanel.tsx`
    - `apps/web/src/components/diffs/{DiffFileTree.tsx,diffFileTree.logic.ts}`
  - 资产生成与 `node_modules` 补丁：
    - `fork/material-icons/{build-manifest.mjs,nushell.svg}`
    - `fork/node-modules/patch-pierre-trees.mjs`（扩展 `@pierre/trees` 支持 `<img src>` 图标与 `byFolderName` / `byFolderNameExpanded`）
    - `nix/material-icons.nix`（构建期拉取 `material-icon-theme` tarball 并生成 `apps/web/public/material-icons/` 与 `apps/web/src/material-icon-manifest.json`，不提交上千个 SVG 到 Git）

### 7. 聊天文件链接、内联 Diff 与阅读体验增强

- **目的**：
  - 聊天中展开文件变更时直接内联展示 diff，支持行范围/多行列表文件链接与 `?view=diff` 跳转；
  - 为较长的助手回复提供吸顶目录（sticky TOC）；
  - Diff 面板支持渲染态 Markdown 预览与文件树 `+/-` 行数统计；
  - 右栏拖拽宽度延迟至释放时提交，避免拖拽期频繁重排；
  - Markdown 文档选区评论复用与引用弹框一致的 `SelectionCommentEditor`。

### 8. Pull Request 意图分组与草稿评论列表

- **目的**：
  - 按改动意图将 PR 文件分组并以主标签页 + 作用域目录树呈现，输出语言自动跟随 UI locale；
  - PR 评审表单新增可编辑的草稿评论列表，支持无需本地检出即通过 MCP 工具 `read_pull_request_intentions` / `generate_pull_request_intentions` 读写分组结果；
  - 缓存表 `pull_request_intentions` 由 `ensureForkSchema` 独立维护。

### 9. 只读 LSP 代码导航

- **目的**：在文件预览、Diff 面板与 MCP 工具中提供只读 LSP 悬停（Hover）、跳转定义/引用、文档与工作区符号检索，并在 Settings → Tools 中提供语言服务器开关与自定义配置。

### 10. ACP / Antigravity 运行时优化

- **目的**：
  - 同线程 Checkpoint 回滚时保留 ACP 进程与终端，将新建 native session 延迟到下一次发送（`packages/provider-acp/src/server/adapter.ts`）；
  - Antigravity 超过 8 KiB 或多分块编辑时完整保留文件变更 diff。

---

## 三、Nix Flake 打包与运维脚本

仓库根目录按 `flake.nix` + `nix/` + `flake.lock` 组织，支持 `x86_64-linux`、`aarch64-linux`、`aarch64-darwin`，由 `~/nixos-config` 作为 flake input 直接消费并通过 `cicd_cache.yaml` 推送到 `cachix: woxqaq`。

| 文件                                                                     | 职责                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| :----------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`flake.nix`](flake.nix)                                                 | 导出 `packages.<system>.{default, t3code, t3code-desktop, t3code-unwrapped, t3code-cloudflared, t3code-material-icons}`、`overlays.default`、`devShells.<system>.{default, browser, minimal}` 与 `formatter.<system>`（`nixfmt-tree`）                                                                                                                                                                                                                                                                 |
| [`nix/version.nix`](nix/version.nix)                                     | 单一版本与外部 hash 清单：`upstreamTag`、`version`、`pnpmDepsHash`、`spdxLicenses`、`materialIcons`                                                                                                                                                                                                                                                                                                                                                                                                    |
| [`nix/pnpm.nix`](nix/pnpm.nix)                                           | 直接从 `pnpm-lock.yaml` 头部解析精确 `pnpm` 版本与各平台 `@pnpm/exe.<platform>` 的 `sha512` 校验值，避开 `nixpkgs` `pnpm_12` 版本滞后且免手动维护 hash                                                                                                                                                                                                                                                                                                                                                 |
| [`nix/cloudflared.nix`](nix/cloudflared.nix)                             | 直接从 `packages/shared/src/relayClient.ts` 解析上游锁定的 `cloudflared` 版本与各平台官方发布包 SHA-256，供 T3 Connect 中继客户端使用，避开 `nixpkgs` 版本滞后与运行时下载                                                                                                                                                                                                                                                                                                                             |
| [`nix/material-icons.nix`](nix/material-icons.nix)                       | 拉取 `material-icon-theme` 并生成图标目录与 `manifest.json`                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| [`nix/setup-playwright-browsers.mjs`](nix/setup-playwright-browsers.mjs) | 供 `devShell` 调用，按当前 workspace `playwright-core/browsers.json` 原子维护 `.t3/playwright-browsers` 符号链接别名并写入 stamp                                                                                                                                                                                                                                                                                                                                                                       |
| [`nix/unwrapped.nix`](nix/unwrapped.nix)                                 | 完整构建后端、前端、Electron、3 个 Rust 原生 crate 及 macOS `t3-apple-speech` Swift 辅助程序（原生辅助程序独立构建并按 `upstreamVersion` 固定版本号避免前端热修重编）；`pnpmDeps` 在 `preFixup` 清理 macOS 空 `dir-clone-cache` 以保持跨平台一致 hash；注入 Material Icons、应用 `DesktopEnvironment.ts` / Linux `PreviewBrowser.ts` Nix 适配、执行 `fork/node-modules/apply-all.mjs`，macOS 下基于 `electron.dist` 复制并定制真实 `.app` bundle，并在 `postInstallCheck` 校验关键补丁与 bundle 元数据 |
| [`nix/patch-darwin-bundle.py`](nix/patch-darwin-bundle.py)               | macOS 构建期定制复制的 `Electron.app`（改写主应用与所有 Helper 的 `Info.plist`、重命名可执行文件与 Helper bundle、替换 `icon.icns` 并挂载 `Contents/Resources/app`）                                                                                                                                                                                                                                                                                                                                   |
| [`nix/package.nix`](nix/package.nix)                                     | 包装 `t3` / `t3code-desktop`（macOS 下直接包装 `.app/Contents/MacOS/` 入口并复制 `Contents/Frameworks` 以保持 bundle 身份），默认注入 `T3CODE_CLOUDFLARED_PATH`（指向 `t3code-cloudflared`）并支持通过 `.override { providerPackages = ...; }` 注入 agent CLI                                                                                                                                                                                                                                          |
| [`nix/desktop.nix`](nix/desktop.nix)                                     | 导出桌面客户端 `t3code-desktop`                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| [`scripts/fork/sync-upstream.sh`](scripts/fork/sync-upstream.sh)         | 查询上游最新稳定版 tag、打印 commit 摘要与 Nix 敏感文件变动清单，并执行 `git merge`                                                                                                                                                                                                                                                                                                                                                                                                                    |
| [`scripts/fork/update-pnpm-hash.sh`](scripts/fork/update-pnpm-hash.sh)   | 当 `pnpm-lock.yaml` 变更时自动刷新 `nix/version.nix` 中的 `pnpmDepsHash`                                                                                                                                                                                                                                                                                                                                                                                                                               |
| [`.github/workflows/cachix.yml`](.github/workflows/cachix.yml)           | 推送 `main` 或手动触发时，调用 `woxQAQ/nixos-config` 的 `cicd_cache.yaml`（`source=t3code`、`revision=$GITHUB_SHA`）构建并推送二进制缓存（需配置 `NIXOS_CONFIG_DISPATCH_TOKEN` secret）                                                                                                                                                                                                                                                                                                                |

---

## 四、日常更新流程

### 追上游新稳定版（如 `v0.1.17`）

```bash
# 1. 检查上游最新稳定版
./scripts/fork/sync-upstream.sh

# 2. 拉取、预检打包风险并合并
./scripts/fork/sync-upstream.sh v0.1.17

# 3. 更新 nix/version.nix 的 upstreamTag 与 version（如 0.1.17-wox.1）
#    若 pnpm-lock.yaml 有变化，刷新 pnpmDepsHash：
./scripts/fork/update-pnpm-hash.sh

# 4. 本地验证完整构建与 postInstallCheck 断言
nix build --no-link .#t3code .#t3code-desktop

# 5. 提交、打 tag 并推送
git tag v0.1.17-wox.1
git push origin main --tags
```

### 同步到 `~/nixos-config`

```nu
cd ~/nixos-config
just bump-flake t3code
just rebuild
```
