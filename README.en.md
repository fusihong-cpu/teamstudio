<div align="center">

# TeamStudio — Local Multi-AI Orchestration & Collaboration System

**Connect one entry AI via MCP to orchestrate all local and connected AI tools on your machine.**

<p>
  <a href="https://github.com/fusihong-cpu/teamstudio/actions/workflows/ci.yml"><img src="https://github.com/fusihong-cpu/teamstudio/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/fusihong-cpu/teamstudio/releases"><img src="https://img.shields.io/github/v/release/fusihong-cpu/teamstudio?color=0f766e&label=release" alt="Release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="MIT License"></a>
  <img src="https://img.shields.io/badge/Node.js-22%2B-339933" alt="Node.js 22+">
  <img src="https://img.shields.io/badge/runtime%20deps-0-0f766e" alt="Zero Runtime npm Dependencies">
</p>

<p>
  <a href="README.md">简体中文</a> &nbsp;|&nbsp; <strong>English</strong>
</p>

</div>

---

## Overview

**TeamStudio** is a local-first **MCP (Model Context Protocol)** orchestration hub. Rather than replacing your favorite AI assistant, you connect **one entry AI** (Claude Desktop, Codex, Antigravity, or any MCP-compatible host) to TeamStudio so it can coordinate multi-stage, multi-role teams across all AI capabilities available on your computer — from **long-form writing and research** to **software engineering, code review, and multi-shot media assembly**.

### Key Highlights
- **One Entry AI, Whole-Machine Orchestration**: Exposes 11 standard MCP tools (`open_team_studio`, `list_teams`, `run_teams`, `team_status`, `team_trace`, `list_team_runs`, `cancel_team_run`, `list_projects`, `run_project`, `connection_summary`, `open_studio_window`).
- **Zero-Account Offline Start**: Ships completely blank (0 pre-baked personal teams, 0 credentials, 0 external connections). Open the local studio immediately to design workflows, run offline dry-runs, and save reusable templates.
- **Independent Verification Gates**: Supports parallel & sequential stages with enforced independent gate reviewers emitting structured `approve` / `reject` / `insufficient` verdicts.
- **Zero-Trust Security Guardrails**: Automatically blocks common API keys, Bearer tokens, JWTs, and private keys from being saved into team configs; isolates upstream outputs as untrusted inputs; enforces workspace path boundaries and SHA-256 handoff receipts.
- **Resilient Relay Routing**: Built-in health ledger, circuit-breaker cooldowns, anti-probe host guards, and automatic failover for user-configured OpenAI-compatible / DSH / Codex-CLI routes.

---

## Interface Preview

> Captured from an isolated empty store (zero personal configs or accounts).

<div align="center">
  <img src="docs/assets/home.png" alt="TeamStudio Home" width="90%">
</div>

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/team-editor.png" alt="Team Editor" width="100%">
      <br><sub><b>Team Editor</b>: multi-stage role & model assignment</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/workflow-slash.png" alt="Workflow Slash Palette" width="100%">
      <br><sub><b>Workflow Planner</b>: type <code>/</code> to pick orchestration mode</sub>
    </td>
  </tr>
</table>

---

## Quick Start

### Option A: Prebuilt Windows Bundle (No Compilation Needed)
1. Download `TeamStudio-v4.2.12-win-x64.zip` (or `TeamStudio-v4.2.12.mcpb`) from [GitHub Releases](https://github.com/fusihong-cpu/teamstudio/releases/latest) and verify with `SHA256SUMS.txt`.
2. Ensure **Node.js 22+** and [WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/) are installed.
3. Extract to a local folder and double-click `TeamStudio.exe`.

### Option B: Run from Source (Windows / macOS / Linux)
```bash
git clone https://github.com/fusihong-cpu/teamstudio.git
cd teamstudio

# Verify self-contained panel bundle
node build-view.cjs --verify

# Launch loopback-only local panel (127.0.0.1 with one-time 64-hex token)
node app/server/local.js
```

### Connect Your Entry AI via MCP
Add the following entry to your MCP host config (replace `<PATH_TO_TEAMSTUDIO>` with your local folder):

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

### Run Offline CI Verification
```bash
node tests/run-ci.cjs
```

---

## Platform Support

| Feature | Windows x64 | macOS | Linux |
|---|:---:|:---:|:---:|
| MCP Server (11 tools) & Core Orchestration Engine | ✅ | ✅ | ✅ |
| Local Browser Panel (`app/server/local.js`) | ✅ | ✅ | ✅ |
| Local Models (Ollama / LM Studio), Rooms & Schedules | ✅ | ✅ | ✅ |
| Relay Health Ledger & Custom Provider Routing | ✅ | ✅ | ✅ |
| Automated Offline CI (`node tests/run-ci.cjs`) | ✅ | ✅ | ✅ |
| Native WebView2 Desktop Shell (`TeamStudio.exe`) | ✅ | — | — |
| Windows DPAPI Local Token Sealing | ✅ | — | — |

---

## Documentation & License

- Onboarding Guide (Chinese): [docs/QUICKSTART.md](docs/QUICKSTART.md)
- Architecture & Environment Variables: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- Local Ticket & Review Boundary Spec: [app/server/BRIDGE.md](app/server/BRIDGE.md)
- License: [MIT License](LICENSE) · Third-Party Notices: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)
