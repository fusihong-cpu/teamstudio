---
name: teamstudio-film-ops
description: "TeamStudio 4.2.12 影视自进化短片团队实战操作与本地确定性装配指南（v2.0）：覆盖多 Profile 与本机 VoiceStudio 健康预检、开源 9 段式防穿帮提示词与 8 项严检门禁（--lint-prompts --strict）、先静帧分镜接触表后视频、VoiceStudio 统一人物配音锁音色批渲染（--lint-voice-bible / --voicestudio-dub）、Mixkit 免版权素材及本机 CapCut 分角色多轨草稿一键生成。"
---

# TeamStudio 影视自进化团队操作与本地装配指南（v4.2.12 / v2.0）

## 1. 派单前 10 秒全通道健康预检（零费用、只读）

在启动 `film_full_pipeline` 或 `film_mv_pipeline` 前，先运行本机只读预检，提前暴露掉线 Profile、缺失 DPAPI 凭证、本机 VoiceStudio 状态或冷却中的中转站：

```powershell
node "<TEAMSTUDIO_DIR>\app\server\film-assemble.cjs" --preflight --browser --check-flow --check-music --check-voicestudio
```

- **中转站**：`4.2.11` 的 `runTeamRelay` 已支持 `16384` token 输出上限及最多 2 次自动跨站熔断切换（不触碰单次授权 `runRelay`）。
- **Muse Bot**：`4.2.11` 已内置 Windows DPAPI 只读自动解封，无需手工注入 `TEAMSTUDIO_MUSE_BOT_TOKEN`。
- **Gemini 网页**：`4.2.11` 已修复 `ego-browser 0.6.5.39` 的 `stderr` 回执解析、英文 `"Send message"` 按钮兼容、发送前失败自动清理残窗与按槽位优先匹配 Drive；若预检显示某个 Profile 处于登出态，先由用户在 EgoLite 内恢复登录再跑。
- **本机 VoiceStudio 0.5.8**：纯本地 GPU 语音合成与声音克隆软件（`%USERPROFILE%\VoiceStudio\resources\cli\voicestudio.exe` / `http://127.0.0.1:3900` / 内置 MCP `python -m backend.mcp_server`），无需云端账号。

## 2. 投产前开源 9 段式抗穿帮提示词严检（v2.0）

在消耗 Google Flow 积分前，对 `flow-shots.json` 运行严格 8 项防穿帮检查：

```powershell
node "<TEAMSTUDIO_DIR>\app\server\film-assemble.cjs" --lint-prompts --strict "<path-to-flow-shots.json>"
```

强约束（综合 `google-flow-scripting-skill`、`Veo-3-Meta-Framework`、`ai-shortfilm-prompts`、`ai-short-drama-skill`）：
1. **先分镜接触表、后出视频**：先用纯中性底色生成所有 `@PascalCase` 角色/道具/场景参考图（`REF01`，状态剧变必建 `REF02/REF03`），挂载参考图时正文**严禁重复描摹五官**；每镜先出 `GENERATE THE STORYBOARD IMAGE NOW.` 接触表（`4s→2x1`、`6s/8s→3x1`、`10s→2x2`）核验零穿帮再出视频。
2. **首行文字策略与零规格伪水印**：首行必写 `NO TEXT IN THE IMAGE:`（或 `INTENTIONAL TEXT IN THE IMAGE:`）；严禁 `24fps`、`16:9`、`720p`、`4K`、`3500K`、`#RRGGBB`、`[Scene N]`、`00:08` 等会被渲染成角落伪水印的字面词。
3. **100% 独立自洽（零回指词）**：严禁 `the same`、`as before`、`previously`、`continuing from`、`from segment`、`still wearing`、`once again`，每镜完整重申物理状态、手别、轴线与道具数量。
4. **具象光学 + 真实瑕疵替代空洞形容词**：禁用 `电影感 / 史诗感 / cinematic masterpiece / epic / stunning`，改写具体机身+镜头焦段光圈+极轻呼吸感手持，并为每主体写 `>=2` 处真实磨损/材质瑕疵。
5. **人员围栏 + 切镜衔接 + 1 秒 1 拍 + 终帧锁**：写清 `WHO IS IN THIS SHOT:`、`HANDOFF: CUT/CONTINUATION`、按 1 秒 1 拍拆解的单一物理动作链（`接近→接触→受力→反馈→稳定结果`），以及末行 `THE SHOT MUST END ON EXACTLY THIS IMAGE:` 与下镜开场状态严格咬合。
6. **VoiceStudio 音画分离**：凡配音镜头，`AUDIO:` 段必须声明仅保留环境拟音，明确写死 `no spoken dialogue, no voiceover, no background music`。

## 3. 本机 VoiceStudio 0.5.8 统一人物配音

通过本机 VoiceStudio 为每个角色锁定唯一音色，彻底消灭跨镜音色漂移与错嘴配音：

```powershell
# 1) 检查本机 VoiceStudio 与角色音色圣经（防串音、防超时、防未锁 design 音色）
node "<TEAMSTUDIO_DIR>\app\server\film-assemble.cjs" --voicestudio-status
node "<TEAMSTUDIO_DIR>\app\server\film-assemble.cjs" --lint-voice-bible "<voice-plan.json>"

# 2) 按 voice-plan.json 批量锁定角色音色并输出分角色干声 WAV + voice-dub-manifest.json
node "<TEAMSTUDIO_DIR>\app\server\film-assemble.cjs" --voicestudio-dub "<voice-plan.json>" "<dub-out-dir>"
```

- **锁定铁律**：优先选用本机已存克隆/锁定音色或 `voices clone`；若用 `voices design` 新建音色，`--voicestudio-dub` 会在首条生成后自动调用 `voicestudio voices lock <id> --field history_id=<id>` 固化 `locked_audio_path`，确保该角色后续全部台词音色一致。
- **离线 SFX 备选**：除优先拉取 **Mixkit Free License**（商用免费、无水印）外，特殊拟音可调用本机 VoiceStudio 内置 `MOSS-SoundEffect v2.0`（`/api/sfx/generate`）。

## 4. EgoLite 实操 Google Flow & Flow Music 规程

- **单镜一轮短回合**：`ego-browser nodejs` 单轮脚本控制在 3 分钟内完成（提交 1 镜 → 等生成完成 → 结束回合），避免长轮断连。
- **Gemini Web 分段防挂起**：单次向网页 Gemini 投递的上下文控制在 `7500` 字符以内（引擎已在 `jobs.js` 中对 `egoTask` 自动限流）。
- **文本输入避让 Windows 剪贴板冲突**：优先使用 `page.keyboard.insertText(...)`，避免多进程并发抢占剪贴板。
- **媒体拉流代理规避**：若 `ego-browser` 内嵌 Node 未继承系统代理导致拉流失败，在页面内读取已签名媒体 URL 落盘后由系统 Node 直接下载，严禁因下载失败而重复扣费重生成。

## 5. 一键生成本机 CapCut 8.7 分角色多轨草稿工程

把 `voice-dub-manifest.json` 中的 `dialogue` 并入 `assembly.json` 后，直接生成可导入本机 CapCut 8.7 的标准多轨草稿目录（含 V1 主视频、V2 动效叠加、按角色自动分轨的 `A_Dialog_<Character>` 对白轨、A1 原创配乐淡出与人声闪避提醒、A2 免版权 SFX、T1 `.srt` 字幕轨及完整 SHA-256 清单）：

```powershell
node "<TEAMSTUDIO_DIR>\app\server\film-assemble.cjs" --capcut-draft "<assembly.json>" "<draft-output-dir>"
```

## 6. 自进化手册自动闭环

TeamStudio `4.2.11` 引擎会自动读取 `%LOCALAPPDATA%\TeamStudioLocal\playbooks\<teamId>.md`：
- **启动时**：自动将最新两条 `[自进化补丁]` 注入 Stage 0 编剧上下文。
- **终审通过后**：仅在独立门禁（`gate: true`）给出 `approve` 结论时，自动提取并去重归档本轮结构化 `[自进化补丁]`，禁止未过审或含敏感词的补丁污染手册。
