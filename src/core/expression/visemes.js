/**
 * visemes.js — 口型（viseme）集合、像素级嘴型参数与文本→口型时间轴。
 *
 * 纯 ESM、零 DOM、零依赖，可被 Node 直接 import。
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * 出处与许可（详见 ./provenance.js）
 *
 * 1) Oculus 15 口型集合与连续形参（open / wide / round / teeth / press / bite）
 *    —— 抄自 xkazm04/athena-portable (Apache-2.0)
 *       https://github.com/xkazm04/athena-portable
 *       - apps/desktop/src/avatar/visemes.ts   → VISEME_SHAPES / VOWELS / CLOSURES
 *                                                OPEN_TAU_MS / CLOSE_TAU_MS
 *                                                SPEECH_LEVEL / CLOSURE_FLOOR_S
 *                                                FRAME_FLOOR_S / mouthTarget / smoothOpen
 *       - spikes/avatar/web/src/visemes.js     → SHAPES / shapeFrom
 *    Apache-2.0 允许商用与再分发，保留本声明即可。
 *
 * 2) 像素级嘴型表 VISEME_PIXELS、Phoneme→viseme 映射、文本→口型时间轴、
 *    汉字→声母/韵母 viseme 表
 *    —— 本仓库自写（思路借鉴 https://github.com/morettt/my-neuro (MIT) 的
 *       facs-mapper.js "把表情量映射到一组可驱动参数" 的做法，以及
 *       https://github.com/mozillazg/pinyin-data (MIT) 的汉字拼音数据）。
 * ─────────────────────────────────────────────────────────────────────────────
 */

import { CJK_KEYS, CJK_CODES } from './cjk-visemes.js'

/** Oculus 15 口型顺序（与 athena-portable 一致）。 */
export const VISEMES = Object.freeze([
  'sil', 'PP', 'FF', 'TH', 'DD', 'kk', 'CH', 'SS', 'nn', 'RR', 'aa', 'E', 'ih', 'oh', 'ou',
])

/** 给 manifest / 能力清单用的名字清单（与 VISEMES 同序）。 */
export const VISEME_NAMES = VISEMES

/** 供 manifest 直接取用的"口型 → 中文名"说明。 */
export const VISEME_LABELS = Object.freeze({
  sil: '静默/闭口',
  PP: '双唇闭合 (b p m)',
  FF: '下唇咬上齿 (f v)',
  TH: '舌尖齿间 (th)',
  DD: '舌尖齿龈 (d t)',
  kk: '舌根软腭 (g k h)',
  CH: '舌面硬腭送气 (ch j sh zh)',
  SS: '齿间摩擦 (s z)',
  nn: '鼻音边音 (n l)',
  RR: '卷舌颤音 (r)',
  aa: '开元音 (a)',
  E: '中元音 (e ɤ)',
  ih: '闭前元音 (i)',
  oh: '圆唇后元音 (o)',
  ou: '合口圆唇 (u ü)',
})

/**
 * 连续形参表（抄自 athena-portale Apache-2.0，见文件头出处 1）。
 * open: 开口 0..1  wide: 嘴角外扩(+) / 内收(-)  round: 撮唇 0..1
 * teeth: 上齿可见 0..1  press: 双唇紧闭 0..1  bite: 下唇被上齿咬住 0..1
 */
export const VISEME_SHAPES = Object.freeze({
  sil: { open: 0.0, wide: 0.0, round: 0.0, teeth: 0.0, press: 0.0, bite: 0 },
  PP: { open: 0.0, wide: -0.05, round: 0.05, teeth: 0.0, press: 1.0, bite: 0 },
  FF: { open: 0.12, wide: 0.1, round: 0.0, teeth: 0.9, press: 0.0, bite: 1 },
  TH: { open: 0.2, wide: 0.1, round: 0.0, teeth: 0.8, press: 0.0, bite: 0.2 },
  DD: { open: 0.28, wide: 0.12, round: 0.0, teeth: 0.6, press: 0.0, bite: 0 },
  kk: { open: 0.33, wide: 0.05, round: 0.05, teeth: 0.45, press: 0.0, bite: 0 },
  CH: { open: 0.26, wide: -0.15, round: 0.45, teeth: 0.8, press: 0.0, bite: 0 },
  SS: { open: 0.14, wide: 0.3, round: 0.0, teeth: 1.0, press: 0.0, bite: 0 },
  nn: { open: 0.2, wide: 0.08, round: 0.0, teeth: 0.5, press: 0.0, bite: 0 },
  RR: { open: 0.24, wide: -0.12, round: 0.55, teeth: 0.4, press: 0.0, bite: 0 },
  aa: { open: 0.9, wide: 0.12, round: 0.0, teeth: 0.55, press: 0.0, bite: 0 },
  E: { open: 0.55, wide: 0.38, round: 0.0, teeth: 0.75, press: 0.0, bite: 0 },
  ih: { open: 0.38, wide: 0.3, round: 0.0, teeth: 0.7, press: 0.0, bite: 0 },
  oh: { open: 0.62, wide: -0.25, round: 0.75, teeth: 0.3, press: 0.0, bite: 0 },
  ou: { open: 0.32, wide: -0.42, round: 1.0, teeth: 0.15, press: 0.0, bite: 0 },
})

/**
 * 像素级嘴型表（本仓库自写）。
 * width : 嘴宽系数（乘以"嘴基准宽"，基准宽默认取两眼间距）
 * height: 嘴高（像素行数，1 = 只有一条线）
 * corner: 嘴角上扬角度，-1..1（负 = 嘴角下撇）
 * teeth : 是否露出上齿
 * round : 撮唇程度 0..1（影响上下两行的内缩）
 * open  : 颌部开合 0..1（与 VISEME_SHAPES.open 对齐，用于平滑）
 */
export const VISEME_PIXELS = Object.freeze({
  sil: { width: 1.00, height: 1, corner: 0.00, teeth: 0, round: 0.00, open: 0.00 },
  PP: { width: 0.95, height: 1, corner: 0.00, teeth: 0, round: 0.10, open: 0.00 },
  FF: { width: 1.05, height: 2, corner: 0.05, teeth: 1, round: 0.00, open: 0.12 },
  TH: { width: 1.00, height: 2, corner: 0.00, teeth: 1, round: 0.00, open: 0.20 },
  DD: { width: 1.00, height: 2, corner: 0.00, teeth: 1, round: 0.00, open: 0.28 },
  kk: { width: 1.05, height: 2, corner: 0.00, teeth: 1, round: 0.05, open: 0.33 },
  CH: { width: 0.80, height: 3, corner: 0.00, teeth: 0, round: 0.45, open: 0.26 },
  SS: { width: 1.35, height: 2, corner: 0.10, teeth: 1, round: 0.00, open: 0.14 },
  nn: { width: 0.85, height: 2, corner: 0.00, teeth: 0, round: 0.25, open: 0.20 },
  RR: { width: 0.70, height: 3, corner: 0.00, teeth: 0, round: 0.55, open: 0.24 },
  aa: { width: 1.15, height: 4, corner: 0.10, teeth: 1, round: 0.05, open: 0.90 },
  E: { width: 1.40, height: 3, corner: 0.15, teeth: 1, round: 0.00, open: 0.55 },
  ih: { width: 1.55, height: 2, corner: 0.20, teeth: 1, round: 0.00, open: 0.38 },
  oh: { width: 0.75, height: 4, corner: 0.00, teeth: 0, round: 0.75, open: 0.62 },
  ou: { width: 0.55, height: 3, corner: 0.00, teeth: 0, round: 1.00, open: 0.32 },
})

/** 元音口型（重读音节一般落在这些上）。 */
export const VOWELS = Object.freeze(new Set(['aa', 'E', 'ih', 'oh', 'ou']))

/** 闭口型（PP 双唇闭合 / FF 唇齿闭合）——看到这两个才像在说话。 */
export const CLOSURES = Object.freeze(new Set(['PP', 'FF']))

/** 说话时形参张到满值的响度。 */
export const SPEECH_LEVEL = 0.7
/** 开口跟随的时间常数（毫秒）。 */
export const OPEN_TAU_MS = 22
/** 闭口跟随的时间常数（毫秒）——闭得比张开快，闭口才看得出来。 */
export const CLOSE_TAU_MS = 12
/** 闭口型至少保持多久（秒）。 */
export const CLOSURE_FLOOR_S = 0.06
/** 相邻段至少保留一帧（秒）。 */
export const FRAME_FLOOR_S = 1 / 60

/**
 * ARPAbet 音素 → viseme。
 * SH/ZH 归入 CH（舌面硬腭），S/Z 归入 SS（齿间），Y 归入 ih（舌面），W 归入 ou（圆唇）。
 */
export const PHONEME_TO_VISEME = Object.freeze({
  AA: 'aa', AE: 'E', AH: 'aa', AO: 'oh', AW: 'ou', AY: 'ih', EH: 'E', ER: 'E',
  EY: 'E', IH: 'ih', IY: 'ih', OW: 'ou', OY: 'ou', UH: 'ou', UW: 'ou',
  AX: 'aa', AXR: 'E',
  B: 'PP', P: 'PP', M: 'PP', F: 'FF', V: 'FF', TH: 'TH', DH: 'TH', D: 'DD',
  T: 'DD', N: 'nn', L: 'nn', S: 'SS', Z: 'SS', SH: 'CH', ZH: 'CH', CH: 'CH',
  JH: 'CH', R: 'RR', G: 'kk', K: 'kk', Q: 'kk', NG: 'kk', HH: 'kk',
  Y: 'ih', W: 'ou',
})

/** 拉丁字母 → viseme（没有音素化器时的兜底；'th' 双字母优先匹配）。 */
export const LETTER_TO_VISEME = Object.freeze({
  a: 'aa', e: 'E', i: 'ih', o: 'oh', u: 'ou', y: 'ih',
  b: 'PP', p: 'PP', m: 'PP', f: 'FF', v: 'FF', w: 'ou', r: 'RR', l: 'nn',
  n: 'nn', c: 'kk', g: 'kk', k: 'kk', q: 'kk', x: 'kk', h: 'kk',
  s: 'SS', z: 'SS', j: 'CH', t: 'DD', d: 'DD',
})

const DIGIT_TO_VISEME = Object.freeze({
  0: 'oh', 1: 'ih', 2: 'E', 3: 'E', 4: 'aa', 5: 'aa', 6: 'SS', 7: 'ou',
  8: 'aa', 9: 'nn',
})

// ── 汉字表（懒加载，避免每次 import 都建 Map） ────────────────────────────────
let cjkMap = null
/** 汉字 → { onset, rime }（viseme 名）。取不到返回 null。 */
export function cjkViseme(ch) {
  if (!cjkMap) {
    cjkMap = new Map()
    for (let i = 0; i < CJK_KEYS.length; i++) {
      const code = CJK_CODES.charCodeAt(i) - 0x2000
      cjkMap.set(CJK_KEYS[i], { onset: VISEMES[(code / 16) | 0], rime: VISEMES[code % 16] })
    }
  }
  const hit = cjkMap.get(ch)
  return hit ? { onset: hit.onset, rime: hit.rime } : null
}

/** 表内覆盖的汉字数（给 manifest / 自检用）。 */
export function cjkCoverage() {
  return CJK_KEYS.length
}

// ── 工具 ──────────────────────────────────────────────────────────────────────
function clamp(x, lo, hi) {
  if (!Number.isFinite(x)) return lo
  return x < lo ? lo : x > hi ? hi : x
}

function clamp01(x) {
  return Number.isFinite(x) ? (x < 0 ? 0 : x > 1 ? 1 : x) : 0
}

/** 口型名 → 连续形参（副本，可安全改）。 */
export function visemeShape(viseme) {
  const s = VISEME_SHAPES[viseme]
  if (!s) return { open: 0, wide: 0, round: 0, teeth: 0, press: 0, bite: 0 }
  return { ...s }
}

/**
 * 口型 → 像素级嘴型几何。
 * @param {string} viseme
 * @param {{baseWidth?:number, maxWidth?:number, maxHeight?:number}} [opts]
 * @returns {{width:number, height:number, corner:number, teeth:number, round:number, open:number}}
 */
export function visemePixels(viseme, opts = {}) {
  const p = VISEME_PIXELS[viseme] || VISEME_PIXELS.sil
  const baseWidth = Math.max(2, Math.round(opts.baseWidth ?? 5))
  const maxWidth = Math.max(2, Math.round(opts.maxWidth ?? baseWidth * 2))
  const maxHeight = Math.max(1, Math.round(opts.maxHeight ?? 5))
  const width = clamp(Math.round(baseWidth * p.width), 2, maxWidth)
  const height = clamp(p.height, 1, maxHeight)
  return {
    width,
    height,
    corner: clamp(p.corner, -1, 1),
    teeth: p.teeth ? 1 : 0,
    round: clamp(p.round, 0, 1),
    open: clamp01(p.open),
  }
}

/**
 * 按权重混合多个口型（用于两段口型之间插值）。
 * @param {Record<string, number>} weights
 * @returns {{width:number, height:number, corner:number, teeth:number, round:number, open:number}}
 */
export function mixVisemes(weights) {
  const out = { width: 1, height: 1, corner: 0, teeth: 0, round: 0, open: 0 }
  let sum = 0
  if (!weights) return out
  for (const key of Object.keys(weights)) {
    const w = weights[key]
    if (!Number.isFinite(w) || w <= 0) continue
    const p = VISEME_PIXELS[key]
    if (!p) continue
    sum += w
    out.width += w * p.width
    out.height += w * p.height
    out.corner += w * p.corner
    out.teeth += w * p.teeth
    out.round += w * p.round
    out.open += w * (VISEME_SHAPES[key] ? VISEME_SHAPES[key].open : 0)
  }
  if (sum > 0) {
    out.width /= sum
    out.height /= sum
    out.corner /= sum
    out.teeth /= sum
    out.round /= sum
    out.open /= sum
  }
  return out
}

/** 音素 → viseme。接受 ARPAbet（大小写不敏感）。 */
export function phonemeToViseme(phoneme) {
  if (typeof phoneme !== 'string' || !phoneme) return 'sil'
  const key = phoneme.trim().toUpperCase()
  return PHONEME_TO_VISEME[key] || 'sil'
}

/**
 * 口型张嘴程度目标值（抄自 athena-portable Apache-2.0 的 mouthTarget，参数语义一致）。
 * @param {string|null} viseme
 * @param {number} level 0..1 响度
 */
export function mouthTarget(viseme, level) {
  const lv = clamp01(level)
  if (viseme !== null && viseme !== undefined && VISEME_SHAPES[viseme]) {
    return clamp01(VISEME_SHAPES[viseme].open * (0.6 + 0.55 * Math.min(1.2, lv / SPEECH_LEVEL)))
  }
  return clamp01((lv - 0.2) / 0.6)
}

/**
 * 颌部惯性平滑（一阶滞后）。抄自 athena-portable Apache-2.0 的 smoothOpen。
 * @param {number} previous
 * @param {number} target
 * @param {number} dtMs
 */
export function smoothOpen(previous, target, dtMs) {
  if (!(dtMs > 0)) return previous
  const tau = target < previous ? CLOSE_TAU_MS : OPEN_TAU_MS
  return previous + (target - previous) * (1 - Math.exp(-Math.min(dtMs, 250) / tau))
}

/**
 * 给闭口型补足最短保持时间（从邻居借时间）。抄自 athena-portable Apache-2.0 的 floorClosures。
 * @param {Array<[string, number, number]>} segments [viseme, start, end]（秒）
 * @param {number} rate 采样率
 * @returns {Array<[string, number, number]>} 新数组
 */
export function floorClosures(segments, rate) {
  const out = segments.map(([v, a, b]) => [v, a, b])
  const floor = CLOSURE_FLOOR_S * rate
  const spare = (s) =>
    s ? Math.max(0, s[2] - s[1] - (CLOSURES.has(s[0]) ? floor : FRAME_FLOOR_S * rate)) : 0
  out.forEach((seg, i) => {
    const need = floor - (seg[2] - seg[1])
    if (!CLOSURES.has(seg[0]) || need <= 0) return
    const prev = i > 0 && out[i - 1][2] === seg[1] ? out[i - 1] : null
    const next = i + 1 < out.length && out[i + 1][1] === seg[2] ? out[i + 1] : null
    let before = Math.min(spare(prev), need / 2)
    const after = Math.min(spare(next), need - before)
    before = Math.min(spare(prev), need - after)
    if (prev) prev[2] = seg[1] = seg[1] - before
    if (next) next[1] = seg[2] = seg[2] + after
  })
  return out
}

// ── 文本 → 口型时间轴 ─────────────────────────────────────────────────────────

const PUNCT = /[\s　-〿＀-･!-/:-@[-`{-~]/

function isPunct(ch) {
  return PUNCT.test(ch)
}

/**
 * 文本 → 口型片段序列（不含时间）。
 * @param {string} text
 * @returns {Array<{viseme:string, text:string, index:number, kind:string}>}
 *   kind: 'cjk' | 'letter' | 'digit' | 'sil'
 */
export function textToVisemeUnits(text) {
  const units = []
  const s = typeof text === 'string' ? text : ''
  let i = 0
  while (i < s.length) {
    const cp = s.codePointAt(i)
    const ch = String.fromCodePoint(cp)
    const size = ch.length
    const idx = i
    i += size
    if (ch === '\n' || ch === '\r') {
      units.push({ viseme: 'sil', text: ch, index: idx, kind: 'sil' })
      continue
    }
    if (/\s/.test(ch)) {
      units.push({ viseme: 'sil', text: ch, index: idx, kind: 'sil' })
      continue
    }
    if (isPunct(ch)) {
      units.push({ viseme: 'sil', text: ch, index: idx, kind: 'sil' })
      continue
    }
    const cjk = cjkViseme(ch)
    if (cjk) {
      if (cjk.onset !== 'sil') {
        units.push({ viseme: cjk.onset, text: ch, index: idx, kind: 'cjk' })
      }
      units.push({ viseme: cjk.rime, text: ch, index: idx, kind: 'cjk' })
      continue
    }
    if (DIGIT_TO_VISEME[ch]) {
      units.push({ viseme: DIGIT_TO_VISEME[ch], text: ch, index: idx, kind: 'digit' })
      continue
    }
    const lower = ch.toLowerCase()
    if (LETTER_TO_VISEME[lower]) {
      units.push({ viseme: LETTER_TO_VISEME[lower], text: ch, index: idx, kind: 'letter' })
      continue
    }
    units.push({ viseme: 'sil', text: ch, index: idx, kind: 'sil' })
  }
  return units
}

/**
 * 文本 → 带时间轴的口型序列。
 *
 * @param {string} text
 * @param {{rate?:number, start?:number, gapScale?:number}} [opts]
 *   rate: 音节/秒，默认 11。CJK 一个字算一个音节。
 * @returns {{segments:Array<{viseme:string,start:number,end:number,text:string,index:number,kind:string}>, duration:number}}
 *   时间单位秒。
 */
export function textToVisemes(text, opts = {}) {
  const rate = Number.isFinite(opts.rate) && opts.rate > 0 ? opts.rate : 11
  const start = Number.isFinite(opts.start) ? opts.start : 0
  const gapScale = Number.isFinite(opts.gapScale) ? opts.gapScale : 1
  const units = textToVisemeUnits(text)
  const syllable = 1 / rate
  const segments = []
  let t = start
  for (const u of units) {
    let dur
    switch (u.kind) {
      case 'cjk':
        dur = u.viseme === 'sil' ? syllable : syllable * 0.5
        break
      case 'letter':
        dur = syllable * 0.45
        break
      case 'digit':
        dur = syllable * 0.5
        break
      default:
        dur = syllable * 0.35 * gapScale
        break
    }
    segments.push({
      viseme: u.viseme,
      start: t,
      end: t + dur,
      text: u.text,
      index: u.index,
      kind: u.kind,
    })
    t += dur
  }
  return { segments, duration: Math.max(0, t - start) }
}

/**
 * 取时间点 t（秒）上的口型权重表（相邻口型之间做线性过渡）。
 * @param {Array<{viseme:string,start:number,end:number}>} segments
 * @param {number} t
 * @returns {Record<string, number>}
 */
export function visemesAt(segments, t) {
  const weights = {}
  if (!segments || !segments.length) return weights
  for (const s of segments) {
    if (t < s.start || t > s.end) continue
    const span = Math.max(1e-6, s.end - s.start)
    const w = 1 - Math.abs((t - (s.start + s.end) / 2) / (span / 2))
    const v = clamp01(w)
    if (v <= 0) continue
    weights[s.viseme] = (weights[s.viseme] || 0) + v
  }
  return weights
}
