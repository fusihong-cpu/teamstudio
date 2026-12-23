# Stitch：界面原型与交付

官方入口：[Stitch](https://stitch.google.com/)。访客验证首页、模板、Describe your design、上传、Stitch Agent、Stitch Rapid、试用 Live Mode；点击 Try now 跳 Google 登录。本机 Egolite 实验室卡进入后跳转到 stitch.google.com，可见 My Projects、Stitch Agent 与生成入口，但弹出 Additional Terms of Service for Stitch；初次未接受；用户明确批准后，Space 1 一次提交合成中文自习室题材，实际生成手机首页并截图。没验证 Figma 或代码导出；设计系统板单列，不是一张应用页面。不把公开页面当成已生成的工作台。

1. 先给设备与宽度、用户目标、入口和成功路径、2–3 个必要页面、至少一个空态/错误态、视觉和无障碍约束。如果要对齐已有风格，用经授权的截图、代码、设计文件或 DESIGN.md；新项目无须上传。
2. 用 Stitch Rapid 先探索布局或做低保真流程（如界面仍展示）；用 Stitch Agent 产出高保真页面，可用可见的 Live Mode 在生成过程引导。选定一稿后逐屏改，保持页面间组件、文字层级、色彩、键盘焦点和响应式一致。用可用的原型热点连接主流程；预览访问真实控件而不是只看截图。
3. 用用户需要且账号实际提供的交付方式：Figma 应核图层和文字是否可编辑，不当成 PNG；HTML/CSS 检查本地实际能打开，不代表后端或鉴权存在；DESIGN.md 是跨工具设计规则，不是页面包。不要默认接 GitHub、发到 Netlify 或给 AI Studio/Antigravity 接真实后端。如果某个按钮不可用，改交可验证的预览说明或自拟设计规范，并明确不是官方导出。
4. 官网 FAQ 实查有每天额度，UTC 00:00 重置（北京时间 08:00）；以 Settings 实际额度和账号地区为准，不把当前看到的免费范围写死。

试用：设计一个 390px 手机端校园自习室预约原型，列表 → 时段选择 → 确认，补无空位和时段冲突两种状态。中文、黑白灰加湖蓝、统一 8px 间距。三页用可点击热点连起来，虚构数据，不连接服务器、不发布。

官方：[最新设计体验](https://blog.google/innovation-and-ai/models-and-research/google-labs/stitch-updates/)、[原型](https://blog.google/innovation-and-ai/models-and-research/google-labs/stitch-gemini-3/)、[DESIGN.md](https://blog.google/innovation-and-ai/models-and-research/google-labs/stitch-design-md/)。

实测节奏：Describe your design 输入单页要求 → 独立核整段内容 → Generate designs 一次 → 等项目进入绘制 → 在画布找对应手机页的实渲染预览。断线重连就打开同一个已创建项目，不再提交。给人看时只取该页截图，保存原项目链接（不等于公开分享）。
