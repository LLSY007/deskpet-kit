# 第三方素材与代码许可（DeskPet 0.1.9）

本包分发的第三方内容只有下面这些，均允许再分发。项目自身代码以 MIT 许可发布。

> 0.1.9 起本包不再分发任何 `.iki` 可动立绘素材与 iki 引擎（`assets/models/`、`assets/templates/bob/`、`vendor/iki/`
> 已随代码删除），下面的清单与实际产物一致。

## 美术素材

### `assets/pixelpack/`

- 来源：[JaiGod/rpg-pixel-pack](https://github.com/JaiGod/rpg-pixel-pack)
- 美术素材：CC0 1.0 Universal（公共领域，可商用、可再分发、无需署名）
- 源代码：MIT，Copyright (c) Jaineil Rana (JaKing)
- 说明：只抽取角色分层 PNG、色板数据与动作表（`characters/characters.json` 的
  `animations[]`：每组动作占第几行、几帧、几 fps、要不要循环），未包含原仓库代码。
  动作表按「列=帧、行=动作」的约定被 `src/core/portrait.js` 的 `assembleClips` 读出来自己拼帧。

### 界面素材

- C 版木框、按钮、装饰均由项目内 CSS 几何绘制，没有随包分发第三方 UI 图片。
- Sprout Lands UI Pack（Cup Nooble）为 non-commercial + no-redistribution，**已从源码与安装包移除**，本包不含其任何文件。

### `assets/audio/curated/`（A 档接线时精选的 8 个音效）

> 说明：2026-11-28 早些时候曾下载过一批约 232 MB 的角色/场景/UI/字体/音效素材库并登记在本文件的旧版本里。
> 这批文件随后从工作区移除、也从未进入发布包，因此已从本清单删除，以免声明与实际产物不符。
> A 档接线时只重新精选了桌面宠物当前真正会触发的 8 个短音效（合计约 281 KiB）。

逐条来源、作者、版权行原文、许可与本地文件名见 `assets/audio/curated/MANIFEST.md`。全部为 CC0，来源网页已核实。

| 本地文件 | 来源 | 作者 | 许可 | 用途 |
|---|---|---|---|---|
| `click.ogg` | [Kenney Interface Sounds](https://opengameart.org/content/interface-sounds)（zip 内置 `License.txt`） | Kenney Vleugels | CC0 1.0 | 点击桌宠 |
| `step.ogg` | 同上（Audio/drop_001.ogg） | Kenney Vleugels | CC0 1.0 | 漫游脚步 |
| `sleep.ogg` | 同上（Audio/bong_001.ogg） | Kenney Vleugels | CC0 1.0 | 困倦 / 睡眠 |
| `blip.ogg` | 同上（Audio/pluck_001.ogg） | Kenney Vleugels | CC0 1.0 | 新气泡出现 |
| `confirm.ogg` | 同上（Audio/confirmation_001.ogg） | Kenney Vleugels | CC0 1.0 | 确认操作 |
| `coin.wav` | [Chiptune SFX Pack](https://opengameart.org/content/chiptune-sfx-pack)（coin_1.wav） | FrogPog | CC0 | 开心 / 兴奋 |
| `hurt.wav` | 同上（damaged.wav） | FrogPog | CC0 | 受伤 / 低落 |
| `level.wav` | 同上（level_up.wav） | FrogPog | CC0 | 升级 / 庆祝 |

这些音效经 `GET /deskpet/sfx/<key>` 白名单端点提供；端点只从写死的键→文件名映射取路径，不接受用户输入拼接路径。

### `assets/fonts/`（C 档接入的 6 款像素/点缀字体）

> 本批仅用于**个人学习与研究，不商用**。其中 5 款为 OFL-1.1 可自由再分发；`zpix` 一款为作者自定义授权（个人/教育免费、商用需付费，且禁止修改/转换/拆分/转售），逐条条款见 `assets/fonts/zpix-license.txt` 与 `assets/fonts/MANIFEST.md`，使用时必须遵守其限制。

逐条来源 URL、版权行原文、许可文本与体积见 `assets/fonts/MANIFEST.md`。

| 本地文件 | 来源 | 作者 / 版权 | 许可 |
|---|---|---|---|
| `fusion-pixel-12px-sc.woff2` | [TakWolf/fusion-pixel-font](https://github.com/TakWolf/fusion-pixel-font) | Copyright (c) 2022 TakWolf | OFL-1.1 |
| `zlabs-pixel-12px-cn.woff2` | [Astro-2539/ZLabs-Pixel-12px](https://github.com/Astro-2539/ZLabs-Pixel-12px) | Copyright (c) 2023-2025 Astro_2539 | OFL-1.1 |
| `zpix-12px.woff2` | [SolidZORO/zpix-pixel-font](https://github.com/SolidZORO/zpix-pixel-font) | SolidZORO，v3.3.0 | **自定义授权**（个人/教育免费，商用 $1000 / ¥7000，禁止修改/转换/拆分/转售） |
| `silkscreen-regular.ttf` | [google/fonts · silkscreen](https://github.com/google/fonts/tree/main/ofl/silkscreen) | Copyright 2001 Silkscreen Project Authors | OFL-1.1 |
| `press-start-2p-regular.ttf` | [google/fonts · pressstart2p](https://github.com/google/fonts/tree/main/ofl/pressstart2p) | Copyright 2012 Press Start 2P Project Authors | OFL-1.1 |
| `vt323-regular.ttf` | [google/fonts · vt323](https://github.com/google/fonts/tree/main/ofl/vt323) | Copyright 2011 VT323 Project Authors | OFL-1.1 |

这 6 款经 `GET /deskpet/font/<key>` 白名单端点供 `client.js` 的 `@font-face` 加载；端点只从写死的键→文件名映射取路径，不接受用户输入拼接路径。三款英文 TTF 仅作标题/徽章点缀，正文中文用 Fusion Pixel / ZLabs / Zpix。

## 代码

### 独立版 `standalone/electron/vendor/react*.js`

- React / ReactDOM 生产构建，MIT，Copyright (c) Facebook, Inc. and its affiliates。
- 文件头保留了原始 `@license` 声明。

### `node_modules` 内置依赖（仅 DMG）

- `@deepseek-ai/schemastery`、`@deepseek-ai/cosmokit`：MIT，DeepSeek。
- 各依赖目录内保留了原始 `LICENSE` 文件。

### `src/core/autonomy/`（自主行为引擎）

- 来源：[lizhuangCoding/dsh-chicken-pet](https://github.com/lizhuangCoding/dsh-chicken-pet) 的 `src/client/brain.ts`
- 许可：MIT
- 版权：Copyright (c) 2026 dsh-chicken-pet contributors
- 说明：移植了加权行为池、`pickWeighted` 加权抽样、`Clock` 注入、一次性模式（celebrating / reacting）期间不掷骰、`dispose()` 清理定时器这几部分思路，并按本项目重写了触发器、动作名、权重与 `liveliness` 缩放公式（细节见 `src/core/autonomy/brain.js` 文件头与 `src/core/autonomy/README.md`）。
  原始 MIT 版权声明保留在 `src/core/autonomy/brain.js` 文件头。

### 思路借鉴（只借鉴模式，未复制代码，故不适用上面任何一条保留声明）

- [patch-gg/pixelfx](https://github.com/patch-gg/pixelfx) —— MIT，Copyright (c) 2026 Patch + Hugo Duprez。**仅在 `src/core/motion/` 里借鉴「骨架 IK 求解 + 定长骨骼 + 12fps 关键帧步进」的思路**，代码按本项目 32×32 比例与可注入调色板重写。
  其中 `sim.js`（粒子/火焰/烟雾）与 `act.js`（蓄力→出手→命中定格→收势的出招节奏）分别改编自 Sprite Fusion 的开源像素 VFX（Copyright (c) 2026 Hugo Duprez, MIT）与 hollow-crown 的出招节奏（Copyright (c) 2026 rehan-remade, MIT）。
- [pixijs/pixijs](https://github.com/pixijs/pixijs) —— MIT。借鉴「缺失贴图回落到一个永远能画的东西」这一模式（对应本项目 `src/core/autonomy/capabilities.js` 的降级逻辑）。
- [statelyai/xstate](https://github.com/statelyai/xstate) —— MIT。借鉴「状态机里没有匹配转移时走 initial 兜底目标，而不是运行时抛错」这一模式。
- SIP 能力协商（协议概念，非代码）：双方取交集、不交集的部分降级 —— 对应本项目 `src/core/autonomy/manifest.js` 与 `capabilities.js` 的能力对齐思路。
- [openFACS/openFACS](https://github.com/openFACS/openFACS) —— MIT。借鉴 18 个 FACS 动作单元（AU）的编号顺序与原型表情强度表，用于 `src/core/expression/expression.js` 的情绪→AU→像素参数管线。
- [my-neuro](https://github.com/AI-Chen-Yu/my-neuro) —— MIT。借鉴 facs-mapper 的「AU→参数」映射思路（原为 Live2D 参数，本项目改为 32×32 像素参数）。
- [chrislitality-svg/PixelPal](https://github.com/chrislitality-svg/PixelPal) —— MIT。借鉴状态机/行为树优先级与 Desktop Roamer 的思路，用于 `src/core/roam/`。
- [Sunwood-ai-labs/desktop-pet-mitarashi](https://github.com/Sunwood-ai-labs/desktop-pet-mitarashi) —— MIT。借鉴「透明可穿透窗口在桌面边缘走动、各自转角、速度不同」的思路，用于 `standalone/electron/roam-window.js`。

### 数据资产

- [mozillazg/pinyin-data](https://github.com/mozillazg/pinyin-data) —— MIT。`src/core/expression/cjk-visemes.js`（约 7909 个常用汉字 → 声母/韵母 → viseme）由该仓库的拼音表生成；生成脚本 `src/core/expression/tools/build-cjk-viseme-table.py` 保留在源码中，但不在发布包内（`package.json` 的 `files` 只收 `src/core/**/*.js`）。

## MIT 许可全文

Permission is hereby granted, free of charge, to any person obtaining a copy of
this software and associated documentation files (the "Software"), to deal in
the Software without restriction, including without limitation the rights to
use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of
the Software, and to permit persons to whom the Software is furnished to do so,
subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
