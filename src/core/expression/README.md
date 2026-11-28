# expression — 表情 / 口型模块

纯 ESM、零 DOM、零 Node 依赖。`index.js` 是统一出口，Node 可直接 import，
也可以整目录打进前端 bundle（浏览器侧不依赖 `node:fs`）。

```
情绪向量（11 轴 / moodKey） ──emotionToAU──▶ FACS AU 强度向量 ──auToParams──▶ 23 个像素参数
                                                  │                              │
                                                  └──────solveExpression◀──── viseme ──┘
                                                                   │
                                                            frames.js 渲染
                                                   ┌─────────────────┴─────────────────┐
                                            不透明帧（服务端）               透明贴纸层（浏览器 drawImage）
```

## 文件

| 文件 | 职责 |
| --- | --- |
| `index.js` | 唯一出口，三组 API 全部从这里导出 |
| `expression.js` | 情绪 → AU → 参数、钳制、表情状态机 `ExpressionMachine` |
| `visemes.js` | 15 口型集合、几何、文本→口型时间轴、平滑/闭口补足 |
| `cjk-visemes.js` | 自动生成的汉字→声母/韵母口型码表（7909 字） |
| `frames.js` | `detectFace` / 32×32 渲染 / 透明叠加层 |
| `tools/build-cjk-viseme-table.py` | **仅开发期使用**，生成 `cjk-visemes.js`；不进发布包 |

## 出处与许可

| 抄了什么 | 出处 | 许可 | 落点 |
| --- | --- | --- | --- |
| 汉字拼音→声母/韵母 | [mozillazg/pinyin-data](https://github.com/mozillazg/pinyin-data) `kHanyuPinlu.txt` | MIT | `tools/build-cjk-viseme-table.py` → `cjk-visemes.js` |
| FACS AU 顺序与原型表情强度 | [phuselab/openFACS](https://github.com/phuselab/openFACS) `python/openFACS.py`、`demo/*.py` | MIT | `expression.js` 的 `AU_LIST` / `AU_PROTOTYPES` |
| 「AU → 一组可驱动参数」的映射思路 | [morettt/my-neuro](https://github.com/morettt/my-neuro) `facs-mapper.js` | MIT | `expression.js` 的 `auToParams`（改写为像素参数） |
| 15 口型与连续形参 open/wide/round/… | [xkazm04/athena-portable](https://github.com/xkazm04/athena-portable) | Apache-2.0 | `visemes.js` 的 `VISEME_SHAPES` / `smoothOpen` / `floorClosures` |

其余代码（像素参数集、渲染层、文本→口型时间轴）为本仓库自写。完整第三方声明由
仓库根目录 `THIRD-PARTY-NOTICES.md` 统一维护。

**`tools/build-cjk-viseme-table.py` 是开发期生成器，不进发布包**（`package.json`
的 `files` 只收 `src/core/**/*.js`）。发布产物里只有生成好的 `cjk-visemes.js`；
重新生成需自行安装 Python 依赖并准备上游拼音数据。

## `phonemeToViseme` 的输入口径

`phonemeToViseme(phoneme)` **只接受 ARPAbet 英文音标**（大小写不敏感），
例如 `AA / IH / B / SH / OW → aa / ih / PP / CH / ou`；未知音素返回 `sil`。
它**不接受**汉语拼音声母/韵母字符串（`b / a / zh / ong` 会返回 `sil`）。

中文走另一条路：`textToVisemes(text)` 内部对 CJK 字符查 `cjkViseme(ch)`，
拿到的是 `{ onset, rime }` 两个 viseme（分别对应声母段、韵母段），
再排进时间轴；英文字母则走 `LETTER_TO_VISEME`。所以：

```js
phonemeToViseme('AA')      // 'aa'      英文音标
phonemeToViseme('a')       // 'aa'      恰好与字母表重合，但语义不同
phonemeToViseme('zh')      // 'sil'     拼音不是音标，请用 textToVisemes('知')
textToVisemes('你好')       // 段：[nn, ih] [nn, aa] …（声母 + 韵母）
```

## 接线（浏览器渲染层）

浏览器侧**不能** import `src/core`，也不能解析 PNG。服务端把
`composeOverlay()` 的输出编码成 32×32 PNG dataURL 下发，客户端只要：

```js
const sticker = new Image()
sticker.src = overlayDataUrl        // 只有脸部像素不透明，其余 alpha=0
ctx.drawImage(sticker, 0, 0, 32, 32) // 叠在既有动作帧上；不透明区才覆盖底图
```

三个叠加层入口都满足「非脸部区 alpha = 0」：

- `renderExpressionOverlay(rgba, params)` — 表情贴纸
- `renderVisemeOverlay(rgba, visemeOrShape)` — 口型贴纸
- `composeOverlay({ mood, axes, viseme, base })` — 表情 + 口型合成贴纸

服务端直出完整帧则用 `renderExpression` / `renderViseme` / `composeFrame`
（`baseRgba` 为 32×32 RGBA，返回新数组，不改原图）。

`detectFace(rgba, opts?)` 给出 `{ eyes, eyeSep, faceCenterX, eyeTop, eyeBottom,
face, skin, ink, head, confidence }`，三条降级路径依次是：瞳孔色块（1.0）
→ 墨色列密度启发式（0.6）→ 默认锚点（0）。`frames.js` 自带瞳孔/墨色常量，
与 `src/core/portrait.js:43-44` 一致，避免依赖会读文件的 `portrait.js`。

## 约束

- 所有渲染严格限制在 32×32（`FACE_SIZE`），表情改动像素 ≤ 15% 且只落在脸带；
- `PARAM_RANGES` 共 23 个键，任何入口都会钳制，嘴角另有解剖学上限 ±0.8；
- 详见 `docs/表情与口型-实现说明.md` 与接触表图 `docs/表情与口型-范式接触表.png`。
