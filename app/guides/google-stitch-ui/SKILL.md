---
name: google-stitch-ui
description: "做网站、App、后台界面、高保真 UI、线框图、多页可点击原型、可编辑的 Figma 或前端设计起点时默认加载 Stitch。仅设计界面和交互，不默认接后台或发布；品牌广告与商品素材交给 Pomelli。"
---

# Stitch 界面原型

1. 用授权 Egolite Space 从 Gemini「更多选项 → 实验室 → Stitch」进入，或打开 [Stitch 官网](https://stitch.google.com/)。本机 Egolite 已实测：经用户明确同意同一附加条款后，生成并截图一张独立的中文自习室手机页；未验 Figma/代码导出。不要替不同账号擅自接受条款。账号环境、功能与额度以实时界面为准。
2. 先写终端尺寸、用户目标、页面列表、主流程、空态/失败态、视觉和可访问性约束。优先用合成数据。看可用功能再选 Rapid 探索线框，或 Stitch Agent 做选定方案。每次只改一层问题，复用组件和视觉规范，不把按大方向改写变成盲目重生成。
3. 有原型控制就连接热点，实际从入口走一遍并处理返回与失败。用户要可编辑交付时，有 Figma 输出就核文字与图层；有 HTML/CSS 输出就本地打开，不把截图或 DESIGN.md 当成完整可编辑页面。不把界面原型当已经接通业务、鉴权、数据库。未经授权不连接账号/仓库、不公开部署。
4. 参考 [官方原型说明](https://blog.google/innovation-and-ai/models-and-research/google-labs/stitch-gemini-3/) 与 [官方设计与交付说明](https://blog.google/innovation-and-ai/models-and-research/google-labs/stitch-updates/)。

**可复跑的一页**：在 Describe your design 写清“390px 中文手机端、湖蓝自习室列表、一页、虚构空位数据、底部导航、不连后端”。核对文本，点 Generate designs 一次；先出现的设计系统板只说明在构思，等真实手机页渲染。断线按当前项目回查，不再发同一 prompt。交真实截图或实际验过的源文件，记录项目与未验导出。如约定用户看完再删除，只在其明确看完后删除这一份测试项目。
