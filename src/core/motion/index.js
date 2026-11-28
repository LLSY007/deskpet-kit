// 桌宠的动作模块 —— 统一出口。
//
// 组成：
//   rig.js     3D 骨架 + IK + 像素渲染（移植自 patch-gg/pixelfx, MIT）
//   palette.js 可注入的调色板（与 src/core/portrait.js 的色板约定一致）
//   actor.js   姿势轨道：lerpPose / poseAt / eases（移植自 pixelfx 的 act.js，
//              12fps 步进 + snap 的出招节奏改编自 hollow-crown, MIT）
//   poses.js   姿势字段语义（移植自 pixelfx 的 poses.js）+ 本项目自己的姿势库
//   frames.js  把姿势烘焙成 32×32 RGBA / PNG
//
// 表情/口型叠加由 expression 模块负责，本模块只管身体姿势。
//
// 出处详见 src/core/motion/README.md 与 THIRD-PARTY-NOTICES.md。

export {
  M,
  STAND,
  solve,
  posed,
  skeleton,
  posedParts,
  shortfall,
  clearCache,
} from './rig.js'

export {
  DEFAULT_PALETTE,
  normalizePalette,
  paletteKey,
  hexToRgb,
  rgbToHex,
  mix,
  rampFrom,
  resolveRamp,
} from './palette.js'

export {
  lerpPose,
  eases,
  poseAt,
  isHeld,
  trackDuration,
  sampleTrack,
} from './actor.js'

export {
  POSE_TABLE,
  ACTIONS,
  ACTION_FPS,
  ACTION_LOOP,
  MOTION_ACTIONS,
  listPoses,
  getPose,
  getAction,
  poseOfAction,
} from './poses.js'

export {
  FRAME_SIZE,
  pixelsToRgba,
  renderPose,
  renderAction,
  renderClips,
  frameToPng,
} from './frames.js'
