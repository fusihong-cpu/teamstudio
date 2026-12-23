# TeamStudio · 全机 AI 协作系统

> **一个 AI 接入，编排全机 AI 协同工作。**  
> One entry AI via MCP, orchestrating all local and connected AI tools on your machine.

[![Version](https://img.shields.io/badge/version-4.2.12-0f766e.svg)](app/manifest.json)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows%20x64%20%7C%20Node.js%2022%2B-475569.svg)](#环境要求)

**TeamStudio（团队工作室）** 是一个基于 **MCP（Model Context Protocol）** 的本地多 AI 编排与协作系统。  
你只需把任意一个主 AI（如 Claude Desktop、Codex、Antigravity 或其他支持 MCP 的宿主）接入 TeamStudio，就可以由它作为总控入口，统一组织、派发、交接和验收你整台电脑上的多种 AI 能力——无论是**长文与方案写作、软件开发、调研分析，还是多镜头视频/音频制作**，都能拆成多阶段、多岗位、带独立门禁验收的标准化协作流水线。

---

## 核心定位与架构

TeamStudio **不是**一个新的大模型，也**不托管**你的账号或密钥；它是放在你本机的**协作中枢（Orchestrator）**：

```mermaid
flowchart LR
    Host["入口 AI（任意 MCP 宿主）<br/>Claude / Codex / Antigravity / ..."]
    MCP["TeamStudio MCP Server<br/>(app/server/index.js)"]
    UI["本地可视化面板<br/>WebView2 桌面窗 / 浏览器 / MCP App"]
    Engine["多阶段协作编排引擎<br/>工作流模板 · 独立门禁 · 受控工作区 · 运行取证"]

    Host <-->|"stdio JSON-RPC (11 个 MCP 工具)"| MCP
    UI <-->|"本机环回 HTTP"| Engine
    MCP <--> Engine

    Engine --> LocalLLM["本机模型<br/>Ollama / LM Studio"]
    Engine --> CLIs["本机原厂 CLI / 桌面分身<br/>Codex / Antigravity / Doubao / CodeBuddy"]
    Engine --> Relay["受控中转通道<br/>OpenAI-Compatible / DSH / Codex-CLI"]
    Engine --> Web["网页与云端协作通道<br/>Gemini Web / Drive 队列 / 创作工单"]
```

### 你能用它做什么
- **一个入口调度全机 AI**：入口 AI 通过标准 MCP 工具（`list_teams`、`run_teams`、`team_status`、`team_trace`、`run_project` 等）把复杂任务自动拆分并路由给最合适的本机 AI 节点。
- **开箱零配置、零账号离线起步**：首次运行默认完全空白（**0 预设私人团队、0 密钥、0 外部连接**），可直接离线体验工作流生成、试跑、模板保存与运行取证。
- **多场景通用编排**：内置通用任务、写作/校对、代码开发与验收、多镜头媒体装配等能力，支持串行/并行多阶段执行，并在关键节点插入**独立验收门禁**（输出结构化 `approve` / `reject` / `insufficient` 结论）。
- **默认零信任与凭据隔离**：
  - 配置保存接口自动拒绝包含常见 API Key / Token / 私钥格式的数据。
  - 所有外部服务默认关闭，仅在用户本机显式配置与授权后启用。
  - 每次派单与交接均带 SHA-256 指纹与防重放控制；前序岗位输出默认作为不可信材料隔离传递。

---

## 5 分钟快速上手

> 第一次使用？强烈建议同步阅读完整的新手引导：**[docs/QUICKSTART.md](docs/QUICKSTART.md)**。

### 环境要求
- **核心 MCP 服务与本地 Web 面板**：Node.js **22+**（零外部 npm 运行时依赖，纯 Node 内置模块 + 内置 QuickJS 检查器）。
- **可选 Windows 原生桌面窗口（`TeamStudio.exe`）**：Windows 10/11 x64、.NET Framework 4.8、Python 3.11+、[WebView2 SDK / Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)。

### 1. 克隆仓库并验证面板资源
```powershell
git clone https://github.com/fusihong-cpu/teamstudio.git
cd teamstudio

# 校验/重建单文件前端面板（纯本地，不联网）
node build-view.cjs
```

### 2. 直接启动本机可视化面板（零账号体验）
```powershell
node app/server/local.js
```
启动后会输出一个仅监听 `127.0.0.1` 的一次性随机令牌地址（例如 `http://127.0.0.1:<port>/studio/<token>`），在浏览器打开即可进入 TeamStudio 面板，配置你的第一支 AI 协作团队或试跑工作流。

> 如需在 Windows 上编译双击即用的原生 `TeamStudio.exe`，请参阅 [docs/QUICKSTART.md#编译-windows-原生桌面窗口可选](docs/QUICKSTART.md#编译-windows-原生桌面窗口可选)。

### 3. 将你的“入口 AI”通过 MCP 接入 TeamStudio
在任意支持 MCP 的 AI 客户端配置文件中添加（将 `<PATH_TO_REPO>` 替换为你本机的实际仓库路径）：

```json
{
  "mcpServers": {
    "teamstudio-local": {
      "command": "node",
      "args": ["<PATH_TO_REPO>/app/server/index.js"]
    }
  }
}
```

重启你的 AI 客户端后，直接对它说：
- “帮我打开 TeamStudio 团队工作室面板”
- “查看当前 TeamStudio 里有哪些协作团队”
- “用我的写作协作团队执行这个任务，并跟踪状态直到验收完成”

---

## 暴露的 MCP 工具一览

| 工具名 | 作用 |
|---|---|
| `open_team_studio` | 在支持 MCP Apps 的宿主中打开内置团队配置面板 |
| `open_studio_window` | 按要求拉起本机独立工作室窗口 |
| `list_teams` | 列出本机已保存的协作团队与阶段/模型分工 |
| `run_teams` | 按用户指定任务调度一支或多支团队执行协作 |
| `team_status` | 查看某次运行的进度与各阶段产出 |
| `team_trace` | 核验单次运行的本机接单与交接凭据（SHA-256 证据链） |
| `list_team_runs` | 查看本机历史运行记录 |
| `cancel_team_run` | 取消尚未结束的运行任务 |
| `list_projects` | 查看本机登记的项目及验收检查项 |
| `run_project` | 运行项目级并行开发、测试、独立审查与受控写回 |
| `connection_summary` | 查看本机同步目录、模型与通道的只读状态摘要 |

---

## 仓库结构

```text
teamstudio/
├── app/
│   ├── manifest.json          # MCP 扩展清单（v4.2.12）
│   ├── server/                # Node.js MCP Server、调度引擎、安全守卫、中转路由与本地面板服务
│   └── guides/                # 内置协作 Skill 与参考手册（证据核验、创意工单、影视装配等）
├── ui/                        # 面板前端源码（由 build-view.cjs 打包为 app/server/studio.html）
├── desktop/                   # Windows WebView2 原生窗口源码（C# / WinForms）
├── connectors/                # 可选命令代理与云端收件箱连接器
├── examples/                  # 空起步团队示例、工作流模板、中转配置模板
├── docs/
│   ├── QUICKSTART.md          # 新手完整上手指南（从 0 到全机 AI 协作）
│   └── ARCHITECTURE.md        # 系统架构、安全边界与环境变量配置参考
├── tests/                     # 离线自动化回归测试套件（零外部调用）
├── build-view.cjs             # 前端面板确定性构建脚本
├── build-desktop.py           # Windows 原生桌面窗口构建与离线自检脚本
├── LICENSE                    # MIT 开源协议
└── THIRD_PARTY_NOTICES.md     # 第三方组件声明（QuickJS / WebView2）
```

---

## 运行离线测试

无需配置任何 API Key、账号或外部模型，即可运行核心离线测试套件：

```powershell
node build-view.cjs --verify
node tests/first-run.cjs
node tests/templates.cjs
node tests/guard.cjs
node tests/rc43-relay-router.cjs
node tests/rc49-relay-write.cjs
```

---

## 安全与隐私说明

- 本开源仓库已彻底移除作者个人的团队配置、中转站清单、私有域名、账号绑定、本地硬编码路径及运行证据。
- 运行时产生的所有数据保存在当前用户本机的 `%LOCALAPPDATA%\TeamStudioLocal` 目录（可通过 `STUDIO_STORAGE_ROOT` 重定向到隔离目录进行测试）。
- **请勿将 API Key、Cookie、私钥或登录凭据写入团队配置 JSON**，也不要把个人数据目录提交到任何公开仓库。

---

## 许可证

本项目基于 [MIT License](LICENSE) 开源。所包含或引用的第三方组件许可详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
