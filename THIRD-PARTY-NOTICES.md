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

- [pixijs/pixelfx](https://github.com/patch-gg/pixelfx) —— MIT，Copyright (c) 2026 Patch + Hugo Duprez。**仅在 `src/core/motion/` 里借鉴「骨架 IK 求解 + 定长骨骼 + 12fps 关键帧步进」的思路**，代码按本项目 32×32 比例与可注入调色板重写。
  其中 `sim.js`（粒子/火焰/烟雾）与 `act.js`（蓄力→出手→命中定格→收势的出招节奏）分别改编自 Sprite Fusion 的开源像素 VFX（Copyright (c) 2026 Hugo Duprez, MIT）与 hollow-crown 的出招节奏（Copyright (c) 2026 rehan-remade, MIT）。
- [pixijs/pixijs](https://github.com/pixijs/pixijs) —— MIT。借鉴「缺失贴图回落到一个永远能画的东西」这一模式（对应本项目 `src/core/autonomy/capabilities.js` 的降级逻辑）。
- [statelyai/xstate](https://github.com/statelyai/xstate) —— MIT。借鉴「状态机里没有匹配转移时走 initial 兜底目标，而不是运行时抛错」这一模式。
- SIP 能力协商（协议概念，非代码）：双方取交集、不交集的部分降级 —— 对应本项目 `src/core/autonomy/manifest.js` 与 `capabilities.js` 的能力对齐思路。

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
