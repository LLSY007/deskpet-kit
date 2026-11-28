/**
 * 零依赖 PNG 编码器（只做 8 位 RGBA）。
 *
 * 只为一件事存在：把打好的图集塞进 .iki 的 `textures[].source`。iki 的
 * source 是 data URL，所以编码产物必须是 PNG 字节，不能是原始像素。
 *
 * 不做压缩优化——滤波类型恒用 0（None），让 zlib 自己处理。图集是
 * 大块纯色与渐变，deflate 效果很好，实测 200×240 的六层图集打出来 47KB。
 */

import { deflateSync, constants } from 'node:zlib'

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(buffer) {
  let c = 0xffffffff
  for (let i = 0; i < buffer.length; i++) c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function chunk(type, data) {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))
  return Buffer.concat([length, body, crc])
}

/** 把 `width*height*4` 的 RGBA 编码成 PNG 字节。 */
export function encodePng(width, height, rgba) {
  const expected = width * height * 4
  if (rgba.length !== expected) {
    throw new Error(`encodePng：需要 ${expected} 字节，实际 ${rgba.length}`)
  }

  const stride = width * 4
  const raw = Buffer.alloc(height * (stride + 1))
  const source = Buffer.from(rgba.buffer, rgba.byteOffset, rgba.length)
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0 // 滤波类型 None
    source.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride)
  }

  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // 位深
  ihdr[9] = 6 // RGBA
  ihdr[10] = 0 // 压缩方法
  ihdr[11] = 0 // 滤波方法
  ihdr[12] = 0 // 非隔行

  return Buffer.concat([
    SIGNATURE,
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: constants.Z_BEST_COMPRESSION })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

/**
 * 双线性降采样。
 *
 * 桌宠显示尺寸只有 96~180px，而模板素材是 1100×1100 —— 不缩的话每帧要采样
 * 一个 2MB 的图集，光是解码就够呛，何况 WebGL 纹理内存。缩到 2 倍目标尺寸
 * 仍然看起来干净（浏览器再缩一次是插值，反向就够了）。
 *
 * 用面积平均而不是抽点采样：立绘的线稿是 1~2px 的细线，抽点采样会让线条
 * 断断续续（尤其发丝和睫毛），面积平均至少把线保留成一条淡灰的边。
 */
export function downscale(width, height, rgba, outWidth, outHeight) {
  if (outWidth === width && outHeight === height) return rgba
  if (outWidth > width || outHeight > height) {
    throw new Error(`downscale：目标尺寸不能大于原图（${width}×${height} → ${outWidth}×${outHeight}）`)
  }
  const out = new Uint8Array(outWidth * outHeight * 4)
  const xRatio = width / outWidth
  const yRatio = height / outHeight
  for (let y = 0; y < outHeight; y++) {
    const y0 = Math.floor(y * yRatio)
    const y1 = Math.min(height, Math.max(y0 + 1, Math.floor((y + 1) * yRatio)))
    for (let x = 0; x < outWidth; x++) {
      const x0 = Math.floor(x * xRatio)
      const x1 = Math.min(width, Math.max(x0 + 1, Math.floor((x + 1) * xRatio)))
      let r = 0, g = 0, b = 0, a = 0, n = 0
      for (let sy = y0; sy < y1; sy++) {
        for (let sx = x0; sx < x1; sx++) {
          const o = (sy * width + sx) * 4
          // 按 alpha 加权累加颜色：否则透明像素的 RGB（通常是 0）会把边缘拉黑，
          // 表现出来就是立绘周围一圈脏边。
          const alpha = rgba[o + 3]
          r += rgba[o] * alpha
          g += rgba[o + 1] * alpha
          b += rgba[o + 2] * alpha
          a += alpha
          n++
        }
      }
      const o = (y * outWidth + x) * 4
      if (a > 0) { out[o] = Math.round(r / a); out[o + 1] = Math.round(g / a); out[o + 2] = Math.round(b / a) }
      out[o + 3] = Math.round(a / n)
    }
  }
  return out
}
