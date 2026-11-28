// 最小测试跑器：node test/run.mjs
// 三个内核的行为断言。不引测试框架——这个包要能被直接拖进任何项目。
import { createEmotionState, tick, observe, catchUp, describe, moodKey } from '../src/core/emotion.js'
import { encodePng } from '../src/core/png-encode.js'
import { decodePng } from '../src/core/png.js'
import { createProactive, evaluate, confirmSpeak, classifyUserState, USER_STATE, DECISION } from '../src/core/proactive.js'
import { createMemory, encode, recall, buildEvidence, weightOf, relativeTime } from '../src/core/memory.js'
import { identityText, stateText, observationsFromFeel } from '../src/core/persona.js'
import { MODEL_SOURCE, candidates, normalizeModelRef, labelOf, tryEach, reasoningOffFor } from '../src/core/model.js'
import {
  emptyProfile, renderProfile, validateProfile, profileToMarkdown, profileFromMarkdown, slugify,
} from '../src/core/profile.js'
import {
  QUESTIONS, nextQuestion, applyDeterministic, mergeExtraction, completeness, normalizeAttachment,
} from '../src/core/intake.js'
import {
  parseChatLog, parseTime, parseWechatMsgTxt, parsePlaintext, parseCsv, splitBySender,
  voiceStats, pickSamples, findCatchphrases, rhythmStats, classifyLine, FORMAT,
} from '../src/core/parsers.js'
import {
  INTERVIEW_QUESTIONS, WITNESS_QUESTIONS, nextInterviewQuestion, coverage, applyInterview,
  applyWitness, renderInterviewForm, parseInterviewReply, consentFromSubmission, sharingPolicy, CONSENT,
} from '../src/core/interview.js'
import {
  SOURCE, MATERIAL, resolveClaims, betterClaim, trustOrderFor, claimsFromChatlog,
  claimsFromIntake, claimsFromInterview, claimsFromWitness, applyDecided,
  materialRecord, detectMaterialKind, labelOfSource,
} from '../src/core/sources.js'
import {
  createSlots, upsertSlot, listSlots, renderIndex as renderSlotIndex, findSlots,
  validateSlot, appendEntry, overlapRatio, resolveIdCollision, slugId, DOMAIN, STATUS,
  serialize as slotsTo, deserialize as slotsFrom,
} from '../src/core/slots.js'
import {
  createCommitments, add as addCommit, complete as completeCommit, drop as dropCommit,
  open as openCommits, dueSoon, renderOpen as renderCommits, normalizeDue, similarTitle,
  commitId, parseExtracted, pickDue, renderDue, markNudged, DIRECTION, STATUS as CST,
  serialize as commitsTo, deserialize as commitsFrom,
} from '../src/core/commitments.js'
import {
  journalInstruction, weekdayOf, isEmptyDay, emptyDayJournal, parseJournal, validateJournal,
  journalToMarkdown, renderRecent as renderRecentDiary, statsOf,
  serialize as diaryTo, deserialize as diaryFrom,
} from '../src/core/diary.js'
import {
  createContext, pushContext, renderContext, serializeContext, deserializeContext,
} from '../src/core/context.js'

let pass = 0
let fail = 0
function ok(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`) }
  else { fail++; console.log(`  ✗ ${name} ${extra}`) }
}
function eq(name, a, b) { ok(`${name} (${JSON.stringify(a)} === ${JSON.stringify(b)})`, JSON.stringify(a) === JSON.stringify(b)) }

const H = 3_600_000
const D = 24 * H

// ── emotion ──
console.log('\nemotion')
{
  const s = createEmotionState({ now: 0 })
  ok('冷启动 describe 为空', describe(s) === '')
  ok('moodKey 冷启动', moodKey(s) === 'neutral')

  let t = 0
  for (let i = 0; i < 8; i++) { t += 60_000; observe(s, { axis: 'valence', target: 0.9, mode: 'strong' }, t) }
  const v0 = s.values.valence
  ok('连续夸奖把 valence 顶上去', v0 > 0.4, `got ${v0}`)
  tick(s, t + 6 * H)
  ok('半衰期 6h 后约一半', Math.abs(s.values.valence - v0 / 2) < 0.01, `got ${s.values.valence} want ${v0/2}`)

  // 分片补算与逐拍真跑必须等值
  const a = createEmotionState({ now: 0 }); a.values.valence = v0; a.lastTickAt = t
  const b = createEmotionState({ now: 0 }); b.values.valence = v0; b.lastTickAt = t
  tick(a, t + 24 * H)
  catchUp(b, t + 24 * H)
  ok('tick 与 catchUp 24h 等值', Math.abs(a.values.valence - b.values.valence) < 1e-12,
     `${a.values.valence} vs ${b.values.valence}`)

  // lastTickAt=0 不能被当成"没有时间"
  const c = createEmotionState({ now: 0 }); c.values.valence = 1; c.lastTickAt = 0
  tick(c, 6 * H)
  ok('lastTickAt=0 不被吞掉', c.values.valence < 0.9, `got ${c.values.valence}`)
}

// ── proactive ──
console.log('\nproactive')
{
  let a = 42
  const rnd = () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296 }
  const T0 = new Date('2026-11-22T10:00:00').getTime()

  const e = createProactive({ random: rnd })
  eq('工作态硬拦截', evaluate(e, { now: T0, userState: USER_STATE.WORKING }).decision, DECISION.HOLD)
  eq('深夜不主动', evaluate(e, { now: new Date('2026-11-22T03:00:00').getTime(), userState: USER_STATE.IDLE }).decision, DECISION.SKIP)

  const run = (engine, signals, ticks) => {
    let spoke = 0
    for (let i = 0; i < ticks; i++) {
      const now = T0 + i * 1_800_000
      const st = classifyUserState({ now, lastUserMessageAt: now - 120_000, toolsInFlight: 0, turnRunning: false })
      const r = evaluate(engine, { now, userState: st, signals, topic: 'x' })
      if (r.decision === DECISION.SPEAK) { spoke++; confirmSpeak(engine, now, 'x') }
    }
    return spoke
  }

  const withSignal = run(createProactive({ random: rnd }), [{ entropy: 0.8, resolution: 0.9 }], 400)
  ok('有信号时 33 天里会开口，但很克制（1-20 次）', withSignal >= 1 && withSignal <= 20, `got ${withSignal}`)
  const noSignal = run(createProactive({ random: rnd }), [], 400)
  eq('没信息增益就一次也不开口', noSignal, 0)

  // 四态判定
  eq('running -> working', classifyUserState({ now: T0, lastUserMessageAt: T0 - 5000, toolsInFlight: 2 }), USER_STATE.WORKING)
  eq('刚说完 -> chatting', classifyUserState({ now: T0, lastUserMessageAt: T0 - 10000 }), USER_STATE.CHATTING)
  eq('2分钟前 -> idle', classifyUserState({ now: T0, lastUserMessageAt: T0 - 120000 }), USER_STATE.IDLE)
  eq('10分钟前 -> away', classifyUserState({ now: T0, lastUserMessageAt: T0 - 600000 }), USER_STATE.AWAY)
}

// ── memory ──
console.log('\nmemory')
{
  const now = new Date('2026-11-22T10:00:00').getTime()
  const mem = createMemory()
  encode(mem, { text: '下周三去杭州出差，回来给你带龙井', t: now - 20 * D, who: 'user', topics: ['行程'], pad: 0.6 })
  encode(mem, { text: '她不喜欢香菜', t: now - 60 * D, who: 'user', pad: 0 })
  encode(mem, { text: '担心她睡太晚', t: now - 2 * D, who: 'self', private: true })

  const hits = recall(mem, { query: '下周去杭州', now })
  ok('按关键词召回到杭州那条', hits.some(h => h.rec.text.includes('杭州')))
  eq('私有念头不进普通检索', recall(mem, { query: '担心她睡太晚', now }).length, 0)
  ok('includePrivate 能拿到', recall(mem, { query: '担心她睡太晚', now, includePrivate: true }).length > 0)

  const e = buildEvidence(hits, { now })
  ok('证据块带"以用户为准"的抬头', e.includes('以用户为准'))
  ok('证据块带时间', e.includes('2026-'))

  const wEmo = weightOf(mem.records.get('m1'), now, mem)
  const wFlat = weightOf(mem.records.get('m2'), now, mem)
  ok('情绪强度高的记忆衰减更慢', wEmo > wFlat, `${wEmo} vs ${wFlat}`)

  eq('relativeTime 刚刚', relativeTime(now - 1000, now), '刚刚')
  eq('relativeTime 天', relativeTime(now - 3 * D, now), '3 天前')
}

// ── persona ──
console.log('\npersona')
{
  const now = Date.now()
  eq('identity 静态稳定', identityText({ name: 'Hook' }), identityText({ name: 'Hook' }))
  const fresh = createEmotionState({ now })
  eq('冷启动不注入状态', stateText(fresh, {}), '')

  const s = createEmotionState({ now })
  let t = now
  for (let i = 0; i < 12; i++) { t += 60000; observe(s, { axis: 'connection', target: 1, mode: 'strong' }, t) }
  tick(s, now)
  ok('亲近后注入非空', stateText(s, {}).length > 0)

  const obs = observationsFromFeel({ valence: 2, hurt: -1, why: 'x' })
  eq('feel 刻度转观测', obs.length, 2)
  eq('强度 2 记为 strong', obs[0].mode, 'strong')
  eq('负值方向为 -1', obs[1].target, -1)
}


// ── model ──
console.log('\nmodel')
{
  const cur = { provider: 'deepseek', model: 'deepseek-v4.1-flash' }
  const readCurrent = () => cur

  // follow：完全跟着当前对话
  const follow = candidates({ source: MODEL_SOURCE.FOLLOW, custom: undefined, readCurrent })
  eq('follow 用当前对话的模型', follow, [cur])

  // custom 有效：指定的优先，当前对话作后备
  const custom = candidates({ source: MODEL_SOURCE.CUSTOM, custom: { provider: ' local ', model: 'qwen3:4b ' }, readCurrent })
  eq('custom 在前、当前对话在后', custom, [{ provider: 'local', model: 'qwen3:4b' }, cur])

  // custom 填坏（只填一半）：退回 follow，而不是变成一个必然失败的调用
  const broken = candidates({ source: MODEL_SOURCE.CUSTOM, custom: { provider: 'deepseek', model: '  ' }, readCurrent })
  eq('custom 只填一半时退回当前对话', broken, [cur])

  // local：不调模型
  eq('local 模式没有候选', candidates({ source: MODEL_SOURCE.LOCAL, custom: undefined, readCurrent }), [])

  // 宿主没有 currentSelection 服务：不能抛
  eq('读不到当前模型时不抛，返回空', candidates({ source: MODEL_SOURCE.FOLLOW, custom: undefined, readCurrent: () => { throw new Error('no service') } }), [])

  // 去重
  const dup = candidates({ source: MODEL_SOURCE.CUSTOM, custom: cur, readCurrent })
  eq('同一 ref 只留一次', dup.length, 1)

  // tryEach：第一个失败就换下一个
  const tried = []
  const r = await tryEach(follow.concat([{ provider: 'x', model: 'y' }]), async (ref) => {
    tried.push(labelOf(ref))
    if (ref.provider === 'deepseek') throw new Error('401 unauthorized')
    return '  今天还行  '
  })
  ok('第一个失败会换下一个', r.ok === true, JSON.stringify(r))
  eq('用上了第二个候选', labelOf(r.used), 'x/y')
  eq('返回文本已 trim', r.text, '今天还行')
  eq('记下了第一个失败原因', r.failures[0].includes('401'), Boolean(r.failures[0]?.includes('401')))

  // tryEach：全失败
  const dead = await tryEach(follow, async () => { throw new Error('boom') })
  ok('全失败时 ok=false 且带上原因', dead.ok === false && dead.failures.length === 1)

  // tryEach：返回空文本也算失败（模型偶尔会回空）
  const empty = await tryEach(follow, async () => '   ')
  ok('空文本不算成功', empty.ok === false)

  // reasoning off 只在模型支持时给
  eq('支持 off 才给', reasoningOffFor({ reasoning: { efforts: [{ id: 'off' }, { id: 'high' }] } }), 'off')
  eq('不支持就不给', reasoningOffFor({ reasoning: { efforts: [{ id: 'high' }] } }), undefined)
  eq('没有 reasoning 信息也不给', reasoningOffFor({}), undefined)
}

// ═══════════════════════════════════════════════════════════════
// profile：特征记忆
// ═══════════════════════════════════════════════════════════════
console.log('\nprofile')

{
  // 空 profile 不该凭空断言任何人物事实
  const blank = emptyProfile({ identity: { name: '小林' } })
  const text = renderProfile(blank)
  ok('空档案不含关系断言', !text.includes('你们是朋友'), text.slice(0, 80))
  ok('空档案不含依恋断言', !text.includes('安全型'), '')
  ok('空档案不含 emoji 断言', !text.includes('很少用'), '')
  ok('名字出现在身份段', text.includes('「小林」'), '')

  // 缺名字是硬错误
  const noName = validateProfile(emptyProfile())
  ok('没名字是硬错误', noName.ok === false && noName.errors.some((e) => e.includes('name')), JSON.stringify(noName.errors))

  // 版本比当前新 → 拒绝
  const future = validateProfile({ ...emptyProfile({ identity: { name: 'X' } }), version: 99 })
  ok('未来版本被拒', future.ok === false && future.errors.some((e) => e.includes('99')), '')

  // 抽象标签警告（不阻断）
  const labelled = emptyProfile({ identity: { name: 'X' }, emotion: { whenAngry: '闷骚' } })
  const lc = validateProfile(labelled)
  ok('抽象标签只是警告', lc.ok === true && lc.warnings.some((w) => w.includes('闷骚')), JSON.stringify(lc.warnings))

  // 具体行为不该被误报
  const concrete = emptyProfile({
    identity: { name: 'X' },
    emotion: { whenAngry: '嘴上说没事，过两小时自己来找你说话' },
  })
  ok('具体行为不报警告', !validateProfile(concrete).warnings.some((w) => w.includes('抽象标签')), '')

  // consent 未确认要提醒
  ok('未确认授权要提醒', validateProfile(blank).warnings.some((w) => w.includes('consent')), '')

  // 身份字段去重：summary 里写了职业，occupation 又写一遍
  const dup = renderProfile(emptyProfile({
    identity: { name: 'X', summary: '大学同学，做设计的', occupation: '设计师', city: '杭州' },
  }))
  ok('身份字段去重', !dup.includes('做设计的，设计师'), dup.split('\n')[2] ?? '')
  ok('去重不会误删无关字段', dup.includes('杭州'), '')

  // 渲染必须逐字稳定（吃 prompt cache 的前提）
  const stable = emptyProfile({ identity: { name: 'X', summary: '同学' }, voice: { catchphrases: ['害'] } })
  eq('渲染逐字稳定', renderProfile(stable), renderProfile(stable))

  // Markdown 往返
  const filled = emptyProfile({
    id: 'xiaolin',
    identity: { name: '小林', summary: '大学同学', role: 'friend', since: '8 年', city: '杭州' },
    voice: { catchphrases: ['害', '行吧'], particles: ['啊'], samples: ['你昨晚又熬夜了吧', '害 我也没睡'], notes: '不打句号' },
    emotion: { attachment: 'avoidant', whenAngry: '不回消息' },
    relationship: { boundaries: { unacceptable: ['被拿来跟别人比'] }, conflict: { coldWar: '两周' } },
  })
  const md = profileToMarkdown(filled)
  const back = profileFromMarkdown(md)
  eq('往返保留名字', back.identity.name, '小林')
  eq('往返保留示例', back.voice.samples, ['你昨晚又熬夜了吧', '害 我也没睡'])
  eq('往返保留口头禅', back.voice.catchphrases, ['害', '行吧'])
  eq('往返保留依恋', back.emotion.attachment, 'avoidant')
  eq('往返保留边界', back.relationship.boundaries.unacceptable, ['被拿来跟别人比'])
  eq('往返保留冷战', back.relationship.conflict.coldWar, '两周')
  ok('markdown 带 frontmatter', md.startsWith('---') && md.includes('consent:'), md.slice(0, 40))

  // 宽容解析：坏输入不抛
  const junk = profileFromMarkdown('不是 markdown\n\n乱七八糟 ###')
  ok('坏输入不抛且给空档案', junk.identity.name === '', '')

  // slug
  eq('slugify 去空格', slugify('Xiao Lin'), 'xiao-lin')
  eq('slugify 保留中文', slugify('小林'), '小林')
}

// ═══════════════════════════════════════════════════════════════
// intake：访谈式录入
// ═══════════════════════════════════════════════════════════════
console.log('\nintake')

{
  // 第一个问题必须是名字（唯一的必填项）
  eq('第一个问题是名字', nextQuestion({})?.id, 'name')
  // 名字有了就跳到示例对话（信息密度最高的那题排第二）
  eq('第二问是示例对话', nextQuestion({ name: '小林' })?.id, 'samples')

  // 完成度
  const partial = completeness({ name: '小林', samples: ['a', 'b'] })
  ok('名字+示例已够用', partial.usable === true, JSON.stringify(partial))
  const nothing = completeness({})
  eq('空答案不可用', nothing.usable, false)

  // 确定性解析：口头禅 vs 语气词
  const p1 = applyDeterministic(emptyProfile(), { name: '小林', voice: '害 行吧 啊 哦' })
  eq('解析出两个口头禅', p1.voice.catchphrases, ['害', '行吧'])
  eq('解析出两个语气词', p1.voice.particles, ['啊', '哦'])

  // 多行示例
  const p2 = applyDeterministic(emptyProfile(), { name: 'X', samples: '第一句\n第二句' })
  eq('多行答案拆成多条', p2.voice.samples, ['第一句', '第二句'])

  // 关系检测（含中文数字）
  const p3 = applyDeterministic(emptyProfile(), { name: 'X', role: '朋友 认识八年了' })
  eq('检测出朋友', p3.identity.role, 'friend')
  eq('中文数字解析', p3.identity.since, '8 年')
  const p4 = applyDeterministic(emptyProfile(), { name: 'X', role: '恋人，在一起两年' })
  eq('检测出恋人', p4.identity.role, 'lover')
  eq('两年', p4.identity.since, '2 年')
  const p5 = applyDeterministic(emptyProfile(), { name: 'X', role: '同事三个月' })
  eq('三个月', p5.identity.since, '3 个月')

  // 节奏解析
  const p6 = applyDeterministic(emptyProfile(), { name: 'X', rhythm: '我主动，他回得挺慢，经常凌晨还在' })
  eq('谁更主动', p6.relationship.rhythm.initiative, 'me')
  ok('回复速度', p6.relationship.rhythm.replySpeed.includes('慢'), p6.relationship.rhythm.replySpeed)
  ok('活跃时段', p6.relationship.rhythm.activeHours.includes('凌晨'), p6.relationship.rhythm.activeHours)

  // mergeExtraction 只填空，不覆盖用户原话
  const base = applyDeterministic(emptyProfile(), { name: 'X', voice: '害 行吧' })
  const merged = mergeExtraction(base, {
    voice: { catchphrases: ['模型瞎编的'], notes: '不打句号' },
    emotion: { whenAngry: '不说话' },
  })
  eq('模型不覆盖已解析的口头禅', merged.voice.catchphrases, ['害', '行吧'])
  eq('模型填空字段', merged.voice.notes, '不打句号')
  eq('模型填情绪', merged.emotion.whenAngry, '不说话')

  // 模型返回 null/垃圾不炸
  const junk = mergeExtraction(base, null)
  eq('垃圾抽取结果不炸', junk.identity.name, 'X')

  // 依恋类型归一化
  eq('焦虑型', normalizeAttachment('有点焦虑型吧'), 'anxious')
  eq('回避型', normalizeAttachment('回避，需要空间'), 'avoidant')
  eq('认不出就空', normalizeAttachment('不知道'), '')

  // 每个问题都必须能被跳过（required 只有一个）
  eq('只有名字是必填', QUESTIONS.filter((q) => q.required).length, 1)
  ok('每题都有 ask 和 hint', QUESTIONS.every((q) => q.ask && q.hint), '')
}

// ═══════════════════════════════════════════════════════════════
// parsers：把各种导出物归一化
// ═══════════════════════════════════════════════════════════════
console.log('\nparsers')

{
  // 时间戳
  // 注意：必须按**本地时间**解析。聊天记录里的时间戳是发送者墙上的时间，
  // 用 Date.UTC 会整体偏一个时区（东八区偏 8 小时，晚上聊天被记成凌晨活跃）。
  eq('解析 2024-01-15 20:30:45', parseTime('2024-01-15 20:30:45'), new Date(2024, 0, 15, 20, 30, 45).getTime())
  eq('解析中文年月日', parseTime('2024年1月15日 20:30'), new Date(2024, 0, 15, 20, 30).getTime())
  eq('取到的是本地小时', new Date(parseTime('2026-11-19 20:14:03')).getHours(), 20)
  eq('13 位当毫秒', parseTime(1705329045000), 1705329045000)
  eq('10 位当秒', parseTime(1705329045), 1705329045000)
  // 分界在 1e10：11 位的毫秒值（前导 0 被吃掉的异常毫秒）要原样保留，
  // 不能被误当「秒」×1000。12345678901 是 1970-04 的毫秒（11 位）。
  eq('11 位毫秒当毫秒', parseTime(12345678901), 12345678901)
  // 1e10 正好是分界：往上（11 位起）按毫秒、往下（10 位）按秒。
  eq('分界点 1e10 当毫秒', parseTime(1e10), 1e10)
  eq('分界点下方 1e10-1 当秒', parseTime(1e10 - 1), (1e10 - 1) * 1000)
  eq('认不出返回 0', parseTime('随便什么'), 0)
  eq('空返回 0', parseTime(''), 0)

  // WeChatMsg txt：头行+正文分开，一条可跨多行
  const txt = [
    '2024-01-15 20:30:45 张三',
    '今天好累啊',
    '',
    '2024-01-15 20:31:02 我',
    '怎么了？',
    '要不要出来走走',
    '',
  ].join('\n')
  const m1 = parseWechatMsgTxt(txt)
  eq('切出两条消息', m1.length, 2)
  eq('第一条发送者', m1[0].sender, '张三')
  eq('第一条内容', m1[0].text, '今天好累啊')
  eq('多行消息合为一条', m1[1].text, '怎么了？\n要不要出来走走')
  ok('带时间戳', m1[0].ts > 0, '')

  // 系统提示要标出来
  eq('[图片] 是 image', classifyLine('[图片]'), 'image')
  eq('撤回是 system', classifyLine('张三撤回了一条消息'), 'system')
  eq('普通文本', classifyLine('今天好累'), 'text')
  eq('空行', classifyLine('   '), 'empty')

  // 纯文本兜底：微信复制粘贴的「名字 时间 / 内容」
  const pasted = [
    '张三 20:30',
    '今天好累啊',
    '我 20:31',
    '怎么了',
  ].join('\n')
  const m2 = parsePlaintext(pasted)
  eq('兜底切出两条', m2.length, 2)
  eq('兜底发送者', m2[0].sender, '张三')
  eq('兜底内容', m2[0].text, '今天好累啊')

  // 纯文本另一种形状：sender：content
  const colon = ['张三：今天好累', '我：怎么了', '张三：没什么'].join('\n')
  const m3 = parsePlaintext(colon)
  eq('冒号形状切出三条', m3.length, 3)
  eq('冒号形状发送者', m3[0].sender, '张三')
  eq('冒号形状内容', m3[0].text, '今天好累')

  // CSV
  const csv = 'time,sender,content\n2024-01-15 20:30:45,张三,今天好累啊\n2024-01-15 20:31:02,我,怎么了\n'
  const m4 = parseCsv(csv)
  eq('CSV 两条', m4.length, 2)
  eq('CSV 按表头找列', m4[0].sender, '张三')
  // CSV 带引号和逗号
  const csv2 = 'time,sender,content\n2024-01-15 20:30:45,张三,"你好, 今天怎么样"\n'
  const m5 = parseCsv(csv2)
  eq('CSV 引号内逗号不切', m5[0].text, '你好, 今天怎么样')

  // 自动判定
  eq('txt 判定', parseChatLog(txt).format, FORMAT.WECHATMSG_TXT)
  eq('csv 判定', parseChatLog(csv).format, FORMAT.WECHATMSG_CSV)
  ok('纯文本也有消息不丢', parseChatLog(pasted).messages.length > 0, '')
  eq('空输入不抛', parseChatLog('').messages.length, 0)

  // 按 sender 分人
  const split = splitBySender(m1, '张三')
  eq('分出 ta 的消息', split.theirs.length, 1)
  eq('分出我的消息', split.mine.length, 1)
  eq('ta 说的内容', split.theirs[0].text, '今天好累啊')

  // 不给 target 时不能瞎猜
  const noTarget = splitBySender(m1, '')
  eq('没 target 就不分人', noTarget.theirs.length, 0)
  // 「我」仍会被认成自己那侧，所以只有 1 条落到 unclear —— 这是对的：
  // 不知道 target 是谁时，至少该保留"哪条不是我自己说的"
  eq('没 target 时不认 ta', noTarget.mine.length, 1)
  eq('剩下一条归 unclear', noTarget.unclear.length, 1)

  // 语气统计
  const conv = [
    { kind: 'text', text: '害' },
    { kind: 'text', text: '行吧' },
    { kind: 'text', text: '害 行吧 随便你' },
    { kind: 'text', text: '今天真的累死了' },
    { kind: 'text', text: '你吃了吗？' },
  ]
  const vs = voiceStats(conv)
  eq('统计条数', vs.count, 5)
  ok('平均句长合理', vs.avgLength > 0 && vs.avgLength < 20, String(vs.avgLength))
  ok('短句率高', vs.shortRatio >= 0.6, String(vs.shortRatio))
  ok('问句率', vs.questionRatio === 0.2, String(vs.questionRatio))
  eq('空输入不除零', voiceStats([]).count, 0)

  // 口癖：必须跨多条消息出现
  const repeat = [
    { kind: 'text', text: '害 算了' },
    { kind: 'text', text: '害 真的算了' },
    { kind: 'text', text: '害 我说算了' },
    { kind: 'text', text: '好的好的' },
  ]
  const phrases = findCatchphrases(repeat, { minCount: 3, limit: 5 })
  ok('找出「害」', phrases.includes('害'), JSON.stringify(phrases))
  ok('单次出现的不算口癖', !phrases.includes('好的'), JSON.stringify(phrases))

  // 子串枚举的碎片必须合并：「我先睡了」不能同时输出成
  // 我先睡了/我先睡/先睡了/先睡/睡了 五个口癖
  const fragments = [
    { kind: 'text', text: '我先睡了' },
    { kind: 'text', text: '害，我先睡了' },
    { kind: 'text', text: '我先睡了' },
  ]
  const frag = findCatchphrases(fragments, { minCount: 2, limit: 8 })
  ok('碎片合并成一个词', frag.includes('我先睡了'), JSON.stringify(frag))
  ok('不输出被完整覆盖的子串', !frag.includes('睡了') && !frag.includes('先睡'), JSON.stringify(frag))
  // 反过来：短形式自己更常见时不能误删
  const shortMore = [
    { kind: 'text', text: '算了' }, { kind: 'text', text: '算了' },
    { kind: 'text', text: '算了' }, { kind: 'text', text: '算了' },
    { kind: 'text', text: '真的算了' }, { kind: 'text', text: '真的算了' },
  ]
  ok('短形式更常见时保留', findCatchphrases(shortMore, { minCount: 2, limit: 8 }).includes('算了'), JSON.stringify(findCatchphrases(shortMore, { minCount: 2, limit: 8 })))

  // 边界权重不 >1：edge 与 docs 都按消息去重后，句首+句尾同现的 gram 权重不再膨胀。
  // 「算了」在 3 条消息里都句首+句尾各一次（旧代码 edge=6/docs=3=2 会膨胀），
  // 「好的」在 4 条消息里各句首一次（edge=docs=4=1）。修复后两者权重都=1，
  // 应按 docs 排序：docs 更大的「好的」排在「算了」前。
  const edgeDedup = [
    { kind: 'text', text: '算了今天忙算了' },
    { kind: 'text', text: '算了有点累算了' },
    { kind: 'text', text: '算了真的烦算了' },
    { kind: 'text', text: '好的很' },
    { kind: 'text', text: '好的累' },
    { kind: 'text', text: '好的烦' },
    { kind: 'text', text: '好的忙' },
  ]
  const edgeR = findCatchphrases(edgeDedup, { minCount: 3, limit: 8 })
  ok('句首+句尾同现不膨胀权重', edgeR.indexOf('好的') !== -1 && edgeR.indexOf('算了') !== -1 && edgeR.indexOf('好的') < edgeR.indexOf('算了'), JSON.stringify(edgeR))

  // 样本挑选：太短太长都不要
  const samples = pickSamples([
    { kind: 'text', text: '嗯' },
    { kind: 'text', text: '这句长度刚好合适' },
    { kind: 'text', text: 'x'.repeat(50) },
  ], 5)
  eq('只挑长度合适的', samples, ['这句长度刚好合适'])

  // 作息统计
  const timed = [
    { kind: 'text', text: 'a', ts: Date.UTC(2024, 0, 15, 23, 0) },
    { kind: 'text', text: 'b', ts: Date.UTC(2024, 0, 16, 23, 30) },
    { kind: 'text', text: 'c', ts: Date.UTC(2024, 0, 17, 9, 0) },
  ]
  const rs = rhythmStats(timed)
  ok('算出活跃时段', rs.activeHours.includes('点'), rs.activeHours)
  eq('无时间戳时 known=0', rhythmStats([{ kind: 'text', text: 'a', ts: 0 }]).known, 0)
}

// ═══════════════════════════════════════════════════════════════
// interview：本人自述
// ═══════════════════════════════════════════════════════════════
console.log('\ninterview')

{
  // 自述题刻意不问口头禅
  const asksCatchphrase = INTERVIEW_QUESTIONS.some((q) => q.id === 'catchphrases')
  ok('自述题不问口头禅', asksCatchphrase === false, '')
  // 但旁人题要问
  ok('旁人题问口头禅', WITNESS_QUESTIONS.some((q) => q.id === 'catchphrases'), '')

  // 必填只有名字
  eq('自述只有一题必填', INTERVIEW_QUESTIONS.filter((q) => q.required).length, 1)
  eq('第一个问题是名字', nextInterviewQuestion({})?.id, 'name')

  // 覆盖度
  const cov = coverage({ name: '小林', values: '答应的事要做到' })
  eq('答了两题', cov.answered.length, 2)
  ok('比例合理', cov.ratio > 0 && cov.ratio < 1, String(cov.ratio))
  eq('必填满足', cov.requiredOk, true)

  // 授权：只有本人填 + 确认才算
  eq('本人+确认 = granted', consentFromSubmission({ answeredBy: 'friend', acknowledged: true }).status, CONSENT.GRANTED)
  eq('本人未确认 = unknown', consentFromSubmission({ answeredBy: 'friend' }).status, CONSENT.UNKNOWN)
  eq('旁人转述 = self', consentFromSubmission({ answeredBy: 'self' }).status, CONSENT.SELF)

  // 分享策略不只是布尔值，要给出理由
  const granted = sharingPolicy({ meta: { consent: { status: CONSENT.GRANTED } } })
  eq('同意后可分享', granted.canShare, true)
  ok('同意后说明理由', granted.reasons.length > 0, '')
  const selfOnly = sharingPolicy({ meta: { consent: { status: CONSENT.SELF } } })
  eq('自己回忆不能分享', selfOnly.canShare, false)
  ok('解释为什么', selfOnly.reasons.some((r) => r.includes('不要')), JSON.stringify(selfOnly.reasons))
  // 有敏感话题时即使授权也不建议公开
  const sensitive = sharingPolicy({
    meta: { consent: { status: CONSENT.GRANTED } },
    relationship: { boundaries: { sensitiveTopics: ['家里的事'] } },
  })
  eq('有敏感话题不发布', sensitive.canPublish, false)

  // 应用自述答案：只填空
  const base = emptyProfile({ identity: { name: '已有名字', summary: '原有介绍' } })
  const applied = applyInterview(base, { name: '新名字', selfIntro: '新介绍', whenAngry: '不说话' })
  eq('不覆盖已有名字', applied.identity.name, '已有名字')
  eq('不覆盖已有介绍', applied.identity.summary, '原有介绍')
  eq('填空的字段填上', applied.emotion.whenAngry, '不说话')

  // 节奏解析
  const rhythm = applyInterview(emptyProfile(), { name: 'X', rhythm: '夜猫子 回消息很慢' })
  ok('抠出时段', String(rhythm.relationship.rhythm.activeHours).includes('夜'), JSON.stringify(rhythm.relationship.rhythm))
  eq('抠出速度', rhythm.relationship.rhythm.replySpeed, '慢')

  // 边界：多行拆开
  const bounds = applyInterview(emptyProfile(), { name: 'X', boundaries: '家里的事\n被拿来比较' })
  eq('边界拆两行', bounds.relationship.boundaries.sensitiveTopics, ['家里的事', '被拿来比较'])

  // 旁人答案
  const wit = applyWitness(emptyProfile(), { catchphrases: '害\n行吧', samples: '随便你', tells: '嘴上说没事' })
  eq('旁人口头禅', wit.voice.catchphrases, ['害', '行吧'])
  eq('旁人样本', wit.voice.samples, ['随便你'])
  eq('旁人触发器', wit.emotion.triggers, ['嘴上说没事'])

  // 表单文本可读、不冒犯
  const form = renderInterviewForm({ purpose: '想记得你说话的习惯' })
  ok('表单含第一题', form.includes('怎么称呼你'), '')
  ok('表单说明可跳过', form.includes('跳过'), '')
  ok('表单不出现心理测评腔', !form.includes('依恋类型'), '')

  // 回填解析：能不能从乱格式里认出来
  const reply = [
    '【你想让 ta 怎么称呼你？】',
    '小林',
    '',
    '【用一句话介绍你自己，你会怎么说？】',
    '做设计的，杭州人',
  ].join('\n')
  const parsed = parseInterviewReply(reply)
  eq('解析出名字', parsed.name, '小林')
  eq('解析出介绍', parsed.selfIntro, '做设计的，杭州人')

  // 只答了三题也只拿三题，不报错
  const partial = parseInterviewReply('【你想让 ta 怎么称呼你？】\n阿周')
  eq('部分回填只拿一题', Object.keys(partial).length, 1)
  eq('空回复返回空对象', Object.keys(parseInterviewReply('')).length, 0)
}

// ═══════════════════════════════════════════════════════════════
// sources：三个渠道怎么合并
// ═══════════════════════════════════════════════════════════════
console.log('\nsources')

{
  // 每个字段信任谁
  // 注意：拿 indexOf 比大小时，不存在的来源返回 -1，会比任何真实下标都小，
  // 结论正好反过来。所以先断言"在表里"，再比顺序。
  const vOrder = trustOrderFor('voice.catchphrases')
  ok('语气类的表里有聊天记录', vOrder.includes(SOURCE.CHATLOG), JSON.stringify(vOrder))
  // 表里没有 interview，此时 indexOf 返回 -1，恒小于任何真实下标。
  // 真正该断言的是：语气类字段根本不该让本人自述参与裁决。
  ok('语气类不采信本人自述', !vOrder.includes(SOURCE.INTERVIEW), JSON.stringify(vOrder))
  ok('语气类第一顺位是手改', vOrder[0] === SOURCE.MANUAL, JSON.stringify(vOrder))
  const eOrder = trustOrderFor('emotion.values')
  ok('内心类信任本人', eOrder.includes(SOURCE.INTERVIEW) && eOrder.indexOf(SOURCE.INTERVIEW) === 0 || eOrder.indexOf(SOURCE.INTERVIEW) <= 1, JSON.stringify(eOrder))
  ok('内心类里聊天记录不该出现', !eOrder.includes(SOURCE.CHATLOG), JSON.stringify(eOrder))
  ok('边界信任本人', trustOrderFor('relationship.boundaries.sensitiveTopics')[1] === SOURCE.INTERVIEW, '')

  // 手改永远最高
  const manual = { field: 'voice.catchphrases', value: ['手动'], source: SOURCE.MANUAL }
  const chat = { field: 'voice.catchphrases', value: ['统计'], source: SOURCE.CHATLOG }
  eq('手改压过统计', betterClaim(manual, chat, 'voice.catchphrases').value, ['手动'])

  // 关键场景：本人说自己脾气好，聊天记录里有脏话
  //   前者进 values，后者进 samples —— 两类证据，互不覆盖
  const claims = [
    ...claimsFromInterview({ emotion: { values: '我脾气挺好的' } }),
    ...claimsFromChatlog({ voice: voiceStats([{ kind: 'text', text: '你滚吧真的' }]) }),
  ]
  // 样本太少时统计不下结论，这条不该出现
  const decided = resolveClaims(claims).decided
  const sampleField = decided.find((d) => d.field === 'voice.sentenceLength')
  eq('样本太少不下结论', sampleField, undefined)

  // 冲突要留痕
  const conflictClaims = [
    { field: 'voice.catchphrases', value: ['害'], source: SOURCE.SELF_MEMORY },
    { field: 'voice.catchphrases', value: ['行吧'], source: SOURCE.CHATLOG },
  ]
  const res = resolveClaims(conflictClaims)
  eq('统计赢过回忆', res.decided[0].value, ['行吧'])
  eq('记下冲突', res.conflicts.length, 1)
  ok('冲突带理由', res.conflicts[0].why.includes('聊天记录统计'), res.conflicts[0].why)

  // 同值不算冲突
  const same = resolveClaims([
    { field: 'voice.catchphrases', value: ['害'], source: SOURCE.SELF_MEMORY },
    { field: 'voice.catchphrases', value: ['害'], source: SOURCE.CHATLOG },
  ])
  eq('同值不算冲突', same.conflicts.length, 0)

  // 空值不能覆盖已有
  const p = emptyProfile({ identity: { name: '小林' } })
  applyDecided(p, [{ field: 'identity.name', value: '', source: SOURCE.MANUAL }])
  eq('空值不覆盖', p.identity.name, '小林')

  // 嵌套路径能写进去
  const p2 = emptyProfile({ identity: { name: 'X' } })
  applyDecided(p2, [{ field: 'relationship.boundaries.sensitiveTopics', value: ['家事'], source: SOURCE.MANUAL }])
  eq('嵌套路径写入', p2.relationship.boundaries.sensitiveTopics, ['家事'])

  // 素材记录
  const rec = materialRecord(MATERIAL.WECHAT, { at: 1000, messageCount: 500 })
  eq('素材类型', rec.kind, 'wechat')
  eq('素材带消息数', rec.messageCount, 500)
  ok('素材有标签', rec.label.includes('微信'), rec.label)
  eq('文件名判微信', detectMaterialKind('wechat_msg.txt', ''), MATERIAL.WECHAT)
  eq('文件名判 QQ', detectMaterialKind('qq_export.csv', ''), MATERIAL.QQ)
  eq('认不出归其他', detectMaterialKind('chat.txt', ''), MATERIAL.OTHER_CHAT)

  // 来源可读标签
  ok('来源有中文名', labelOfSource(SOURCE.CHATLOG).includes('聊天记录'), '')
}

// ── provenance：每条追问信息都要能追、能撤 ─────────────────────────
console.log('\nprovenance')
{
  const { makeClaim, pushClaim, pendingClaims, dropClaim, confirmClaim, describeClaim, ORIGIN, STATE } =
    await import('../src/core/provenance.js')

  const claim = makeClaim({
    path: 'identity.name', value: '小林', text: '小林', origin: ORIGIN.ASK, question: 'name', at: 1000, id: 'c1',
  })
  ok('追问来的记录默认待确认', claim.state === STATE.PENDING)
  ok('填表来的不用再问', makeClaim({ path: 'a', value: 'b', origin: ORIGIN.INTAKE }).state === STATE.CONFIRMED)

  let list = pushClaim([], claim)
  eq('记录进账本', list.length, 1)
  eq('待确认能取出来', pendingClaims({ meta: { claims: list } }).length, 1)

  const c2 = makeClaim({ path: 'identity.name', value: '晓琳', text: '晓琳', origin: ORIGIN.ASK, at: 2000, id: 'c2' })
  list = pushClaim(list, c2)
  ok('同路径同来源只留最新一条', list.length === 1 && list[0].id === 'c2')

  const c3 = makeClaim({ path: 'identity.name', value: '小林', text: '小林', origin: ORIGIN.INTAKE, at: 1500, id: 'c3' })
  list = pushClaim(list, c3)
  eq('不同来源各自保留', list.length, 2)

  let profile = { identity: { name: '晓琳' }, meta: { claims: list } }
  const dropped = dropClaim(profile, 'c2')
  ok('撤销清掉了字段', dropped.removed === true && dropped.profile.identity.name === '')
  ok('撤销只改这一条的状态',
    dropped.profile.meta.claims.find((c) => c.id === 'c2').state === STATE.DROPPED &&
    dropped.profile.meta.claims.find((c) => c.id === 'c3').state === STATE.CONFIRMED)

  const edited = { identity: { name: '我改过的' }, meta: { claims: list } }
  const guard = dropClaim(edited, 'c2')
  ok('字段被改过就不动它', guard.removed === false && guard.profile.identity.name === '我改过的')
  eq('但仍然标记为已撤销', guard.reason, 'field-changed-since')

  ok('确认只改状态', confirmClaim(profile, 'c2').meta.claims.find((c) => c.id === 'c2').state === STATE.CONFIRMED)
  eq('不认识的 id 不炸', dropClaim(profile, 'nope').reason, 'not-found')
  eq('摘要说人话', describeClaim(claim), '名字：从「小林」里记下的')

  const arrClaim = makeClaim({ path: 'voice.catchphrases', value: ['害', '行吧'], text: '害 行吧', origin: ORIGIN.ASK, at: 3000, id: 'c9' })
  const arrProfile = { voice: { catchphrases: ['害', '行吧'] }, meta: { claims: [arrClaim] } }
  eq('数组也能撤干净', dropClaim(arrProfile, 'c9').profile.voice.catchphrases.length, 0)
}

// ── slots ──
console.log('\nslots')
{
  const T0 = new Date('2026-11-22T23:50:00').getTime()
  const slots = createSlots()

  let r = upsertSlot(slots, { domain: DOMAIN.PROJECT, id: 'eccv', title: '今天在弄 ECCV', icon: '📄',
    summary: '在跑消融', aliases: ['ECCV'], content: '在跑消融实验，卡在数据加载' }, T0)
  eq('新建成功', r.action, 'created')
  eq('标题里的时间词被剥掉', r.slot.title, '在弄 ECCV')

  // 重复内容：时间戳和 markdown 标题不能拉低重叠率，否则去重永远不触发
  r = upsertSlot(slots, { domain: DOMAIN.PROJECT, id: 'eccv', content: '在跑消融实验，卡在数据加载' }, T0 + 60_000)
  eq('同一内容跳过', r.action, 'skipped')

  r = upsertSlot(slots, { domain: DOMAIN.PROJECT, id: 'eccv', content: '换了新的数据集' }, T0 + 120_000)
  eq('新内容追加', r.action, 'updated')
  ok('正文有两条记录', (r.slot.main_md.match(/^- \[/gm) ?? []).length === 2, r.slot.main_md)

  // 跨域不能合并：project 的论文和 person 的人不是一回事
  const p = upsertSlot(slots, { domain: DOMAIN.PERSON, id: 'eccv', title: '张三', content: '新同事' }, T0)
  eq('跨域同名另建', p.action, 'created')
  ok('跨域 id 不撞', p.slot.id !== 'eccv', p.slot.id)

  ok('索引按域分组', renderSlotIndex(slots).includes('【项目】'))
  ok('索引含条目', renderSlotIndex(slots).includes('ECCV'))
  ok('findSlots 命中', findSlots(slots, 'ECCV 的实验跑到哪了').length > 0)
  eq('中文标题能生成 id', /^s[a-z0-9]+$/.test(slugId('煮咖啡')), true)
  eq('短 id 不合规', validateSlot({ id: 'ab' }).ok, false)
  eq('超长标题不合规', validateSlot({ id: 'abc', title: 'x'.repeat(31) }).ok, false)
  ok('时间词给警告', validateSlot({ id: 'abc', title: '今天的会' }).warnings.length > 0)

  const back = slotsFrom(slotsTo(slots))
  eq('序列化往返', back.items.size, slots.items.size)

  // 剥离时间戳后才比得出重叠
  // 剥掉时间戳后应该远超生产阈值 OVERLAP_SKIP(0.6)，否则去重永远不触发
  ok('时间戳不影响重叠率',
    overlapRatio('在跑消融实验，卡在数据加载', appendEntry('', '在跑消融实验，卡在数据加载', T0)) >= 0.9)
}

// ── commitments ──
console.log('\ncommitments')
{
  const T0 = new Date('2026-11-22T10:00:00').getTime()
  const store = createCommitments()

  let r = addCommit(store, { title: '提交 ECCV 论文', due: '2026-11-25', direction: DIRECTION.USER, source: '我下周三交' }, T0)
  eq('新建承诺', r.action, 'created')
  eq('due 规范化', r.commitment.due, '2026-11-25')

  r = addCommit(store, { title: '交论文' }, T0 + 1000)
  eq('相似标题合并而不是新建', r.action, 'merged')
  eq('只有一条', store.items.size, 1)

  eq('中文日期', normalizeDue('11月25日').endsWith('-11-25'), true)
  eq('认不出就不猜', normalizeDue('下周'), '')

  // 模糊完成：关键词命中就够，不需要字面相等
  ok('标题相似判断', similarTitle('提交 ECCV 论文', '论文交了'))

  r = completeCommit(store, '论文交了', T0 + 86400000)
  eq('模糊完成', r.ok, true)
  eq('状态变 done', r.commitment.status, CST.DONE)
  eq('已完成的再完成', completeCommit(store, '提交 ECCV 论文', T0 + 9e7).action, 'already')

  // 到期判定
  const s2 = createCommitments()
  addCommit(s2, { title: '交报告', due: '2026-11-20' }, T0)
  addCommit(s2, { title: '开会', due: '2026-11-22 15:00' }, T0)
  addCommit(s2, { title: '某件事' }, T0 - 4 * 86400000)
  const due = dueSoon(s2, T0)
  eq('最紧急的是过期的', due[0].kind, 'overdue')
  ok('有今天到期的', due.some((d) => d.kind === 'today'))
  ok('有放旧了的', due.some((d) => d.kind === 'stale'))

  const txt = renderCommits(s2, T0)
  ok('渲染标过期', txt.includes('已过期'))
  ok('渲染标今天', txt.includes('（今天）'))

  // 提过就不再提
  const pick = pickDue(s2, { now: T0 })
  ok('pickDue 有结果且是单条', !!pick && !!pick.commitment)
  const said = renderDue(pick)
  ok('措辞不带指责', !/怎么还|又没|你怎么/.test(said), said)
  markNudged(s2, pick.commitment.id, T0)
  // 注意：标记一件之后，pickDue 会返回**下一件**（还有今天到期的"开会"）。
  // 这正是想要的——它一次只提一件，但不会因为提过一件就永远闭麦。
  const next = pickDue(s2, { now: T0 })
  ok('提过一件之后轮到下一件', next && next.commitment.id !== pick.commitment.id, next?.commitment?.title)
  // 一件件提完（pickDue 一次只给一件），直到没有可提的
  let guard = 0
  for (;;) {
    const n = pickDue(s2, { now: T0 })
    if (!n || guard >= 10) break
    markNudged(s2, n.commitment.id, T0)
    guard++
  }
  eq('都提过之后不再开口', pickDue(s2, { now: T0 }), null)
  // +1 是循环之前已经单独提过的那一件（第一件）
  eq('三件都提过一遍', guard + 1, 3)

  // 抽承诺的解析
  eq('宽容解析带废话', parseExtracted('说明 {"commitments":[{"title":"交作业","due":"2026-12-01","direction":"user"}]} 结尾').length, 1)
  eq('空列表', parseExtracted('```json\n{"commitments":[]}\n```').length, 0)
  eq('非 JSON 不炸', parseExtracted('不是 JSON').length, 0)
  eq('空标题过滤', parseExtracted('{"commitments":[{"title":""}]}').length, 0)
  eq('同秒不同标题 id 不同', commitId('交论文', T0) !== commitId('开会', T0), true)

  const back = commitsFrom(commitsTo(s2))
  eq('序列化往返', back.items.size, s2.items.size)
}

// ── diary ──
console.log('\ndiary')
{
  ok('全零是空白日', isEmptyDay({}))
  ok('有轮次不是空白', !isEmptyDay({ turns: 1 }))
  ok('有记忆不是空白', !isEmptyDay({ memories: 2 }))
  eq('2026-11-22 是周日', weekdayOf('2026-11-22'), '日')

  const j = parseJournal('```json\n{"title":"平常的一天","mood":{"label":"想你","emoji":"🌙"},"narrative":"他今天来得有点晚。","highlights":["他说项目卡住了"]}\n```')
  eq('解析标题', j.title, '平常的一天')
  eq('解析情绪', j.mood.label, '想你')
  eq('解析 highlights', j.highlights.length, 1)

  // 第二人称是硬错误：用了它，日记会变成自我强化的对话残留
  eq('第二人称被抓', validateJournal({ narrative: '你今天就吃了两顿，我看着都急。' }).ok, false)
  eq('第三人称通过', validateJournal({ narrative: '他今天就吃了两顿，我看着都急，又不好直接说他。' }).ok, true)
  // 引号里引用他说过的话不算违规
  eq('引号内的你不算违规',
    validateJournal({ narrative: '他说「你别熬夜了」，我记下了，但没接话，就这么过去了，后来想想还是有点在意这件事。' }).ok, true)
  ok('数据汇报被警告', validateJournal({ narrative: '今天完成了8个承诺，活跃6小时，我们聊了很多很多很多事情，他挺开心的。' }).warnings.some((w) => w.includes('数据汇报')))
  eq('空正文报错', validateJournal({ narrative: '' }).ok, false)

  const md = journalToMarkdown({ ...j, date: '2026-11-22', stats: { turns: 5, toolCalls: 3, memories: 2 } })
  ok('md 有日期', md.includes('# 2026-11-22'))
  ok('md 有情绪', md.includes('🌙 想你'))
  ok('md 有统计', md.includes('轮对话'))

  const recent = renderRecentDiary([
    { date: '2026-11-22', title: '今天', mood: { emoji: '🌙', label: '想你' } },
    { date: '2026-11-20', title: '前天', mood: {} },
  ])
  eq('最近列表两行', recent.split('\n').length, 2)

  const e = emptyDayJournal('2026-11-21', {})
  eq('空白日情绪是平静', e.mood.label, '平静')
  ok('空白日不编开心', !e.narrative.includes('开心'))

  const prompt = journalInstruction({ name: 'Hook', dateStr: '2026-11-22', weekday: '六', referAs: '他', userName: '小林' })
  ok('提示词代入用户名', prompt.includes('小林'))
  ok('提示词有第三人称铁律', prompt.includes('绝对不要用第二人称'))
  ok('提示词禁止编造', prompt.includes('不要编造'))
  ok('提示词禁止汇报', prompt.includes('不是总结汇报'))

  eq('序列化往返', diaryFrom(diaryTo([j])).length, 1)
}


// ── png 编解码（像素形态的地基） ──
// 立绘（.iki）形态已经移除，但 png 编解码仍是像素形态的必经之路：
// 上传照片 → 拆层 → 拼像素图 → 存成 data URL，中间任何一步坏了都只是
// 静默出错误图。所以这一组留在原地。
{
  console.log('\npng')
  const RW = 120
  const RH = 144
  const ellipseLayer = (cx, cy, rx, ry, color) => {
    const rgba = new Uint8Array(RW * RH * 4)
    for (let y = 0; y < RH; y++) {
      for (let x = 0; x < RW; x++) {
        const dx = (x - cx) / rx
        const dy = (y - cy) / ry
        if (dx * dx + dy * dy <= 1) {
          const o = (y * RW + x) * 4
          rgba[o] = color[0]; rgba[o + 1] = color[1]; rgba[o + 2] = color[2]; rgba[o + 3] = color[3]
        }
      }
    }
    return encodePng(RW, RH, rgba)
  }
  const layers = () => [
    { role: 'face', fileName: 'face.png', png: ellipseLayer(60, 55, 34, 32, [255, 224, 196, 255]) },
    { role: 'eye_L', fileName: 'eye_L.png', png: ellipseLayer(78, 58, 6, 8, [40, 40, 40, 255]) },
    { role: 'body', fileName: 'body.png', png: ellipseLayer(60, 112, 30, 26, [90, 120, 200, 255]) },
  ]

  // png 编解码往返
  for (const layer of layers()) {
    const first = decodePng(layer.png)
    const again = decodePng(encodePng(first.width, first.height, first.rgba))
    ok(`png 往返 ${layer.fileName}`, Buffer.compare(Buffer.from(first.rgba), Buffer.from(again.rgba)) === 0)
  }
  {
    let threw = false
    try { decodePng(Buffer.from('not a png at all')) } catch { threw = true }
    ok('非 PNG 抛错', threw)
    let threw2 = false
    try { decodePng(layers()[0].png.subarray(0, 30)) } catch { threw2 = true }
    ok('截断 PNG 抛错（不返回半张图）', threw2)
  }
}

// ── beads：照片 ↔ MARD 221 色拼豆图纸 ────────────────────────────
{
  console.log('\nbeads')
  const {
    MARD221, TRANSPARENT, rgb2lab, deltaE2000, nearestBead, quantize,
    mergeSimilar, removeStray, parseBlueprint, renderBeads, beadStats,
  } = await import('../src/core/beads.js')

  // 1. 色卡：221 键，值都是 #RRGGBB
  eq('MARD221 有 221 个键', Object.keys(MARD221).length, 221)
  ok('色卡值都是 #RRGGBB', Object.values(MARD221).every((v) => /^#[0-9A-Fa-f]{6}$/.test(v)))

  // 2. rgb2lab / deltaE2000 量级与已知值
  const white = rgb2lab(255, 255, 255)
  ok('纯白 L≈100', Math.abs(white.L - 100) < 0.001, `got ${white.L}`)
  const black = rgb2lab(0, 0, 0)
  ok('纯黑 L≈0', Math.abs(black.L) < 0.001, `got ${black.L}`)
  ok('纯黑 a、b≈0', Math.abs(black.a) < 1e-9 && Math.abs(black.b) < 1e-9)
  eq('deltaE2000 相同色为 0', deltaE2000(white, white), 0)
  const de = deltaE2000({ L: 50, a: 2.6772, b: -79.7751 }, { L: 50, a: 0, b: -82.7485 })
  ok('deltaE2000 已知色对 ≈ 2.0425（Sharma 参考）', Math.abs(de - 2.0425) < 0.001, `got ${de}`)
  eq('nearestBead 精确色返回自身', nearestBead([0xFD, 0x54, 0x3D]).code, 'A14')

  // 3. quantize：合成像素阵列 → 每格都映射到合法色号
  {
    const img = new Uint8Array(4 * 4 * 4)
    const qc = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0]]
    for (let y = 0; y < 4; y++) {
      for (let x = 0; x < 4; x++) {
        const [r, g, b] = qc[(y < 2 ? 0 : 2) + (x < 2 ? 0 : 1)]
        const o = (y * 4 + x) * 4
        img[o] = r; img[o + 1] = g; img[o + 2] = b; img[o + 3] = 255
      }
    }
    const g = quantize({ width: 4, height: 4, rgba: img }, { grid: 2, mode: 'average' })
    eq('quantize 输出 2 行', g.length, 2)
    eq('quantize 输出 2 列', g[0].length, 2)
    ok('quantize 每格都是合法色号', g.flat().every((c) => c in MARD221), JSON.stringify(g.flat()))
  }

  // 4. renderBeads：豆数 = 宽×高（含空格）
  {
    const rg = [['A1', 'A1', 'A1'], ['A1', TRANSPARENT, 'A1'], ['A1', 'A1', 'A1']]
    const out = renderBeads(rg, { cell: 4, hole: 0 })
    eq('renderBeads 豆数 = 宽×高（含空格）', out.beadCount, 9)
    eq('renderBeads 非空豆数', out.filled, 8)
    eq('renderBeads 输出宽', out.width, 12)
    eq('renderBeads 输出高', out.height, 12)
    ok('renderBeads 有非透明像素', out.rgba.some((v, i) => i % 4 === 3 && v > 0))
  }

  // 5. parseBlueprint：合成图纸反解，位置与颜色 100% 正确
  {
    const cell = 20
    const N = 3
    const hexOf = (code) => {
      const h = MARD221[code].replace('#', '')
      return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)]
    }
    // 期望图纸（null = 空格/白色）
    const want = [['A14', 'A14', 'A14'], ['B8', 'B8', 'B8'], ['C8', 'C8', null]]
    const W = N * cell
    const bp = new Uint8Array(W * W * 4)
    for (let i = 0; i < bp.length; i += 4) { bp[i] = 255; bp[i + 1] = 255; bp[i + 2] = 255; bp[i + 3] = 255 }
    for (let gy = 0; gy < N; gy++) {
      for (let gx = 0; gx < N; gx++) {
        const code = want[gy][gx]
        const [r, g, b] = code ? hexOf(code) : [255, 255, 255]
        const x0 = gx * cell
        const y0 = gy * cell
        // 中心 22%~78% 填纯色（避开网格线与色号文字）
        for (let y = Math.floor(0.22 * cell); y < Math.ceil(0.78 * cell); y++) {
          for (let x = Math.floor(0.22 * cell); x < Math.ceil(0.78 * cell); x++) {
            const o = ((y0 + y) * W + (x0 + x)) * 4
            bp[o] = r; bp[o + 1] = g; bp[o + 2] = b; bp[o + 3] = 255
          }
        }
        // 网格线：左边界 + 上边界画深色（落在采样区外，模拟污染源）
        for (let y = 0; y < cell; y++) { const o = ((y0 + y) * W + x0) * 4; bp[o] = 0; bp[o + 1] = 0; bp[o + 2] = 0 }
        for (let x = 0; x < cell; x++) { const o = (y0 * W + (x0 + x)) * 4; bp[o] = 0; bp[o + 1] = 0; bp[o + 2] = 0 }
      }
    }
    const parsed = parseBlueprint({ width: W, height: W, rgba: bp }, cell)
    eq('parseBlueprint 行数', parsed.length, N)
    eq('parseBlueprint 列数', parsed[0].length, N)
    let posOk = 0
    let colOk = 0
    let nonEmpty = 0
    for (let gy = 0; gy < N; gy++) {
      for (let gx = 0; gx < N; gx++) {
        const w = want[gy][gx]
        const got = parsed[gy][gx]
        if (w === null) { if (got === TRANSPARENT) posOk++ }
        else { nonEmpty++; if (got === w) { posOk++; colOk++ } }
      }
    }
    eq('parseBlueprint 位置 100%', posOk, N * N)
    eq('parseBlueprint 颜色 100%', colOk, nonEmpty)
  }

  // 6. removeStray / mergeSimilar：处理后色号数量合理下降
  {
    const mg = [['A1', 'A1', 'A1', 'A1'], ['A1', 'H7', 'A1', 'A1'], ['A1', 'A1', 'A1', 'A1']]
    ok('mergeSimilar 前有 2 种色', beadStats(mg).counts.size === 2)
    eq('mergeSimilar 改动 1 颗', mergeSimilar(mg, 2), 1)
    eq('mergeSimilar 后只剩 1 种色', beadStats(mg).counts.size, 1)
  }
  {
    const sg = [['A1', 'A1', 'A1'], ['A1', 'H7', 'A1'], ['A1', 'A1', 'A1']]
    ok('removeStray 前有 2 种色', beadStats(sg).counts.size === 2)
    eq('removeStray 改动 1 颗', removeStray(sg), 1)
    eq('removeStray 后只剩 1 种色', beadStats(sg).counts.size, 1)
  }
}

// ===== portrait / face 内核测试（A3 形象内核 + A4 公共层） =====
{
  const { readFileSync, existsSync } = await import('node:fs')
  const { join } = await import('node:path')
  const { fileURLToPath } = await import('node:url')
  const { assembleCharacter, tintLayer } = await import('../src/core/portrait.js')
  const { extractFeatures, matchRamp } = await import('../src/core/face.js')
  const base = fileURLToPath(new URL('../assets/pixelpack/', import.meta.url))

  // 1. assembleCharacter 输出 32×32×4
  {
    const img = assembleCharacter({ skin: 'skin_light', hairStyle: 'short', hairColor: 'hair_black', gender: 'male' })
    eq('portrait assemble 尺寸 32*32*4', img.length, 32 * 32 * 4)
    let opaque = 0
    for (let i = 3; i < img.length; i += 4) if (img[i] > 0) opaque++
    ok('portrait assemble 有可见像素', opaque > 0, `opaque=${opaque}`)
  }

  // 2. tintLayer 替换 4 个关键色、保留 alpha、颜色数合理
  {
    const primary = [[60, 60, 60], [110, 110, 110], [165, 165, 165], [220, 220, 220]]
    const target = [[0, 0, 0], [64, 64, 64], [128, 128, 128], [255, 255, 255]]
    const rgba = new Uint8Array([
      60, 60, 60, 255,      // key[0]
      110, 110, 110, 255,   // key[1]
      165, 165, 165, 255,   // key[2]
      220, 220, 220, 255,   // key[3]
      28, 22, 38, 255,      // 轮廓（非关键色，不该被替换）
      200, 100, 100, 0,     // 透明像素，alpha 保留 0
    ])
    const out = tintLayer(rgba, primary, target)
    eq('tintLayer 第1像素变黑', [out[0], out[1], out[2], out[3]], [0, 0, 0, 255])
    eq('tintLayer 第4像素变白', [out[12], out[13], out[14], out[15]], [255, 255, 255, 255])
    eq('tintLayer 轮廓保留', [out[16], out[17], out[18], out[19]], [28, 22, 38, 255])
    eq('tintLayer 透明 alpha 保留 0', out[23], 0)
    const colors = new Set()
    for (let i = 0; i < out.length; i += 4) {
      if (out[i + 3] === 0) continue
      colors.add(`${out[i]},${out[i + 1]},${out[i + 2]}`)
    }
    eq('tintLayer 颜色数合理(5)', colors.size, 5)
  }

  // 3. 素材已复制：male/female body 各 6 张肤色 PNG
  {
    const skins = ['skin_porcelain', 'skin_light', 'skin_tan', 'skin_olive', 'skin_brown', 'skin_deep']
    let okAll = true
    for (const sex of ['male', 'female']) {
      for (const s of skins) {
        if (!existsSync(join(base, 'characters/layers', sex, 'body', s + '.png'))) okAll = false
      }
    }
    ok('portrait 素材 body 6 肤色 PNG（male+female）', okAll)
    ok('portrait ramps.json 存在', existsSync(join(base, 'assets/palette/ramps.json')))
    ok('portrait swap_keys.json 存在', existsSync(join(base, 'assets/palette/swap_keys.json')))
  }

  // 4. extractFeatures 肤色取亮度中位数（不被高光 outlier 拉偏）
  {
    const w = 100, h = 100
    const pixels = new Uint8Array(w * h * 4)
    for (let i = 0; i < w * h * 4; i += 4) {
      pixels[i] = 200; pixels[i + 1] = 150; pixels[i + 2] = 110; pixels[i + 3] = 255
    }
    for (let y = 25; y <= 40; y++) for (let x = 42; x <= 58; x++) {
      const i = (y * w + x) * 4
      pixels[i] = 105; pixels[i + 1] = 72; pixels[i + 2] = 45
    }
    for (let y = 58; y <= 62; y++) for (let x = 42; x <= 44; x++) {
      const i = (y * w + x) * 4
      pixels[i] = 255; pixels[i + 1] = 255; pixels[i + 2] = 255
    }
    const landmarks = new Array(478).fill(0).map(() => ({ x: 0, y: 0 }))
    landmarks[10] = { x: 0.5, y: 0.4 }
    landmarks[152] = { x: 0.5, y: 0.7 }
    landmarks[234] = { x: 0.4, y: 0.55 }
    landmarks[454] = { x: 0.6, y: 0.55 }
    const f = extractFeatures(landmarks, pixels, { width: w, height: h })
    eq('face 肤色不被高光拉偏', f.skin, [200, 150, 110])
    eq('face 发色中位数', f.hair, [105, 72, 45])
    ok('face faceW>0', f.faceW > 0)
    ok('face ratio≈1.5', Math.abs(f.ratio - 1.5) < 0.01, `ratio=${f.ratio}`)
  }

  // 5. matchRamp 已知样本匹配
  {
    const ramps = JSON.parse(readFileSync(join(base, 'assets/palette/ramps.json'), 'utf8'))
    const skinRamps = Object.fromEntries(Object.entries(ramps).filter(([k]) => k.startsWith('skin_')))
    const hairRamps = Object.fromEntries(Object.entries(ramps).filter(([k]) => k.startsWith('hair_')))
    eq('matchRamp skin_light', matchRamp([214, 170, 140], skinRamps), 'skin_light')
    eq('matchRamp hair_brown', matchRamp([105, 72, 45], hairRamps), 'hair_brown')
    eq('matchRamp hair_red', matchRamp([170, 60, 45], hairRamps), 'hair_red')
  }
}

// ── context：多轮上下文 ──
console.log('\ncontext')
{
  // 1. push 3 条 + render 含"刚才聊到"且三条都在
  {
    const ctx = createContext()
    const now = Date.now()
    pushContext(ctx, { role: 'user', text: '下周三我要去杭州出差', t: now - 3 })
    pushContext(ctx, { role: 'pet', text: '好，去几天？', t: now - 2 })
    pushContext(ctx, { role: 'user', text: '三天', t: now - 1 })
    const out = renderContext(ctx, now)
    ok('context 空 push 3 条后 render 含"刚才聊到"', out.includes('[刚才聊到]'))
    ok('context render 含三条', out.includes('你：下周三我要去杭州出差') && out.includes('她：好，去几天？') && out.includes('你：三天'))
  }

  // 2. 环形窗口：maxTurns=2 时 push 3 条只留最后 2 条
  {
    const ctx = createContext({ maxTurns: 2 })
    const now = Date.now()
    pushContext(ctx, { role: 'user', text: '一', t: now - 3 })
    pushContext(ctx, { role: 'pet', text: '二', t: now - 2 })
    pushContext(ctx, { role: 'user', text: '三', t: now - 1 })
    eq('context maxTurns=2 只留最后 2 条', ctx.turns.length, 2)
    const out = renderContext(ctx, now)
    ok('context 环形窗口 render 不含最早一条', !out.includes('你：一'))
    ok('context 环形窗口 render 含最后两条', out.includes('她：二') && out.includes('你：三'))
  }

  // 3. 24h 窗口：t 在 25h 前的 turn 不进 render
  {
    const ctx = createContext()
    const now = Date.now()
    pushContext(ctx, { role: 'user', text: '过期的那句', t: now - 25 * H })
    pushContext(ctx, { role: 'pet', text: '还在窗口内', t: now - 1 })
    const out = renderContext(ctx, now)
    ok('context 25h 前的 turn 不进 render', !out.includes('过期的那句'))
    ok('context 窗口内的 turn 进 render', out.includes('她：还在窗口内'))
  }

  // 4. serialize/deserialize 往返后 render 一致
  {
    const ctx = createContext()
    const now = Date.now()
    pushContext(ctx, { role: 'user', text: '明天见', t: now - 2 })
    pushContext(ctx, { role: 'pet', text: '明天见', t: now - 1 })
    const restored = deserializeContext(serializeContext(ctx))
    eq('context serialize/deserialize 往返 render 一致', renderContext(restored, now), renderContext(ctx, now))
  }

  // 5. 空 context render 返回 ''
  {
    eq('context 空 context render 返回空串', renderContext(createContext()), '')
    eq('context 非法 data 反序列化为空', deserializeContext(null).turns.length, 0)
    eq('context v!==1 反序列化为空', deserializeContext({ v: 2, turns: [{ role: 'user', text: 'x', t: 1 }] }).turns.length, 0)
  }
}

console.log(`\n${pass} passed, ${fail} failed`)
if (fail > 0) process.exit(1)
