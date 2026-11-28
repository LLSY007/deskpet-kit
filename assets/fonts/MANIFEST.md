# Fonts — deskpet-kit C 档字体与设计系统

本地像素字体资源，供前端 `@font-face` 经插件的 `GET /deskpet/font/<key>` 端点加载。
下载/核验日期：2026-11-28。6 个字体二进制合计 **2,551,092 字节 (~2.43 MB)**，低于 4 MB 预算。

> **⚠️ Zpix 授权警示（务必先读）**：`zpix-12px.woff2` 采用 SolidZORO 的**自定义授权**（非 OFL）。
> 个人/教育用途免费，商用单产品 USD $1000（RMB ¥7000），且**禁止修改 / 反编译 / 转换 / 拆分 / 转售**。
> 本项目经确认仅限**个人学习用途（无商业使用）**，因此可用；一旦商业化必须移除该字体或购买授权。
> 完整条款见 [zpix-license.txt](zpix-license.txt)。

## 文件清单

| 本地文件 | 字节 | 格式 | 来源 URL | 作者 / 版权 | 许可 |
|---|---:|---|---|---|---|
| `fusion-pixel-12px-sc.woff2` | 694,824 | WOFF2 (CFF) | [release zip](https://github.com/TakWolf/fusion-pixel-font/releases/download/2026.11.10/fusion-pixel-font-12px-proportional-otf.woff2-v2026.11.10.zip) 内 `fusion-pixel-12px-proportional-zh_hans.otf.woff2` | Copyright (c) 2022, TakWolf (https://takwolf.com) | OFL-1.1（`fusion-pixel-ofl.txt`） |
| `zlabs-pixel-12px-cn.woff2` | 587,924 | WOFF2 (TrueType) | [release asset](https://github.com/Astro-2539/ZLabs-Pixel-12px/releases/download/Build_20260519/ZLabsPixel_12px_M_CN.ttf.woff2) | Copyright (c) 2023-2025, Astro_2539，保留字体名 "Z工坊/ZLabs" | OFL-1.1（`zlabs-ofl.txt`） |
| `zpix-12px.woff2` | 966,704 | WOFF2 (TrueType) | [release asset v3.3.0](https://github.com/SolidZORO/zpix-pixel-font/releases/download/v3.3.0/zpix.woff2) | SolidZORO (solidzoro@live.com) | **自定义授权（个人/教育免费，商用收费）**，见 `zpix-license.txt` |
| `silkscreen-regular.ttf` | 32,220 | TrueType | [google/fonts](https://raw.githubusercontent.com/google/fonts/main/ofl/silkscreen/Silkscreen-Regular.ttf) | Copyright 2001 The Silkscreen Project Authors (https://github.com/googlefonts/silkscreen) | OFL-1.1（`silkscreen-ofl.txt`） |
| `press-start-2p-regular.ttf` | 118,204 | TrueType | [google/fonts](https://raw.githubusercontent.com/google/fonts/main/ofl/pressstart2p/PressStart2P-Regular.ttf) | Copyright 2012 The Press Start 2P Project Authors (cody@zone38.net)，保留字体名 "Press Start 2P" | OFL-1.1（`press-start-2p-ofl.txt`） |
| `vt323-regular.ttf` | 153,116 | TrueType | [google/fonts](https://raw.githubusercontent.com/google/fonts/main/ofl/vt323/VT323-Regular.ttf) | Copyright 2011 The VT323 Project Authors (peter.hull@oikoi.com) | OFL-1.1（`vt323-ofl.txt`） |

许可源文件（随字体一同保存）：`fusion-pixel-ofl.txt`（4418 B）、`zlabs-ofl.txt`（4508 B）、
`silkscreen-ofl.txt`（4394 B）、`press-start-2p-ofl.txt`（4413 B）、`vt323-ofl.txt`（4367 B）、
以及 `zpix-license.txt`（Zpix 自定义条款摘录）。

### 校验结果

- `file` 识别：三个 `.woff2` 均为 *Web Open Font Format (Version 2)*；三个 `.ttf` 均为 *TrueType Font data*。
- 魔数：`.woff2` = `77 4F 46 32`（`wOF2`）；`.ttf` = `00 01 00 00`。
- 许可均从上游 README / OFL 文件核对：Fusion Pixel（[README 许可证节](https://github.com/TakWolf/fusion-pixel-font/blob/master/README.md)）、ZLabs（[README 字体授权节](https://github.com/Astro-2539/ZLabs-Pixel-12px/blob/main/README.md)，明确"可免费商用"）、Zpix（[README License and Pricing](https://github.com/SolidZORO/zpix-pixel-font/blob/master/README.md)）、三款 Google Fonts（各自 OFL.txt 头行）。

## 可直接粘贴的 @font-face

客户端由另一个 agent 在 `client.js` 加入；URL 用插件端点 `/deskpet/font/<key>`，路径只含白名单键。

```css
/* ── 中日韩像素主字体 ─────────────────────────────── */
@font-face {
  font-family: 'Fusion Pixel 12px';
  src: url('/deskpet/font/fusion') format('woff2');
  font-display: swap;
}
@font-face {
  font-family: 'Z Labs Pixel 12px';
  src: url('/deskpet/font/zlabs') format('woff2');
  font-display: swap;
}
/* ⚠️ 个人/教育专用，勿用于商业产品 */
@font-face {
  font-family: 'Zpix';
  src: url('/deskpet/font/zpix') format('woff2');
  font-display: swap;
}

/* ── 拉丁点缀字体（仅 Latin，不放进中文主栈）───────── */
@font-face {
  font-family: 'Silkscreen';
  src: url('/deskpet/font/silkscreen') format('truetype');
  font-display: swap;
}
@font-face {
  font-family: 'Press Start 2P';
  src: url('/deskpet/font/pressstart') format('truetype');
  font-display: swap;
}
@font-face {
  font-family: 'VT323';
  src: url('/deskpet/font/vt323') format('truetype');
  font-display: swap;
}
```

## 推荐 PIXEL_FONT 栈

主栈（中文气泡文字，按优先级回退；三款 Latin 点缀字体只在需要拉丁显示风格时单独使用）：

```js
const PIXEL_FONT = "'Fusion Pixel 12px', 'Z Labs Pixel 12px', 'Zpix', 'Cubic 11', monospace"
```

拉丁点缀（仅覆盖 ASCII，作为 accent / 数字 / 标题，不塞进中文栈以免中文回退到系统字体）：

```js
const PIXEL_ACCENT_FONT = "'Press Start 2P', 'Silkscreen', 'VT323', monospace"
```

> `Zpix` 排在 `Fusion Pixel` / `Z Labs Pixel` 之后：前两者是 OFL-1.1，可商用、无条款风险；
> Zpix 仅在前面字体缺字时兜底，且只用于个人学习环境。
