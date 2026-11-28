# 照片 → 星露谷小人：检索结论与验证记录

## 一、你问的那件事，市面上的真实情况

我搜了 20+ 组关键词（stardew portrait generator / photo to pixel character /
layered avatar / character creator from reference ...），结论是：

**「给一张照片，直接生成星露谷风格角色」这个现成方案不存在。** 原因不是没人做，
是这件事本身被拆成了两半：

| 这一步 | 有没有现成的 | 代价 |
|---|---|---|
| 照片 → 风格化图像 | 有，但全都需要 GPU | 见下表 |
| 风格化图像 → 可动角色 | **必须分层**，平图绑不了 | 见 §三 |

### 风格迁移类项目（都需要 GPU，DSH 用不了）

| 项目 | ★ | 许可 | 问题 |
|---|---|---|---|
| [fofr/cog-face-to-many](https://github.com/fofr/cog-face-to-many) | 1362 | NOASSERTION | 需 ComfyUI + InstantID + 5 个自定义节点 + SDXL 权重，本地要 12G+ 显存 |
| [TencentARC/PhotoMaker](https://github.com/TencentARC/PhotoMaker) | — | Apache-2.0 | 官方明写最低 **11G 显存** |
| AnimeGANv3 | 2054 | 无许可 | 风格迁移，不是角色化，且要 GPU |

DSH 侧我实测过：136 个工具里没有任何生图能力，`llm` 服务也没有生图方法，
6 个 MCP 连接器全是企业数据类。**这三条路在这个插件里都走不通。**

### 分层素材类项目（可用，但只解决后半段）

| 项目 | ★ | 许可 | 能不能用 |
|---|---|---|---|
| **[JaiGod/rpg-pixel-pack](https://github.com/JaiGod/rpg-pixel-pack)** | 0 | **CC0 素材 + MIT 代码** | **能用，见 §二** |
| [favrora/Avatar-Maker](https://github.com/favrora/Avatar-Maker) | 358 | GPL-3.0 | 许可污染，排除 |
| [xiaoxhan1234/Amachiromaker](https://github.com/xiaoxhan1234/Amachiromaker) | 15 | 无 | 素材是从别人站点抓的，不能用 |
| overscore-media/stardew-valley-character-preview | 3 | Apache-2.0 | 读存档，素材来自游戏本体，不能用 |
| Universal-LPC-Spritesheet | 2040 | GPL-3.0 | 侧视 RPG 小人，且 GPL |

**关键结论：能合法商用、能拿来当模板的，只有 `rpg-pixel-pack`。**

## 二、rpg-pixel-pack 实测（这是唯一可用的地基）

```
许可    素材 CC0 1.0（公共领域，商用免授权免署名）、代码 MIT
素材    684 张 PNG，32×32 网格，348 色统一调色板
角色    180 张分层素材（6 肤色 / 12 发型×8 色 / 14 上衣 / 8 裤 / 15 头饰 / 6 配饰 / 2 披风 / 20 武器 / 6 副手）
动画    18 组（idle/walk/run/attack/hurt/death × 上/下/侧），每格 32×32
调色板  82 组色阶（ramps.json），用 primary/secondary 两个关键色做替换
```

我做的验证（`/tmp/pixelpack/`）：

1. **图层对齐** — 按 `characters.json` 的 `layer_order` 叠五层，32×32 完美对齐，
   无错位。✅
2. **调色板换色** — 同一个 `hair/short.png` 换成黑/金/粉/绿四种，只替换 4 个
   关键色就完成。✅
3. **同一套素材出六个不同的人** — 改肤色+发型+发色+上衣，六个人各不相同。✅

![同一套素材，六个不同的人](portrait-six.png)

上面六个人**没有任何一张是画的**，全部是同一批 32×32 图层拼出来的。
换发色只需要替换 4 个关键色，图本身一个字都没改：

![调色板换色](portrait-haircolors.png)

## 三、决定性洞察：分层模板天然解决「照片不完整」

你担心的「只有脑袋怎么办，要不要补身体」——**在这个方案里根本不是问题**。

不是因为我们有补全算法，而是因为**身体从来就不是从照片来的**：

```
照片  ──►  只提取「特征」  ──┐
                              ├──►  拼装: 皮肤层 + 头发层 + 衣服层 + 身体层
素材库 ──►  提供「全部身体」──┘        （身体永远是素材库的，100% 完整）
```

实测三种不完整输入（只有脑袋 / 到头肩 / 上半身），输出**完全一样**——都是
一个完整的小人。因为照片只贡献"什么颜色"，不贡献"有没有腿"。

![残缺照片也能出完整小人](portrait-completion.png)

这比"用 AI 补全身体"更好：前者结果不确定（AI 可能补出四条腿），后者
**永远是完整的**。

## 四、特征提取：MediaPipe 实测通过

照片里的特征怎么拿？用 [MediaPipe Face Landmarker](https://developers.google.com/edge/mediapipe/solutions/vision/face_landmarker)
（Apache-2.0，浏览器内 WASM 跑，不上传任何数据）。

实测（`/tmp/mptest/`，合成测试图 400×500）：

```
npm i @mediapipe/tasks-vision     → 30MB（含 wasm）
face_landmarker.task              → 3.6MB
检测结果                          → 478 个关键点 ✅
```

用其中 4 个关键点（10 额头 / 152 下巴 / 234 左颊 / 454 右颊）算：
- **脸宽** 127px、**脸高** 158px、**高宽比** 1.247
- **两颊中位色** `[214,170,140]`（= 肤色）
- **额头上方中位色** `[105,72,45]`（= 发色）

### 颜色 → 调色板的匹配

用 CIELAB 空间的 ΔE 距离，对 6 个肤色 ramp 和 8 个发色 ramp 做最近匹配。
5 组合成样本全部匹配正确：

| 输入肤色 | 匹配到 | ΔE | 输入发色 | 匹配到 | ΔE |
|---|---|---|---|---|---|
| (238,205,190) | skin_porcelain | 6.9 | (40,35,32) | hair_black | 10.2 |
| (214,170,140) | skin_light | 7.6 | (105,72,45) | hair_brown | 6.8 |
| (200,150,110) | skin_tan | 5.1 | (170,60,45) | hair_red | 5.2 |
| (185,140,100) | skin_brown | 4.9 | (200,200,210) | hair_silver | 3.3 |
| (130,85,60) | skin_brown | 5.2 | (235,150,190) | hair_pink | 6.1 |

端到端跑通：合成照片 → 478 关键点 → 肤色/发色/脸型 → `skin_light` +
`hair_brown` + 短发 → 渲染出完整小人。

| 输入 | 输出 |
|---|---|
| ![测试照片](portrait-input.png) | ![生成的小人](portrait-result.png) |

（左边是合成的"照片"，右边是自动生成的小人。这张只验证管线通了，
不代表长得像——见 §五。）

## 五、必须说清楚的一个局限

**这个方案不做「长得像」。**

它能复现的是：**肤色、发色、大致脸型**。它不能复现：五官形状、脸的具体
轮廓、年龄感、胖瘦。

原因很直白：星露谷风格的小人一共就 32×32 像素，脸只有大约 12×10 像素，
**这个分辨率装不下"像不像"**。就算用 AI 生成了高度还原的立绘，压到 32×32
之后所有个体差异都会消失。

所以这条路线的正确定位是：
> **不是"生成他的肖像"，而是"给他捏一个符合他特征的小人"。**

这跟星露谷本身的做法一致——你在里面捏的小人不"像"你，但你认同它是你。
0.1.9 起桌宠也只有这一条路了：.iki 立绘形态（GPU 生图 + 绑定那条）已经整条移除，
所以像素小人不是"退而求其次"，就是产品选定的形态。

## 六、如果要做，工作量与做法

```
1. 把 rpg-pixel-pack 的 layers/ + ramps.json 收进包里     ≈ 4MB（只要角色的部分）
2. 写 src/core/portrait.js：
   - extractFeatures(landmarks, pixels) → {skinRamp, hairRamp, faceShape}
   - assembleCharacter(features, opts) → 32×32 RGBA
   - tintLayer(rgba, fromRamp, toRamp) → rgba
3. 浏览器侧加 camera/file input + MediaPipe（3.6MB 模型按需加载）
4. 用户可调：发型、上衣、配饰（下拉选，默认按特征猜）
```

代码量估计：`portrait.js` 约 300 行，客户端约 200 行。不需要绑定、不需要 WebGL、
不需要分层渲染——像素小人是画出来的，不是摆出来的。

动画也免费：素材自带 18 组动画，按帧播放即可。

## 七、现在只剩这条路

0.1.9 起 .iki 立绘形态整条移除（`src/core/rig.js`、`assets/models/`、
`assets/templates/bob/`、`vendor/iki/` 与 `@ikijs/*` 依赖都已删），桌宠的形象
只有像素小人一种：

| | 星露谷像素（本文，现在唯一的形态） |
|---|---|
| 输入 | 照片（可残缺） |
| 产出 | 32×32 动画小人（18 组动作帧） |
| 像不像 | 弱（只有色彩特征） |
| 依赖 | MediaPipe 3.6MB |
| 用户门槛 | 拍张照就行 |

默认走这条路，因为它零门槛、零外部依赖、不需要 GPU 上下文。
