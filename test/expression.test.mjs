/**
 * expression 模块单元测试（node:test）。
 *
 * 覆盖四类契约：
 *   1. viseme：音素/字母/CJK/文本 → 口型，几何与混合；
 *   2. AU → 参数：AU12↑嘴角上扬、AU15↑嘴角下撇，23 个键钳制到 PARAM_RANGES；
 *   3. detectFace 三条降级路径（瞳孔 → 墨色启发 → 默认锚点）；
 *   4. 透明叠加层：只有脸部像素 alpha>0，非脸部区 alpha=0，且底图不被改动。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { decodePng } from '../src/core/png.js'
import { assembleClips, EYE_PUPIL } from '../src/core/portrait.js'
import {
  VISEMES, VISEME_NAMES, VISEME_SHAPES, VISEME_PIXELS,
  visemeShape, visemePixels, mixVisemes, phonemeToViseme, textToVisemes,
  smoothOpen, floorClosures,
  EXPRESSION_NAMES, PARAM_RANGES, AU_LIST, AU_NAMES,
  emotionToAU, auToParams, solveExpression, moodExpression, ExpressionMachine,
  detectFace, renderExpression, renderViseme, composeFrame, FACE_SIZE,
  renderExpressionOverlay, renderVisemeOverlay, composeOverlay,
} from '../src/core/expression/index.js'

const FEATURES = {
  skin: 'skin_tan', hairStyle: 'short', hairColor: 'hair_brown',
  gender: 'male', torso: 'shirt', legs: 'pants',
}
const frameRgba = () => {
  const clip = assembleClips(FEATURES).clips.idle_down
  return decodePng(Buffer.from(clip.frames[0], 'base64')).rgba
}
const opaquePixels = (rgba) => {
  const out = []
  for (let i = 3; i < rgba.length; i += 4) {
    if (rgba[i] !== 0) out.push({ x: (i / 4) % 32, y: Math.floor(i / 4 / 32) })
  }
  return out
}
const changedPixels = (a, b) => {
  const out = []
  for (let i = 0; i < a.length; i += 4) {
    if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2] || a[i + 3] !== b[i + 3]) {
      out.push({ x: (i / 4) % 32, y: Math.floor(i / 4 / 32) })
    }
  }
  return out
}

// ════════ 1. viseme 映射 ════════

test('index.js 导出全部约定符号', () => {
  for (const [name, v] of Object.entries({
    VISEMES, VISEME_NAMES, VISEME_SHAPES, VISEME_PIXELS,
    visemeShape, visemePixels, mixVisemes, phonemeToViseme, textToVisemes,
    smoothOpen, floorClosures,
    EXPRESSION_NAMES, PARAM_RANGES, AU_LIST, AU_NAMES,
    emotionToAU, auToParams, solveExpression, moodExpression, ExpressionMachine,
    detectFace, renderExpression, renderViseme, composeFrame, FACE_SIZE,
    renderExpressionOverlay, renderVisemeOverlay, composeOverlay,
  })) {
    assert.ok(v !== undefined, `${name} 必须有导出值`)
  }
  assert.equal(FACE_SIZE, 32)
  assert.equal(VISEMES.length, 15)
  assert.deepEqual(VISEME_NAMES, VISEMES)
})

test('phonemeToViseme：英文音标 + 声母/韵母都收口到 15 口型', () => {
  const cases = [
    ['AA', 'aa'], ['ih', 'ih'], ['B', 'PP'], ['P', 'PP'], ['M', 'PP'],
    ['F', 'FF'], ['V', 'FF'], ['SH', 'CH'], ['ZH', 'CH'], ['S', 'SS'],
    ['R', 'RR'], ['K', 'kk'], ['OW', 'ou'], ['zzz', 'sil'], ['', 'sil'],
  ]
  for (const [input, want] of cases) {
    assert.equal(phonemeToViseme(input), want, `phonemeToViseme(${input})`)
  }
})

test('visemeShape / visemePixels / mixVisemes 保持几何不变量', () => {
  assert.deepEqual(visemeShape('sil'), {
    open: 0, wide: 0, round: 0, teeth: 0, press: 0, bite: 0,
  })
  assert.deepEqual(visemeShape('不存在的口型'), visemeShape('sil'))
  const aa = visemePixels('aa')
  assert.ok(aa.width >= 2 && aa.height >= 1 && aa.open > 0.8)
  assert.equal(visemePixels('ou').round > visemePixels('aa').round, true)
  const mix = mixVisemes({ aa: 1, ou: 1 })
  assert.ok(mix.round > 0 && mix.round < 1, `混合 round=${mix.round}`)
  assert.deepEqual(mixVisemes(null), mixVisemes({}))
})

test('textToVisemes：中英混排产出连续时间轴', () => {
  const { segments, duration } = textToVisemes('你好 hello', { rate: 10 })
  assert.ok(segments.length >= 5, `段数=${segments.length}`)
  assert.ok(duration > 0)
  for (const s of segments) {
    assert.ok(VISEMES.includes(s.viseme), `未知口型 ${s.viseme}`)
    assert.ok(s.end > s.start)
  }
  assert.equal(textToVisemes('').segments.length, 0)
})

test('smoothOpen / floorClosures：闭口快于张口、闭口有下限', () => {
  const opened = smoothOpen(0, 1, 16)
  const closed = smoothOpen(1, 0, 16)
  assert.ok(opened > 0 && opened < 1)
  assert.ok(closed > 0 && closed < 1)
  assert.ok(closed < 1 - opened, '闭口时间常数更短，剩下的应更少')
  // rate 是秒制缩放系数（1 = 秒），floor = CLOSURE_FLOOR_S * rate = 0.06s
  const input = [['PP', 0, 0.01], ['aa', 0.01, 0.2]]
  const segs = floorClosures(input, 1)
  assert.deepEqual(input, [['PP', 0, 0.01], ['aa', 0.01, 0.2]], 'floorClosures 不改入参')
  assert.equal(segs.length, 2)
  assert.ok(segs[0][2] - segs[0][1] >= 0.06 - 1e-9, `闭口时长=${segs[0][2] - segs[0][1]}`)
})

// ════════ 2. AU → 参数 / 23 键钳制 ════════

test('AU_LIST 是 18 个 FACS AU，EXPRESSION_NAMES 是 6 档 mood', () => {
  assert.equal(AU_LIST.length, 18)
  assert.deepEqual(AU_NAMES, AU_LIST)
  assert.deepEqual([...EXPRESSION_NAMES], ['neutral', 'happy', 'excited', 'down', 'tired', 'hurt'])
  assert.equal(Object.keys(PARAM_RANGES).length, 23)
})

test('emotionToAU：valence 单调、hurt 拉高 AU15', () => {
  const pos = emotionToAU({ valence: 1 })
  const neg = emotionToAU({ valence: -1 })
  assert.ok(pos.AU12 > neg.AU12, `AU12: ${pos.AU12} vs ${neg.AU12}`)
  assert.ok(neg.AU15 > pos.AU15, `AU15: ${neg.AU15} vs ${pos.AU15}`)
  assert.ok(emotionToAU({ hurt: 1 }).AU15 > emotionToAU({}).AU15)
})

test('auToParams：AU12 抬嘴角、AU15 压嘴角、AU45 闭眼', () => {
  const base = auToParams({})
  const smile = auToParams({ AU12: 1 })
  const frown = auToParams({ AU15: 1 })
  assert.ok(smile.mouthCorner > base.mouthCorner)
  assert.ok(frown.mouthCorner < base.mouthCorner)
  assert.ok(auToParams({ AU45: 1 }).eyeOpen < base.eyeOpen)
  assert.ok(auToParams({ AU26: 1 }).mouthOpen > base.mouthOpen)
})

test('solveExpression：23 个参数键全部落在 PARAM_RANGES 内', () => {
  const wild = {
    mood: 'hurt', axes: { valence: -99, arousal: 99, hurt: 99 },
    viseme: 'aa', level: 2,
  }
  const p = solveExpression(wild)
  for (const [key, [lo, hi]] of Object.entries(PARAM_RANGES)) {
    assert.ok(p[key] >= lo && p[key] <= hi, `${key}=${p[key]} 越出 [${lo},${hi}]`)
  }
  // 直接从 clampParams 之外再喂越界 AU，也必须钳住
  const p2 = solveExpression({ au: { AU6: 99, AU26: 99, AU12: -99 } })
  for (const [key, [lo, hi]] of Object.entries(PARAM_RANGES)) {
    assert.ok(p2[key] >= lo && p2[key] <= hi, `${key}=${p2[key]} 越出 [${lo},${hi}]`)
  }
})

test('solveExpression：字符串口型真的改变嘴形（不再被静默丢掉）', () => {
  const plain = solveExpression({ mood: 'neutral' })
  const talking = solveExpression({ mood: 'neutral', viseme: 'aa' })
  assert.ok(talking.mouthOpen > plain.mouthOpen)
  assert.ok(talking.viseme && talking.viseme.height >= 1)
})

test('六种 mood 参数互不相同，ExpressionMachine 能平滑推进', () => {
  const seen = new Set()
  for (const mood of EXPRESSION_NAMES) {
    const p = moodExpression(mood)
    seen.add(JSON.stringify(p))
  }
  assert.equal(seen.size, 6)
  const m = new ExpressionMachine({ mood: 'happy' })
  m.setMood('hurt').setViseme('aa').update(16)
  assert.ok(m.params.mouthCorner < 0.5)
  for (const [key, [lo, hi]] of Object.entries(PARAM_RANGES)) {
    assert.ok(m.params[key] >= lo && m.params[key] <= hi, `${key}=${m.params[key]} 越界`)
  }
})

// ════════ 3. detectFace 三条降级路径 ════════

test('detectFace 路径 1：瞳孔色块命中，confidence=1', () => {
  const d = detectFace(frameRgba())
  assert.equal(d.method, 'pupil')
  assert.equal(d.confidence, 1)
  assert.equal(d.eyes.length, 2)
  assert.ok(d.eyeSep > 2 && d.faceCenterX > 0)
  assert.ok(d.eyeTop >= 0 && d.eyeBottom >= d.eyeTop)
  assert.ok(d.skin.length === 3 && d.ink.length === 3)
  for (const key of ['eyes', 'eyeSep', 'faceCenterX', 'eyeTop', 'eyeBottom', 'face', 'skin', 'ink', 'head', 'confidence']) {
    assert.ok(key in d, `detectFace 缺字段 ${key}`)
  }
})

test('detectFace 路径 2：瞳孔被盖掉后走墨色启发式', () => {
  const rgba = frameRgba()
  for (let i = 0; i < rgba.length; i += 4) {
    if (rgba[i] === EYE_PUPIL[0] && rgba[i + 1] === EYE_PUPIL[1] && rgba[i + 2] === EYE_PUPIL[2]) {
      rgba[i] = 181; rgba[i + 1] = 118; rgba[i + 2] = 80
    }
  }
  const d = detectFace(rgba)
  assert.equal(d.method, 'ink-heuristic')
  assert.equal(d.confidence, 0.6)
  assert.equal(d.eyes.length, 2)
})

test('detectFace 路径 3：全透明帧回落到默认锚点', () => {
  const d = detectFace(new Uint8Array(32 * 32 * 4))
  assert.equal(d.method, 'default')
  assert.equal(d.confidence, 0)
  assert.deepEqual(d.eyes, [
    { x: 12, y: 10, w: 2, h: 2 }, { x: 17, y: 10, w: 2, h: 2 },
  ])
})

// ════════ 4. 渲染与透明叠加层 ════════

test('renderExpression / renderViseme / composeFrame 不改原图、保持 4096 字节', () => {
  const rgba = frameRgba()
  const before = Uint8Array.from(rgba)
  const a = renderExpression(rgba, moodExpression('happy'))
  const b = renderViseme(rgba, 'aa')
  const c = composeFrame(rgba, { mood: 'hurt', viseme: 'ou', t: 0.1 })
  assert.deepEqual(rgba, before, '三个渲染入口都不能就地改原图')
  for (const out of [a, b, c]) {
    assert.equal(out.length, 32 * 32 * 4)
    assert.ok(changedPixels(out, rgba).length > 0, '必须真的画了东西')
  }
})

test('叠加层：只有脸部像素 alpha>0，非脸部区 alpha=0', () => {
  const rgba = frameRgba()
  const d = detectFace(rgba)
  const top = Math.max(0, d.eyeTop - 3)
  const bottom = Math.min(31, d.eyeBottom + 6)
  const layers = [
    renderExpressionOverlay(rgba, moodExpression('happy')),
    renderVisemeOverlay(rgba, 'aa'),
    composeOverlay({ mood: 'hurt', viseme: 'ou', base: rgba }),
  ]
  for (const layer of layers) {
    assert.equal(layer.length, 32 * 32 * 4)
    const pts = opaquePixels(layer)
    assert.ok(pts.length > 0, '叠加层不能全透明')
    assert.ok(pts.length < 32 * 32 * 0.15, `叠加层覆盖 ${pts.length} 像素，超出脸部范围`)
    for (const { x, y } of pts) {
      assert.ok(x >= d.face.x - 2 && x <= d.face.x + d.face.w + 2,
        `(${x},${y}) 落在脸部横向范围外`)
      assert.ok(y >= top && y <= bottom,
        `(${x},${y}) 落在脸部纵向范围 ${top}..${bottom} 外`)
    }
  }
})

test('叠加层：无底色时也能用默认锚点生成贴纸', () => {
  const layer = composeOverlay({ mood: 'happy', viseme: 'aa' })
  const pts = opaquePixels(layer)
  assert.ok(pts.length > 0)
  for (const { y } of pts) assert.ok(y >= 7 && y <= 17, `y=${y} 越出默认脸带`)
})
