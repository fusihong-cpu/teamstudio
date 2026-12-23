---
name: google-pomelli-marketing
description: "做品牌营销、产品海报、社媒广告图、商品场景图、品牌手册、活动促销资产或基于品牌规范的宣传短片时默认加载 Pomelli；需要做可点应用界面交给 Stitch，四个及以上通用视频片段的制作编排交给 Google Flow。"
---

# Pomelli 品牌营销素材

适用于需要统一品牌风格的营销任务。执行角色按场景调用，不绑定任何真实角色、账号、Space 编号或本机文件路径。Campaigns 做活动文案、CTA 和社媒创意；Photoshoot 做产品图；Promo Video 做少量品牌短片；Brand Book 做品牌规范；需要可点击应用设计用 Stitch，需要编排四个及以上通用视频片段用 Google Flow。

## 实测主线：合成品牌 → 产品图 → 本机 PNG

1. 从已授权的 Egolite「Gemini → 更多 → 实验室 → Pomelli」卡，或从 [Pomelli 官方入口](https://labs.google.com/pomelli/about/) 进入。选择 **Let’s get started** 后可能沿用原 Google 登录态。Pomelli 是独立站点，核对它自己显示的账号，不能从旁边的 Gemini 标签推断身份。首次若出现 **Things to Know → Agree & continue**，只在用户明确同意这次条款后继续；不修改训练和隐私设置。看到 **Welcome to Pomelli** 和 **Let's go!** 才算实际过了首次条款；登录成功不等于工作台可用。若空白，最多一次普通刷新；遇验证码、异常活动、地区或容量限制、付费门槛，按产品正常提示停，不切号或绕限制。
2. **Let's go! → No website yet? → From scratch**。初次未建档时，本次实测对话框不可直接输入：在 **Upload files here** 用原生文件选择器提交一个新写的虚构品牌 TXT。例：Moss & Steam，虚构咖啡车；森林绿与暖奶油色；主推无品牌印刷的燕麦拿铁纸杯；语气温暖简洁；无真人、地址、电话、官网、社媒或价格。看见文件名和分析结束后，再点 **Generate Business Profile**。精简路线可选 **Skip details**，但仍须检查档案进度并补齐必要的视觉风格、字体和行业等；实测从 75% 到 100%，完成后 **Let's go** 才可用。已有档案先确认品牌和授权，不覆盖；未经授权不导入真实官网、品牌素材、Google 商家资料或 Drive。
3. 选择 **Photoshoot → Generate or edit an image**。生成图片可只用文字，不需要参考附件；这和首次建档用 TXT 是两件事。实测 **Story (9:16)**，用一次 **Generate** 得到 4 张变体。示例提示词：`Create a realistic product hero photo for the fictional Moss & Steam coffee cart. One unbranded warm-cream paper cup of oat latte, forest-green and cream background, soft side light, no text, no people, no logo.`
4. 看图核对品牌色、比例、产品形状和文字；不要编造价格、功效或授权。选中一张，**More → Download → 1K (Default)**。本次实际落盘为 PNG，1,381,434 字节，文件头 `89504E470D0A1A0A`，可解码为 768×1376。界面标签 1K / 2K / 4K 是分辨率档，不是文件格式，也不保证精确尺寸。交付前记录本次文件名、绝对位置、字节、实际格式和尺寸并重新打开验证，不把预览或下载按钮算成落盘。

## 边界

- **此次已验**：原标签首次条款确认、合成 TXT 建档至 100%、Photoshoot 纯文本生成、选择 1K 后本机 PNG。
- **此次未验**：照片 2K/4K、Campaigns 营销素材导出、Promo Video、Brand Book PDF、网站创建/发布和公开发帖。把这些标为官方文档路径或待验，不从本次 PNG 结果推断它们已通过。
- 导出、分享、发布和连接外部应用分别授权。默认只预览、下载，不发布或对外发送。任务回报区分「实际生成」「本机落盘」「仅见入口/文档」「阻塞」。

参考：[品牌档案](https://support.google.com/labs/answer/17090488?hl=en) · [商品图](https://support.google.com/labs/answer/17090481?hl=en) · [营销活动](https://support.google.com/labs/answer/17090961?hl=en) · [促销视频](https://support.google.com/labs/answer/19039819?hl=en) · [支持地区与语言](https://support.google.com/labs/answer/16945066)
