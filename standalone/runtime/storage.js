// 独立运行时：用本地 JSON 文件实现的 storageDomain。
//
// 复刻 DSH storageDomain 的 Domain / Table 契约（index.js 里用到的部分）：
//   domain = await storageDomain.open(spec)
//   domain.table(name)  →  { get, put, entries, keys, size, delete, deleteMany, update }
//   domain.close()
//
// 每个 domain（按 scope 名）落成一个 JSON 文件，多张表装在一个对象里：
//   dataDir/<scopeKey>.json  →  { "memory": { "state": <v> }, "meta": { ... }, ... }
//
// 写盘用 tmp + rename（原子替换），避免进程崩溃把文件写坏。所有 API 都是 async，
// 返回 Promise，与真实 storageDomain 一致（index.js 里全是 await）。

import { promises as fsp } from 'node:fs'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'

/** 把 scope 名变成一个安全的文件名。带 hash 保证唯一，前缀留可读性。 */
function fileKeyFor(name) {
  const safe = String(name ?? '').replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 48)
  const hash = createHash('sha1').update(String(name ?? '')).digest('hex').slice(0, 10)
  return `${safe || 'scope'}-${hash}.json`
}

export function createFileStorage({ dataDir }) {
  const dir = dataDir
  mkdirSync(dir, { recursive: true })

  const openDomains = new Map()

  // 供 self-test / 调用方等待「storage 真正 open 了」的信号。
  // index.js 的 apply 是异步 open，apply 返回后 storage 未必就绪；
  // 落盘前必须先等这个 resolve。
  let _readyResolve
  const ready = new Promise((resolve) => { _readyResolve = resolve })

  /** 原子写：先写临时文件，再 rename 盖过去。 */
  async function atomicWrite(file, data) {
    const tmp = `${file}.tmp-${process.pid}-${Date.now()}`
    await fsp.writeFile(tmp, JSON.stringify(data), 'utf8')
    await fsp.rename(tmp, file)
  }

  async function readFileOr(file, fallback) {
    try {
      if (!existsSync(file)) return fallback
      const text = await fsp.readFile(file, 'utf8')
      const parsed = JSON.parse(text)
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : fallback
    } catch {
      return fallback
    }
  }

  function makeTable(domain, name) {
    const ensure = () => {
      if (!(name in domain.data)) domain.data[name] = {}
      return domain.data[name]
    }
    const persist = () => domain.persist()
    const sk = (key) => String(key)
    return {
      async get(key) {
        const table = ensure()
        return Object.prototype.hasOwnProperty.call(table, sk(key)) ? table[sk(key)] : undefined
      },
      async put(key, value) {
        const table = ensure()
        table[sk(key)] = value
        await persist()
        return value
      },
      async entries() {
        return Object.entries(ensure())
      },
      async keys() {
        return Object.keys(ensure())
      },
      async size() {
        return Object.keys(ensure()).length
      },
      async delete(key) {
        const table = ensure()
        const k = sk(key)
        const had = Object.prototype.hasOwnProperty.call(table, k)
        if (had) {
          delete table[k]
          await persist()
        }
        return had
      },
      async deleteMany(keys) {
        const table = ensure()
        let n = 0
        for (const key of keys ?? []) {
          const k = sk(key)
          if (Object.prototype.hasOwnProperty.call(table, k)) { delete table[k]; n++ }
        }
        if (n) await persist()
        return n
      },
      async update(key, fn) {
        const table = ensure()
        const k = sk(key)
        const prev = Object.prototype.hasOwnProperty.call(table, k) ? table[k] : undefined
        const next = typeof fn === 'function' ? await fn(prev) : fn
        table[k] = next
        await persist()
        return next
      },
    }
  }

  return {
    /** 首次 open 成功后 resolve。 */
    ready,
    async open(spec = {}) {
      const name = spec.name ?? 'default'
      const file = join(dir, fileKeyFor(name))
      const data = await readFileOr(file, {})

      const domain = {
        name,
        global: Boolean(spec.global),
        data,
        file,
        closed: false,
        persist: async () => {
          if (domain.closed) return
          await atomicWrite(file, domain.data)
        },
        table(tableName) {
          return makeTable(domain, tableName)
        },
        async close() {
          if (domain.closed) return
          domain.closed = true
          await atomicWrite(file, domain.data)
          openDomains.delete(name)
        },
      }
      openDomains.set(name, domain)
      _readyResolve?.(domain)
      return domain
    },
  }
}

export default createFileStorage
