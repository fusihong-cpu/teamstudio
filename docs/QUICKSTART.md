# TeamStudio 新手引导（QuickStart）

欢迎使用 **TeamStudio（团队工作室）**！  
这份引导会带你在 **10 分钟内** 从零跑通“**一个入口 AI 接入 → 编排全机多 AI 协同工作**”的完整闭环。

---

## 第 0 步：理解 TeamStudio 的工作方式

可以把 TeamStudio 想象成你电脑里的 **AI 调度总控台**：

1. **入口 AI（总指挥）**：你平时对话的任意一个支持 MCP 的 AI（例如 Claude Desktop、Codex、Antigravity 等）。它通过 MCP 连接到 TeamStudio。
2. **团队与阶段（流水线）**：你在 TeamStudio 里定义一支或多支协作团队。每支团队由多个**阶段（Stage）**组成，每个阶段里可以有 1 个或多个并行**岗位（Role）**。
   - 举例（写作协作团队）：`阶段 1：资料梳理 + 初稿撰写` → `阶段 2：结构润色` → `阶段 3：独立审校门禁（自动判定 approve / reject）`。
   - 举例（研发协作团队）：`阶段 1：方案设计` → `阶段 2：并行实现` → `阶段 3：独立测试与验收`。
3. **执行节点（全机 AI 资源）**：每个岗位可以自由绑定你本机上已有的任意 AI 通道——本机模型（Ollama / LM Studio）、原厂 CLI、桌面分身、自定义中转站或网页工作台。

> **安全原则**：首次启动时所有外部通道默认关闭，**不包含任何预设团队、密钥或他人账号**。所有数据仅存在你本机的 `%LOCALAPPDATA%\TeamStudioLocal`。

---

## 第 1 步：准备环境与验证安装

### 1.1 检查 Node.js
需要 **Node.js 22 或更高版本**（验证方式）：

```powershell
node -v
# 期望输出 v22.x.x 或更高
```

### 1.2 获取程序（二选一）

- **方式 A（Windows 零编译推荐）**：从 [GitHub Releases](https://github.com/fusihong-cpu/teamstudio/releases/latest) 下载 `TeamStudio-v4.2.12-win-x64.zip`（建议用同页 `SHA256SUMS.txt` 核对哈希），解压到固定本地文件夹后直接双击 `TeamStudio.exe` 即可使用，无需编译。
- **方式 B（源码运行，Windows / macOS / Linux 通用）**：

```bash
git clone https://github.com/fusihong-cpu/teamstudio.git
cd teamstudio

# 校验内置前端面板与配置核心是否一致
node build-view.cjs --verify
```
看到 `PASS self-contained panel ...` 即表示代码完整就绪。

---

## 第 2 步：零账号先打开面板逛一圈

无需登录任何账号，直接启动本地面板服务：

```powershell
node app/server/local.js
```

终端会打印一行本机地址（每次启动都会生成全新 64 位随机令牌，仅本机 `127.0.0.1` 可访问）：

```text
http://127.0.0.1:<随机端口>/studio/<64位令牌>
```

用浏览器打开这个地址，你会看到 TeamStudio 主界面：
- **团队**：新建、编辑协作团队的阶段与岗位，指定每个岗位使用的模型/节点、权限（只读 / 隔离副本可写 / 工作区可写 / 仅交付建议）和是否开启**独立验收门禁**。
- **工作流**：输入一句自然语言目标（如“写一份产品发布稿并做事实核校”），自动生成可修改的分工草图，支持**零费用本机试跑**与模板保存/导入（`examples/templates/` 中附带了示例模板）。
- **运行记录**：查看每次协作的任务时间线、各岗位实际交付、摘要指纹（SHA-256）与验收结论。
- **房间 / 定时 / 设置**：接入本机 Ollama/LM Studio 模型后，可体验多席位协作房间与定时任务。

---

## 第 3 步：把你的第一个“入口 AI”接入 TeamStudio（MCP）

选一个你最常用的支持 MCP 的 AI 工具，把 `app/server/index.js` 配置进去（请将 `<PATH_TO_REPO>` 替换为你的实际目录，例如 `D:/teamstudio`）。

### 方式 A：Claude Desktop / Antigravity / 通用 `mcp_config.json`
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

### 方式 B：Codex CLI (`~/.codex/config.toml`)
```toml
[mcp_servers.team_studio]
command = "node"
args = ["<PATH_TO_REPO>/app/server/index.js"]
enabled = true
startup_timeout_sec = 15
```

### 验证接入成功
重启你的主 AI 客户端，对它发一句测试指令：
> “请调用 `connection_summary` 和 `list_teams` 检查 TeamStudio 是否已正常连接。”

如果返回了你的本机状态和空团队/草稿团队列表，说明“入口 AI 接管全机调度”的通道已经打通！

---

## 第 4 步：按需接入你的全机 AI 节点（选配）

你不需要一次配全，用哪类就配哪类：

### 4.1 接入本机模型（Ollama / LM Studio，最简单、零费用）
1. 在本机启动 Ollama（默认 `http://127.0.0.1:11434`）或 LM Studio（默认 `http://127.0.0.1:1234`）。
2. 在 TeamStudio 面板打开 **设置 → 本地模型**，填入明确的本机环回地址（仅允许 `127.0.0.1` 或 `[::1]`）。
3. 点击保存 → 读取目录 → 选择已加载模型 → 跑一次短回复自检即可投入团队使用。

### 4.2 接入本机原厂 AI CLI
若你本机已登录并安装以下 CLI，TeamStudio 会以隔离环境变量调用，**绝不读取或复制你的密钥**：
- **Codex CLI**：默认检测 `%APPDATA%\npm` 下的官方 `@openai/codex`（如自定义了 npm 目录，可设置环境变量 `TEAMSTUDIO_NPM_PREFIX`）。
- **Antigravity CLI**：默认检测 `%LOCALAPPDATA%\agy\bin\agy.exe` 及独立分身目录 `%USERPROFILE%\.antigravity-profiles\acc1..3\home`。
- **Doubao CLI**：默认检测 `%LOCALAPPDATA%\doubao_cli\app\current\doubao.exe`。
- **CodeBuddy CLI**：可通过环境变量 `TEAMSTUDIO_CODEBUDDY_BIN` 指定路径。

### 4.3 接入自定义 OpenAI-Compatible / DSH 中转通道
TeamStudio 内置了带健康账本、熔断冷却与防泄密守卫的中转路由（`app/server/relay-router.cjs`）。
1. 复制 [`examples/relay-providers.example.yaml`](../examples/relay-providers.example.yaml) 的结构到你自己的 `~/.dsh/profiles/web/cordis.patch.yml`，并将凭据引用写入 `~/.dsh/.credentials.yaml`（参见注释，**绝不要把真实 Key 写进 TeamStudio 配置**）。
2. 如需自定义路由名、优先级、分层或 Codex-CLI 轮换池，可将 [`examples/relay-routes.example.json`](../examples/relay-routes.example.json) 复制为：
   ```text
   %LOCALAPPDATA%\TeamStudioLocal\relay-routes.json
   ```
   按你的 provider 名与模型 ID 自行编辑即可。
3. 若需要让中转岗位在工作区写盘时额外访问某个只读/素材目录，可显式设置环境变量 `TEAMSTUDIO_EXTRA_ADD_DIRS`（多个路径用 `;` 分隔，默认空）。

### 4.4 接入可选云端/网页协作通道
- **Google Drive 同步归档**：设置 `TEAMSTUDIO_DRIVE_ROOT` 指向你本机的同步盘目录，并在数据目录中写入 `drive-anchor.json`。
- **Muse Bot 云端队列**：显式设置环境变量 `TEAMSTUDIO_MUSE_BOT_URL` 与 `TEAMSTUDIO_MUSE_BOT_TOKEN`，或在 `%LOCALAPPDATA%\TeamStudioLocal\muse-bot.json` 指向本地 DPAPI 加密令牌文件。
- **工作区起步示例**：参考 [`examples/starter-studio.example.json`](../examples/starter-studio.example.json) 了解团队配置 JSON 结构；也可以直接在面板中点击“新建团队”可视化搭建。

---

## 第 5 步：跑通你的第一次多 AI 协作

1. 打开 TeamStudio 面板，在 **团队** 页点击 **新建团队**（例如命名“深度写作与审校团队”）：
   - **阶段 1（起草）**：1 个岗位「主笔」，绑定你的任意可用模型/节点，权限选 `只读`。
   - **阶段 2（独立审校）**：1 个岗位「事实与逻辑校对员」，勾选 **独立验收门禁**。
2. 点击 **保存配置**。
3. 回到你的入口 AI（Claude / Codex / Antigravity），直接说：
   > “调用 TeamStudio 的 `run_teams`，让「深度写作与审校团队」写一篇关于本地多 AI 协作架构的 1000 字技术短文，并通过 `team_status` 跟踪到验收完成。”
4. 运行结束后，入口 AI 会拿到完整的交付结果与门禁结论；你也可以随时在面板 **运行记录** 中复查每一步的输入、输出和 SHA-256 交接证据。

---

## 编译 Windows 原生桌面窗口（可选）

如果你不想每次在命令行敲 `node app/server/local.js`，可以编译出双击即用的原生 `TeamStudio.exe`（Windows x64 + .NET Framework 4.8 + WebView2 NuGet 包）：

```powershell
# 如 WebView2 NuGet 包不在默认 ~/.nuget/packages/microsoft.web.webview2/1.0.4314.35，
# 先设置环境变量：
# $env:TEAMSTUDIO_WEBVIEW2_PKG = "C:\path\to\microsoft.web.webview2.1.0.4314.35"

python -I -B -X utf8 build-desktop.py
```

编译产物会生成在 `desktop-out/TeamStudio.exe`。运行前确保 `node.exe` 在系统 `PATH` 中（或通过 `TEAMSTUDIO_NODE` 环境变量指定）。

---

## 常见问题排查（FAQ）

1. **保存配置提示“疑似含有密钥或登录信息”？**  
   这是内置安全护栏（`app/server/index.js`），故意禁止将 `sk-`、`Bearer`、`AIza`、`ghp_`、`password` 等敏感字段保存到明文团队配置中。凭据应交由各原厂客户端、系统凭据库或独立的 `.credentials.yaml` / DPAPI 管理。
2. **本机数据保存在哪里？怎么重置或备份？**  
   默认全部存在 `%LOCALAPPDATA%\TeamStudioLocal`。想在完全隔离的沙盒里试跑，只需启动前设置环境变量 `STUDIO_STORAGE_ROOT` 指向一个空文件夹即可。
3. **如何让 `open_studio_window` 找到已编译的桌面窗口？**  
   将编译后的 `desktop-out/*` 与 `app/*` 放在同一应用目录下（或放到 `%LOCALAPPDATA%\TeamStudioLocal\app-4.2.12\`）。
4. **如何反馈问题或提 PR？**  
   提交 Issue 或 PR 前请务必脱敏，不要贴出本机绝对路径、真实账号邮箱、Token 或日志中的私人内容（详见 [CONTRIBUTING.md](../CONTRIBUTING.md)）。
