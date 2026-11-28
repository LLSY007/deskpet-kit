/**
 * 零依赖 PNG 解码器。
 *
 * 为什么必须自己写：iki 的编辑器要喂 `RgbaLayer.rgba`（8 位直通 alpha 的
 * RGBA 缓冲），而它在 Node 里跑。宿主没有 canvas，也不该为了解一张图去装
 * `sharp`（原生模块，装不上就是整个插件装不上）。PNG 的压缩层就是 zlib，
 * Node 自带 `node:zlib`，剩下的只有滤波反演，几百行能写完。
 *
 * 支持的子集（覆盖所有绘图软件导出立绘时会用的组合）：
 * - 位深 8（16 位按高字节截断，损失可忽略，立绘不用 16 位）
 * - 颜色类型 0 灰度 / 2 真彩 / 3 调色板 / 4 灰度+alpha / 6 真彩+alpha
 * - 非隔行。隔行（Adam7）直接报错而不是猜——静默出错的图比报错的图难查
 *
 * 不接受：位深 1/2/4（调色板图常见）、隔行。报错时带上 IHDR 的实际值，
 * 让调用方能看懂是"这张图不合法"还是"这个解码器不够用"。
 */

import { inflateSync } from 'node:zlib'

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

const CHANNELS = {
  0: 1, // 灰度
  2: 3, // 真彩
  3: 1, // 调色板（索引）
  4: 2, // 灰度 + alpha
  6: 4, // 真彩 + alpha
}

export class PngError extends Error {
  constructor(message) {
    super(message)
    this.name = 'PngError'
  }
}

/**
 * 解码 PNG 为 `{ width, height, rgba }`，`rgba` 是 `width*height*4` 的
 * `Uint8Array`，直通（straight）alpha——iki 要的就是这个，不要预乘。
 */
export function decodePng(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer)
  if (buf.length < 8 || !buf.subarray(0, 8).equals(SIGNATURE)) {
    throw new PngError('不是 PNG：文件头签名不匹配')
  }

  let offset = 8
  let header = null
  let palette = null
  let transparency = null
  const idat = []

  while (offset + 8 <= buf.length) {
    const length = buf.readUInt32BE(offset)
    const type = buf.toString('ascii', offset + 4, offset + 8)
    const dataStart = offset + 8
    const dataEnd = dataStart + length
    if (dataEnd > buf.length) {
      throw new PngError(`PNG 损坏：${type} 块声明 ${length} 字节，但文件已到末尾`)
    }
    const data = buf.subarray(dataStart, dataEnd)

    if (type === 'IHDR') {
      header = {
        width: data.readUInt32BE(0),
        height: data.readUInt32BE(4),
        bitDepth: data[8],
        colorType: data[9],
        interlace: data[12],
      }
    } else if (type === 'PLTE') {
      palette = data
    } else if (type === 'tRNS') {
      transparency = data
    } else if (type === 'IDAT') {
      idat.push(data)
    } else if (type === 'IEND') {
      break
    }
    // 其它块（tEXt/gAMA/iCCP/物理尺寸……）与像素无关，跳过。

    offset = dataEnd + 4 // 4 字节 CRC
  }

  if (!header) throw new PngError('PNG 损坏：没有 IHDR 块')
  const { width, height, bitDepth, colorType, interlace } = header
  if (!CHANNELS[colorType]) {
    throw new PngError(`PNG 颜色类型 ${colorType} 不支持（只认 0/2/3/4/6）`)
  }
  if (bitDepth !== 8) {
    throw new PngError(
      `PNG 位深 ${bitDepth} 不支持（只认 8 位）。常见于调色板导出的 1/2/4 位图，请用修图软件另存为 8 位 RGBA`,
    )
  }
  if (interlace !== 0) {
    throw new PngError('PNG 用了隔行扫描（Adam7），此解码器不支持，请另存为非隔行')
  }
  if (!idat.length) throw new PngError('PNG 损坏：没有 IDAT 块（没有像素数据）')
  if (colorType === 3 && !palette) throw new PngError('PNG 是调色板图但缺少 PLTE 块')

  let raw
  try {
    raw = inflateSync(Buffer.concat(idat))
  } catch (error) {
    throw new PngError(`PNG 像素数据解压失败：${error?.message ?? error}`)
  }

  const channels = CHANNELS[colorType]
  const stride = width * channels
  const expected = height * (stride + 1) // 每行开头一个滤波类型字节
  if (raw.length < expected) {
    throw new PngError(`PNG 像素数据不足：需要 ${expected} 字节，解压出 ${raw.length}`)
  }

  // 逐行反演滤波。原地做在 raw 上，源行已经还原过，可以直接当 up/average/paeth 的参考。
  const lines = new Uint8Array(height * stride)
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]
    const src = y * (stride + 1) + 1
    const dst = y * stride
    const prev = dst - stride
    for (let x = 0; x < stride; x++) {
      const value = raw[src + x]
      const left = x >= channels ? lines[dst + x - channels] : 0
      const up = y > 0 ? lines[prev + x] : 0
      const upLeft = y > 0 && x >= channels ? lines[prev + x - channels] : 0
      let out
      switch (filter) {
        case 0:
          out = value
          break
        case 1:
          out = value + left
          break
        case 2:
          out = value + up
          break
        case 3:
          out = value + ((left + up) >> 1)
          break
        case 4:
          out = value + paeth(left, up, upLeft)
          break
        default:
          throw new PngError(`PNG 第 ${y} 行滤波类型 ${filter} 非法`)
      }
      lines[dst + x] = out & 0xff
    }
  }

  const rgba = new Uint8Array(width * height * 4)
  for (let i = 0, p = 0; i < width * height; i++, p += channels) {
    const o = i * 4
    if (colorType === 6) {
      rgba[o] = lines[p]
      rgba[o + 1] = lines[p + 1]
      rgba[o + 2] = lines[p + 2]
      rgba[o + 3] = lines[p + 3]
    } else if (colorType === 2) {
      rgba[o] = lines[p]
      rgba[o + 1] = lines[p + 1]
      rgba[o + 2] = lines[p + 2]
      rgba[o + 3] = 255
    } else if (colorType === 0) {
      const v = lines[p]
      rgba[o] = v
      rgba[o + 1] = v
      rgba[o + 2] = v
      rgba[o + 3] = 255
    } else if (colorType === 4) {
      const v = lines[p]
      rgba[o] = v
      rgba[o + 1] = v
      rgba[o + 2] = v
      rgba[o + 3] = lines[p + 1]
    } else {
      // colorType === 3：索引 → 调色板。tRNS 给调色板提供逐项 alpha。
      const index = lines[p]
      const c = index * 3
      rgba[o] = palette[c] ?? 0
      rgba[o + 1] = palette[c + 1] ?? 0
      rgba[o + 2] = palette[c + 2] ?? 0
      rgba[o + 3] = transparency && index < transparency.length ? transparency[index] : 255
    }
  }

  return { width, height, rgba }
}

function paeth(a, b, c) {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  if (pb <= pc) return b
  return c
}
