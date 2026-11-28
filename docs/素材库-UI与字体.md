# 素材库：UI 皮肤 / 图标 / 像素字体 / 边框按钮 / 木纹纸纹

> 侦察路线：美术素材侦察员 `art-ui`（UI 皮肤 / 图标 / 像素字体 / 边框按钮 / 木纹纸纹）。
> 目标风格：星露谷风 / 泛农场像素乡村风。
> 核实方式：`web_search` 找候选 → `web_fetch` 读 GitHub raw LICENSE / 官网许可页 / npm 元数据逐条核对（GitHub API 触发匿名限流 403，改用 raw 文件核实）。
> 核实时间：2026-11-28。共核实 18 个候选，精选 11 个（字体 7 + UI/图标/纹理 4），排除 3 个。
> 本文件只做素材侦察与落地建议，不改动 `client.js`。

---

## 0. 筛选原则（硬性）

1. **许可证优先**：只收录 CC0 / MIT / OFL-1.1 / Apache-2.0。字体常用 SIL OFL 1.1，允许收录。**避开 GPL-3.0 与无许可证**；商业受限字体（Zpix）单列警示，不进精选。
2. **真实检索**：所有 URL 均经 `web_search` + `web_fetch` 核实，不凭记忆编造；许可证以仓库内 LICENSE 原文 / 官方许可页为准，不采信二手站点转述。
3. **风格匹配**：优先暖木 / 奶油米 / 深棕描边 / 硬阴影 / 直角 / 16px 网格像素；冷色霓虹、赛博、纯黑白 1-bit 只作次要候选。
4. **可落地性**：本项目前端是 `client.js` 单文件 + DSH 浏览器运行时（ModuleLoader，React 注入），**不能随意引 CDN**；优先可自托管 woff2 / 可内联 base64 / 可 CSS 绘制复刻的资源。
5. **每条记录含**：名称、作者、URL、许可证、可用文件、风格匹配、本地化建议。

---

## 1. 候选总表（18 个，已核实）

| # | 名称 | 作者 | URL | 许可证 | 可用文件 | 风格匹配 | 本地化建议 | 结论 |
|---|---|---|---|---|---|---|---|---|
| 1 | 缝合像素字体 / Fusion Pixel Font | TakWolf | https://github.com/TakWolf/fusion-pixel-font | **OFL-1.1**（LICENSE-OFL 原文已核实；构建程序 MIT） | releases 的 10/12px TTF/OTF/WOFF2；`LICENSE-OFL` | ★★★★★ 泛拉丁+泛中日韩像素黑体，12px 正好对应当前字号 | 直接作为 `PIXEL_FONT` 首选；12px 整数倍渲染，保留 OFL 文件 | **精选** |
| 2 | 俐方體11號 / Cubic 11 | ACh-K | https://github.com/ACh-K/Cubic-11 | **OFL-1.1**（OFL.txt 原文已核实） | releases TTF/OTF；`OFL.txt` | ★★★★ 11×11 繁中点阵，基于 M+ gothic 12r | 中文回退；简繁混排时注意它是繁体字形，简体优先用 Fusion/Z Labs | **精选** |
| 3 | Z 工坊像素黑体 12px / Z Labs Pixel 12px | Astro-2539 | https://github.com/Astro-2539/ZLabs-Pixel-12px | **OFL-1.1**（README 官方声明已核实；构建代码 MIT） | releases CN/HC/JP 三变体；OFL 文本 | ★★★★★ 11×12 简体中文优先、等宽西文，CN 变体覆盖 GB/T 2312 全表 | 简体中文首选之一；选 CN 变体，做 HC/JP 回退 | **精选** |
| 4 | 更纱黑体 / Sarasa Gothic → Sarasa Mono SC | be5invis (Renzhi Li) | https://github.com/be5invis/Sarasa-Gothic | **OFL-1.1**（LICENSE 原文已核实） | releases TTF/TTC，`sarasa-mono-sc-regular.ttf` | ★★★ 等宽清晰但**非点阵像素**，仅兜底 | 保留为像素字体缺失时的最后中文兜底，不用于主视觉 | **精选（兜底）** |
| 5 | Press Start 2P | CodeMan38 / Google Fonts | https://fonts.google.com/specimen/Press+Start+2P/license | **OFL-1.1**（Google Fonts 许可页已核实） | Google Fonts / `@fontsource/press-start-2p` 自托管包 | ★★★ 8-bit 街机感，粗像素，适合标题/按钮 | 仅英文/数字标题用；中文不可用，别进中文主栈 | **精选（英文标题）** |
| 6 | Silkscreen | Jason Kottke / Google Fonts | https://github.com/googlefonts/silkscreen | **OFL-1.1**（OFL.txt 原文已核实） | repo / Google Fonts / fontsource 自托管 | ★★★★ 2001 年经典网页像素字，细像素比 Press Start 2P 柔和 | 英文标签、数字状态值；与中文像素字并肩不抢戏 | **精选（英文 UI）** |
| 7 | VT323 | Peter Hull / Google Fonts | https://fonts.google.com/specimen/VT323/license | **OFL-1.1**（Google Fonts 许可页已核实） | Google Fonts / `@fontsource/vt323` 自托管包 | ★★★ CRT 终端风，数字/读数好看 | 数值、时间戳等英文数字场景；不承载中文 | **精选（数值）** |
| 8 | 目哉像素体 / MuzaiPixel (k8x12) | DWNfonts | https://github.com/DWNfonts/MuzaiPixel | **OFL-1.1**（README 徽章官方声明已核实） | releases 8×12 中日点阵 | ★★★★ 8×12 紧凑点阵，简体补充计划完善 | 备选中文像素字；8px 偏小，适合 12px 以下标签 | 候选（备选） |
| 9 | 像素图标集 / pixelart-icons | tstamborski | https://github.com/tstamborski/pixelart-icons | **CC0 1.0**（LICENSE 原文已核实） | 约 250 个手绘图标，`png/`、`ico/`、`aseprite/` 三格式，16×16 主 | ★★★★ 16×16 手绘像素图标，风格贴近桌宠小尺寸 | 挑 UI 图标（设置/日历/日记/心/工具）用 `SV.ink` 重着色；CC0 无需署名 | **精选（图标）** |
| 10 | Kenney UI Pack / 1-Bit Pack / UI Pack RPG Expansion | Kenney (kenney.nl) | https://kenney.nl/support （许可声明）；镜像 https://github.com/ETdoFresh/kenney.nl | **CC0 1.0**（官网 support 页 + 镜像 README 已核实） | 430+ 2D UI 件：按钮/面板/滑块/框；1-Bit Pack 1024 件 | ★★★ 干净通用像素 UI；1-bit 偏冷，RPG Expansion 有木/羊皮纸盘 | 抽木框/纸面板做 9-slice 参考或重绘；CC0 可直接改色到 `SV` token | **精选（UI 皮肤）** |
| 11 | stardew-valley-ui（npm 组件库） | a985987819 | https://www.npmjs.com/package/stardew-valley-ui | **MIT**（0.5.0 起；README/npm 元数据已核实。0.1–0.4 曾 non-commercial，**不可用旧版**） | 32 个 React 组件 + 内嵌像素美术，Canvas 9-slice、StarNineSliceButton 等 | ★★★★★ 星露谷风还原度最高，木框/羊皮纸/逐格进度条 | **灵感/结构参考**：React 18 + ESM/CJS、4MB 内嵌图，与本项目 ModuleLoader 单文件不兼容，不建议直接引入；借鉴 9-slice 木框画法 | **精选（仅参考）** |
| 12 | stardewCN | Kevin Gabeci | https://github.com/kevingabeci/stardewcn | **MIT**（LICENSE 原文已核实） | 38 个 React 组件，3 层面板、金棕配色、VT323/Press Start 2P | ★★★★★ 3 层木面板与 `SV.outer/wood/cream` 配色高度一致 | 同上：只参考分层画法与配色，不引入 React 组件 | **精选（仅参考）** |
| 13 | 木纹贴图 Wood048 / Wood062 | ambientCG | https://ambientcg.com/view?id=Wood048 、 https://ambientcg.com/view?id=Wood062 | **CC0 1.0**（hew 仓库示例 README 已核实） | 512×512 JPG color map（oak/walnut） | ★★★ 写实 PBR 木纹，需降饱和/像素化才搭 | 若做面板底纹，先降采样到 32–64px 再 `image-rendering:pixelated`；当前 CSS 几何绘制已够用 | **精选（纹理备选）** |
| 14 | Poly Haven wood_floor | Poly Haven | https://polyhaven.com/a/wood_floor | **CC0**（foghorn CREDITS 已核实） | 1K–4K 无缝贴图 | ★★ 写实地板，风格偏移大 | 仅作木色取样参考，不建议直接用 | 候选 |
| 15 | PSX Paper Textures 32×32px | OpenGameArt 社区 | https://opengameart.org/content/psx-paper-textures-32x32px | **CC0 / Public Domain**（页面已核实） | `psx_paper_textures_32x32px.zip`，含 256×256 atlas | ★★★★ 32×32 复古纸纹，颗粒感与 `SV.paper` 契合 | 取浅色纸纹做输入框/便签底，透明度 8–12% 叠加，保持文字可读 | **精选（纸纹）** |
| 16 | Free game UI kits 合集 | arielshad 整理 | https://github.com/arielshad/3d-asset-server/blob/cda708aa0066cb71cb6cab3ddd7f97d820637938/web/src/content/collections/free-game-ui-kits.md | 多为 CC0（Kenney）/ 单件 CC0（逐件核实） | 按钮/面板/血条/图标集合索引 | ★★★ 索引型资源，需二次筛选 | 作为检索入口，不整体打包 | 候选 |
| 17 | Crisp Kit / Crisp Quest / Crisp Pixel（含 9-slice 采样器） | Anipixels | https://anipixels.github.io/tools/ui-kit-preview/index.html | 页面称 "free sampler"，**具体许可证需进一步核实** | SVG/PNG 1x/2x，标注 9-slice border 数值 | ★★★★ 像素 RPG 面板，border 数值现成 | 只借 9-slice 尺寸思路（如 left17/top16/right17/bottom18），素材本身待授权确认 | 候选（需进一步核实） |
| 18 | 更纱/缝合上游：MisekiBitmap 美績点陣體、BoutiqueBitmap 精品點陣體、Misaki 美咲、Galmuri、Ark Pixel | 各上游作者（TakWolf 汇总） | https://github.com/TakWolf/fusion-pixel-font#许可证 | OFL-1.1（美咲：无类型许可证，兼容 OFL-1.1） | 各上游 releases | ★★★★ 8/10/12px 各语种字形来源 | 已由 Fusion Pixel 聚合，不必单独引入；如拆用需保留各自许可 | 背景资料 |

### 排除项（明确不可用）

| 名称 | URL | 原因 |
|---|---|---|
| **Zpix 最像素** | https://github.com/SolidZORO/zpix-pixel-font | **商业授权收费**：单产品 RMB ¥7000 / USD $1000，多产品另议；个人/教育免费。README 明确禁止修改/反编译/拆分及超范围使用。**当前 `PIXEL_FONT` 栈第二/三位含 `'Zpix'`——若本项目为个人/教育用途可保留兜底，一旦商业化必须购买授权或移除，不能当开源 CC0/OFL 素材收录。** |
| **Sprout Lands UI Pack** | Cup Nooble（见本项目 `THIRD-PARTY-NOTICES.md:22`） | non-commercial + no-redistribution，项目已从源码与安装包移除，**不得再次引入**。 |
| Neon Pixel UI Panel and Bar Kit | https://www.summerengine.com/pt/asset-store/neon-pixel-ui-panel-and-bar-kit-d1971b36 | 虽标 CC0，但为 2026 年 GPT Image 生成、霓虹冷色，风格与暖木乡村风冲突，不收录。 |

---

## 2. 精选条目详解

### 2.1 字体专节（7 款）

> **通用授权范围（OFL-1.1）**：允许使用、研究、修改、再分发，允许随软件捆绑/嵌入/销售；**不得单独出售字体文件**；修改后的字体不得使用保留字体名（Reserved Font Name，如 "Fusion Pixel"、"Press Start 2P"、"Cubic 11"、"俐方體"、"Z 工坊"、"Z Labs"）；随包必须附上版权声明与 OFL 全文；字体本身只能继续以 OFL 发布，但**用字体排版的文档/界面不受此约束**。

| 字体 | 字号/格式 | 授权范围与嵌入注意事项 |
|---|---|---|
| **Fusion Pixel Font** | 10/12px，TTF/OTF/WOFF2 | 字体 OFL-1.1，构建程序 MIT；上游含 Ark Pixel（OFL-1.1）、MisekiBitmap、BoutiqueBitmap7x7/9x9、Cubic 11、Galmuri，另有 Misaki 用"无类型许可证，兼容 OFL-1.1"。**嵌入**：CSS `@font-face` 指向自托管 woff2，务必随包带 `LICENSE-OFL` 与上游许可清单；不要改名衍生版本。 |
| **Cubic 11** | 11×11，TTF/OTF | OFL-1.1，基于 M+ gothic 12r（M+ BITMAP FONTS，OFL）。README 明确"任何人可无偿使用，包含商用；捆绑发行需同时包含 OFL.txt；衍生字体须同样 OFL 且不得用保留名 'Cubic'/'俐方體'；禁止单独出售字体档"。**嵌入**：繁体字形为主，简体界面作为次级回退；带 `OFL.txt`。 |
| **Z Labs Pixel 12px** | 11×12，CN/HC/JP 变体 | OFL-1.1（README 声明），构建代码 MIT。**嵌入**：简中选 CN 变体，繁中可选 HC、日文选 JP，HC/JP 缺字可配 CN 作 fallback；保留 "Z 工坊/Z Labs" 名称不做衍生改名；随包附 OFL 原文或链接。 |
| **Sarasa Mono SC** | TTF/TTC，`sarasa-mono-sc-regular` | OFL-1.1，版权含 Inter / Source / Google 贡献段落。**嵌入**：仅作像素字体都没装时的等宽兜底；字体体积较大，子集化后再打包；保留 LICENSE 全文。 |
| **Press Start 2P** | WOFF2 / fontsource | OFL-1.1，保留字体名 "Press Start 2P"。**嵌入**：仅英文标题；`@font-face` 自托管，不可单卖字体；衍生名不得用保留名。 |
| **Silkscreen** | WOFF2 / fontsource | OFL-1.1。**嵌入**：英文标签/数值；比 Press Start 2P 更细，适合小尺寸 UI；随包带 OFL.txt。 |
| **VT323** | WOFF2 / fontsource | OFL-1.1。**嵌入**：数字读数/时间戳；stardewCN 也用它做像素字搭配，和星露谷风一致；随包带 LICENSE。 |

**中文选型建议**：`Fusion Pixel 12px`（主）→ `Z Labs Pixel 12px CN`（次，简体优化）→ `Cubic 11`（繁体/缺字兜底）→ `Sarasa Mono SC`（非像素等宽最终兜底）。英文点缀：`Silkscreen`（UI 标签）/ `Press Start 2P`（标题）/ `VT323`（数值）。

### 2.2 UI 皮肤 / 9-slice 面板

- **Kenney UI Pack / 1-Bit Pack**（#10，CC0）：可直接取木色面板与按钮九宫格切片。用法：CSS `border-image` + `image-rendering: pixelated` 做 9-slice，或直接读 PNG 用 Canvas 重绘到 `SV.outer/#7a5a2e/#f5e6c8` 配色。**注意**：1-Bit Pack 黑白需重着色；RPG Expansion 面板更接近暖木羊皮纸。CC0 无署名义务。
- **stardew-valley-ui / stardewCN**（#11/#12，MIT）：**只作设计参考，不引入运行时**。可借鉴其 3 层木框（外深棕 → 木纹内衬 → 奶油纸面）、逐格填充进度条、对话框投影。MIT 允许商用，但二者都依赖 React 18 + 构建链，与 `client.js` 的 ModuleLoader 单文件形态不兼容（详见 §3.3）。

### 2.3 图标集

- **tstamborski/pixelart-icons**（#9，CC0）：约 250 个 16×16 手绘图标，`png/` 可直接用。挑选：设置齿轮、日历、日记/书、心形（状态面板）、工具/锤子、聊天气泡。用 `SV.ink` 重着色（CSS `filter` 或离线改 palette）；CC0 无需署名。尺寸与 16×16 像素小人一致，天然匹配。

### 2.4 木纹 / 纸纹

- **PSX Paper Textures 32×32px**（#15，CC0）：复古纸颗粒，取浅色款做 `SV.paper` 输入框或便签底纹，低透明度叠加（避免压低文字对比度）。
- **ambientCG Wood048/Wood062**（#13，CC0）：写实木纹，若要用于面板内衬，先降采样到 32–64px 再像素化；**当前 CSS 几何绘制已足够，纹理非必需**（见 THIRD-PARTY-NOTICES.md:21：界面素材均为 CSS 几何绘制，无第三方 UI 图片）。

---

## 3. 对 `client.js` 的具体落地建议

### 3.1 现有 token 可复用（不用换）

`client.js:229-239` 的 `SV` 与 `PIXEL_FONT` 已定义完整，纹理/图标重着色全部对齐这套值：

| token | 值 | 复用方式 |
|---|---|---|
| `SV.cream` | `#f5e6c8` | 面板纸面底 / 选中态背景 |
| `SV.ink` | `#3e2a14` | 2px 描边、主文字、图标重着色目标色 |
| `SV.wood` | `#7a5a2e` | 木框内衬、次级描边 |
| `SV.grass` | `#7cb82e` | 发送按钮 / 选中态 |
| `SV.paper` | `#fffdf4` | 输入区纸面、纹理叠加基色 |
| `SV.muted` | `#8a6a3e` | 次级文字、图标弱化态 |
| `SV.outer` | `#6b4423` | 面板外框，9-slice 外圈色 |

风格规则保持 `client.js:710/2858-2864` 现状：`borderRadius: 0`、`border: '2px solid ' + SV.ink`、`boxShadow: '2px 2px 0 rgba(62,42,20,.25)'`、硬阴影无模糊。任何新图标/纹理都要服从这三条，不要引入圆角或渐变阴影。

### 3.2 图标可直接用的部分

- 从 `tstamborski/pixelart-icons` 的 `png/` 挑 `chat / gear / book / heart / hammer / calendar` 等 16×16 图，转 base64 data URL 内联进 `client.js`（单文件形态最省事），或落到插件资源目录用相对路径加载。
- 重着色到 `SV.ink`（#3e2a14）：离线改 PNG palette 最稳；运行时用 `filter` 会引入模糊，不推荐。
- 用 `image-rendering: pixelated`（`client.js:2981/3008` 已在用）保持硬边。
- 心形/进度类图标对应 `GET /deskpet/status` 的情绪/记忆/承诺展示（`FRONTEND-HANDOFF.md §4.6`）。

### 3.3 字体如何在 DSH 客户端加载（浏览器运行时，不能随意 CDN）

`client.js` 由 `window.__ModuleLoader__.load({ id:'deskpet', factory })` 注入（`FRONTEND-HANDOFF.md §2.1`），跑在 DSH 的 WebView / 浏览器里。注意：

1. **不要写 `<link href="https://fonts.googleapis.com/...">` 或 CDN 字体**：离线不可用、CSP/隐私风险，且单文件插件不应依赖外网。用 `@fontsource/*` 或官方 releases 拿 woff2，**自托管**。
2. **推荐方案（单文件友好）**：把选中的 woff2 子集化后用 base64 data URI 内联进 `client.js` 注入的 `<style>` 的 `@font-face`（`font-display: swap`）。中文全字库很大，**务必用 fonttools `pyftsubset` 按界面实际用字裁剪**（含中文界面文案、设置项 label、情绪词），否则单文件体积爆炸。
3. **备选方案**：字体文件放插件资源目录，`@font-face` 用相对 URL；需确认 DSH 插件静态资源的实际路径规则——**需进一步核实**（不同 DSH 版本资源路由可能不同，核实后再用）。
4. **`PIXEL_FONT` 栈调整建议**：把 `'Zpix'` 从第 238 行的栈里移除或商业化时替换（见「排除项」）。改成
   `'Fusion Pixel 12px','Z Labs Pixel 12px','Cubic 11','Fusion Pixel','Sarasa Mono SC',ui-monospace,'SFMono-Regular',Menlo,monospace`。
   英文点缀字体（`Silkscreen`/`Press Start 2P`/`VT323`）不要进中文主栈，单独给标题/数值元素加 class。
5. **渲染注意**：像素字用整数倍字号（12/24/36px），CSS 加 `image-rendering: pixelated`、`font-smooth: never` / `-webkit-font-smoothing: none`（若宿主支持）；禁止 faux bold/italic（会糊）。SVG `<text>` 用 `fontFamily: PIXEL_FONT`（`client.js:2087/2103-2104` 已在用）。
6. **合规随包**：一旦内置字体，更新 `THIRD-PARTY-NOTICES.md`，加入对应 `LICENSE-OFL` / `OFL.txt` 全文或链接与版权行；保留字体原名。**本次任务只写本文件，未改 NOTICE，落地时补。**

### 3.4 9-slice 木框/纸面板落地

- 优先继续用 CSS 几何绘制（现状），如需更"手工"质感再引入 Kenney CC0 切片：CSS `border-image-source: url(data:image/png;base64,...)` + `border-image-slice` 按 9-slice 数值填充（可参考 Anipixels Crisp Pixel 的 `left17/top16/right17/bottom18` 思路，但**该素材授权需进一步核实，不要直接复制其图片**）。
- 可借鉴 `stardew-valley-ui` 的 3 层结构：外层 `SV.outer` 深棕 → 中层 `SV.wood` 木纹 → 内层 `SV.cream/SV.paper` 纸面，阴影仍用硬 2px。

---

## 4. 证据链接（核实来源）

- 字体 LICENSE 原文：
  - https://raw.githubusercontent.com/TakWolf/fusion-pixel-font/master/LICENSE-OFL
  - https://raw.githubusercontent.com/ACh-K/Cubic-11/main/OFL.txt
  - https://raw.githubusercontent.com/be5invis/Sarasa-Gothic/master/LICENSE
  - https://raw.githubusercontent.com/googlefonts/silkscreen/main/OFL.txt
  - https://fonts.google.com/specimen/Press+Start+2P/license
  - https://fonts.google.com/specimen/VT323/license
  - https://raw.githubusercontent.com/Astro-2539/ZLabs-Pixel-12px/main/README.md
  - https://raw.githubusercontent.com/DWNfonts/MuzaiPixel/main/README.md
  - https://raw.githubusercontent.com/SolidZORO/zpix-pixel-font/master/README.md （商业收费证据）
- UI / 图标 / 纹理：
  - https://raw.githubusercontent.com/tstamborski/pixelart-icons/master/LICENSE （CC0）
  - https://kenney.nl/support （Kenney 全站 CC0）
  - https://raw.githubusercontent.com/ETdoFresh/kenney.nl/master/README.md
  - https://www.npmjs.com/package/stardew-valley-ui （MIT 0.5.0）
  - https://raw.githubusercontent.com/kevingabeci/stardewcn/main/LICENSE （MIT）
  - https://raw.githubusercontent.com/hew3d/hew/master/crates/kernel/examples/sample_assets/README.md （ambientCG CC0）
  - https://opengameart.org/content/psx-paper-textures-32x32px （CC0）
- 项目现状依据：
  - `/Users/a1-6/Desktop/DSH/work/deskpet-kit/client.js:229-239`（SV / PIXEL_FONT）
  - `/Users/a1-6/Desktop/DSH/work/deskpet-kit/docs/FRONTEND-HANDOFF.md` §2.1/§2.3/§4.6
  - `/Users/a1-6/Desktop/DSH/work/deskpet-kit/THIRD-PARTY-NOTICES.md:21-22`（界面素材说明 / Sprout Lands 排除）
