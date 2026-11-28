# `src/core/motion/` —— 像素小人的身体动作

> 让桌宠从「一张会眨眼的静态图」变成「会用身体说话的小人」。
>
> 这一层只管**身体姿势**：骨架怎么摆、手伸到哪儿、一帧长什么样、一段动作怎么播。
> 表情与口型由 `src/core/expression/` 负责；素材帧（idle/walk/attack/hurt 四组）由
> `src/core/portrait.js` 的 `assembleClips` 负责。三者产出都是 32×32 的 PNG 帧，
> 渲染层（`client.js` 的 `PixelSprite`）统一消费。

## 一、模块组成

| 文件 | 职责 |
| --- | --- |
| `rig.js` | 3D 骨架 + 两骨 IK 求解 + 深度缓冲像素渲染（墨线描边 + 四档平涂明暗） |
| `palette.js` | 可注入调色板，色阶约定与 `portrait.js` / 素材 `ramps.json` 一致 |
| `actor.js` | 姿势轨道引擎：`lerpPose` / `eases` / `poseAt` / `isHeld` / `sampleTrack` |
| `poses.js` | 姿势字段语义 + **本项目自己的 14 名姿势库**（`POSE_TABLE` / `MOTION_ACTIONS`） |
| `frames.js` | 把姿势烘焙成 32×32 RGBA / base64 PNG（`renderPose` / `renderAction` / `renderClips`） |
| `index.js` | 统一出口（re-export 上面所有公开 API） |

接线只需要认准 `index.js`：

```js
import {
  MOTION_ACTIONS, listPoses,          // 姿势名清单（14 名）
  renderAction, renderClips,          // 烘焙帧
  getPose, poseOfAction,              // 取静态姿势 / 轨道上任意时刻
} from './src/core/motion/index.js'
```

## 二、接口契约

### `renderAction(name, opts)` → `{name, fps, loop, duration, width, height, frames}`

一帧的形状：

```js
{
  t: 0.125,             // 这一帧在动作里的时间（秒）
  pose: {...},          // 这一帧的姿势参数
  rgba: Uint8ClampedArray, // 32*32*4，透明背景
  width: 32, height: 32,
  bbox: {x0, y0, x1, y1}, // 稀疏像素的包围盒（渲染前的坐标）
}
```

`opts` 可覆盖 `fps` / `size` / `palette`。整段动作**共用一个水平居中偏移**
（取全段包围盒的中点），所以角色在动画里不会左右抖。

### `renderClips(names, opts)` → `{width, height, clips}`

和 `src/core/portrait.js` 的 `assembleClips` **同形状**，因此服务端的
`runtime.pixelAppearance.clips` 与渲染层的 `clips` prop 可以直接消费它：

```js
{
  width: 32, height: 32,
  clips: {
    idle: {fps: 8, loop: true, frames: ['<base64 PNG>', ...]},
    // ...
  }
}
```

- `frames[i]` 是**纯 base64**（不是 data URL），前端自己拼 `data:image/png;base64,`。
- `portrait.js` 的 clip 还多一个 `blink[]`（眨眼色块）；渲染层缺这个字段时按空处理，
  所以 motion 的 clip 能直接塞进同一个播放器。

### 姿势名（14 名）

`MOTION_ACTIONS` / `listPoses()` 返回的名字：

| 类别 | 名字 |
| --- | --- |
| brain 的 11 个动作 | `idle` `walk` `look` `wave` `point` `cheer` `sleep` `tired` `hurt` `attack` `sit` |
| 追加的动作 | `punch`（出拳）`surprised`（吓一跳） |
| 加速变体 | `run`（走路的快版） |

`attack` / `punch` / `hurt` / `wave` / `point` / `surprised` 是**一次性**动作（`loop:false`），
其余循环。`ACTIONS` 是 `POSE_TABLE` 的别名，`ACTION_FPS` / `ACTION_LOOP` 是名字到属性的映射。

## 三、姿势是怎么摆出来的（字段语义）

一个姿势只描述「跟站立待机（`rig.js` 的 `STAND`）不一样的地方」，全部用屏幕语义：
单位像素、原点在脚底、**y 向上为负**。只要交代手和脚在哪儿，骨架自己算其余的。

| 字段 | 含义 |
| --- | --- |
| `x, y` | 脚相对原点的整体平移 |
| `crouch` | 骨盆压低（正＝蹲） |
| `lean` | 脊柱前后弯（正＝前弯，负＝后仰） |
| `hx, hy` | 头的侧倾 / 点头 |
| `turn` | 胸口朝向弧度（不写就跟着手走） |
| `fx, fy, fz` | 近手（角色右手，屏幕左侧） |
| `bx, by, bz` | 远手（左手，屏幕右侧） |
| `ffx, ffy` / `fbx, fby` | 近脚 / 远脚 |
| `yaw` | 整身绕脚底转身（0＝面朝右，π＝面朝左） |
| `twist` | 额外胸口扭转 |
| `armsFront` | 远手绕到胸前来 |
| `toeF/toeB` | 踮脚 |
| `face` | `-1` 强制朝左 |

骨头长度固定：手臂从肩伸出去约 10.5px、腿约 10.6px。**手臂不会拉长**——目标点离肩太远时
IK 会把手臂拉直但手停在极限处，所以动作要动得大就得把身体挪过去。

出招节奏用 `actor.js` 的 12fps 整步插值（`snap` 关键帧）：读起来像一张张手绘定格画，
而不是线性补间的「果冻」。

## 四、出处与衍生说明（第三方许可）

本模块的**骨架求解、像素渲染、姿势字段语义与轨道引擎**衍生自下列开源项目，
均按 MIT 许可复用。原始版权声明保留在对应源码文件头：

| 上游项目 | 版权 | 许可 | 本模块复用的部分 | 对应文件头 |
| --- | --- | --- | --- | --- |
| [patch-gg/pixelfx](https://github.com/patch-gg/pixelfx) | Copyright (c) 2026 Patch + Hugo Duprez | MIT | `rig.js` 的骨架 IK / 深度缓冲渲染；`poses.js` 的姿势字段语义；`actor.js` 的 `lerpPose` / `eases` / `poseAt` | `rig.js:1-26`、`poses.js:1-3`、`actor.js:1-2` |
| Sprite Fusion（开源像素 VFX） | Copyright (c) 2026 Hugo Duprez | MIT | 粒子 / 火焰 / 烟雾那套「定格 + 明暗档」思路，经 pixelfx 的 `sim.js` 间接影响本模块的出招节奏 | 见下段说明 |
| [rehan-remade/hollow-crown](https://github.com/rehan-remade/hollow-crown) | Copyright (c) 2026 rehan-remade | MIT |「蓄力 → 出手 → 命中定格 → 收势」的 12fps 出招节奏（本模块简化为 `snap` 关键帧 + 整步插值） | `actor.js:4-6` |

> 说明：pixelfx 的 `sim.js`（粒子/火焰/烟雾）在文件头注明改编自 Sprite Fusion 的开源
> 像素 VFX（Copyright (c) 2026 Hugo Duprez, MIT）。本模块**没有移植粒子/特效代码**
> （桌宠不需要），但 `actor.js` 的「一格一格地动」节奏与明暗档思路沿用了这条衍生链，
> 故在此一并列出 Sprite Fusion 的版权与许可。

**本地化（与上游不同之处）**：

1. **比例**：pixelfx 的灰模小人画在 24×38 的格子里；这里把身体测量值 `M` 重排进 32×32
   画布（全身约 30px、脚底贴底、四头身），`solve()` 里跟像素距离有关的常数同步缩放。
2. **配色**：pixelfx 用写死的灰模色板；这里改成可注入的 `palette`，默认值取自本项目素材
   的 `ramps.json`，与 `portrait.js` 的色板一致（皮肤/头发/衣服主色/辅色/墨线/高光/阴影）。
3. **裁剪**：武器字段与武器绘制、灰模胸口标记、24×38 站立精灵全部删除——桌宠是徒手小人，
   武器会跟表情模块的装备显示打架。
4. **姿势库**：`poses.js` 里的 14 名姿势是**本项目自己写的**，只借了 pixelfx 的字段语义。

上游项目自身的许可全文见仓库根目录 [THIRD-PARTY-NOTICES.md](../../../THIRD-PARTY-NOTICES.md)。
`palette.js` 为本项目原创（色阶数值取自 CC0 素材的 `ramps.json`）。

## 五、纯计算 · 确定性

`rig.js` / `actor.js` / `frames.js` 全部是纯计算：**零 DOM / 零 Electron / 零 canvas / 零随机数**。
同一个姿势无论渲染多少次，得到的 RGBA 逐字节一致（`posed()` 带缓存，但缓存只是加速，
不是正确性的前提——`clearCache()` 后重渲染结果不变）。测试覆盖见
[`test/motion.test.mjs`](../../../test/motion.test.mjs)。

## 六、证明图

`tools/motion-proof.mjs` 把 14 名动作的代表帧拼成一张「接触表」，肉眼即可验收每个姿势：

```bash
node tools/motion-proof.mjs
# → docs/动作范式-接触表.png
```
