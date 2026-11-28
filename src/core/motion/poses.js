// 姿势库 —— 姿势字段语义移植自 patch-gg/pixelfx（MIT, © 2026 Patch + Hugo Duprez）
//   源文件：src/core/poses.js —— https://github.com/patch-gg/pixelfx
//
// ── 移植过来的字段语义（原注释的等价中文版）────────────────────────────
// 一个姿势只说「跟站立待机（rig.js 里的 STAND）不一样的地方」，而且全用屏幕语义：
// 单位是像素、原点在脚底、**y 向上为负**。只要交代手和脚该在哪儿，骨架自己算其余的。
//
//   x, y        脚相对特效原点的位置（整体平移，渲染时用）
//   crouch      骨盆压低（正数＝蹲）        lean   脊柱前后弯（正＝前弯，负＝后仰）
//   hx, hy      头的侧倾 / 点头             turn   胸口朝向弧度（不写就跟着手走）
//   fx, fy, fz  近手（角色右手，屏幕左侧）    bx, by, bz  远手（左手，屏幕右侧）
//   ffx, ffy    近脚                        fbx, fby     远脚
//   yaw         整个身体绕脚底转身（0＝面朝右，π＝面朝左，中间是朝向我们）
//   twist       额外的胸口扭转              armsFront  远手绕到胸前来
//   toeF/toeB   踮脚                        face    -1 强制朝左
//
//   pixelfx 原注释里的武器字段（weapon / sa / two / wl / wz / pull / nocked /
//   offWeapon / sb / ghost）本模块**没有移植**：桌宠是徒手的小人，
//   武器会跟表情模块的装备显示打架，留在 rig.js 之外另说。
//
// ── 身体是怎么摆的（同样移植自 pixelfx 的注释）─────────────────────────
// 他面朝右、三分之四朝向我们，所以近肩在胸口的**屏幕左边**、远肩在右边：
// 举手、张臂的时候近手往左（fx < 0）、远手往右（bx > 0）。
// 手往前伸 ⇒ 胸口合拢、转肩；手往后拉 ⇒ 胸口打开。
// 骨头长度固定：手臂从肩（我们这套骨架肩在 y ≈ -18.4）伸出去约 10.5px，
// 腿约 10.6px。**手臂不会拉长**，所以要动得多就把身体挪过去，别把手伸到天边。
//
// ── 本项目的比例（和 pixelfx 不同，这里按 32×32 像素小人重新标定）─────────
//   全身高约 29px（32×32 画布里占 row 2..31，脚底贴 row 31）
//   头高约 9.6px / 躯干 5.2px / 腿 10.6px —— 头略大、身子短，接近现有像素小人。
//   手的可达范围：目标点离同侧肩 ≤ 10.5px，超了 IK 会把手臂拉直但够不到（手停在极限处）。
//
// 下面的姿势库是**本项目自己写的**（只借了字段语义），MIT 声明见文件头。

import { STAND } from './rig.js'
import { poseAt, trackDuration } from './actor.js'

// ── 姿势库 ──────────────────────────────────────────────────────────────
// 每条动作：名字 / 一句话说明 / 帧率 / 是否循环 / 时长 / 关键帧轨道。
// 关键帧写成「补丁」：只写要改的字段，其余继承 base（默认继承 STAND）。

/**
 * @param {string} name 动作名
 * @param {string} desc 一句话说明（中文）
 * @param {number} fps 帧率
 * @param {boolean} loop 是否循环
 * @param {number} duration 时长（秒）
 * @param {object} base 基础姿势（该动作的常态）
 * @param {Array} keys 关键帧 [[t, patch, how], ...]
 * @param {number} key 代表姿势所在的时间点（客户端想静态显示这个动作时用它）
 */
function act(name, desc, fps, loop, duration, base, keys, key = 0) {
  const merged = { ...STAND, ...base }
  const track = keys.map(([t, patch, how]) => [t, { ...merged, ...patch }, how])
  return { name, desc, fps, loop, duration, track, key, pose: poseAt(track, key) }
}

/**
 * 动作表：名字 → 动作定义。
 * 名字必须和 autonomy/roam 那边的动作名一致（idle/look/wave/walk/point/
 * cheer/sleep/tired/sit/hurt/attack/run），否则接线会断。
 */
export const POSE_TABLE = {
  idle: act(
    'idle',
    '待机：站着轻轻呼吸，手臂微微晃',
    8,
    true,
    0.75,
    {},
    [
      [0.0, { crouch: 0, fy: -9.2, by: -9.2, lean: 0 }],
      [0.375, { crouch: 0.7, fy: -9.8, by: -9.6, lean: 0.25 }],
      [0.75, { crouch: 0, fy: -9.2, by: -9.2, lean: 0 }],
    ],
    0.375,
  ),

  walk: act(
    'walk',
    '走路：左右脚交替迈步，手臂反相摆动',
    8,
    true,
    1.0,
    {},
    [
      [0.0, { ffx: -0.8, ffy: -3.0, fbx: 0.8, fby: -3.0, fx: -4.4, fy: -9.6, bx: 4.4, by: -8.8, crouch: 0.5 }],
      [0.25, { ffx: -2.0, ffy: -4.3, fbx: 3.0, fby: -3.0, fx: -3.0, fy: -9.4, bx: 3.6, by: -9.2, crouch: 0.9 }],
      [0.5, { ffx: -3.2, ffy: -3.0, fbx: 4.0, fby: -3.0, fx: -1.6, fy: -8.8, bx: 2.8, by: -9.6, crouch: 0.5 }],
      [0.75, { ffx: -1.2, ffy: -3.0, fbx: 1.4, fby: -4.3, fx: -3.0, fy: -9.2, bx: 3.6, by: -9.4, crouch: 0.9 }],
      [1.0, { ffx: -0.8, ffy: -3.0, fbx: 0.8, fby: -3.0, fx: -4.4, fy: -9.6, bx: 4.4, by: -8.8, crouch: 0.5 }],
    ],
    0.25,
  ),

  run: act(
    'run',
    '跑步：大跨步、前倾、屈臂',
    10,
    true,
    0.7,
    {},
    [
      [0.0, { ffx: -0.2, ffy: -3.0, fbx: 1.0, fby: -3.0, fx: -3.6, fy: -12.6, bx: 4.0, by: -12.0, crouch: 1.2, lean: 2.2 }],
      [0.175, { ffx: -2.4, ffy: -5.4, fbx: 3.6, fby: -3.0, fx: -3.0, fy: -13.2, bx: 3.2, by: -12.4, crouch: 2.0, lean: 2.6 }],
      [0.35, { ffx: -3.0, ffy: -3.0, fbx: 4.6, fby: -3.0, fx: -2.2, fy: -12.8, bx: 4.6, by: -11.6, crouch: 1.2, lean: 2.2 }],
      [0.525, { ffx: -1.0, ffy: -3.0, fbx: 0.4, fby: -5.4, fx: -3.4, fy: -12.4, bx: 2.6, by: -12.6, crouch: 2.0, lean: 2.6 }],
      [0.7, { ffx: -0.2, ffy: -3.0, fbx: 1.0, fby: -3.0, fx: -3.6, fy: -12.6, bx: 4.0, by: -12.0, crouch: 1.2, lean: 2.2 }],
    ],
    0.175,
  ),

  attack: act(
    'attack',
    '攻击：转体蓄力 → 挥拳 → 随动 → 收势',
    12,
    false,
    0.55,
    {},
    [
      [0.0, { fx: -6.4, fy: -15.4, bx: 2.0, by: -10.0, twist: -1.2, lean: 0.6, crouch: 0.8, ffx: -2.4, ffy: -3.0 }],
      [0.12, { fx: 4.2, fy: -13.6, bx: 1.2, by: -11.4, twist: 0.8, lean: 1.6, crouch: 0.4, ffx: -1.2, ffy: -3.0 }],
      [0.24, { fx: 5.0, fy: -12.6, bx: 0.6, by: -12.0, twist: 1.2, lean: 2.0, crouch: 0.2, ffx: -0.6, ffy: -3.0 }],
      [0.4, { fx: -2.4, fy: -11.0, bx: 1.8, by: -10.4, twist: 0.2, lean: 1.0, crouch: 0.6, ffx: -1.6, ffy: -3.0 }],
      [0.55, { fx: -6.4, fy: -15.4, bx: 2.0, by: -10.0, twist: -1.2, lean: 0.6, crouch: 0.8, ffx: -2.4, ffy: -3.0 }],
    ],
    0.12,
  ),

  punch: act(
    'punch',
    '出拳：另一只手护脸，直拳前推',
    12,
    false,
    0.45,
    {},
    [
      [0.0, { fx: -4.0, fy: -15.0, bx: 4.2, by: -13.6, twist: -0.3, lean: 0.4, crouch: 0.6 }],
      [0.1, { fx: 3.8, fy: -14.0, bx: 2.2, by: -14.6, twist: 0.5, lean: 0.8, crouch: 0.4 }],
      [0.22, { fx: 4.6, fy: -13.4, bx: 2.0, by: -14.8, twist: 0.7, lean: 1.0, crouch: 0.2 }],
      [0.34, { fx: 0.4, fy: -13.0, bx: 3.0, by: -13.8, twist: 0.2, lean: 0.8, crouch: 0.6 }],
      [0.45, { fx: -4.0, fy: -15.0, bx: 4.2, by: -13.6, twist: -0.3, lean: 0.4, crouch: 0.6 }],
    ],
    0.1,
  ),

  hurt: act(
    'hurt',
    '受伤：后仰踉跄、手忙脚乱抬起来，然后站稳',
    10,
    false,
    0.7,
    {},
    [
      [0.0, {}],
      [0.08, { fx: -4.6, fy: -14.2, bx: 4.4, by: -14.2, lean: -2.4, hy: -1.2, crouch: 0.6, ffx: -2.6, ffy: -3.0, fbx: 3.0, fby: -3.0 }],
      [0.22, { fx: -4.2, fy: -13.4, bx: 4.2, by: -13.6, lean: -1.6, hy: -0.6, crouch: 0.4, ffx: -2.2, ffy: -3.0, fbx: 2.8, fby: -3.0 }],
      [0.4, { lean: -0.6, hy: -0.2 }],
      [0.7, {}],
    ],
    0.08,
  ),

  wave: act(
    'wave',
    '挥手：抬手到头侧，来回摆两下',
    10,
    false,
    0.9,
    {},
    [
      [0.0, {}],
      [0.12, { fx: -6.6, fy: -22.6, hx: 0.6, lean: -0.3 }],
      [0.26, { fx: -8.4, fy: -21.8, hx: 0.9, lean: -0.4 }],
      [0.4, { fx: -5.2, fy: -22.4, hx: 0.6, lean: -0.3 }],
      [0.54, { fx: -8.4, fy: -21.8, hx: 0.9, lean: -0.4 }],
      [0.68, { fx: -6.4, fy: -22.6, hx: 0.6 }],
      [0.9, {}],
    ],
    0.26,
  ),

  look: act(
    'look',
    '张望：左右歪头打量，胸口跟着转一点',
    6,
    true,
    1.0,
    {},
    [
      [0.0, { hx: 0, twist: 0, lean: 0 }],
      [0.25, { hx: -1.6, twist: -0.5, lean: -0.3 }],
      [0.5, { hx: 0, twist: 0, lean: 0 }],
      [0.75, { hx: 1.6, twist: 0.5, lean: -0.3 }],
      [1.0, { hx: 0, twist: 0, lean: 0 }],
    ],
    0.25,
  ),

  point: act(
    'point',
    '指：伸手指一下前面，收回来',
    8,
    false,
    0.9,
    {},
    [
      [0.0, {}],
      [0.16, { fx: 3.4, fy: -12.6, twist: 0.5, lean: 0.6 }],
      [0.55, { fx: 3.6, fy: -12.4, twist: 0.6, lean: 0.7 }],
      [0.75, { fx: 0.0, fy: -11.0, twist: 0.2, lean: 0.3 }],
      [0.9, {}],
    ],
    0.16,
  ),

  cheer: act(
    'cheer',
    '欢呼：双手举过头顶，轻轻上下弹',
    10,
    true,
    0.8,
    {},
    [
      [0.0, { fx: -5.6, fy: -23.6, bx: 5.6, by: -23.6, crouch: 0, lean: -0.4, hy: -0.6 }],
      [0.2, { fx: -5.2, fy: -24.4, bx: 5.2, by: -24.4, crouch: 1.0, lean: -0.6, hy: -1.0 }],
      [0.4, { fx: -5.6, fy: -23.6, bx: 5.6, by: -23.6, crouch: 0, lean: -0.4, hy: -0.6 }],
      [0.6, { fx: -5.2, fy: -24.4, bx: 5.2, by: -24.4, crouch: 1.0, lean: -0.6, hy: -1.0 }],
      [0.8, { fx: -5.6, fy: -23.6, bx: 5.6, by: -23.6, crouch: 0, lean: -0.4, hy: -0.6 }],
    ],
    0.0,
  ),

  sit: act(
    'sit',
    '坐：盘腿坐下，手搁在腿上',
    4,
    true,
    1.0,
    {},
    [
      [0.0, { crouch: 6.4, ffx: 3.8, ffy: -3.0, fbx: 6.0, fby: -3.0, fx: -2.6, fy: -9.0, bx: 1.0, by: -9.0, lean: 0.4 }],
      [0.5, { crouch: 6.0, ffx: 3.8, ffy: -3.0, fbx: 6.0, fby: -3.0, fx: -2.6, fy: -9.4, bx: 1.0, by: -9.4, lean: 0.6 }],
      [1.0, { crouch: 6.4, ffx: 3.8, ffy: -3.0, fbx: 6.0, fby: -3.0, fx: -2.6, fy: -9.0, bx: 1.0, by: -9.0, lean: 0.4 }],
    ],
    0.0,
  ),

  sleep: act(
    'sleep',
    '打瞌睡：坐着低头，呼吸很慢',
    3,
    true,
    1.33,
    {},
    [
      [0.0, { crouch: 6.8, ffx: 3.4, ffy: -3.0, fbx: 5.6, fby: -3.0, fx: -1.6, fy: -8.2, bx: 1.4, by: -8.2, lean: 0.9, hy: 1.6, hx: 1.8 }],
      [0.665, { crouch: 7.2, ffx: 3.4, ffy: -3.0, fbx: 5.6, fby: -3.0, fx: -1.6, fy: -8.6, bx: 1.4, by: -8.6, lean: 1.1, hy: 2.0, hx: 2.0 }],
      [1.33, { crouch: 6.8, ffx: 3.4, ffy: -3.0, fbx: 5.6, fby: -3.0, fx: -1.6, fy: -8.2, bx: 1.4, by: -8.2, lean: 0.9, hy: 1.6, hx: 1.8 }],
    ],
    0.0,
  ),

  tired: act(
    'tired',
    '累：塌腰低头，肩膀垮下来',
    5,
    true,
    1.2,
    {},
    [
      [0.0, { crouch: 1.8, lean: 1.6, hy: 1.4, fx: -2.4, fy: -8.2, bx: 3.0, by: -8.2, ffx: -2.2, ffy: -3.0, fbx: 3.0, fby: -3.0 }],
      [0.6, { crouch: 2.2, lean: 1.9, hy: 1.7, fx: -2.4, fy: -8.6, bx: 3.0, by: -8.6, ffx: -2.2, ffy: -3.0, fbx: 3.0, fby: -3.0 }],
      [1.2, { crouch: 1.8, lean: 1.6, hy: 1.4, fx: -2.4, fy: -8.2, bx: 3.0, by: -8.2, ffx: -2.2, ffy: -3.0, fbx: 3.0, fby: -3.0 }],
    ],
    0.0,
  ),

  surprised: act(
    'surprised',
    '吓一跳：后仰抬头，双手抬到胸前',
    8,
    false,
    0.7,
    {},
    [
      [0.0, {}],
      [0.12, { fx: -4.2, fy: -15.0, bx: 4.2, by: -15.0, lean: -1.2, hy: -1.6, crouch: -0.4, ffx: -2.4, ffy: -3.0, fbx: 3.2, fby: -3.0 }],
      [0.35, { fx: -4.0, fy: -14.6, bx: 4.0, by: -14.6, lean: -0.8, hy: -1.0, crouch: -0.2 }],
      [0.7, {}],
    ],
    0.12,
  ),
}

/** 动作表的别名（有些地方习惯叫 ACTIONS）。 */
export const ACTIONS = POSE_TABLE

/**
 * 所有动作名（冻结数组）——接线方的契约清单。
 * 等价于 listPoses()，但是个稳定的数组常量，方便 import 后直接用。
 * 覆盖 brain 的 11 个动作 + punch + surprised（另有 run 作为 walk 的加速变体）。
 */
export const MOTION_ACTIONS = Object.freeze(Object.keys(POSE_TABLE))

/** 名字 → 帧率。 */
export const ACTION_FPS = Object.fromEntries(
  Object.entries(POSE_TABLE).map(([name, a]) => [name, a.fps]),
)

/** 名字 → 是否循环。 */
export const ACTION_LOOP = Object.fromEntries(
  Object.entries(POSE_TABLE).map(([name, a]) => [name, a.loop]),
)

/** 所有动作名。 */
export function listPoses() {
  return Object.keys(POSE_TABLE)
}

/**
 * 取一个动作的代表姿势参数（静态显示用）。
 *
 * @param {string} name 动作名
 * @returns {object|null} 姿势参数；名字不存在返回 null
 */
export function getPose(name) {
  const a = POSE_TABLE[name]
  return a ? { ...a.pose } : null
}

/**
 * 取一个动作的完整定义（轨道 + 帧率 + 时长）。
 *
 * @param {string} name 动作名
 * @returns {object|null}
 */
export function getAction(name) {
  return POSE_TABLE[name] || null
}

/**
 * 取轨道上某个时间的姿势（给需要自定义节奏的调用方）。
 *
 * @param {string} name 动作名
 * @param {number} t 时间（秒）
 * @returns {object|null}
 */
export function poseOfAction(name, t) {
  const a = POSE_TABLE[name]
  if (!a) return null
  return poseAt(a.track, t)
}

export { trackDuration }
