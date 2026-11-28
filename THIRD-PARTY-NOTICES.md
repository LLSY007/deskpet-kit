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

### 补充素材库（2026-11-28 新增，个人学习研究用途）

以下为按「泛农场像素乡村风」补充的素材库，共 6 个目录、约 1447 个文件 / 16 MB。每个目录内均有 `MANIFEST.md` 记录逐条来源、版权行原文、文件数、体积与建议用途。除 Zpix 外全部为 CC0 / OFL-1.1 / MIT；Zpix 为个人/教育免费的自定授权，本项目仅个人学习研究使用，符合其免费条件，若将来改为商用需另行取得授权。

| 目录 | 来源 | 作者 / 版权 | 许可 | 本地说明 |
|---|---|---|---|---|
| `assets/characters/` | [Kenney Roguelike Character pack](https://opengameart.org/content/roguelike-character-pack)（经 OGA 官方上传版获取，kenney.nl 403） | Kenney Vleugels | CC0 1.0 | 16×16 村民/冒险者精灵表，2× 放大到 32×32 做 NPC 池 |
| `assets/characters/` | [sparklinlabs/superpowers-asset-packs](https://github.com/sparklinlabs/superpowers-asset-packs) | Sparklin Labs / Pixel-boy | CC0 1.0 | 仅取 medieval-fantasy 与 ninja-adventure 的角色/怪物 PNG |
| `assets/characters/` | [pixnote.net Villager](https://pixnote.net/pixels/png/villager.png) | Pixnote（站点未标版权行，**待考**） | 未明示；按个人学习用途使用 | 16×16 与 256×256 村民参考图 |
| `assets/scenes/` | [JaiGod/rpg-pixel-pack](https://github.com/JaiGod/rpg-pixel-pack)（完整场景部分，与 `assets/pixelpack/` 角色子集同源） | Copyright (c) 2026 Jaineil Rana (JaKing) | 美术 CC0 / 代码 MIT | 11 套 tileset、40 建筑、35 室内、120 家具、21 动画、348 色色板 |
| `assets/scenes/` | [Kenney Tiny Farm](https://kenney.nl/assets/tiny-farm)（官网 403，经 GitHub 镜像 `meow67676767/farm-game` 获取） | Kenney | CC0 1.0 | 132 个 16×16 农场 tile + 示例地图 |
| `assets/scenes/` | [Overworld - Grass Biome](https://opengameart.org/content/overworld-grass-biome) | Beast | CC0 | 16×16 草地 tileset + Aseprite 源文件 + Tiled 地图 |
| `assets/ui/` | [tstamborski/pixelart-icons](https://github.com/tstamborski/pixelart-icons) | tstamborski | CC0 1.0 | 304 个 16×16/32×32 像素图标（齿轮/日历/心形等） |
| `assets/ui/` | [PSX Paper Textures 32×32](https://opengameart.org/content/psx-paper-textures-32x32px) | Emerald Eel Entertainment | CC0 | 46 张复古纸张纹理（米色/白色变体）+ 256×256 图集 |
| `assets/ui/` | [Kenney UI Pack](https://github.com/ereborstudios/kenney-ui-pack)（官网 403，经 GitHub 镜像获取） | Kenney Vleugels | CC0 | 146 个按钮/面板/控件 PNG，9-slice 可用 |
| `assets/audio/` | [Kenney Interface Sounds](https://opengameart.org/content/interface-sounds) | Kenney | CC0 1.0（`License.txt` 随包保留） | 100 个 OGG 界面音效 |
| `assets/audio/` | [Chiptune SFX Pack](https://opengameart.org/content/chiptune-sfx-pack) | FrogPog | CC0 | 12 个 WAV，已重命名为 click/coin/level_up/damaged 等语义名 |
| `assets/fx/` | [patch-gg/pixelfx](https://github.com/patch-gg/pixelfx) | Copyright (c) 2026 Patch / 2026 Hugo Duprez | MIT（`LICENSE` 随包保留） | 82 个代码生成特效（ui/status/nature/weather/critters/pickups 六类），仅精选子集 |

### 音效扩充（2026-11-28 第二批，个人学习研究用途）

在第一批 114 个音效基础上，本批又补充 4 个目录、约 640 个文件：`assets/audio/retro-sfx/`（618 文件 / 43M）、`assets/audio/ambient/`（14 文件 / 172M）、`assets/audio/farm-fx/`（8 文件 / 1.4M）。`assets/audio/` 合计 754 文件 / 219M。各目录 `MANIFEST.md` 记录逐条来源、作者、版权行原文、文件数、体积与用途建议。除下列 2 项 CC-BY 3.0 外均为 CC0（署名要求已在清单保留，符合个人学习用途；若改商用需按 CC-BY 3.0 署名）。

| 目录 | 来源 | 作者 / 版权 | 许可 | 本地说明 |
|---|---|---|---|---|
| `assets/audio/retro-sfx/512-sfx/` | [512 Sound Effects 8-bit style](https://opengameart.org/content/512-sound-effects-8-bit-style) | Juhani Junkala（OGA 账号 SubspaceAudio），`INFO.txt` 随包保留 | CC0 | 512 个 WAV，44.1kHz/16bit 单声道；按 coin/jump/explosion/powerup 语义挑桌宠反应音 |
| `assets/audio/retro-sfx/rpg-sound-pack/` | [RPG Sound Pack](https://opengameart.org/content/rpg-sound-pack) | artisticdude | CC0 | 96 个 WAV，magic/craft 音做互动彩蛋 |
| `assets/audio/retro-sfx/ui-sounds-2/` | [UI Sounds 2](https://opengameart.org/content/ui-sounds)（sounds_2.zip） | StumpyStrust | CC0 | 5 个 OGG（button/complete/on/off） |
| `assets/audio/retro-sfx/oga-8bit-singles/` | [8-bit sound effects](https://opengameart.org/content/8-bit-sound-effects) | TeamAlpha | **CC-BY 3.0**（页面实测，非 CC0） | 3 个轻量 WAV 提示音，署名已记录 |
| `assets/audio/ambient/footsteps/` | [Step sound (walking)](https://opengameart.org/content/step-sound-walking) / [Walking on snow](https://opengameart.org/content/walking-on-snow-sound)（Ejimas1.ogg / SnowWalk.ogg） | IgnasD | CC0 | 桌宠普通/雪地脚步 |
| `assets/audio/ambient/footsteps/` | [Footsteps](https://opengameart.org/content/footsteps)（Footsteps.wav） | spookymodem | **CC-BY 3.0**（页面实测，非 CC0） | 洞穴/低沉脚步，署名已记录 |
| `assets/audio/ambient/kenney-extra/` | [50 RPG sound effects](https://opengameart.org/content/50-rpg-sound-effects) / [Sci-Fi Sounds](https://opengameart.org/content/sci-fi-sounds) / [Casino Audio](https://opengameart.org/content/kenney-casino-audio) | Kenney | CC0 | 3 个 zip（未解压），官网 403 改走 OGA |
| `assets/audio/ambient/nature/` | [Park Ambience](https://opengameart.org/content/park-ambience)（river / birds） | Thimras | CC0 | 2 个未压缩 WAV 共约 153M，体积大头；本机无可用 OGG/AAC 编码器，保留原始无损文件 |
| `assets/audio/ambient/nature/` | [Forest Birds](https://opengameart.org/content/forest-birds)（forest_birds.7z）/ [\@sfx loops](https://opengameart.org/content/sfxloops)（sfx_loops.zip） | pauliuw / rubberduck | CC0 | 2 个归档未解压 |
| `assets/audio/ambient/weather/` | [Ambient rain loop](https://opengameart.org/content/ambient-rain-loop-1) / [rain-thunder](https://opengameart.org/content/rain-thunder) / [Rain OGG](https://opengameart.org/content/rain-ogg) | Kresiek The Furry / WuxiaScrub / Ylmir | CC0 | 雨声/雷声，天气状态用 |
| `assets/audio/farm-fx/` | OGA 单文件（sow.ogg / chop-tree-fall.ogg / mining_1.ogg / mining_2.ogg / fishing-splash / bubbles / water.wav） | 见 `assets/audio/farm-fx/MANIFEST.md` | CC0 | 7 个播种/砍树/挖矿/钓鱼互动音 |

跳过项：`park_ambience_wind.wav`（86MB 下载超时，已删残缺文件）、`nature-sounds-pack` 等非 CC0 包、Kenney nature/impact 搜索无结果。详见 `assets/audio/ambient/MANIFEST.md`。

### 字体（`assets/fonts/`）

字体均为个人学习研究用途。除 Zpix 外均为 SIL Open Font License 1.1（OFL-1.1），许可原文随包保留于同目录 `*-ofl.txt`。完整 `@font-face` 片段与 PIXEL_FONT 栈建议见 `assets/fonts/MANIFEST.md`。

| 本地文件 | 字体 | 作者 / 版权行 | 许可 |
|---|---|---|---|
| `fusion-pixel-12px-sc.woff2` | Fusion Pixel 12px（简中+拉丁） | Copyright (c) 2022, TakWolf | OFL-1.1 |
| `zlabs-pixel-12px-cn.woff2` | Z Labs Pixel 12px CN | Copyright (c) 2023-2025, Astro_2539（保留字体名 "Z工坊/ZLabs"） | OFL-1.1 |
| `zpix-12px.woff2` | Zpix 最像素 12px | SolidZORO（完全自主知识产权） | 自定授权：个人/教育免费，商用 $1000；仓库无独立 LICENSE，条款见 v3.3.0 README |
| `silkscreen-regular.ttf` | Silkscreen | Copyright 2001 The Silkscreen Project Authors | OFL-1.1 |
| `press-start-2p-regular.ttf` | Press Start 2P | Copyright 2012 The Press Start 2P Project Authors（保留字体名 "Press Start 2P"） | OFL-1.1 |
| `vt323-regular.ttf` | VT323 | Copyright 2011 The VT323 Project Authors | OFL-1.1 |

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
