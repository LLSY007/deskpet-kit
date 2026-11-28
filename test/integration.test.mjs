/**
 * 跨模块整合验收测试（integration）
 *
 * 目的：验证「照片特征 → 像素角色 → 动作帧 → 表情叠加 → 情绪/自主行为 → 渲染」
 * 这条链路上各模块**真的能对上**，而不是各自单测都绿、拼起来却接不上。
 *
 * 与仓库既有测试的区别：既有 test/*.mjs 走 test/harness.mjs 的 ok/eq/summary，
 * 本文件按任务书要求用 node:test + node:assert，且自包含、不修改 harness.mjs。
 *
 * 三条铁律：
 * 1. 模块还没落地 → `test(name, { skip: 原因 })` 明确跳过，不算失败。
 * 2. 已知缺口（EXPECTED_GAPS）→ 断言"必须落在缺口清单里"，同时打印告警。
 *    等负责的 agent 修完，把名字从清单里删掉，这条就会变成真正的红。
 * 3. 每条断言都必须能指回某个具体文件:行号（见 docs/整合验收报告.md）。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { decodePng } from '../src/core/png.js'

// ─────────────────────────── 模块装载 ───────────────────────────

/** 依次尝试若干候选路径，返回第一个加载成功的模块。 */
async function loadFirst(candidates) {
  const tried = []
  for (const rel of candidates) {
    try {
      const mod = await import(new URL(rel, import.meta.url).href)
      return { ok: true, mod, path: rel, tried }
    } catch (err) {
      tried.push(`${rel} → ${err.code || err.name}`)
    }
  }
  return { ok: false, mod: null, path: null, tried }
}

const portrait = await loadFirst(['../src/core/portrait.js'])
const emotion = await loadFirst(['../src/core/emotion.js'])
const autonomy = await loadFirst(['../src/core/autonomy/index.js', '../src/core/autonomy/brain.js'])
// motion/ 目前没有统一出口（没有 index.js），rig.js 和 palette.js 要分别 import。
// 哪天 motion 补上 index.js，这里会自动收敛成一个模块。
const motionRig = await loadFirst(['../src/core/motion/index.js', '../src/core/motion/rig.js'])
const motionPalette = await loadFirst(['../src/core/motion/index.js', '../src/core/motion/palette.js'])
const roam = await loadFirst(['../src/core/roam/index.js', '../src/core/roam/roam.js'])
const expression = await loadFirst([
  '../src/core/expression/index.js',
  '../src/core/expression/expression.js',
  '../src/core/expression/face.js',
  '../src/core/expression/mouth.js',
])

/** 模块没落地时统一用的 skip 原因文案。 */
const missing = (loader) => `模块未落地（试过：${loader.tried.join(' / ')}）`

// ─────────────────────────── 测试夹具 ───────────────────────────

/** 一套"合法长相"，四组动作片段都能拼出来。 */
const FEATURES = {
  skin: 'skin_tan',
  hairStyle: 'short',
  hairColor: 'hair_brown',
  gender: 'male',
  torso: 'shirt',
  legs: 'pants',
}

/**
 * 动作名 → 片段名。只有**素材里真有专属片段**的动作才写在这里。
 * 接线层（index.js / client.js）应当复用这张表，不要再各写各的。
 */
const ACTION_TO_CLIP = {
  idle: 'idle_down',
  walk: 'walk_down',
  attack: 'attack_down',
  hurt: 'hurt_down',
}

/** 没有专属素材的动作统一回落到 idle_down。 */
const FALLBACK_CLIP = 'idle_down'

/** 素材里没有专属片段的动作（wave/cheer/sit/tired/point/sleep/look）。 */
const ASSET_GAPS = ['look', 'wave', 'point', 'cheer', 'sleep', 'tired', 'sit']

/**
 * 已知缺口：brain 现在确实会发出这些"被标成不可用、但没有专属素材"的动作。
 * 断言只保证"发出的越界动作都落在已知缺口清单内"，修好后从清单里删掉即可变红提醒。
 * - 'sit'：brain.js:712-722 setMode() 直接 commit(action)，绕过了 resolveAction()，
 *   'busy' 模式会硬吐 'sit'（IDLE_POOL 里 sit 是 available:false）。
 */
const EXPECTED_GAPS = new Set(['sit'])

/** 固定随机数（mulberry32），保证"确定性"那组测试可复现。 */
function mulberry32(seed) {
  let a = seed >>> 0
  return function random() {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** 假时钟：只推进，不排真实定时器。 */
function makeFakeClock(start = 0) {
  let now = start
  return {
    now: () => now,
    advance(ms) {
      now += ms
      return now
    },
    setTimeout: () => () => {},
    clearTimeout: () => {},
  }
}

/** base64 PNG → { width, height, rgba } */
function decodeFrame(b64) {
  const bytes = Buffer.from(b64, 'base64')
  const img = decodePng(bytes)
  return { width: img.width, height: img.height, rgba: img.rgba }
}

/** 统计两帧的差异像素。 */
function diffPixels(a, b) {
  const out = []
  for (let i = 0; i < a.length; i += 4) {
    if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2] || a[i + 3] !== b[i + 3]) {
      out.push({ x: (i / 4) % 32, y: Math.floor(i / 4 / 32) })
    }
  }
  return out
}

// ───────────────────────── 表情模块适配层 ─────────────────────────
// 表情模块还没落地，且落地后 API 形状未���。这里做"鸭子类型"探测：
// 找到「按 mood 取参数」和「把参数叠到 RGBA 帧上」两个能力就用，
// 找不到就 skip（而不是猜一个 API 然后把别人的模块判死）。

const APPLY_NAMES = [
  'applyExpression', 'applyToFrame', 'applyFrame', 'applyOverlay', 'applyToPixels',
  'overlayExpression', 'composeExpression', 'renderExpression', 'drawExpression',
  'apply', 'overlay', 'render',
]
const PARAM_NAMES = [
  'expressionFor', 'paramsFor', 'expressionParams', 'getExpression', 'forMood',
  'moodExpression', 'resolveExpression', 'expressionState', 'params', 'expression',
]
const PARAM_TABLES = ['expression', 'EXPRESSIONS', 'PARAMS', 'EXPRESSION_PARAMS', 'moods', 'MOODS']

function toRgba(v) {
  if (v instanceof Uint8Array) return v
  if (!v || typeof v !== 'object') return null
  if (v.rgba instanceof Uint8Array) return v.rgba
  if (v.pixels instanceof Uint8Array) return v.pixels
  if (v.frame instanceof Uint8Array) return v.frame
  if (v.out instanceof Uint8Array) return v.out
  return null
}

/** 按 mood 取一组表情参数。 */
function exprParams(mod, mood) {
  for (const name of PARAM_NAMES) {
    const fn = mod[name]
    if (typeof fn !== 'function') continue
    for (const args of [[mood], [{ mood }], [mood, {}]]) {
      try {
        const v = fn(...args)
        if (v && typeof v === 'object' && !Array.isArray(v)) {
          return { ok: true, value: v, how: `${name}()` }
        }
      } catch { /* 形状不对，换下一个 */ }
    }
  }
  for (const name of PARAM_TABLES) {
    const t = mod[name]
    if (t && typeof t === 'object' && !Array.isArray(t)) {
      const v = t[mood]
      if (v && typeof v === 'object') return { ok: true, value: v, how: `${name}[${mood}]` }
    }
  }
  return { ok: false }
}

/** 把表情参数叠到一帧 RGBA 上。 */
function exprApply(mod, rgba, params) {
  for (const name of APPLY_NAMES) {
    const fn = mod[name]
    if (typeof fn !== 'function') continue
    const shapes = [
      [rgba, params],
      [params, rgba],
      [rgba, params, 32, 32],
      [params, rgba, 32, 32],
      [rgba, params, { width: 32, height: 32 }],
    ]
    for (const args of shapes) {
      try {
        const out = toRgba(fn(...args))
        if (out && out.length === rgba.length) return { ok: true, value: out, how: `${name}()` }
      } catch { /* 形状不对，换下一个 */ }
    }
  }
  return { ok: false }
}

// ═══════════════════════ A. 接口契约 ═══════════════════════

test('A1 契约：portrait 导出 assembleCharacter / assembleClips / blinkPatches', { skip: !portrait.ok && missing(portrait) }, () => {
  const m = portrait.mod
  assert.equal(typeof m.assembleCharacter, 'function', 'portrait.js:185 应导出 assembleCharacter')
  assert.equal(typeof m.assembleClips, 'function', 'portrait.js:292 应导出 assembleClips')
  assert.equal(typeof m.blinkPatches, 'function', 'portrait.js:206 应导出 blinkPatches')
  assert.ok(Array.isArray(m.EYE_PUPIL) && m.EYE_PUPIL.length === 3, 'portrait.js:43 EYE_PUPIL 必须是 3 元 RGB')
  assert.ok(Array.isArray(m.EYE_INK) && m.EYE_INK.length === 3, 'portrait.js:44 EYE_INK 必须是 3 元 RGB')
})

test('A2 契约：emotion 导出 moodKey / createEmotionState / snapshot', { skip: !emotion.ok && missing(emotion) }, () => {
  const m = emotion.mod
  assert.equal(typeof m.moodKey, 'function', 'emotion.js:329 应导出 moodKey')
  assert.equal(typeof m.createEmotionState, 'function', 'emotion.js:79 应导出 createEmotionState')
  assert.equal(typeof m.snapshot, 'function', 'emotion.js:313 应导出 snapshot')
  assert.equal(typeof m.describe, 'function', 'emotion.js:286 应导出 describe')
})

test('A3 契约：autonomy 导出 AutonomyBrain / ACTIONS / MOOD_ACTION / ACTION_DURATION_MS', { skip: !autonomy.ok && missing(autonomy) }, () => {
  const m = autonomy.mod
  assert.equal(typeof m.AutonomyBrain, 'function', 'autonomy/brain.js:366 应导出 AutonomyBrain')
  assert.ok(Array.isArray(m.ACTIONS) && m.ACTIONS.length > 0, 'autonomy/brain.js:94 ACTIONS 必须是非空数组')
  assert.ok(m.ACTION_DURATION_MS && typeof m.ACTION_DURATION_MS === 'object', 'autonomy/brain.js:115 ACTION_DURATION_MS 必须是对象')
  assert.ok(m.MOOD_ACTION && typeof m.MOOD_ACTION === 'object', 'autonomy/brain.js:162 MOOD_ACTION 必须是对象')
  assert.ok(m.MODE_ACTION && typeof m.MODE_ACTION === 'object', 'autonomy/brain.js:130 MODE_ACTION 必须是对象')
  assert.ok(Array.isArray(m.IDLE_POOL) && m.IDLE_POOL.length > 0, 'autonomy/brain.js:225 IDLE_POOL 必须是非空数组')
})

test('A4 契约：motion 导出 solve / posed（rig）与 normalizePalette / paletteKey（palette）', { skip: !motionRig.ok && missing(motionRig) }, () => {
  const rig = motionRig.mod
  assert.equal(typeof rig.solve, 'function', 'motion/rig.js:175 应导出 solve')
  assert.equal(typeof rig.posed, 'function', 'motion/rig.js:735 应导出 posed')
  assert.ok(rig.M && typeof rig.M === 'object', 'motion/rig.js:94 应导出身体测量 M')
  assert.ok(rig.STAND && typeof rig.STAND === 'object', 'motion/rig.js:112 应导出 STAND 站姿')
  const pal = motionPalette.ok ? motionPalette.mod : rig
  assert.equal(typeof pal.normalizePalette, 'function', 'motion/palette.js:113 应导出 normalizePalette')
  assert.equal(typeof pal.paletteKey, 'function', 'motion/palette.js:127 应导出 paletteKey')
  if (!motionPalette.ok) {
    console.warn('⚠️ motion 没有统一出口（缺 index.js），rig.js 与 palette.js 必须分别 import——见报告 C-11')
  }
})

test('A5 契约：roam 导出 createRoamer / ROAM_STATE / ROAM_FACING / resolveEdgeCrossing', { skip: !roam.ok && missing(roam) }, () => {
  const m = roam.mod
  assert.equal(typeof (m.createRoamer || m.default), 'function', 'roam/roam.js:210 应导出 createRoamer')
  assert.ok(m.ROAM_STATE && typeof m.ROAM_STATE === 'object', 'roam/roam.js:57 应导出 ROAM_STATE')
  assert.ok(m.ROAM_FACING && typeof m.ROAM_FACING === 'object', 'roam/roam.js:65 应导出 ROAM_FACING')
  assert.equal(typeof m.resolveEdgeCrossing, 'function', 'roam/roam.js:164 应导出 resolveEdgeCrossing')
  assert.equal(typeof m.computeRegion, 'function', 'roam/roam.js:189 应导出 computeRegion')
})

test('A6 契约：expression 导出可用的表情接口', { skip: !expression.ok && missing(expression) }, () => {
  const m = expression.mod
  const hasApply = APPLY_NAMES.some((n) => typeof m[n] === 'function')
  const hasParam = PARAM_NAMES.some((n) => typeof m[n] === 'function') ||
    PARAM_TABLES.some((n) => m[n] && typeof m[n] === 'object')
  assert.ok(hasApply, `expression 模块必须提供一个"把表情叠到帧上"的函数（试过 ${APPLY_NAMES.join('/')}）`)
  assert.ok(hasParam, `expression 模块必须提供一个"按 mood 取表情参数"的函数（试过 ${PARAM_NAMES.join('/')}）`)
})

// ═══════════ B. 链路 1：照片特征 → 像素角色 → 动作帧 ═══════════

test('B1 链路：照片特征 → assembleCharacter → 32×32 RGBA', { skip: !portrait.ok && missing(portrait) }, () => {
  const rgba = portrait.mod.assembleCharacter(FEATURES)
  assert.ok(rgba instanceof Uint8Array, 'assembleCharacter 必须返回 Uint8Array')
  assert.equal(rgba.length, 32 * 32 * 4, 'assembleCharacter 必须返回 32×32×4 = 4096 字节')
  // 不是全透明：确实拼出了东西
  let opaque = 0
  for (let i = 3; i < rgba.length; i += 4) if (rgba[i] > 0) opaque++
  assert.ok(opaque > 200, `拼出来的小人应该是不透明的，实际只有 ${opaque} 个不透明像素`)
})

test('B2 链路：assembleClips 产出四组可播片段，帧都是合法 32×32 PNG', { skip: !portrait.ok && missing(portrait) }, () => {
  const built = portrait.mod.assembleClips(FEATURES)
  assert.equal(built.width, 32, 'portrait.js:292 assembleClips 应返回 width=32')
  assert.equal(built.height, 32, 'portrait.js:292 assembleClips 应返回 height=32')
  for (const name of ['idle_down', 'walk_down', 'attack_down', 'hurt_down']) {
    const clip = built.clips[name]
    assert.ok(clip, `portrait.js:38 CLIP_DEFAULT 里声明了 ${name}，但 clips 里没有`)
    assert.ok(Array.isArray(clip.frames) && clip.frames.length > 0, `${name}.frames 不能为空`)
    assert.ok(clip.fps > 0, `${name}.fps 必须 > 0`)
    assert.equal(typeof clip.loop, 'boolean', `${name}.loop 必须是布尔`)
    for (const [i, f] of clip.frames.entries()) {
      const img = decodeFrame(f)
      assert.equal(img.width, 32, `${name}[${i}] 宽度必须是 32`)
      assert.equal(img.height, 32, `${name}[${i}] 高度必须是 32`)
      assert.equal(img.rgba.length, 4096, `${name}[${i}] 像素长度必须是 4096`)
    }
  }
})

test('B3 链路：assembleCharacter === assembleClips 的 idle_down 第 0 帧', { skip: !portrait.ok && missing(portrait) }, () => {
  const still = portrait.mod.assembleCharacter(FEATURES)
  const built = portrait.mod.assembleClips(FEATURES)
  const first = decodeFrame(built.clips.idle_down.frames[0])
  assert.deepEqual(Array.from(still), Array.from(first.rgba), '静态小人必须和 idle_down 首帧完全一致（portrait.js:189 vs :292）')
})

test('B4 链路：blinkPatches 给出的眨眼色块必须落在 32×32 画布内', { skip: !portrait.ok && missing(portrait) }, () => {
  const built = portrait.mod.assembleClips(FEATURES)
  for (const [name, clip] of Object.entries(built.clips)) {
    assert.ok(Array.isArray(clip.blink), `${name}.blink 必须是数组`)
    for (const [i, patches] of clip.blink.entries()) {
      for (const p of patches) {
        assert.ok(p.x >= 0 && p.x + p.w <= 32, `${name}.blink[${i}] 色块 x 越界：${p.x}+${p.w}`)
        assert.ok(p.y >= 0 && p.y + p.h <= 32, `${name}.blink[${i}] 色块 y 越界：${p.y}+${p.h}`)
        assert.ok(Array.isArray(p.color) && p.color.length === 3, `${name}.blink[${i}] color 必须是 RGB 三元组`)
      }
    }
  }
})

// ═════ B5 链路 1 的反向检查：脸部坐标不是写死的常量 ═════

test('B5 链路：眨眼坐标逐帧漂移，不能写死 (13,10)-(18,11)', { skip: !portrait.ok && missing(portrait) }, () => {
  const built = portrait.mod.assembleClips(FEATURES)
  const ys = new Set()
  const xs = new Set()
  for (const clip of Object.values(built.clips)) {
    for (const patches of clip.blink) {
      for (const p of patches) {
        if (p.w <= 2 && p.h <= 2) { ys.add(p.y); xs.add(p.x) }
      }
    }
  }
  assert.ok(ys.size >= 2, `眼位应该逐帧漂移，实际只有一个 y：${[...ys].join(',')}`)
  assert.ok(xs.has(13) || xs.has(18), `瞳孔 x 应该落在 13/18 附近，实际 ${[...xs].sort((a, b) => a - b).join(',')}`)
})

// ═══════════ C. 链路 2：动作帧 → 表情叠加 ═══════════

test('C1 链路：表情叠在帧上，输出仍是 32×32×4', { skip: !expression.ok && missing(expression) }, () => {
  const m = expression.mod
  const built = portrait.mod.assembleClips(FEATURES)
  const frame = decodeFrame(built.clips.idle_down.frames[0])
  const p = exprParams(m, 'happy')
  assert.ok(p.ok, `expression 模块取不到 happy 的表情参数（试过 ${PARAM_NAMES.join('/')}）`)
  const a = exprApply(m, frame.rgba, p.value)
  assert.ok(a.ok, `expression 模块没法把表情叠到 RGBA 帧上（试过 ${APPLY_NAMES.join('/')}）`)
  assert.equal(a.value.length, 32 * 32 * 4, '叠加表情后仍必须是 32×32×4 = 4096 字节')
})

test('C2 链路：叠加表情不得改动非脸部区域', { skip: !expression.ok && missing(expression) }, () => {
  const m = expression.mod
  const built = portrait.mod.assembleClips(FEATURES)
  const clip = built.clips.idle_down
  const frame = decodeFrame(clip.frames[0])
  const neutral = exprParams(m, 'neutral')
  const happy = exprParams(m, 'happy')
  assert.ok(neutral.ok && happy.ok, 'expression 模块取不到 neutral / happy 的表情参数')

  const a = exprApply(m, frame.rgba, neutral.value)
  const b = exprApply(m, frame.rgba, happy.value)
  assert.ok(a.ok && b.ok, 'expression 模块没法把表情叠到 RGBA 帧上')

  const changed = diffPixels(a.value, b.value)
  assert.ok(changed.length > 0, 'happy 与 neutral 必须产生不同的画面（否则表情根本没生效）')
  assert.ok(changed.length <= 32 * 32 * 0.15, `表情改动超出脸部范围（${changed.length} 个像素 > 15%）`)

  // 脸 = 眼睛所在的那一横带。眨眼色块由 portrait.js:206 blinkPatches 动态给出，
  // 实测逐帧在 y=9..11 之间摆动，所以这里从数据反推，不能写死。
  const eyeYs = []
  for (const patches of clip.blink[0] || []) if (patches.w <= 2 && patches.h <= 2) eyeYs.push(patches.y)
  assert.ok(eyeYs.length > 0, 'idle_down 首帧应该能找到眨眼色块来定位眼睛')
  const faceTop = Math.max(0, Math.min(...eyeYs) - 4)
  const faceBottom = Math.min(31, Math.max(...eyeYs) + 8)
  const outside = changed.filter((p) => p.y < faceTop || p.y > faceBottom)
  assert.equal(outside.length, 0,
    `表情改到了脸部区域以外（y=${faceTop}..${faceBottom} 之外改了 ${outside.length} 个像素，如 ` +
    `${outside.slice(0, 5).map((p) => `(${p.x},${p.y})`).join(' ')}）`)
})

test('C3 链路：每一种动作帧叠表情都不越界', { skip: !expression.ok && missing(expression) }, () => {
  const m = expression.mod
  const built = portrait.mod.assembleClips(FEATURES)
  for (const [name, clip] of Object.entries(built.clips)) {
    const frame = decodeFrame(clip.frames[0])
    const neutral = exprParams(m, 'neutral')
    const hurt = exprParams(m, 'hurt')
    assert.ok(neutral.ok && hurt.ok, `expression 模块取不到 neutral / hurt 的表情参数`)
    const a = exprApply(m, frame.rgba, neutral.value)
    const b = exprApply(m, frame.rgba, hurt.value)
    assert.ok(a.ok && b.ok, `expression 模块没法把表情叠到 ${name} 上`)
    assert.equal(a.value.length, 4096, `${name} 叠加后长度变了`)
    const changed = diffPixels(a.value, b.value)
    assert.ok(changed.length <= 32 * 32 * 0.15, `${name} 表情改动过多（${changed.length} 像素）`)
  }
})

// ═══════════ D. 链路 3：mood → MOOD_ACTION → 表情参数 ═══════════

test('D1 链路：emotion.moodKey 的取值域 === brain.MOOD_ACTION 的键', { skip: !emotion.ok || !autonomy.ok ? missing(!emotion.ok ? emotion : autonomy) : false }, () => {
  const MOODS = ['down', 'excited', 'happy', 'hurt', 'neutral', 'tired']
  const keys = Object.keys(autonomy.mod.MOOD_ACTION).sort()
  assert.deepEqual(keys, MOODS, 'brain.js:162 MOOD_ACTION 的键必须和 emotion.js:329 moodKey 的取值域完全一致')
  for (const m of MOODS) {
    assert.ok(autonomy.mod.ACTIONS.includes(autonomy.mod.MOOD_ACTION[m]),
      `MOOD_ACTION.${m} = '${autonomy.mod.MOOD_ACTION[m]}' 不在 brain.js:94 ACTIONS 里`)
  }
})

test('D2 链路：moodKey 能命中全部 6 种 mood', { skip: !emotion.ok && missing(emotion) }, () => {
  const E = emotion.mod
  const make = (patch) => {
    const s = E.createEmotionState()
    Object.assign(s.values, patch)
    return s
  }
  const cases = [
    ['neutral', {}],
    ['happy', { valence: 0.9 }],
    ['excited', { arousal: 0.9, valence: 0.9 }],
    ['down', { valence: -0.9 }],
    ['tired', { fatigue: 0.9 }],
    ['hurt', { hurt: 0.9 }],
  ]
  for (const [want, patch] of cases) {
    const got = E.moodKey(make(patch))
    assert.equal(got, want, `moodKey 对 ${JSON.stringify(patch)} 应该返回 ${want}，实际 ${got}`)
  }
})

test('D3 链路：6 种 mood 都能在表情模块里查到参数，且互不相同', { skip: !expression.ok && missing(expression) }, () => {
  const m = expression.mod
  const MOODS = ['down', 'excited', 'happy', 'hurt', 'neutral', 'tired']
  const seen = new Map()
  for (const mood of MOODS) {
    const p = exprParams(m, mood)
    assert.ok(p.ok, `expression 模块取不到 ${mood} 的表情参数`)
    const key = JSON.stringify(p.value)
    assert.ok(!seen.has(key), `${mood} 的表情参数和 ${seen.get(key)} 完全一样，表情就没有区分度`)
    seen.set(key, mood)
  }
})

test('D4 链路：MOOD_ACTION[mood] 的动作都能被动作表接住', { skip: !autonomy.ok || !expression.ok ? missing(!autonomy.ok ? autonomy : expression) : false }, () => {
  const MOOD_ACTION = autonomy.mod.MOOD_ACTION
  for (const [mood, action] of Object.entries(MOOD_ACTION)) {
    assert.ok(
      ACTION_TO_CLIP[action] || ASSET_GAPS.includes(action),
      `MOOD_ACTION.${mood} = '${action}' 既没有专属片段也没登记为素材缺口——见报告 C-01`,
    )
    const p = exprParams(expression.mod, mood)
    assert.ok(p.ok, `expression 模块取不到 ${mood} 的表情参数`)
  }
})

// ═══════════ E. 链路 4：autonomy 快照 → 可播片段 ═══════════

test('E1 链路：brain 快照字段完整，action 一定在 ACTIONS 里', { skip: !autonomy.ok && missing(autonomy) }, () => {
  const A = autonomy.mod
  const brain = new A.AutonomyBrain({}, makeFakeClock(), mulberry32(7))
  const seen = []
  brain.subscribe((s) => seen.push(s))
  brain.dispatch({ kind: 'poked' })
  brain.dispatch({ kind: 'agent-state', running: true })
  brain.dispatch({ kind: 'agent-state', waiting: true })
  brain.dispatch({ kind: 'answer-finished' })
  assert.ok(seen.length > 0, 'brain 应该至少广播一次快照')
  for (const s of seen) {
    for (const key of ['mode', 'action', 'text', 'revision', 'mood', 'behaviour', 'loops', 'durationMs', 'facing']) {
      assert.ok(key in s, `快照缺少字段 ${key}`)
    }
    assert.ok(A.ACTIONS.includes(s.action), `发出的 action '${s.action}' 不在 ACTIONS 里`)
    assert.ok(typeof s.durationMs === 'number' && s.durationMs > 0, `durationMs 必须是正数，实际 ${s.durationMs}`)
  }
})

test('E2 链路：brain 发出的每个 action 都能解析到真实存在的片段', { skip: !autonomy.ok || !portrait.ok ? missing(!autonomy.ok ? autonomy : portrait) : false }, () => {
  const A = autonomy.mod
  const built = portrait.mod.assembleClips(FEATURES)
  const clipNames = new Set(Object.keys(built.clips))
  const brain = new A.AutonomyBrain({}, makeFakeClock(), mulberry32(11))
  const seen = []
  brain.subscribe((s) => seen.push(s))
  for (const trigger of [
    { kind: 'poked' },
    { kind: 'agent-state', running: true },
    { kind: 'agent-state', waiting: true },
    { kind: 'agent-state', done: true },
    { kind: 'answer-finished' },
    { kind: 'idle-roll' },
    { kind: 'mood-changed', mood: 'happy' },
    { kind: 'mood-changed', mood: 'hurt' },
    { kind: 'mood-changed', mood: 'excited' },
    { kind: 'mood-changed', mood: 'tired' },
    { kind: 'mood-changed', mood: 'down' },
    { kind: 'mood-changed', mood: 'neutral' },
  ]) {
    brain.dispatch(trigger)
  }
  const actions = [...new Set(seen.map((s) => s.action))]
  assert.ok(actions.length > 0, 'brain 应该至少发出过一个动作')

  // 池里标成不可用、却被发出来的动作 → 只允许是已知缺口。
  const unavailable = new Set(
    (A.IDLE_POOL || []).filter((e) => e.available === false).map((e) => e.action),
  )

  for (const action of actions) {
    // 1) 有专属素材 → 必须真的存在
    if (ACTION_TO_CLIP[action]) {
      const clip = ACTION_TO_CLIP[action]
      assert.ok(clipNames.has(clip), `action '${action}' 解析到片段 '${clip}'，但 clips 里没有这一组`)
      continue
    }
    // 2) 没有专属素材 → 只能走兜底，且必须登记在素材缺口清单里
    assert.ok(ASSET_GAPS.includes(action),
      `action '${action}' 既没有专属片段也没登记为素材缺口，接线时无处可去——见报告 C-01`)
    assert.ok(clipNames.has(FALLBACK_CLIP), `兜底片段 '${FALLBACK_CLIP}' 不存在`)
    // 3) 被标成不可用却还发出来 = brain 内部不自洽
    if (unavailable.has(action)) {
      assert.ok(EXPECTED_GAPS.has(action),
        `action '${action}' 在 IDLE_POOL 里标着 available:false，却被 brain 发出来了——见报告 C-02`)
      console.warn(`⚠️ 已知缺口：brain 发出了被标记为不可用的 '${action}'（brain.js:720 setMode 绕过 resolveAction）——见报告 C-02`)
    }
  }
})

test('E3 链路：不可用动作必须回退到 idle', { skip: !autonomy.ok && missing(autonomy) }, () => {
  const A = autonomy.mod
  const brain = new A.AutonomyBrain({}, makeFakeClock(), mulberry32(3))
  let last = null
  brain.subscribe((s) => { last = s })
  brain.setAvailable('wave', false)
  brain.dispatch({ kind: 'mood-changed', mood: 'happy' }) // MOOD_ACTION.happy = 'wave'
  assert.equal(last.action, 'idle', 'wave 被标记不可用时应回退到 idle（brain.js:771 resolveAction）')
})

test('E4 链路：素材里没有专属片段的动作要列出来（接线时要么补素材，要么走兜底）', { skip: !autonomy.ok || !portrait.ok ? missing(!autonomy.ok ? autonomy : portrait) : false }, () => {
  const A = autonomy.mod
  const built = portrait.mod.assembleClips(FEATURES)
  const clipNames = new Set(Object.keys(built.clips))
  const noOwnClip = A.ACTIONS.filter((a) => !ACTION_TO_CLIP[a])
  for (const a of noOwnClip) {
    if (!clipNames.has(FALLBACK_CLIP)) {
      assert.fail(`动作 '${a}' 没有专属片段，连兜底 '${FALLBACK_CLIP}' 也不存在`)
    }
    console.warn(`⚠️ 素材缺口：动作 '${a}' 没有专属片段（当前兜底到 '${FALLBACK_CLIP}'）——见报告 C-01`)
  }
  assert.deepEqual([...noOwnClip].sort(), [...ASSET_GAPS].sort(),
    `素材缺口清单和实际缺口对不上：实际 ${noOwnClip.join(',')}，清单 ${ASSET_GAPS.join(',')}`)
})

// ═══════════ F. 确定性 ═══════════

test('F1 确定性：两次 assembleCharacter 字节完全一致', { skip: !portrait.ok && missing(portrait) }, () => {
  const a = portrait.mod.assembleCharacter(FEATURES)
  const b = portrait.mod.assembleCharacter(FEATURES)
  assert.deepEqual(Array.from(a), Array.from(b), 'assembleCharacter 必须是纯函数')
})

test('F2 确定性：两次 assembleClips 的帧序列完全一致', { skip: !portrait.ok && missing(portrait) }, () => {
  const a = portrait.mod.assembleClips(FEATURES)
  const b = portrait.mod.assembleClips(FEATURES)
  assert.deepEqual(Object.keys(a.clips), Object.keys(b.clips), '片段集合必须一致')
  for (const name of Object.keys(a.clips)) {
    assert.deepEqual(a.clips[name].frames, b.clips[name].frames, `${name} 的帧序列必须一致`)
  }
})

test('F3 确定性：同一随机种子的 brain 产出同一串动作', { skip: !autonomy.ok && missing(autonomy) }, () => {
  const A = autonomy.mod
  const run = () => {
    const brain = new A.AutonomyBrain({}, makeFakeClock(), mulberry32(42))
    const acts = []
    brain.subscribe((s) => acts.push(`${s.mode}:${s.action}`))
    for (let i = 0; i < 50; i++) brain.dispatch({ kind: 'idle-roll' })
    return acts
  }
  assert.deepEqual(run(), run(), '固定随机种子下 brain 的动作序列必须可复现')
})

test('F4 确定性：motion.paletteKey 对同一调色板稳定', { skip: !motionPalette.ok && missing(motionPalette) }, () => {
  const m = motionPalette.mod
  const p1 = m.normalizePalette()
  const p2 = m.normalizePalette()
  assert.equal(m.paletteKey(p1), m.paletteKey(p2), 'paletteKey 必须稳定')
})

test('F5 确定性：roam 同一随机种子走出的轨迹一致', { skip: !roam.ok && missing(roam) }, () => {
  const m = roam.mod
  const create = m.createRoamer || m.default
  const run = () => {
    const r = create({ random: mulberry32(5), bounds: { x: 0, y: 0, w: 800, h: 600 } })
    const pts = []
    for (let i = 0; i < 120; i++) {
      r.tick(16)
      const p = r.position
      pts.push(`${Math.round(p.x)},${Math.round(p.y)}`)
    }
    return pts
  }
  assert.deepEqual(run(), run(), '固定随机种子下 roam 的轨迹必须可复现')
})

// ═══════════ G. 跨模块接线契约：roam ↔ brain ↔ portrait ═══════════

test('G1 接线：roam 的 facing 词表与 brain 的 facing 词表能对上', { skip: !roam.ok || !autonomy.ok ? missing(!roam.ok ? roam : autonomy) : false }, () => {
  const R = roam.mod
  const A = autonomy.mod
  const roamFacings = Object.values(R.ROAM_FACING)
  const brainFacings = ['left', 'right']
  for (const f of brainFacings) {
    assert.ok(roamFacings.includes(f), `roam 的 ROAM_FACING 里缺 '${f}'（roam.js:65）`)
  }
  const extra = roamFacings.filter((f) => !brainFacings.includes(f))
  for (const f of extra) {
    console.warn(`⚠️ 朝向词表不齐：roam 有 '${f}'，brain 只有 left/right——见报告 C-04`)
  }
  assert.ok(extra.length === 0 || extra.includes('front'), `roam 多出来的朝向只有 front 是已知项，实际 ${extra.join(',')}`)
})

test('G2 接线：roam 的 walking 状态与 brain 的 walk 动作语义对应', { skip: !roam.ok || !autonomy.ok ? missing(!roam.ok ? roam : autonomy) : false }, () => {
  const R = roam.mod
  const A = autonomy.mod
  assert.ok(R.ROAM_STATE.WALKING, 'roam 必须有 WALKING 状态')
  assert.ok(A.ACTIONS.includes('walk'), 'brain 必须有 walk 动作')
  assert.notEqual(R.ROAM_STATE.WALKING, 'walk', 'roam 用的是 walking、brain 用的是 walk，命名不一致——见报告 C-01')
})

test('G3 接线：brain 的 walk 动画时长不超过 roam 最长的一趟路', { skip: !roam.ok || !autonomy.ok ? missing(!roam.ok ? roam : autonomy) : false }, () => {
  const R = roam.mod
  const A = autonomy.mod
  const params = R.DEFAULT_ROAM_PARAMS
  assert.ok(params, 'roam 必须导出 DEFAULT_ROAM_PARAMS')
  const brainWalk = A.ACTION_DURATION_MS.walk * 2 // IDLE_POOL 里 walk.loops = 2
  assert.ok(brainWalk <= params.walkMaxMs,
    `brain 的 walk 动画 ${brainWalk}ms 必须 <= roam 最长一趟 ${params.walkMaxMs}ms，否则窗口还在走精灵已经停了——见报告 C-05`)
  if (brainWalk < params.walkMinMs) {
    console.warn(`⚠️ 时长不齐：brain walk 动画 ${brainWalk}ms < roam 最短一趟 ${params.walkMinMs}ms——见报告 C-05`)
  }
})

test('G4 接线：motion 的默认色板与 portrait 用的 ramps.json 同色', { skip: !motionPalette.ok && missing(motionPalette) }, async () => {
  const m = motionPalette.mod
  const { readFileSync } = await import('node:fs')
  const { fileURLToPath } = await import('node:url')
  const base = fileURLToPath(new URL('../assets/pixelpack/', import.meta.url))
  const ramps = JSON.parse(readFileSync(base + 'assets/palette/ramps.json', 'utf8'))
  // ramps.json 是暗→亮，motion 的 DEFAULT_PALETTE 是亮→暗，顺序相反但同色。
  assert.deepEqual(m.DEFAULT_PALETTE.skin, [...ramps.skin_tan].reverse(), 'motion/palette.js:88 skin 色板应与 ramps.json skin_tan 同色')
  assert.deepEqual(m.DEFAULT_PALETTE.hair, [...ramps.hair_brown].reverse(), 'motion/palette.js:88 hair 色板应与 ramps.json hair_brown 同色')
  assert.deepEqual(m.DEFAULT_PALETTE.cloth, [...ramps.cloth_blue].reverse(), 'motion/palette.js:88 cloth 色板应与 ramps.json cloth_blue 同色')
})

// ═══════════ H. 接线前置检查：渲染层怎么拿到片段 ═══════════

test('H1 接线：客户端 pickPixelClip 引用的片段名必须真实存在', async () => {
  const { readFileSync } = await import('node:fs')
  const { fileURLToPath } = await import('node:url')
  const client = readFileSync(fileURLToPath(new URL('../client.js', import.meta.url)), 'utf8')
  const start = client.indexOf('function pickPixelClip')
  assert.ok(start >= 0, 'client.js 应该能找到 pickPixelClip')
  const line = client.slice(0, start).split('\n').length
  // 不能用 `[\s\S]{0,800}?\n\s*\}` —— 那会截到内层 if 的 }。
  // 用大括号计数找函数真正的闭合括号。
  let depth = 0
  let body = ''
  let ended = false
  for (let i = client.indexOf('{', start); i < client.length; i++) {
    const ch = client[i]
    if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) { body = client.slice(start, i + 1); ended = true; break }
    }
  }
  assert.ok(ended, `client.js:${line} pickPixelClip 函数体不完整`)
  // 只取代码里真实检查的片段名（`hasPixelClip(all, 'xxx_down')`），
  // 不取注释里的举例（'wave_down' 之类只是文档，不是依赖）。
  const referenced = [...body.matchAll(/hasPixelClip\(all,\s*'([a-z_]+_down)'\)/g)].map((x) => x[1])
  assert.ok(referenced.length > 0, `client.js:${line} pickPixelClip 里应该引用到片段名`)
  const built = portrait.mod.assembleClips(FEATURES)
  const clipNames = new Set(Object.keys(built.clips))
  for (const name of referenced) {
    assert.ok(clipNames.has(name),
      `client.js:${line} pickPixelClip 引用的片段 '${name}' 在 assembleClips 的产物里不存在`)
  }
  if (!/live\??\.action/.test(body)) {
    console.warn(`⚠️ client.js:${line} pickPixelClip 没读 brain 快照的 action——见报告 C-09`)
  }
})
