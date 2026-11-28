/**
 * 星露谷风格像素小人拼装内核（A3）。
 *
 * 出处（照抄源，本地化改写）：
 *   - 素材与调色板：JaiGod/rpg-pixel-pack
 *       https://github.com/JaiGod/rpg-pixel-pack
 *       美术素材 CC0 1.0（公共领域），代码 MIT。
 *       抄了 demo/web/app.js 的 `layerImage`（按 primary/secondary 关键色逐像素
 *       替换）与 `composeCharacter`（按 layer_order 叠层、HIDE_HAIR 跳过头发、
 *       hair_back 只在 long 发型时画）两条逻辑，改成同步、无 canvas、无浏览器。
 *   - PNG 解码复用本项目 src/core/png.js 的 decodePng，不另写解码器。
 *   - PNG 编码复用本项目 src/core/png-encode.js 的 encodePng，不另写编码器。
 *
 * 动画表（哪一行是哪个动作、几帧、几 fps、要不要循环）来自素材包的
 * characters/characters.json —— 我们没抄它的播放器（那是浏览器 canvas 的活），
 * 只把"第 f 帧在第 r 行第 c 格"这个约定读出来自己拼，见 assembleClips。
 *
 * 关键洞察：身体永远来自素材库，不是照片——照片只提供肤色/发色特征，
 * 残缺照片（只有脑袋）输出照样是一个 100% 完整的小人，因为「有没有腿」
 * 由素材库决定，不由照片决定。
 *
 * 零外部依赖；仅用 node:fs 读素材、node:zlib 编码 PNG。
 */

import { decodePng } from './png.js'
import { encodePng } from './png-encode.js'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// 素材根目录：<repo>/assets/pixelpack/
const DEFAULT_BASE = fileURLToPath(new URL('../../assets/pixelpack/', import.meta.url))

// 头饰盖住头发时，跳过 hair / hair_back 两层（照抄 demo/web/app.js）。
const HIDE_HAIR = ['knight_helm', 'space_helmet', 'hood', 'necro_cowl']

// 默认要哪几组动作。attack/hurt 是"一次性"动作（loop:false），idle/walk 是循环的。
const CLIP_DEFAULT = ['idle_down', 'walk_down', 'attack_down', 'hurt_down']

// 素材里画眼睛用的两个写死常量（6 种肤色、男女都一样）：
//   瞳孔 42,33,53；描边墨 28,22,38。
// 眨眼就是"拿肤色盖掉瞳孔 + 补一条墨线"，所以客户端只要两个色块就够。
export const EYE_PUPIL = [42, 33, 53]
export const EYE_INK = [28, 22, 38]

const jsonCache = new Map()
function loadJSON(base, rel) {
  const p = join(base, rel)
  if (!jsonCache.has(p)) jsonCache.set(p, JSON.parse(readFileSync(p, 'utf8')))
  return jsonCache.get(p)
}

/** '#a8664f' -> [168, 102, 79] */
function hexToRgb(h) {
  return [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)]
}

/**
 * 把一层像素里的关键色替换成目标色板。
 * @param {Uint8Array} rgba   一层 RGBA 像素（宽*高*4）
 * @param {Array<[r,g,b]>} fromRamp  源关键色（primary 或 secondary 各 4 阶，来自 swap_keys）
 * @param {Array<[r,g,b]>} toRamp    目标色板 4 阶（来自 ramps.json）
 * @returns {Uint8Array} 替换后的新数组（不修改入参），alpha 逐像素保留。
 * 仅替换 fromRamp 里命中的 4 个关键色，其余颜色（轮廓/墨水/白）原样保留。
 */
export function tintLayer(rgba, fromRamp, toRamp) {
  const map = new Map()
  for (let i = 0; i < fromRamp.length; i++) {
    map.set(fromRamp[i][0] + ',' + fromRamp[i][1] + ',' + fromRamp[i][2], toRamp[i])
  }
  const out = new Uint8Array(rgba.length)
  out.set(rgba)
  for (let i = 0; i < out.length; i += 4) {
    if (out[i + 3] === 0) continue
    const hit = map.get(out[i] + ',' + out[i + 1] + ',' + out[i + 2])
    if (hit) { out[i] = hit[0]; out[i + 1] = hit[1]; out[i + 2] = hit[2] }
  }
  return out
}

/**
 * 从 192×576 的 sprite sheet 里裁出 (col,row) 处的一帧 32×32。
 * 素材的排布是「6 列 × 18 行」：列=帧，行=动作（idle/walk/run/attack/hurt/death）。
 * @param {{width:number,rgba:Uint8Array}} decoded 解码后的整张表
 * @param {number} size 一帧边长（默认 32）
 * @param {number} col 第几帧（0..5）
 * @param {number} row 第几行动作（0..17）
 */
function cropFrame(decoded, size = 32, col = 0, row = 0) {
  const { width, rgba } = decoded
  const out = new Uint8Array(size * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const s = ((row * size + y) * width + (col * size + x)) * 4
      const t = (y * size + x) * 4
      out[t] = rgba[s]; out[t + 1] = rgba[s + 1]; out[t + 2] = rgba[s + 2]; out[t + 3] = rgba[s + 3]
    }
  }
  return out
}

/** src 以 source-over 合成到 dst 上（就地修改 dst）。 */
function composite(dst, src) {
  for (let i = 0; i < src.length; i += 4) {
    const sa = src[i + 3] / 255
    if (sa === 0) continue
    const da = dst[i + 3] / 255
    const oa = sa + da * (1 - sa)
    if (oa === 0) continue
    dst[i] = Math.round((src[i] * sa + dst[i] * da * (1 - sa)) / oa)
    dst[i + 1] = Math.round((src[i + 1] * sa + dst[i + 1] * da * (1 - sa)) / oa)
    dst[i + 2] = Math.round((src[i + 2] * sa + dst[i + 2] * da * (1 - sa)) / oa)
    dst[i + 3] = Math.round(oa * 255)
  }
  return dst
}

/**
 * 按 layer_order 把选中的层叠成一张 32×32 RGBA（指定的那一帧）。
 *
 * @param {object} features  至少含：
 *   skin（6 选 1，skin_porcelain/light/tan/olive/brown/deep）、
 *   hairStyle（12 选 1，short/spiky/long/ponytail/bob/bun/mohawk/braids/bald/curly/sidepart/pigtails）、
 *   hairColor（8 选 1，hair_black/brown/blonde/red/silver/blue/pink/green）、
 *   gender（male/female）。
 *   torso/legs/head/accessory 可选：null/undefined 跳过；字符串为样式名（用
 *   opts.clothPrimary/clothSecondary 上色）；或 {style, primary, secondary} 精确指定。
 * @param {object} opts  {baseDir, clothPrimary='cloth_blue', clothSecondary='leather'}
 * @param {number} col 帧号（0..5）
 * @param {number} row 动作行号（0..17）
 * @returns {{rgba: Uint8Array, body: Uint8Array|null}}
 *   rgba=合成结果；body=皮肤层那一帧的原样像素（眨眼要在它上面找瞳孔）。
 */
function composeFrame(base, meta, ramps, features, opts, col, row) {
  const gender = features.gender === 'female' ? 'female' : 'male'
  const headStyle = typeof features.head === 'string' ? features.head : (features.head && features.head.style)
  const rampRGB = (name) => (name ? (ramps[name] || []).map(hexToRgb) : null)

  // 归一化成 {kind: [style, primary, secondary]}（照抄 composeCharacter 的 cfg.layers 形状）
  const layers = {}
  layers.body = [features.skin, null, null]
  layers.hair = [features.hairStyle, features.hairColor, null]
  if (features.hairStyle === 'long') layers.hair_back = ['long', features.hairColor, null]
  for (const kind of ['torso', 'legs', 'head', 'accessory']) {
    const f = features[kind]
    if (f == null) continue
    if (typeof f === 'string') layers[kind] = [f, opts.clothPrimary || 'cloth_blue', opts.clothSecondary || 'leather']
    else layers[kind] = [f.style, f.primary || null, f.secondary || null]
  }

  const out = new Uint8Array(32 * 32 * 4)
  let body = null
  for (const kind of meta.layer_order) {
    const l = layers[kind]
    if (!l || !l[0]) continue
    if ((kind === 'hair' || kind === 'hair_back') && HIDE_HAIR.includes(headStyle)) continue
    const [style, primary, secondary] = l
    let decoded
    try {
      decoded = decodePng(readFileSync(join(base, 'characters/layers', gender, kind, style + '.png')))
    } catch { continue } // 缺失图层：跳过
    let frame = cropFrame(decoded, 32, col, row)
    // 皮肤层原样留一份：瞳孔在这个层里，眨眼要拿它的肤色去盖。
    if (kind === 'body') body = frame
    const tintable = meta.layers[kind] && meta.layers[kind].tintable
    const pr = rampRGB(primary)
    const sr = rampRGB(secondary)
    if ((tintable === 'primary' || tintable === 'primary+secondary') && pr && pr.length === 4) {
      frame = tintLayer(frame, meta.palette_swap.primary_keys, pr)
    }
    if (tintable === 'primary+secondary' && sr && sr.length === 4) {
      frame = tintLayer(frame, meta.palette_swap.secondary_keys, sr)
    }
    composite(out, frame)
  }
  return { rgba: out, body }
}

/**
 * 拼一张 32×32 的静态小人（idle_down 的第 0 帧）。
 * @param {object} features  见 composeFrame
 * @param {object} [opts]   {baseDir, clothPrimary='cloth_blue', clothSecondary='leather'}
 * @returns {Uint8Array} 32*32*4 的 RGBA。
 */
export function assembleCharacter(features, opts = {}) {
  const base = opts.baseDir || DEFAULT_BASE
  const meta = loadJSON(base, 'characters/characters.json')
  const ramps = loadJSON(base, 'assets/palette/ramps.json')
  return composeFrame(base, meta, ramps, features, opts, 0, 0).rgba
}

/**
 * 找出这一帧的瞳孔，算出"眨眼"要贴哪几个色块。
 *
 * 为什么不用"再画一帧闭眼图"：那要把整张动作表重出一遍，体积翻倍；
 * 而素材里瞳孔色是写死的常量（EYE_PUPIL，6 种肤色都一样），
 * 所以眨眼 = 用肤色盖掉瞳孔那几格 + 在上面补一条墨线，客户端贴两个色块就完事。
 *
 * 看不见就不补：合成后瞳孔被头发盖住了（刘海中长发），这帧就不眨眼——
 * 否则会在头发上糊一块肤色。
 *
 * @param {Uint8Array|null} body 皮肤层那一帧
 * @param {Uint8Array} composed 合成后的那一帧
 * @returns {Array<{x:number,y:number,w:number,h:number,color:number[]}>} 要贴的色块
 */
export function blinkPatches(body, composed) {
  if (!body) return []
  const size = 32
  const isPupil = (buf, i) => buf[i + 3] !== 0
    && buf[i] === EYE_PUPIL[0] && buf[i + 1] === EYE_PUPIL[1] && buf[i + 2] === EYE_PUPIL[2]

  // 找出皮肤层里所有瞳孔像素，再按 8 邻域聚成块（素材里是一只眼 2×2）。
  const pts = []
  for (let i = 0; i < body.length; i += 4) {
    if (isPupil(body, i)) pts.push([(i / 4) % size, Math.floor((i / 4) / size)])
  }
  const seen = new Set()
  const blocks = []
  for (const [sx, sy] of pts) {
    const key = sy * size + sx
    if (seen.has(key)) continue
    const stack = [[sx, sy]]
    seen.add(key)
    const block = []
    while (stack.length) {
      const [x, y] = stack.pop()
      block.push([x, y])
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx, ny = y + dy
          if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue
          const nk = ny * size + nx
          if (seen.has(nk)) continue
          const ni = nk * 4
          if (!isPupil(body, ni)) continue
          seen.add(nk)
          stack.push([nx, ny])
        }
      }
    }
    blocks.push(block)
  }

  const patches = []
  for (const block of blocks) {
    const xs = block.map((p) => p[0])
    const ys = block.map((p) => p[1])
    const bx = Math.min(...xs)
    const by = Math.min(...ys)
    const bw = Math.max(...xs) - bx + 1
    const bh = Math.max(...ys) - by + 1

    // 合成后这一格还是瞳孔吗？不是 → 被头发盖住了，这一帧不眨眼。
    const ci = (by * size + bx) * 4
    if (!isPupil(composed, ci)) continue

    // 拿肤色：优先用眼睛正上方那一格（一定是脸），不行就找旁边的。
    let skin = null
    const trySkin = (x, y) => {
      if (x < 0 || y < 0 || x >= size || y >= size) return false
      const i = (y * size + x) * 4
      if (body[i + 3] === 0) return false
      if (isPupil(body, i)) return false
      skin = [body[i], body[i + 1], body[i + 2]]
      return true
    }
    if (!trySkin(bx, by - 1)) trySkin(bx, by + bh)
    if (!skin && !trySkin(bx - 1, by)) trySkin(bx + bw, by)
    if (!skin) continue

    patches.push({ x: bx, y: by, w: bw, h: bh, color: skin })
    patches.push({ x: bx, y: by, w: bw, h: 1, color: EYE_INK.slice() })
  }
  return patches
}

/**
 * 拼一组会动的帧（idle / walk / attack / hurt）。
 *
 * 素材的精灵表是「6 列 × 18 行」：列=帧，行=动作。
 * characters.json 写明了每组动作占第几行、几帧、几 fps、要不要循环，
 * 这里只读那张表来取帧，其余（叠层、上色、编码）都复用 assembleCharacter 那条路。
 *
 * @param {object} features  见 assembleCharacter
 * @param {object} [opts]   {baseDir, clothPrimary, clothSecondary,
 *                           clips: ['idle_down','walk_down','attack_down','hurt_down']}
 * @returns {{width:number, height:number, clips:object}}
 *   clips[name] = {fps, loop, frames:[base64 PNG], blink:[[色块...], ...]}
 *   frames 是 base64（不是 dataURL，前端自己拼 data:image/png;base64,），
 *   blink[i] 是第 i 帧眨眼时要贴的色块（空数组=这帧不眨眼）。
 */
export function assembleClips(features, opts = {}) {
  const base = opts.baseDir || DEFAULT_BASE
  const meta = loadJSON(base, 'characters/characters.json')
  const ramps = loadJSON(base, 'assets/palette/ramps.json')
  const wanted = Array.isArray(opts.clips) && opts.clips.length ? opts.clips : CLIP_DEFAULT
  const clips = {}
  for (const name of wanted) {
    const anim = meta.animations.find((a) => a.name === name)
    if (!anim) continue
    const frames = []
    const blink = []
    for (let f = 0; f < anim.frames; f++) {
      const { rgba, body } = composeFrame(base, meta, ramps, features, opts, f, anim.row)
      frames.push(encodePng(32, 32, rgba).toString('base64'))
      blink.push(blinkPatches(body, rgba))
    }
    clips[name] = { fps: anim.fps, loop: !!anim.loop, frames, blink }
  }
  return { width: 32, height: 32, clips }
}
