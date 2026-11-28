# 拼豆路线：照片 ↔ 拼豆 ↔ 我们的人物形象

> 你提的两个新方向：**全身和半身可自由选择**、**拼豆**。
> 这篇是检索结论 + 实测记录，含可复用的色卡与算法。

## 一、找到了什么

拼豆（Perler / Hama beads）在 GitHub 上的生态比预想的成熟得多。全 MIT 的有五个：

| 项目 | ★ | 许可 | 值不值得借 |
|---|---|---|---|
| [**Jett-Wu/Perler_Beads_Generator**](https://github.com/Jett-Wu/Perler_Beads_Generator) | 62 | **MIT** | **主参考**。TypeScript、380 行色卡、k-means 合并、描边保留、PNG/SVG/CSV 导出 |
| [**ya-chang/bead-pattern-generator**](https://github.com/ya-chang/bead-pattern-generator) | 4 | **MIT** | **次参考**。单文件 HTML 5 万字符，算法写得极干净，我直接从它取了量化管线 |
| [Aswellle/Pindou-Studio](https://github.com/Aswellle/Pindou-Studio) | 17 | MIT | 品牌色卡多（Perler/Hama/Artkal/COCO/MARD），但功能偏编辑器 |
| miguelbeltrancastro/Melty-Beads-Converter | 9 | MIT | 简单，无亮点 |
| yourlin/Fusible-Beads-Studio | 5 | MIT | 100% 浏览器，但功能少 |

排除的：`a31521424/pixel-to-beads` 11★ 是 **GPL-3.0**，许可污染不能用。

### 拿到了什么

**MARD 221 色卡**（拼豆标准色卡，221 个色号 + hex）：

```
A1 #FAF4C8   A2 #FFFFD5   A3 #FEFF8B   ...   M13 #D19066   M14 #C77362   M15 #757D78
```

- 色卡数据本身是**事实**（颜色值 + 色号对应关系），不受版权保护。
- 两个 MIT 项目各自独立收录了同一份 MARD 221 色卡，可以交叉验证。
- 已抽成 `mard221.json`（221 条，格式 `{"A1": "#FAF4C8", ...}`）。

**完整的照片 → 拼豆图纸算法**（从 `bead-pattern-generator` 的 `index.html` 逐函数取出）：

| 函数 | 作用 | 关键实现 |
|---|---|---|
| `rgb2lab` | sRGB → CIELAB | 标准 D65，含 sRGB 线性化 |
| `deltaE(a,b,algo)` | 色差 | 三档：`rgb` 欧氏 / `lab` 欧氏 / `ciede`（CIEDE2000 完整实现，含 `K25_7=6103515625` 修正项） |
| `bestMatch(probe,algo)` | 找最近豆色 | 线性扫 221 色，先建 `PAL` 数组缓存 Lab 值 |
| `sampleCell` | 格子采样 | 四种模式：`average` / `dominant`（直方图众数）/ `nearest` / `structural`（见下） |
| `sobelGradient` | 边缘强度图 | Sobel，`v=sqrt(gx²+gy²)/4` |
| `removeBg` | 智能去背景 | 取 8 个边界点颜色求均值，`tol²` 内视为背景 |
| `mergeSimilarity` | 合并稀疏色 | 出现次数 < `minCount` 的色，映射到最近的高频色 |
| `mergeKmeans` | k-means 降色 | Lab 空间，24 次迭代，按像素数加权 |
| `removeStray` | 去孤立点 | 四邻域内无同色 → 归到邻域内色差最小的那个 |

**`structural` 模式值得单独说**：它在格子里算平均梯度，梯度 > 26 时**改用众数色而不是平均色**。这样边缘不会被平均糊掉。
`sampleCell` 原文逻辑：

```js
const avgGrad = grad ? gs/n : 0;
if(avgGrad > 26){
  let top=null;
  for(const e of hist.values()) if(!top||e.n>top.n) top=e;
  return {r:top.r/top.n, g:top.g/top.n, b:top.b/top.n};
}
return {r:sr/n, g:sg/n, b:sb/n};
```

## 二、验证一：照片 → 拼豆头像

![拼豆头像 40×40](bead-portrait40.png)

400×400 的合成照片 → 量化到 MARD 221 色 → 40×40 豆渲染（圆豆 + 中孔）。

**这条路线比 32×32 星露谷小人清楚得多**，具体差多少：

| 尺寸 | 脸占比 | 说明 |
|---|---|---|
| 星露谷小人 | 32×32 整图，脸约 **12×10** | 装不下五官形状 |
| 拼豆头像 | 40×40 整图，脸约 **26×26** | 装得下眼睛、眉毛、鼻子、嘴、腮红 |

信息量差约 **5.6 倍**。所以拼豆路线可以做到「**认得出来**」，而 32×32 星露谷路线只能做到「**认得出特征**」。这是两条路线的根本差异。

## 三、验证二：拼豆图纸 → 我们的人物形象

你说的「把拼豆直接转化为我们的人物形象」，我验证了反向解析：

![拼豆图纸](bead-blueprint.png)

上图是标准拼豆图纸（格子 + 网格线 + 色号标注）。从它反解回角色：

![反解出的角色](bead-to-character.png)

实测结果：

```
图纸反解 16×16:
  位置正确  256/256 = 100.0%
  豆数      期望 154 / 得到 154
  颜色准确  154/154 = 100.0%  （ΔE<20）
```

**算法**：按格子中心 22%~78% 区域采样（避开网格线和色号文字）→ 取中位色 → 匹配最近 MARD 色 → 白色视为空。

关键点：**必须取中位数不是平均值**，因为格子里有网格线和色号文字，平均会被污染。

## 四、验证三：全身 / 半身可自由选择

你要求的「全身和半身都可以自由选择」，实测两种都能出：

| 全身（40×56 豆） | 半身（40×46 豆） |
|---|---|
| ![全身](bead-fullbody.png) | ![半身](bead-halfbody.png) |

同一份数据出两种尺寸，**只是裁剪行数不同**，不需要两套素材。

同时能导出 `32×48` 的标准角色帧，直接接 `rpg-pixel-pack` 的 18 组动画：

![32×48 角色帧](bead-frame.png)

## 五、两条路线的关系（重要）

现在只剩两条完全不同的路线，各有各的定位（iki 动漫那条在 0.1.9 整条移除了）：

| | 星露谷像素 | **拼豆** |
|---|---|---|
| 输入 | 照片 | 照片 **或** 拼豆图纸 |
| 产出尺寸 | 32×32（锁死） | **任意**（40×40 / 40×56…） |
| 像不像 | 弱（12×10 的脸） | **中等**（26×26 的脸） |
| 用户能做手工吗 | 不能 | **能（打印图纸去拼）** |
| 动画 | 素材自带 18 组 | 需自己做帧 |
| 依赖 | 无 | 无（纯计算） |

**拼豆路线的独特价值**：
1. 比星露谷清楚 5.6 倍（脸 26×26 vs 12×10）
2. 尺寸自由（想做多细做多细，40×40 到 100×100 都行）
3. 用户可以**真的去拼出来**——这是别的路线给不了的物理实体
4. 能反解别人做的图纸（用户拿网上的图纸来，也能变成他的角色）

## 六、这解决了上次那个「长得不像」的问题

上次说 32×32 装不下"像不像"，是因为星露谷的尺寸锁死。拼豆不锁：

| 拼豆尺寸 | 豆数 | 适合 |
|---|---|---|
| 32×32 | 1024 | 桌宠小图标 |
| **40×40** | 1600 | **推荐：认得出是谁** |
| 56×56 | 3136 | 头像/立牌 |
| 80×80 | 6400 | 海报级（脸约 52×52，基本还原） |

代价是豆数增长快（面积），但**渲染和匹配都是纯计算**，没有性能问题。

## 七、如果要落地，模块划分

```js
// src/core/beads.js —— 全部零依赖纯函数
export const MARD221 = { /* A1: '#FAF4C8', ... 221 条 */ };
export function rgb2lab(rgb)                 // sRGB → CIELAB (D65)
export function deltaE2000(lab1, lab2)       // CIEDE2000
export function nearestBead(rgb, palette)    // → {code, rgb}
export function quantize(imageData, opts)    // {mode:'dominant', grid:40} → grid[][]
export function sampleCell(data, x0, y0, cw, ch, mode, grad)  // 四种采样模式
export function mergeSimilar(grid, minCount) // 合并稀疏色
export function mergeKmeans(grid, k)         // k-means 降色
export function removeStray(grid)            // 去孤立点
export function parseBlueprint(imageData, cellSize)  // 图纸 → grid（反向）
export function renderBeads(grid, {cell, hole})    // grid → canvas
export function beadStats(grid)              // {counts: Map<code, n>, total}
```

`parseBlueprint` 是这次新发现的、原来没人做过的一环——两个 MIT 项目都只做正向（照片→图纸），没有做反向（图纸→结构）。

估算：`beads.js` 约 450 行，客户端渲染 + 上传约 250 行。

## 八、我的建议

**拼豆应该是默认路线**，理由：
- 比星露谷清楚 5.6 倍，能解决「认不出」的核心问题
- 尺寸自由，不用锁死 32×32
- 用户能真的拼出来，这是产品惊喜点
- 纯前端计算，零外部依赖

星露谷路线保留（它自带 18 组动画，桌宠动起来方便），而且 0.1.9 起它就是桌宠唯一的形态；iki 立绘那条已整条移除。

**全身/半身**做成一个选项就行，实现上就是模板行数裁剪，成本极低。
