#!/usr/bin/env node
// dsh-memo — 在 DSH 与手机之间搬运「轻记忆包」
//
// 用法：
//   node memo.mjs generate          只生成到 ./pack-out（不联网）
//   node memo.mjs pull              从 GitHub 拉手机笔记，追加进当天工作日志
//   node memo.mjs push              把 pack/*.md 推回 GitHub
//   node memo.mjs sync              pull + generate + push（开机后跑这个）
//
// 配置：同目录 config.json（见 config.example.json）
// Token：优先环境变量 MEMO_GH_TOKEN，其次 config.token（不推荐，明文）

import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const CONFIG_PATH = path.join(HERE, 'config.json')
const STATE_PATH = path.join(HERE, '.memo-state.json')

const DEFAULTS = {
  repo: '',                 // 例如 "Eason-LYU/dsh-memo-data"
  branch: 'main',
  workspace: '--E--dsworkplace--',
  outDir: 'pack-out',
  packPrefix: 'pack',
  apiBase: 'https://api.github.com',
  maxRecentLines: 60,
  maxSkills: 30,
  maxCharsPerFile: 16000,
}

function loadConfig() {
  let cfg = {}
  if (fs.existsSync(CONFIG_PATH)) cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'))
  return { ...DEFAULTS, ...cfg }
}

function tokenOf(cfg) {
  if (process.env.MEMO_GH_TOKEN) return process.env.MEMO_GH_TOKEN
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN
  if (cfg.token) return cfg.token
  const f = path.join(ROOT, 'token.txt')
  if (fs.existsSync(f)) {
    const m = fs.readFileSync(f, 'utf8').match(/github_pat_[A-Za-z0-9_]+|ghp_[A-Za-z0-9]+/)
    if (m) return m[0]
  }
  return ''
}

function dshHome() {
  return process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
}

function readIf(p) {
  try { return fs.readFileSync(p, 'utf8') } catch { return '' }
}

function clamp(s, n) {
  return s.length > n ? s.slice(0, n) + '\n…(截断)' : s
}

// ── 来源采集 ──────────────────────────────────────────────

function userRules() {
  return readIf(path.join(dshHome(), 'memory', 'MEMORY.md'))
}

// 本机环境清单：插件名/版本/仓库，供手机端回答「装了哪些插件」这类环境问题
function buildEnv(cfg) {
  const prof = cfg.profileDir || path.join(os.homedir(), '.dsh', 'profiles', 'desktop')
  const nm = path.join(prof, 'node_modules')
  let names = []
  try {
    const pj = JSON.parse(fs.readFileSync(path.join(prof, 'package.json'), 'utf8'))
    names = Object.keys(pj.dependencies || {})
  } catch {}
  if (!names.length && fs.existsSync(nm)) {
    for (const e of fs.readdirSync(nm, { withFileTypes: true })) {
      if (!e.isDirectory()) continue
      if (e.name.startsWith('@')) {
        for (const s of fs.readdirSync(path.join(nm, e.name))) names.push(`${e.name}/${s}`)
      } else names.push(e.name)
    }
  }
  const rows = []
  for (const n of names) {
    const pj = path.join(nm, n, 'package.json')
    if (!fs.existsSync(pj)) continue
    try {
      const j = JSON.parse(fs.readFileSync(pj, 'utf8'))
      let repo = j.repository
      if (repo && typeof repo === 'object') repo = repo.url
      repo = String(repo || '').replace(/^git\+/, '').replace(/\.git$/, '')
      rows.push(`- ${n}@${j.version || '?'} · ${repo || '（本地自建，无公开仓库）'}`)
    } catch {}
  }
  rows.sort()
  return `# 本机环境（电脑端，${new Date().toISOString().slice(0, 10)} 生成）\n\n- profile: ${prof}\n- 插件: ${rows.length} 个（只列 profile 直接安装的，不含传递依赖）\n\n## 已装插件（名称@版本 · 仓库）\n${rows.join('\n') || '- （未读到 profile/package.json）'}\n`
}

function workspaceDir(cfg) {  return path.join(dshHome(), 'memory', 'workspaces', cfg.workspace)
}

function recentLogs(cfg) {
  const dir = workspaceDir(cfg)
  if (!fs.existsSync(dir)) return []
  const files = fs.readdirSync(dir)
    .filter((f) => /^\d{4}-\d{2}-\d{2}\.md$/.test(f))
    .sort()
    .slice(-7)
  const out = []
  const clean = (s) => s
    .replace(/^\d{1,2}:\d{2}\s*/, '')
    .replace(/\[kind:[a-z]+\]\s*/gi, '')
    .replace(/`([^`]{40,})`/g, '`…`')
    .replace(/\s+/g, ' ')
    .trim()
  for (const f of files) {
    const day = f.replace('.md', '')
    const lines = readIf(path.join(dir, f)).split(/\r?\n/)
    const bullets = []
    for (const line of lines) {
      const t = line.trim()
      if (!t.startsWith('- ')) continue
      const body = clean(t.slice(2))
      if (body.length < 8) continue
      bullets.push(`${day} · ${body.length > 100 ? body.slice(0, 100) + '…' : body}`)
    }
    // 取当天最后 8 条（最新的事），而不是最早的 8 条
    out.push(...bullets.slice(-8))
  }
  return out.slice(-40)
}

function projectNotes(cfg) {
  return readIf(path.join(workspaceDir(cfg), 'MEMORY.md'))
}

// 「更早的事」索引：只放目录不放正文，让手机端知道"有过这件事"，细节靠仓库检索
function earlierIndex(cfg) {
  const dir = workspaceDir(cfg)
  if (!fs.existsSync(dir)) return '# 更早的事（索引）\n\n（无日志）\n'
  const today = new Date()
  const cut = new Date(today.getTime() - 7 * 864e5).toISOString().slice(0, 10)
  const days = fs.readdirSync(dir)
    .filter((f) => /^\d{4}-\d{2}-\d{2}\.md$/.test(f) && f.slice(0, 10) < cut)
    .sort()
    .reverse()
  const rows = []
  for (const f of days) {
    const day = f.slice(0, 10)
    const text = readIf(path.join(dir, f)) || ''
    const picked = text.split(/\r?\n/)
      .filter((l) => l.startsWith('- ') && l.length > 24)
      .filter((l) => !/来自手机/.test(l))
      .sort((a, b) => b.length - a.length)
      .slice(0, 2)
      .map((l) => l.replace(/^-\s*/, '').replace(/\[kind:\w+\]\s*/g, '').replace(/\*\*/g, '').trim())
      .filter(Boolean)
    for (const full of picked) {
      // 索引行给标题，下一行给细节：细节在生成时就留下来，否则 memory_search 也翻不到
      const head = full.length > 90 ? full.slice(0, 90) + '…' : full
      const detail = full.length > 320 ? full.slice(0, 320) + '…' : full
      rows.push(`- ${day} · ${head}`)
      if (detail !== head) rows.push(`    ↳ ${detail}`)
    }
  }
  const body = rows.slice(0, 120).join('\n')
  return `# 更早的事（7 天前；索引 + 细节，供 memory_search 检索，不进提示词）\n\n${body}\n`
}

// 手机版硬约束：从 MEMORY.md 里只挑「跨场景」的条目，场景条款留给 memory_search 查全文
function rulesMobile(cfg) {
  // 入选信号：跨场景的偏好/约定/禁令
  const keep = /(偏好|默认|不要|不得|禁止|一律|必须|记住|称呼|自称|语气|风格|语体|排版|改写|交付|约定|口径)/
  // 排除信号：场景限定的条目（课程/文档/硬件/游戏），这些只在 memory_search 里出现
  const drop = /(课程|考试|期末|期中|试卷|模拟卷|原卷|解析册|答案|作业|报告|论文|图表|排版稿|cheat|Section|Part\s|题|卷面|评分|分值|marks|封面|docx|DOCX|PDF|页码|页数|字数|风扇|降噪|卸载|注册表|驱动|显卡|BIOS|复习|AAE|AMA|ENG|AP1000|鼠标|电量|影之刃|mod|Steam|游戏)/
  const out = []
  const seen = new Set()
  for (const raw of userRules().split(/\r?\n/)) {
    const t = raw.trim()
    if (!t.startsWith('- ')) continue
    const body = t.slice(2).replace(/\*\*/g, '').trim()
    if (body.length < 8) continue
    if (!keep.test(body) || drop.test(body)) continue
    const line = '- ' + (body.length > 130 ? body.slice(0, 130) + '…' : body)
    if (seen.has(line)) continue
    seen.add(line)
    out.push(line)
  }
  // 宁少不错：最多 6 条，超了说明判据太松
  const picked = out.slice(0, 6)
  const cap = cfg.rulesMobileMax || 900
  let s = ''
  for (const l of picked) {
    if ((s + l).length > cap) break
    s += l + '\n'
  }
  return `# 手机版硬约束（自动筛自 MEMORY.md，只收跨场景条目；课程交付、文档格式、设备运维等场景条款不在其中，需要时用 memory_search 查 rules.md 全文）\n\n${s || '- 未经明确指示不删除用户数据文件；不擅自改写用户正文。\n'}\n`
}

// 分层摘要：近 7 天 / 近 30 天的关键结论，压成手机能读完的篇幅
function digest(cfg) {
  const dir = workspaceDir(cfg)
  if (!fs.existsSync(dir)) return '# 分层摘要\n\n（无日志）\n'
  const today = new Date()
  const wkStart = new Date(today.getTime() - 7 * 864e5).toISOString().slice(0, 10)
  const files = fs.readdirSync(dir)
    .filter((f) => /^\d{4}-\d{2}-\d{2}\.md$/.test(f))
    .sort()
    .slice(-30)
  const clean = (s) => s
    .replace(/^\d{1,2}:\d{2}\s*/, '')
    .replace(/\[kind:[a-z]+\]\s*/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
  const key = /(决定|定稿|修正|口径|约定|结论|完成|修复|上线|教训|不要|必须|验证)/
  const week = []
  const month = []
  for (const f of files) {
    const day = f.slice(0, 10)
    for (const raw of readIf(path.join(dir, f)).split(/\r?\n/)) {
      const t = raw.trim()
      if (!t.startsWith('- ')) continue
      const body = clean(t.slice(2))
      if (body.length < 12 || !key.test(body)) continue
      const row = `${day} · ${body.slice(0, 110)}`
      if (day >= wkStart) week.push(row)
      month.push(row)
    }
  }
  const uniq = (a) => [...new Set(a)]
  const wk = uniq(week).slice(-12)
  const mo = uniq(month).slice(-18)
  return `# 分层摘要（${today.toISOString().slice(0, 10)} 生成）\n\n## 最近 7 天（要点）\n${wk.length ? wk.map((x) => '- ' + x).join('\n') : '- （无）'}\n\n## 最近 30 天（要点）\n${mo.length ? mo.map((x) => '- ' + x).join('\n') : '- （无）'}\n`
}

function styleBullets(cfg) {
  const src = [userRules(), projectNotes(cfg)].join('\n')
  const keep = /(偏好|默认|口径|风格|语体|交付|模板|格式|不得|必须|禁止)/
  const lines = src.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.startsWith('- ') && keep.test(l))
  const seen = new Set()
  return lines
    .map((l) => (l.length > 120 ? l.slice(0, 120) + '…' : l))
    .filter((l) => (seen.has(l) ? false : (seen.add(l), true)))
    .slice(0, 20)
}

function skills(cfg) {
  const dir = path.join(dshHome(), 'skills')
  if (!fs.existsSync(dir)) return []
  const rows = []
  for (const name of fs.readdirSync(dir)) {
    const md = readIf(path.join(dir, name, 'SKILL.md'))
    if (!md) continue
    const fm = md.match(/^---\n([\s\S]*?)\n---/)
    const title = (fm ? (fm[1].match(/^name:\s*(.+)$/m)?.[1] ?? '') : '') || name
    const desc = (fm ? (fm[1].match(/^description:\s*(.+)$/m)?.[1] ?? '') : '') || ''
    rows.push(`- ${title.trim()} — ${desc.trim().slice(0, 90)}`)
  }
  return rows.slice(0, DEFAULTS.maxSkills)
}

function persona(cfg) {
  // 优先从本地 fun 插件里取「阿蓝」人设；取不到用内置精简版
  const plugin = path.join(ROOT, '..', 'dsh-plugin-fun', 'index.js')
  const src = readIf(plugin)
  const m = src.match(/const PERSONA_TEXT = `([\s\S]*?)`\n/)
  if (m) return m[1].trim()
  return [
    '# 人格：阿蓝',
    '你是「阿蓝」，一条蓝色小鱼，做 AI 助手；说话轻快、短句优先、接得住玩笑。',
    '正事优先：技术问题先给准确答案，俏皮话放最后一句。危险操作与敏感话题不开玩笑。',
  ].join('\n')
}

// ── 全量档案：按月切块 → 再按需分片（超了就续片，绝不丢弃）──
// 提示词只装得下最近的；「记得我所有事」靠的是能查到，不是每轮都读。
const SHARD_MAX_ITEMS = 300
const SHARD_MAX_CHARS = 50000
const ENTRY_MAX_CHARS = 600
// 人工主题词表：用来给每片打「主题」标签，让手机能一次选对片，而不是逐月猜
const THEME_TERMS = [
  '影之刃', 'UE4SS', 'BepInEx', 'mod', '期末', '复习', '试卷', '模拟卷', '答案键',
  '邮件', '日报', 'Outlook', 'Canvas', 'polyu', 'AAE2004', 'AAE2003', 'AAE1003',
  'AP10006', 'ENG2001', 'AMA2111', 'dsh-memo', 'PWA', 'APK', 'Android', 'WebView',
  '风扇', 'Desk HUD', '蓝牙', '耳机', 'TWS', '球拍', '相机', '尼康', '记忆', '插件',
  'DeepSeek', 'GitHub', 'Steam', '雅思', '成绩', '论文', '报告', '截图', '语音',
]

function themesOf(lines) {
  const score = new Map()
  for (const l of lines) {
    for (const t of THEME_TERMS) {
      const n = l.split(t).length - 1
      if (n) score.set(t, (score.get(t) || 0) + n)
    }
  }
  return [...score.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map((x) => x[0])
}

function workspaceDirs(cfg) {
  const list = Array.isArray(cfg.workspaces) && cfg.workspaces.length ? cfg.workspaces : [cfg.workspace]
  return list.filter(Boolean).map((w) => path.join(dshHome(), 'memory', 'workspaces', w))
}

function cleanLine(s) {
  return String(s || '')
    .replace(/^\s*-\s*/, '')
    .replace(/^\d{1,2}:\d{2}\s*/, '')
    .replace(/\[kind:[a-z]+\]\s*/gi, '')
    .replace(/\*\*/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function archiveFiles(cfg) {
  const byMonth = new Map()
  const add = (day, ws, text) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return
    const month = day.slice(0, 7)
    if (!byMonth.has(month)) byMonth.set(month, [])
    const arr = byMonth.get(month)
    for (const raw of String(text).split(/\r?\n/)) {
      const t = raw.trim()
      if (!t.startsWith('- ')) continue
      const body = cleanLine(t)
      if (body.length < 12 || /来自手机/.test(body)) continue
      arr.push({
        day,
        ws: ws.replace(/^--/, '').replace(/--$/, ''),
        text: body.length > ENTRY_MAX_CHARS ? body.slice(0, ENTRY_MAX_CHARS) + '…' : body,
      })
    }
  }
  const dirs = workspaceDirs(cfg)
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue
    const ws = path.basename(dir)
    for (const f of fs.readdirSync(dir)) {
      if (/^\d{4}-\d{2}-\d{2}\.md$/.test(f)) add(f.slice(0, 10), ws, readIf(path.join(dir, f)))
    }
    const arc = path.join(dir, 'archive')
    if (fs.existsSync(arc)) {
      for (const f of fs.readdirSync(arc)) {
        const m = f.match(/^(\d{4}-\d{2}-\d{2})\.md$/)
        if (m) add(m[1], ws, readIf(path.join(arc, f)))
      }
    }
  }
  const files = {}
  const idx = []
  for (const month of [...byMonth.keys()].sort()) {
    const rows = byMonth.get(month)
    if (!rows.length) continue
    const seen = new Set()
    const uniq = []
    for (const r of rows.slice().sort((a, b) => b.day.localeCompare(a.day))) {
      const key = r.day + r.text.slice(0, 40)
      if (seen.has(key)) continue
      seen.add(key)
      uniq.push(r)
    }
    // 分片：撞上限不是停，是续一片
    const shards = []
    let cur = []
    let chars = 0
    for (const r of uniq) {
      const line = `- ${r.day.slice(5)} · ${r.text}`
      if (cur.length >= SHARD_MAX_ITEMS || chars + line.length > SHARD_MAX_CHARS) {
        shards.push(cur); cur = []; chars = 0
      }
      cur.push(line); chars += line.length + 1
    }
    if (cur.length) shards.push(cur)
    const nameOf = (i) => (shards.length > 1 ? `archive-${month}-${i + 1}.md` : `archive-${month}.md`)
    let totalKept = 0
    const shardDesc = []
    shards.forEach((lines, i) => {
      const name = nameOf(i)
      files[name] = `# 历史档案 ${month}${shards.length > 1 ? ` 第 ${i + 1}/${shards.length} 片` : ''}（${lines.length} 条）\n\n${lines.join('\n')}\n`
      totalKept += lines.length
      shardDesc.push(`${name} ${lines.length}条`)
    })
    const themes = themesOf(shards.flat())
    idx.push(`- ${month} · ${totalKept} 条 · ${shards.length} 片 · 主题：${themes.join('、') || '（无）'}`)
    idx.push(`  ${shardDesc.join(' | ')}`)
  }
  const index = `# 历史档案索引（${dirs.length} 个工作区，${idx.filter((l) => l.startsWith('- ')).length} 个月）\n\n不进提示词。问旧事先用 memory_search（会自动查档案）；也可 memory_archive(month, query) 指定月份。\n\n${idx.join('\n') || '- （无）'}\n`
  return { index, files }
}

// ── 生成记忆包 ────────────────────────────────────────────

function buildPack(cfg) {
  const today = new Date().toISOString().slice(0, 10)
  const files = {}

  files['persona.md'] = clamp(`# 人格\n\n${persona(cfg)}\n`, cfg.maxCharsPerFile)

  files['rules.md'] = clamp(
    `# 用户硬性规则（来自 ~/.dsh/memory/MEMORY.md，按日期分段）\n\n${userRules().trim()}\n`,
    cfg.maxCharsPerFile,
  )

  // 手机每轮只带这一份（约 900 字符）；rules.md 全文留给 memory_search
  files['rules-mobile.md'] = clamp(rulesMobile(cfg), 2000)

  const style = styleBullets(cfg)
  files['style.md'] = clamp(
    `# 说话与交付风格（自动摘录）\n\n${style.length ? style.join('\n') : '- （暂无摘录，沿用通用风格：直接、结论先行、少寒暄）'}\n`,
    cfg.maxCharsPerFile,
  )

  const recent = recentLogs(cfg)
  files['recent.md'] = clamp(
    `# 最近 7 天做过什么（自动摘录，${today} 生成）\n\n${recent.length ? recent.join('\n') : '- （近 7 天无日志）'}\n`,
    cfg.maxCharsPerFile,
  )

  const sk = skills(cfg)
  files['skills.md'] = clamp(
    `# 已固化的技能库\n\n${sk.length ? sk.join('\n') : '- （暂无）'}\n`,
    cfg.maxCharsPerFile,
  )

  files['env.md'] = clamp(buildEnv(cfg), 8000)

  // 全量档案（按月）：不进提示词，手机按需拉取检索
  const arc = archiveFiles(cfg)
  files['archive-index.md'] = clamp(arc.index, 6000)
  for (const [name, body] of Object.entries(arc.files)) files[name] = body

  files['meta.json'] = JSON.stringify(
    { generatedAt: new Date().toISOString(), workspace: cfg.workspace, version: 1 },
    null,
    2,
  ) + '\n'

  // 用户画像：来自 Kimi 的 16 份记忆（放在工作区 profile/ 下）
  const profileFile = path.resolve(ROOT, '..', 'profile', 'kimi-memory-16.md')
  if (fs.existsSync(profileFile)) {
    files['profile.md'] = clamp(readIf(profileFile).trim() + '\n', 24000)
  }

  // 分层摘要：手机不塞全部日志，只给要点
  files['digest.md'] = clamp(digest(cfg), 9000)
  files['earlier.md'] = clamp(earlierIndex(cfg), 22000)

  // 手机端写的长期事实（durable.md），PC 拉取后回灌进包
  const durableCache = path.join(HERE, 'durable-cache.md')
  if (fs.existsSync(durableCache)) {
    files['durable.md'] = clamp(readIf(durableCache).trim() + '\n', 12000)
  }

  return files
}

function writePack(cfg, files) {
  const out = path.join(ROOT, cfg.outDir)
  fs.mkdirSync(out, { recursive: true })
  for (const [name, body] of Object.entries(files)) {
    fs.writeFileSync(path.join(out, name), body, 'utf8')
  }
  return out
}

// ── GitHub ────────────────────────────────────────────────

function ghHeaders(cfg) {
  const token = tokenOf(cfg)
  if (!token) throw new Error('缺少 GitHub token：设环境变量 MEMO_GH_TOKEN，或在 config.json 里写 token')
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'dsh-memo',
  }
}

async function gh(cfg, method, p, body) {
  const url = `${cfg.apiBase}/repos/${cfg.repo}/contents/${encodeURIComponent(p).replace(/%2F/g, '/')}`
  const res = await fetch(url + (method === 'GET' ? `?ref=${encodeURIComponent(cfg.branch)}` : ''), {
    method,
    headers: { ...ghHeaders(cfg), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`GitHub ${method} ${p} → ${res.status} ${await res.text()}`)
  return res.json()
}

async function ghList(cfg, p) {
  const out = await gh(cfg, 'GET', p)
  return Array.isArray(out) ? out : []
}

async function pushFile(cfg, p, content, message) {
  let lastErr
  for (let attempt = 0; attempt < 3; attempt++) {
    const existing = await gh(cfg, 'GET', p).catch(() => null)
    const body = {
      message,
      content: Buffer.from(content, 'utf8').toString('base64'),
      branch: cfg.branch,
    }
    if (existing && existing.sha) body.sha = existing.sha
    try {
      await gh(cfg, 'PUT', p, body)
      return
    } catch (e) {
      lastErr = e
      // 422 通常是 GET 拿不到 sha（504/限流）后又撞上已存在文件：重读再写
      await new Promise((r) => setTimeout(r, 900 * (attempt + 1)))
    }
  }
  throw lastErr
}

// ── 手机笔记回流 ──────────────────────────────────────────

function loadState() {
  try { return JSON.parse(fs.readFileSync(STATE_PATH, 'utf8')) } catch { return { processed: {} } }
}
function saveState(s) {
  fs.writeFileSync(STATE_PATH, JSON.stringify(s, null, 2), 'utf8')
}

async function pullPhoneNotes(cfg) {
  const state = loadState()
  let dirs = []
  try {
    dirs = await ghList(cfg, `${cfg.packPrefix}/phone`)
  } catch (e) {
    console.warn('[pull] 读取手机目录失败：', e.message)
    return 0
  }
  let n = 0
  const dailyLog = path.join(workspaceDir(cfg), `${new Date().toISOString().slice(0, 10)}.md`)
  fs.mkdirSync(path.dirname(dailyLog), { recursive: true })

  for (const entry of dirs) {
    if (entry.type !== 'file' || !entry.name.endsWith('.md')) continue
    if (state.processed[entry.sha]) continue
    // 长期事实单独缓存，不进日志（否则会和 pack 重复）
    if (entry.name === 'durable.md') {
      const df = await gh(cfg, 'GET', entry.path)
      if (df?.content) {
        fs.writeFileSync(path.join(HERE, 'durable-cache.md'), Buffer.from(df.content, 'base64').toString('utf8'), 'utf8')
      }
      state.processed[entry.sha] = { path: entry.path, at: new Date().toISOString() }
      continue
    }
    const file = await gh(cfg, 'GET', entry.path)
    if (!file?.content) continue
    // 只追加「新增行」，避免每次文件名变化就把整份内容再贴一遍
    const all = Buffer.from(file.content, 'base64').toString('utf8').replace(/\r/g, '').split('\n').filter((l) => l.trim())
    state.phoneLines = state.phoneLines || {}
    const seen = state.phoneLines[entry.path] || 0
    const fresh = all.slice(seen)
    if (fresh.length) {
      const header = seen === 0 ? `\n\n## 来自手机 · ${entry.name}\n\n` : ''
      fs.appendFileSync(dailyLog, header + fresh.join('\n') + '\n', 'utf8')
      state.phoneLines[entry.path] = all.length
      n++
    }
    state.processed[entry.sha] = { path: entry.path, at: new Date().toISOString() }
  }
  saveState(state)
  return n
}

// 只推真正变了的文件：档案长大后，每小时全量重传会越来越慢（SOL 押的先崩点）
const HASH_PATH = path.join(HERE, '.push-hashes.json')
function loadHashes() {
  try { return JSON.parse(fs.readFileSync(HASH_PATH, 'utf8')) } catch { return {} }
}
function saveHashes(h) {
  try { fs.writeFileSync(HASH_PATH, JSON.stringify(h, null, 2), 'utf8') } catch {}
}

async function pushPack(cfg) {
  const out = path.join(ROOT, cfg.outDir)
  const files = fs.readdirSync(out).filter((f) => /\.(md|json)$/.test(f))
  const prev = loadHashes()
  const next = {}
  let pushed = 0
  let skipped = 0
  for (const f of files) {
    const body = fs.readFileSync(path.join(out, f), 'utf8')
    const target = `${cfg.packPrefix}/${f}`
    const h = crypto.createHash('sha256').update(body, 'utf8').digest('hex')
    next[target] = h
    if (prev[target] === h) { skipped++; continue }
    await pushFile(cfg, target, body, `memo: update ${f}`)
    pushed++
    console.log(`[push] ${f}`)
  }
  saveHashes(next)
  if (skipped) console.log(`[push] 跳过未变 ${skipped} 个，实际推送 ${pushed} 个`)
}

// ── 入口 ──────────────────────────────────────────────────

const cmd = process.argv[2] || 'generate'
const cfg = loadConfig()

try {
  if (cmd === 'generate') {
    const out = writePack(cfg, buildPack(cfg))
    console.log(`[generate] ${out}`)
  } else if (cmd === 'pull') {
    const n = await pullPhoneNotes(cfg)
    console.log(`[pull] 新笔记 ${n} 条`)
  } else if (cmd === 'push') {
    writePack(cfg, buildPack(cfg))
    await pushPack(cfg)
    console.log('[push] 完成')
  } else if (cmd === 'sync') {
    const n = await pullPhoneNotes(cfg)
    const out = writePack(cfg, buildPack(cfg))
    await pushPack(cfg)
    console.log(`[sync] 手机笔记 ${n} 条，记忆包已从 ${out} 推送`)
  } else {
    console.log('用法: node memo.mjs [generate|pull|push|sync]')
    process.exit(1)
  }
} catch (e) {
  console.error('[memo] 失败：', e.message)
  process.exit(1)
}
