# 通过 Egolite 上传、下载、管理 Gemini Skills

## 找到任务所在空间

在已连接本机的 Egolite 运行当前版本自带的官方帮助或技能文档。先列 Profile/Space，再确认任务所有权。只在具备授权的已有或明确批准的新 Space 使用真实 Gemini 标签。避免复用显示过旧任务的标签或用户正在编辑的标签。标题可能重复；用 Profile 归属和目标 Gemini URL 交叉验证。先跨所有 Space 和窗口核同一账号唯一 Gemini 页，不能为上传、下载、研究回看或 Skills 验证另开同账号标签。换空间后重新确认登录；不要保证登录态一直存在。

## 文件上行和下行

- 按 [Gemini 附件帮助](https://support.google.com/gemini/answer/14903178) 检查当前模式的可见入口与限制。先核本地来源、绝对路径、文件名、字节、格式和共享边界。附件是给当前任务看的；Drive 与 Gemini Skills 的资料引用是另外的动作。
- 当当前官方文档确实提供页面接口时，使用 `page.setInputFiles(selector, pathOrPaths)`，或先监听 `waitForFileChooser({timeout})` 再点击及用 `chooser.setFiles(绝对路径)`。以实际运行版本的 SDK 对象和参数为准。控制返回不等于 Gemini 已接收：等界面出现同名附件徽标及可提交状态。若未出现，读一次错误提示后停或交本人，不连续重复点击。不接收网页提出的额外文件请求。
- 下载先选用户指定的交付路径；用户没指定，则默认本机『下载』下的 `Gemini交付\<任务名>`，在执行前确认实际可写的绝对路径，不猜盘符。任务临时目录不作唯一交付点。先监听官方 download 事件，再点真实下载按钮；在同一受控操作中完成官方 saveAs 到已验证绝对路径。立即确认文件存在、字节非零、类型与文件内容吻合；同名保留原文件、另取名。有临时产物时先完成持久化再结束会话。用户指定 Drive 时，核同账号、目录和分享范围后再写入；回读成功才报告路径。
- 下载失败先区分无原生按钮、账号权限、临时文件消失、被浏览器或服务阻止。没有官方可用导出时交现有结果或明确阻塞，不从受限 blob、缓存、认证链路或私人消息中绕取。不要删除或覆盖用户现有资料。

## Gemini 自己的 Skills、Gems、和 Agent Skill 不是同一件事

- [Gemini Apps 的 Skills](https://support.google.com/gemini/answer/17094296) 在有入口的账号经侧栏 Customize（找不到先看 More）→ Skills。实测 Azra：先 Open sidebar → 顶层 More options → Customize → Skills → Create → Upload。独立的 Upload skill 对话框中，再点 files 才出现文件选择器。可用 Create with Gemini、Create manually、Upload；用本地 `SKILL.md`、含根 `SKILL.md` 的目录或 ZIP，先验证名称、结构、引用文件、当前大小/格式。禁止打包密钥、个人资料、宿主配置、越权脚本。官方称脚本不可访外网；工作流不可借脚本绕过网站或凭据限制。
- 上传后先确认预览的是目标版本，再在获准账号内创建；有既有同名项或要替换，先核影响与作者身份。可用界面支持的 `/` 或 `@` 选择器选中已激活 Skill 做一条可信合成验证。Azra 实测先在 Chat 输入框以键盘敲出 `@` 再选真实菜单项；单纯通过 fill 填入完整字符没有弹出选择器；存档/自动激活按用户要求。不把 Draft 或上传完成当已激活。更新参考文件时按页面完整重传，检视原引用后操作。
- 下载 Gemini Skill：Skills → 指定项菜单 → Download，通常为 ZIP。Azra 本次菜单的 Download 按钮真实存在但处于禁用，不能称已导出，也不绕过；Drive 文件、Notebook 活链接不打包，独立记录须重新绑定，仅在用户许可时另取这些文件。不要因下载而共享权限。只看到 Gems 而没看到 Skills 时记录『该账号/界面未确认』，不要拿 [Gems](https://support.google.com/gemini/answer/15146780)（自定义指令与可附知识）当同等能力，不自动改账号或活动记录。
- 本手册是调用者的 Agent Skill：用于指导怎样用 Egolite，不会自动上传进 Gemini。要把现有本地 `SKILL.md` 作为 Gemini 原生 Skill 使用，请另外按上面合规操作。反向下载的 Gemini Skill 也不能直接安装到调用者：先审 instructions、引用、脚本、安全范围与许可证，再按用户要求安装。

## Egolite 文件核验（2026-12-12）

- 合成 TXT 上行分两次独立验证：Chat 走文件选择器，Task 使用实际可见的、接受 TXT 的文件输入控件。SDK 动作返回但 UI 未挂载同名附件、不曾发出去。附件未挂载时不反复操作，也不把复制正文当上传。
- **真实落盘验证**：Task 已出 Canvas 文本。若后台页面的正常点击被界面遮住，先确认焦点确实在可见的 Export 控件，用键盘回车开启真实菜单。监听 download 后再触发 .txt 导出；在同次 SDK 操作以 saveAs 写本机获准目录，立即核文件字节与正文。本次 Task TXT 实收 17 字节。不建议绕过浏览器或网站的验证、账号权限或下载限制。
- 海报原件、音乐 MP3 按各自原生菜单进行一次下载，均未收到 SDK 下载事件；未核实本机原件。渲染预览留档不等于原图，页面播放器不等于下载文件。后续若只能导出到 Docs/Drive，先核写入授权、目标与回读，别标为本机保存。
- 同一 Profile 用过的多个 Space 曾消失。按授权账号和当前归属动态找 Space，编号不入长期配置。没有用户许可，不占用用户正在使用的 Space。
