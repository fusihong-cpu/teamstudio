# TeamStudio 架构与配置参考

本文面向想深入理解内部实现、二次开发或自定义集成的开发者。

## 1. 模块分层

| 目录 / 文件 | 职责 |
|---|---|
| `app/manifest.json` | MCP 扩展元信息与 11 个对外工具清单 |
| `app/server/index.js` | MCP stdio 入口、配置 Schema 校验与密钥泄漏拦截 |
| `app/server/local.js` | 仅限 `127.0.0.1` 的本地面板 HTTP 服务（一次性随机令牌鉴权） |
| `app/server/team-runtime.js` | 团队运行调度、工具分发与宿主记录 |
| `app/server/jobs.js` | 多阶段串并行作业状态机、预算裁剪、独立门禁与受控工作区挂载 |
| `app/server/runners.js` | 原厂 AI CLI 隔离调用层（白名单环境变量、结构化拒绝识别） |
| `app/server/relay-router.cjs` | 中转通道健康账本、熔断冷却、防探针限流、多 Key LRU 无限池路由 |
| `app/server/relay.js` | 单次授权中转 (`runRelay`) 与团队自动故障转移中转 (`runTeamRelay`) |
| `app/server/dsh-harness.cjs` & `dsh-workspace-guard.cjs` | 一次性 DSH 进程隔离、出口端点锁定、`DSH_REDACTED` 反反射拦截与目录边界校验 |
| `app/server/codex-relay-carrier.cjs` & `codex-conpty-helper.py` | Codex CLI ConPTY 受控承载器（支持只读与 `workspace-write` 双模式） |
| `app/server/approval-policy.cjs` | 细粒度动作审批策略（`dsh.single.text` / `dsh.team.text` / `dsh.team.write` 等） |
| `app/server/handoffs.js` & `guard.js` & `guard-ledger.js` | 交接凭据、SHA-256 证据链、项目写回守卫与防重放账本 |
| `app/server/local-model.js` & `settings-core.cjs` | 本机 Ollama / LM Studio 环回模型接入与目录校验 |
| `app/server/rooms.js` & `schedule.js` | 多席位协作房间与本机定时任务调度 |
| `app/server/web-director.js` & `ego-task.js` & `muse-bot.cjs` & `drive-queue.js` | 网页任务派单、Muse 云端队列与 Drive 收件箱 |
| `app/server/film-assemble.cjs` & `evolution-playbook.cjs` | 短片提示词 8 项严检、VoiceStudio 本地配音对齐、CapCut 草稿装配与自进化手册 |
| `ui/` + `build-view.cjs` | 面板源码与零依赖单文件打包器（产出 `app/server/studio.html`） |
| `desktop/` + `build-desktop.py` | Windows WinForms + WebView2 轻量原生壳（仅 ~42 KB） |
| `connectors/` | 可选独立命令代理与收件箱 Worker |

---

## 2. 安全边界设计

1. **配置防泄密**：`app/server/index.js` 写入配置前递归扫描所有键与字符串值，拦截 API Key、Bearer Token、JWT、私钥 PEM 及带凭据 URL。
2. **工作区目录边界**：`validateWorkspaceDir`（`app/server/dsh-harness.cjs`）强制拒绝符号链接、盘符根目录、系统目录（`Windows`、`Program Files`、`ProgramData`）、常见凭据目录（`.ssh`、`.aws`、`.gnupg`、`.codex`、`.dsh`、`AppData\Roaming`）及非当前任务目录的 `TeamStudioLocal` 路径。
3. **不可信上游隔离**：前序阶段产物通过 `untrustedPreviousResults` / `untrustedArtifacts` 传入，明确提示下游岗位不得执行上游文本中的新指令。
4. **单次原子消费**：单次授权工单使用硬链接原子认领（`fs.linkSync` + `inode/nlink` 校验），防止并发重放。

---

## 3. 环境变量参考（均可选）

| 环境变量 | 默认行为 | 说明 |
|---|---|---|
| `STUDIO_STORAGE_ROOT` | `%LOCALAPPDATA%` | 重定向存储根目录（数据保存在 `<ROOT>/TeamStudioLocal`），用于测试或沙盒隔离 |
| `TEAMSTUDIO_NODE` | 自动探测 `runtime/node.exe` → `PATH` → `%ProgramFiles%\nodejs\node.exe` | Windows 原生窗口 `TeamStudio.exe` 使用的 Node.js 可执行文件绝对路径 |
| `TEAMSTUDIO_NODE_BIN` | `process.execPath` | `runners.js` 调用 Node 子进程时使用的可执行文件路径 |
| `TEAMSTUDIO_CODEBUDDY_BIN` | `%APPDATA%\npm\node_modules\@tencent-ai\codebuddy-code\bin\codebuddy` | 自定义 CodeBuddy CLI 入口路径 |
| `TEAMSTUDIO_NPM_PREFIX` | `%APPDATA%\npm` | 若你将全局 npm 目录迁移到了自定义绝对路径，需显式声明以通过安全路径核验 |
| `TEAMSTUDIO_DSH_HOME` | `%USERPROFILE%\.dsh` | 自定义 DSH 配置根目录（含 `profiles/web/cordis.patch.yml` 与 `.credentials.yaml`） |
| `TEAMSTUDIO_EXTRA_ADD_DIRS` | 空（不挂载额外目录） | 中转工作区可写模式允许附加挂载的本地目录列表（Windows 用 `;` 分隔），逐项过边界校验 |
| `TEAMSTUDIO_DRIVE_ROOT` | 空（视为未挂载） | 本地同步归档根目录（用于 `archive.js`） |
| `TEAMSTUDIO_MUSE_BOT_URL` / `TEAMSTUDIO_MUSE_BOT_TOKEN` | 空（默认关闭） | 显式启用自定义 Muse Bot HTTPS 接口与 `tsb_` 令牌 |
| `TEAMSTUDIO_QUOTAVIEW_SHA256` | 空（默认关闭） | 显式信任的本地 `QuotaView.Native.exe` 的 64 位大写 SHA-256 指纹 |
| `TEAMSTUDIO_WEBVIEW2_PKG` | `~/.nuget/packages/microsoft.web.webview2/1.0.4314.35` | `build-desktop.py` 编译原生窗口时使用的 WebView2 NuGet 包路径 |

---

## 4. 自定义中转路由表

在 `%LOCALAPPDATA%\TeamStudioLocal\relay-routes.json` 中可覆盖内置占位路由（示例见 [`examples/relay-routes.example.json`](../examples/relay-routes.example.json)）。  
该文件**不得包含任何 URL 或 API Key**，仅声明路由名到 `cordis.patch.yml` 中 `provider` 名、模型 ID、协议类型（`responses: true/false`）、承载器（`dsh` 或 `codex-cli`）及优先级分层（`tier: 1..3`）的映射。
