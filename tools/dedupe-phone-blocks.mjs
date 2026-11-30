// 一次性清理：把每日日志里重复粘贴的「来自手机」段落合并（每个文件只保留最后一份，即内容最全的一份）
import fs from 'node:fs'
import path from 'node:path'

const dir = 'C:/Users/lyx20/.dsh/memory/workspaces/--E--dsworkplace--'
const files = fs.readdirSync(dir).filter((f) => /^\d{4}-\d{2}-\d{2}\.md$/.test(f))

for (const f of files) {
  const p = path.join(dir, f)
  const src = fs.readFileSync(p, 'utf8')
  const parts = src.split(/^## 来自手机 · (.+)$/m)
  if (parts.length < 3) continue
  // parts: [preamble, name1, body1, name2, body2, ...]
  const preamble = parts[0]
  const blocks = new Map()
  for (let i = 1; i < parts.length; i += 2) {
    const name = parts[i].trim()
    const body = parts[i + 1] ?? ''
    blocks.set(name, body) // 后来的覆盖前面的（后者内容更全）
  }
  let out = preamble
  for (const [name, body] of blocks) {
    out += `## 来自手机 · ${name}\n${body}`
  }
  const before = src.length
  fs.writeFileSync(p, out, 'utf8')
  console.log(f, 'blocks', (parts.length - 1) / 2, '→', blocks.size, `${before}→${out.length}`)
}
console.log('done')
