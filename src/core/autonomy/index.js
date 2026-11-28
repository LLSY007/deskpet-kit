/**
 * 自主行为内核的统一出口。
 *
 * 接线方只需要 import 这一个文件：
 *
 *   import { AutonomyBrain, IDLE_POOL } from './src/core/autonomy/index.js'
 *
 * 详细的职责边界与接入说明见同目录的 `README.md`。
 */

export {
  // 引擎
  AutonomyBrain,
  // 工具
  pickWeighted,
  pickWeightedWhere,
  systemClock,
  // 数据表
  IDLE_POOL,
  DEFAULT_CONFIG,
  ACTIONS,
  ACTION_DURATION_MS,
  MODE_ACTION,
  MODE_TEXT,
  MOOD_ACTION,
} from './brain.js'

// 能力清单（权威来源：manifest.js，回读渲染层真实存在的东西）
export {
  buildCapabilities,
  capabilitiesFromPixelClips,
  readRenderableActions,
  describeCapabilities,
} from './manifest.js'
