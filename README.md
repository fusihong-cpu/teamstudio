<div align="center">

# TeamStudio · 全机 AI 协作系统

**一个入口 AI 通过 MCP 接入，统一编排并调度你整台电脑上的多 AI 协同工作。**  
*Connect one entry AI via MCP to orchestrate all local and connected AI tools on your machine.*

<p>
  <a href="https://github.com/fusihong-cpu/teamstudio/actions/workflows/ci.yml"><img src="https://github.com/fusihong-cpu/teamstudio/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/fusihong-cpu/teamstudio/releases"><img src="https://img.shields.io/github/v/release/fusihong-cpu/teamstudio?color=0f766e&label=release" alt="Release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="MIT License"></a>
  <img src="https://img.shields.io/badge/Node.js-22%2B-339933" alt="Node.js 22+">
  <img src="https://img.shields.io/badge/runtime%20deps-0-0f766e" alt="Zero Runtime npm Dependencies">
</p>

<p>
  <strong>简体中文</strong> &nbsp;|&nbsp; <a href="README.en.md">English</a>
</p>

<p>
  <a href="#界面预览">界面预览</a> ·
  <a href="#为什么需要-teamstudio">为什么用它</a> ·
  <a href="#5-分钟快速开始">快速开始</a> ·
  <a href="#跨平台支持矩阵">跨平台支持</a> ·
  <a href="#mcp-工具一览">MCP 工具</a> ·
  <a href="#安全与零信任边界">安全模型</a> ·
  <a href="docs/QUICKSTART.md">新手引导</a>
</p>

</div>

---

## 为什么需要 TeamStudio

大多数人电脑里已经同时装着多个 AI——本地 Ollama、原厂 CLI（Codex / Antigravity / CodeBuddy / Doubao）、网页工作台与各类中转通道——但平时只能手工切窗口、来回复制粘贴、靠肉眼兜底。

**TeamStudio 是放在你本机的多 AI 协作中枢（Orchestrator）**。它不是新模型，也不托管你的账号或密钥：你只需把**任意一个顺手的主 AI**（Claude Desktop、Codex、Antigravity 或其他 MCP 宿主）接进来，由它统一拆解目标、派发多阶段多岗位任务、交接中间产物并触发独立门禁验收。

| 对比维度 | 手动多窗口切 AI | 使用 TeamStudio |
|---|---|---|
| **交互入口** | 逐个打开 CLI / 网页 / 本地模型窗口手动贴上下文 | **一个入口 AI** 通过标准 MCP 协议统一调度全机节点 |
| **协作形态** | 单线程人工接力，容易漏步骤 | 可视化多阶段编排：**自动编排 / 顺序接力 / 并行协作 / 独立复核** |
| **质量兜底** | 同一模型自写自查，容易盲目通过 | 内置**独立验收门禁**，强制不同节点输出结构化 `approve / reject / insufficient` |
| **适用场景** | 零散问答 | **长文与方案写作、软件开发验收、调研整合、多镜头短片/配乐流水线** |
| **上手门槛** | 先配一堆 Key 才能试 | **零账号离线起步**：首次打开 0 预设私人团队、0 密钥，即可试跑与存模板 |
| **安全与凭据** | 容易把 Key 贴进聊天或配置文件 | 配置层自动拦截密钥写入，前序输出隔离传递，工单带 SHA-256 防重放证据链 |

---

## 界面预览

> 以下截图均来自全新隔离空库下的实机启动渲染（0 私人团队、0 外部账号、0 密钥）。

<div align="center">
  <img src="docs/assets/home.png" alt="TeamStudio 极简首页 — 从一个目标开始" width="92%">
  <p><sub>极简运行台首页：一句目标生成工作流，或直接进入多阶段团队编排</sub></p>
</div>

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/team-editor.png" alt="多阶段多岗位团队编排" width="100%">
      <br><sub><b>团队编排</b>：自由配置多阶段串并行岗位、节点、模型与权限</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/workflow-slash.png" alt="工作流斜杠命令面板" width="100%">
      <br><sub><b>工作流编排</b>：键入 <code>/</code> 切换编排模式，先离线预览试跑再派发</sub>
    </td>
  </tr>
</table>

---

## 系统架构

```mermaid
flowchart LR
    Host["入口 AI（任意 MCP 宿主）<br/>Claude / Codex / Antigravity / ..."]
    MCP["TeamStudio MCP Server<br/>(app/server/index.js)"]
    UI["本地可视化面板<br/>WebView2 桌面窗 / 浏览器 / MCP App"]
    Engine["多阶段协作编排引擎<br/>工作流模板 · 独立门禁 · 受控工作区 · SHA-256 证据链"]

    Host <-->|"stdio JSON-RPC (11 个工具)"| MCP
    UI <-->|"127.0.0.1 一次性令牌 HTTP"| Engine
    MCP <--> Engine

    Engine --> LocalLLM["本机模型<br/>Ollama / LM Studio"]
    Engine --> CLIs["本机原厂 CLI / 桌面分身<br/>Codex / Antigravity / Doubao / CodeBuddy"]
    Engine --> Relay["受控中转路由<br/>健康账本 · 熔断冷却 · 受控写盘"]
    Engine --> Web["网页与云端协作通道<br/>Gemini Web / Drive 队列 / 创作工单"]
```

---

## 5 分钟快速开始

> 第一次使用？推荐直接对照图文分步手册：**[docs/QUICKSTART.md](docs/QUICKSTART.md)**。

### 方式 A：下载预编译运行包（Windows 零编译推荐）

1. 前往 [**GitHub Releases**](https://github.com/fusihong-cpu/teamstudio/releases/latest) 下载：
   - `TeamStudio-v4.2.12-win-x64.zip`（含已编译的 `TeamStudio.exe` 原生桌面窗口 + 完整 MCP 服务 + WebView2 声明）
   - 或 `TeamStudio-v4.2.12.mcpb`（标准 MCPB 扩展包）
   - 同步提供 `SHA256SUMS.txt` 供核对文件完整性。
2. 确保本机已安装 **Node.js 22+** 与 Windows 自带的 [WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)。
3. 解压 `TeamStudio-v4.2.12-win-x64.zip` 到任意固定目录，直接双击 **`TeamStudio.exe`** 即可启动！

### 方式 B：从源码运行（Windows / macOS / Linux 通用）

```bash
git clone https://github.com/fusihong-cpu/teamstudio.git
cd teamstudio

# 1. 零依赖校验单文件面板
node build-view.cjs --verify

# 2. 零账号打开本地可视化面板（仅监听 127.0.0.1）
node app/server/local.js
```

### 将你的第一个“入口 AI”接入 TeamStudio（MCP）

在 Claude Desktop / Antigravity / Cursor / 其他支持 MCP 的客户端配置中加入（替换 `<PATH_TO_TEAMSTUDIO>` 为你的解压或克隆路径）：

```json
{
  "mcpServers": {
    "teamstudio-local": {
      "command": "node",
      "args": ["<PATH_TO_TEAMSTUDIO>/app/server/index.js"]
    }
  }
}
```

> Codex CLI 用户可写入 `~/.codex/config.toml`（详见 [docs/QUICKSTART.md](docs/QUICKSTART.md#方式-bcodex-cli-codexconfigtoml)）。

重启入口 AI 后，直接用自然语言指挥它：
- *“调用 `connection_summary` 和 `list_teams` 确认 TeamStudio 连接正常。”*
- *“打开团队工作室面板，帮我建一支包含起草与独立审校门禁的写作协作团队。”*
- *“调用 `run_teams` 执行这篇技术方案的撰写与核校，直到门禁给出验收结论。”*

---

## 跨平台支持矩阵

| 能力模块 | Windows x64 | macOS | Linux | 说明 |
|---|:---:|:---:|:---:|---|
| **MCP Server（11 工具）与核心编排引擎** | ✅ | ✅ | ✅ | 纯 Node.js 22+ 零外部 npm 依赖，数据目录自动适配（`%LOCALAPPDATA%` / `~/Library/Application Support` / `~/.local/share`） |
| **本地浏览器可视化面板（`local.js`）** | ✅ | ✅ | ✅ | 仅监听 `127.0.0.1` 随机端口 + 64 位一次性令牌；无桌面环境自动输出 URL |
| **本机模型（Ollama / LM Studio）、房间与定时** | ✅ | ✅ | ✅ | 强制环回地址白名单校验 |
| **受控中转路由（健康账本 / 熔断 / 故障转移）** | ✅ | ✅ | ✅ | 只读解析自定义 `cordis.patch.yml` + `.credentials.yaml` 或 `relay-routes.json` |
| **离线自动化 CI 测试（`node tests/run-ci.cjs`）** | ✅ | ✅ | ✅ | GitHub Actions 在 `ubuntu-latest` 与 `windows-latest` 双平台持续验证 |
| **原生独立桌面窗口（`TeamStudio.exe`）** | ✅ | — | — | 基于 WinForms + WebView2（源码见 `desktop/`，macOS/Linux 使用浏览器面板） |
| **Windows DPAPI 本地令牌加密封装** | ✅ | — | — | 仅用于可选 Google OAuth / Muse Bot 本机封存；跨平台可用环境变量替代 |
| **本机原厂 CLI 自动探测** | ✅ | ⚙️ | ⚙️ | Windows 预置标准路径探测；其他平台可通过环境变量指定自定义路径 |

---

## MCP 工具一览

| 工具名 | 作用 |
|---|---|
| `open_team_studio` | 在支持 MCP Apps 的宿主中打开内置团队配置面板 |
| `open_studio_window` | 按要求拉起本机独立工作室窗口 |
| `list_teams` | 列出本机已保存的协作团队与阶段/模型分工 |
| `run_teams` | 按用户指定任务调度一支或多支团队执行协作 |
| `team_status` | 查看某次运行的实时进度与各阶段产出 |
| `team_trace` | 核验单次运行的本机接单与交接凭据（SHA-256 证据链） |
| `list_team_runs` | 查看本机历史运行记录 |
| `cancel_team_run` | 取消尚未结束的运行任务 |
| `list_projects` | 查看本机登记的项目及验收检查项 |
| `run_project` | 运行项目级并行开发、测试、独立审查与受控写回 |
| `connection_summary` | 查看本机同步目录、模型与通道的只读状态摘要 |

---

## 安全与零信任边界

- **拒绝明文密钥落盘**：配置写入接口（`app/server/index.js`）递归拦截常见 `sk-`、`ghp_`、`AIza`、`Bearer`、JWT、私钥 PEM 与带凭据 URL。
- **默认全关、显式授权**：所有外部中转、云端队列、Google OAuth、工作区写盘（`dsh.team.write`）均默认关闭，仅在用户本机显式配置并确认后启用。
- **防提示词注入隔离**：前序阶段产物通过 `untrustedPreviousResults` / `untrustedArtifacts` 隔离传入，防止上游输出劫持下游指令。
- **单次工单防重放与边界锁**：单次授权采用硬链接原子认领；工作区写盘强制封锁系统目录、凭据目录（`.ssh`/`.aws`/`.codex`/`.dsh`）及符号链接穿越。

更多架构细节与全部环境变量说明请见 **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)** 与 **[app/server/BRIDGE.md](app/server/BRIDGE.md)**。

---

## 验证与本地构建

```powershell
# 一键运行跨平台离线 CI 套件（零外部调用、零付费模型调用）
node tests/run-ci.cjs

# 可选：在 Windows x64 上从源码自行编译原生 TeamStudio.exe 并执行 4 屏 WebView2 自检
python -I -B -X utf8 build-desktop.py --verify
```

---

## 仓库结构

```text
teamstudio/
├── app/                 # MCP 清单、Node.js 编排引擎与内置协作 Skill 指南
├── ui/                  # 单文件面板前端源码（由 build-view.cjs 确定性打包）
├── desktop/             # Windows WinForms + WebView2 轻量原生桌面壳源码
├── connectors/          # 可选命令代理与云端收件箱连接器
├── examples/            # 起步团队模板、工作流模板与中转配置样例（0 密钥）
├── docs/                # 新手引导 (QUICKSTART.md)、架构参考 (ARCHITECTURE.md) 与截图资源
├── tests/               # 离线回归测试与跨平台 CI 入口 (run-ci.cjs / stage.py)
├── .github/workflows/   # Ubuntu + Windows 双平台自动 CI
├── LICENSE              # MIT 开源协议
└── THIRD_PARTY_NOTICES.md
```

---

## 许可证与声明

本项目基于 [MIT License](LICENSE) 开源；所包含或引用的第三方组件许可（QuickJS / quickjs-emscripten MIT、Microsoft WebView2 SDK 再分发条款）详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。欢迎通过 [CONTRIBUTING.md](CONTRIBUTING.md) 参与贡献。
