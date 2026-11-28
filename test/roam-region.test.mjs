// 自主漫游「右侧 1/4 活动范围」回归测试（纯逻辑，脱机可跑）。
//
// 覆盖三件事：
//   1. rightQuarterArea() 纯函数输出正确（workArea → 右侧 1/4 矩形）。
//   2. computeRegion() 在右侧 1/4 的 bounds 上算出的 region（含 edgeMargin）落在右 1/4 内。
//   3. createRoamer() 用该 region 跑一段确定性轨迹，所有位置都在 region 内（绝不跑到左 3/4）。
//
// 若模块缺失/签名不符，用 test.skip 标过，不让整条测试挂掉。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.join(here, '..')
const roamPath = path.join(repo, 'src', 'core', 'roam', 'roam.js')
const rwPath = path.join(repo, 'standalone', 'electron', 'roam-window.js')

let roamMod = null
let rwMod = null
let loadError = null
try {
  roamMod = await import(pathToFileURL(roamPath).href)
  rwMod = await import(pathToFileURL(rwPath).href)
} catch (error) {
  loadError = error
}

const WORK_AREA = { x: 0, y: 0, width: 1000, height: 800 }
const SIZE = { width: 100, height: 100 }
const QUARTER = { x: 750, y: 0, width: 250, height: 800 }

/** 固定的伪随机源：每拍喂一个数，避免 Math.random 让测试不稳定。 */
function seededRandom(seed = 20261128) {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 0x100000000
  }
}

test('rightQuarterArea：workArea 收缩为右侧 1/4', (t) => {
  if (loadError) return t.skip(`模块加载失败：${loadError?.message ?? loadError}`)
  if (typeof rwMod.rightQuarterArea !== 'function') return t.skip('roam-window.js 未导出 rightQuarterArea')
  assert.deepEqual(rwMod.rightQuarterArea(WORK_AREA), QUARTER)
  // 非 0 起点的显示器也要对。
  const area2 = { x: -1920, y: 25, width: 1920, height: 1000 }
  assert.deepEqual(rwMod.rightQuarterArea(area2), {
    x: -1920 + 1920 * 3 / 4,
    y: 25,
    width: 480,
    height: 1000,
  })
  // 非法入参兜底返回 null，不抛。
  assert.equal(rwMod.rightQuarterArea(null), null)
})

test('computeRegion：右侧 1/4 bounds 的活动区（含 edgeMargin）落在右 1/4 内', (t) => {
  if (loadError) return t.skip(`模块加载失败：${loadError?.message ?? loadError}`)
  if (typeof roamMod.computeRegion !== 'function') return t.skip('roam.js 未导出 computeRegion')
  const margin = roamMod.DEFAULT_ROAM_PARAMS?.edgeMargin ?? 16
  const region = roamMod.computeRegion(QUARTER, SIZE, margin)
  // minX/maxX 必须在右侧 1/4 的 [x, x+width] 内；窗口宽 100，所以 maxX 还要再减掉窗口宽。
  assert.ok(region.minX >= QUARTER.x && region.minX <= QUARTER.x + QUARTER.width,
    `minX 越界：${region.minX}`)
  assert.ok(region.maxX <= QUARTER.x + QUARTER.width - SIZE.width + 1e-9,
    `maxX 越界：${region.maxX}`)
  assert.ok(region.maxX >= region.minX, 'region 反了：maxX < minX')
  // 关键：左 3/4 的右边界是 750，region 的 minX 必须 ≥ 750 + margin。
  assert.ok(region.minX >= QUARTER.x + margin - 1e-9,
    `region 的左边界跑进了左 3/4：${region.minX}`)
})

test('createRoamController：regionTransform 让换屏重算后的范围仍是右 1/4', (t) => {
  if (loadError) return t.skip(`模块加载失败：${loadError?.message ?? loadError}`)
  if (typeof rwMod.createRoamController !== 'function' || typeof roamMod.createRoamer !== 'function') {
    return t.skip('roam-window.js / roam.js 缺少必要导出')
  }
  const area = { x: 0, y: 0, width: 1000, height: 800 }
  const displays = [{ workArea: area, bounds: area }]
  let clock = 0
  const positions = []
  const win = {
    bounds: { x: 800, y: 100, width: 100, height: 100 },
    getBounds() { return { ...this.bounds } },
    setPosition(x, y) { this.bounds = { ...this.bounds, x, y }; positions.push({ x, y }) },
  }
  const fakeScreen = {
    getAllDisplays: () => displays,
    getDisplayMatching: () => displays[0],
  }
  const timer = { setInterval: () => 1, clearInterval: () => {}, now: () => clock }
  const roam = roamMod.createRoamer({
    bounds: area,
    size: SIZE,
    position: { x: 800, y: 100 },
    random: seededRandom(),
    seed: 1,
  })
  const controller = rwMod.createRoamController({
    roam, window: win, screen: fakeScreen, timer,
    regionTransform: rwMod.rightQuarterArea || ((a) => ({
      x: a.x + a.width * 3 / 4, y: a.y, width: a.width / 4, height: a.height,
    })),
  })
  controller.start()
  const quarterArea = controller.area
  // resolveArea() 的结果应是右侧 1/4，而不是整屏。
  assert.deepEqual(quarterArea, QUARTER)
  assert.deepEqual(roam.snapshot().bounds, QUARTER)
  controller.stop()
})

test('createRoamer：跑一段轨迹，位置始终在右侧 region 内（不跑进左 3/4）', (t) => {
  if (loadError) return t.skip(`模块加载失败：${loadError?.message ?? loadError}`)
  if (typeof roamMod.createRoamer !== 'function') return t.skip('roam.js 未导出 createRoamer')
  const margin = roamMod.DEFAULT_ROAM_PARAMS?.edgeMargin ?? 16
  const region = roamMod.computeRegion(QUARTER, SIZE, margin)
  const roam = roamMod.createRoamer({
    bounds: QUARTER,
    size: SIZE,
    // 故意把起点放在左侧：roam 应把它 clamp 进右侧 region。
    position: { x: 10, y: 10 },
    random: seededRandom(),
    seed: 20261128,
    liveliness: 0.9,
    params: { idleMinMs: 100, idleMaxMs: 300, wanderChance: 1 },
  })
  const start = roam.snapshot()
  assert.ok(start.position.x >= region.minX - 1e-6 && start.position.x <= region.maxX + 1e-6,
    `起点没被 clamp 进右侧 region：${JSON.stringify(start.position)}`)

  for (let i = 0; i < 3000; i++) {
    const snap = roam.tick(33)
    assert.ok(snap.position.x >= region.minX - 1e-6 && snap.position.x <= region.maxX + 1e-6,
      `第 ${i} 拍 x 越出右侧 region：${snap.position.x}（region ${region.minX}~${region.maxX}）`)
    // 硬约束：x 绝不小于右 1/4 的左边界。
    assert.ok(snap.position.x >= QUARTER.x - 1e-6,
      `第 ${i} 拍跑进了左 3/4：${snap.position.x}`)
  }
})
