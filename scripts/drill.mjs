import { readFileSync, writeFileSync, mkdirSync, lstatSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { prepare, interactive, anchor } from './replay.mjs'

const tones = { backend:'#2f9e6e', accent:'#2f6feb', store:'#d08a2e', hardware:'#8b5cf6', external:'#8892a4' }
const marker = '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="generator" content="drill-diagram">'
const escape = text => text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;')
const nonempty = x => typeof x === 'string' && x.trim().length > 0
const natural = x => Number.isSafeInteger(x) && x >= 0

function check(condition, message) {
  if (!condition) throw new Error(message)
}

function readPages(dir) {
  const pages = new Map()
  const names = new Set(['all'])
  for (const filename of ['tree.json','modules.json']) {
    const path = join(dir, filename)
    if (filename === 'modules.json' && !lstatSync(path, { throwIfNoEntry:false })) continue
    const raw = readFileSync(path, 'utf8').replace(/^\uFEFF/, '')
    const { pages: group } = JSON.parse(raw)
    check(group && typeof group === 'object' && !Array.isArray(group), filename + ' 缺少 pages 对象')
    const stack = []
    for (const [token, key] of raw.matchAll(/[{}]|("(?:\\.|[^"\\])*")\s*:?/g)) {
      if (token === '{') stack.push(new Set())
      else if (token === '}') stack.pop()
      else if (token.trimEnd().endsWith(':')) {
        const name = JSON.parse(key)
        check(!stack.at(-1).has(name), filename + ' 重复的字段或页面 ' + name)
        stack.at(-1).add(name)
      }
    }
    for (const [id, page] of Object.entries(group)) {
      check(/^[\p{L}\p{N}_-]+$/u.test(id) && !/^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])$/i.test(id), '无效页面名 ' + id)
      check(!names.has(id.toLowerCase()), '页面名重复或已保留 ' + id)
      names.add(id.toLowerCase())
      pages.set(id, page)
    }
  }
  check(pages.size, '没有可渲染的页面')
  for (const [id, page] of pages) {
    const link = href => typeof href === 'string' && href.endsWith('.html') && pages.has(href.slice(0,-5))
    check(nonempty(page?.title) && typeof (page.sub ?? '') === 'string', id + ' 的标题或副标题无效')
    check(!page.crumb || (link(page.crumb.href) && nonempty(page.crumb.text)), id + ' 的上层链接无效')
    check(natural(page.gapX ?? 0) && natural(page.gapY ?? 0), id + ' 的间距无效')
    check(Array.isArray(page.nodes) && page.nodes.length && Array.isArray(page.edges ?? []), id + ' 需要 nodes 数组和可选的 edges 数组')
    const ids = new Set(), cells = new Set(), edges = new Set()
    for (const node of page.nodes) {
      const cell = node.row + ',' + node.col
      check(nonempty(node.id) && !ids.has(node.id), id + ' 节点编号缺失或重复 ' + node.id)
      check(natural(node.row) && natural(node.col) && !cells.has(cell), id + ' 坐标无效或重叠 ' + cell)
      check(nonempty(node.label) && nonempty(node.sub) && Object.hasOwn(tones, node.tone ?? 'accent'), id + ' 节点文字或颜色无效 ' + node.id)
      check(node.note === undefined || (Array.isArray(node.note) && node.note.every(nonempty)), id + ' 说明应为字符串数组 ' + node.id)
      check(node.page === undefined || link(node.page), id + ' 找不到目标页 ' + node.page)
      ids.add(node.id)
      cells.add(cell)
    }
    for (const edge of page.edges ?? []) {
      const key = JSON.stringify([edge.from,edge.to,edge.label ?? ''])
      check(ids.has(edge.from) && ids.has(edge.to) && typeof (edge.label ?? '') === 'string', id + ' 无效连线 ' + key)
      check(!edges.has(key), id + ' 重复连线 ' + key)
      edges.add(key)
    }
  }
  return pages
}

function layout({nodes, edges = [], gapX = 96, gapY = 54}, live = false) {
  const lane = 18
  const cols = [...new Set(nodes.map(n => n.col))].sort((a,b) => a-b)
  const rows = [...new Set(nodes.map(n => n.row))].sort((a,b) => a-b)
  const columns = cols.map(() => ({lanes:0, left:0, right:0, slots:new Map()}))
  const bands = rows.map(() => ({lanes:0}))
  const cards = new Map(nodes.map(n => [n.id, {...n, col:cols.indexOf(n.col), row:rows.indexOf(n.row)}]))
  function reserve(col,row) {
    if (!col.slots.has(row)) col.slots.set(row,{count:0})
    const slots = col.slots.get(row)
    return {slots, index:slots.count++}
  }
  const paths = edges.map(({from,to,label = ''}) => {
    const a = cards.get(from), b = cards.get(to)
    const start = a.col < b.col ? 'right' : 'left'
    const end = a.col > b.col ? 'right' : 'left'
    const first = columns[a.col + Number(start === 'right')]
    const last = columns[b.col + Number(end === 'right')]
    const w = label ? [...label].length * (live ? 15 : 12) + 14 : 0
    first[start] = Math.max(first[start],w)
    const x1 = first.lanes++, x2 = first === last ? x1 : last.lanes++
    const detour = first === last ? null : bands[Math.min(a.row,b.row)].lanes++
    const out = reserve(first,a.row)
    const inlet = first === last && a.row === b.row && a !== b ? out : reserve(last,b.row)
    return {a,b,label,w,start,end,first,last,x1,x2,detour,out,inlet}
  })
  const list = [...cards.values()]
  const height = 90 + lane * Math.max(0,...paths.map(p => Math.max(p.out.slots.count,p.inlet.slots.count) - 4))
  const width = live
    ? Math.max(224,...list.map(n => Math.max(80 + 14 * [...n.sub].length, 116 + 18 * [...n.label].length)))
    : Math.max(256,...list.map(n => Math.max(32 + 14 * [...n.sub].length, 94 + 17 * [...n.label].length)))
  const pad = live ? 32 : 8
  const top = live ? 21 : 10
  const extra = live ? Math.min(288,Math.max(0,(1150-2*pad-cols.length*width)/Math.max(1,cols.length-1))) : 0
  let x = pad, y = top
  for (const [i,col] of columns.entries()) {
    const space = Math.max(i ? Math.max(gapX,extra) : 0, col.lanes ? col.left + col.right + 52 + lane * (col.lanes-1) : 0)
    col.track = x + col.right + (space - col.left - col.right - lane * (col.lanes-1))/2
    col.x = x + space
    x = col.x + width
  }
  for (const band of bands) {
    band.y = y
    y += height + Math.max(gapY,band.lanes ? 30 + lane * (band.lanes-1) : 0)
  }
  for (const n of list) {
    n.x = columns[n.col].x
    n.y = bands[n.row].y
  }
  const port = (n,{slots,index}) => n.y + height/2 + (index - (slots.count-1)/2)*lane
  for (const p of paths) {
    const {a,b,start,end,first,last,x1,x2,detour} = p
    const sx = a.x + (start === 'right' ? width : 0), sy = port(a,p.out)
    const tx = b.x + (end === 'right' ? width + 2 : -2), ty = port(b,p.inlet)
    const mid = detour === null ? '' : ` V${Math.min(a.y,b.y)+height+15+lane*detour} H${last.track+lane*x2}`
    p.d = `M${sx} ${sy} H${first.track+lane*x1}${mid} V${ty} H${tx}`
    p.x = sx + (start === 'right' ? 8 : -8 - p.w)
    p.y = sy
    if (live) {
      p.x = first === last && a.row === b.row && a !== b ? (sx+tx)/2 : p.x+p.w/2
      p.y = a.col === b.col && a.row !== b.row ? (sy+ty)/2+4 : sy-13
    }
  }
  return {list,paths,width,height,totalX:x+pad,totalY:bands.at(-1).y+height+top + bands.at(-1).lanes*lane}
}

const style = `
:root{color-scheme:light;font:15px/1.6 "Segoe UI","Microsoft YaHei",sans-serif;color:#1b1f27;background:#fbfbfc}
*{box-sizing:border-box}
body{margin:0 auto;padding:24px clamp(14px,4vw,64px);max-width:1680px}
a{color:#2f6feb;text-decoration:none}
a:hover,summary:hover{text-decoration:underline}
section{padding:16px 0 36px;scroll-margin-top:12px}
section+section{border-top:1px solid #dfe4ec}
h1,h2,p{margin:0 0 10px;overflow-wrap:anywhere}
h1{font-size:clamp(22px,3vw,30px);line-height:1.3}
p{color:#536070}
nav{margin-bottom:12px}
.scroll{margin:22px 0;overflow:auto;padding:14px 10px;border:1px solid #dfe4ec;border-radius:16px;background:#fff}
.chart{position:relative;margin:auto}
svg{position:absolute;inset:0}
.card{position:absolute;background:white;color:inherit;border:1px solid #dfe4ec;border-left:4px solid var(--tone);border-radius:12px;
display:flex;flex-direction:column;justify-content:center;padding:0 12px;box-shadow:0 2px 6px #17203309}
.card:hover,.card:focus-visible{border-color:var(--tone);text-decoration:none;box-shadow:0 3px 10px #17203312}
strong{font-size:17px}
small{font-size:14px;color:#536070;margin-top:4px}
em{font-style:normal;font-size:13px;position:absolute;right:12px;top:12px;color:#52627a}
aside{display:none;position:fixed;inset:0 0 0 auto;width:min(400px,95vw);background:white;box-shadow:-6px 0 30px #17203318;padding:30px;overflow:auto;z-index:1}
aside:target{display:block}
aside h2{margin-top:24px}
details{margin:12px 0;border:1px solid #dfe4ec;border-radius:12px;background:white;padding:12px 18px;scroll-margin-top:18px}
details:target{border-color:#2f6feb}
summary{cursor:pointer;font-weight:600}
summary+p{margin-top:10px}
`

function render(id,page,single) {
  const {list,paths,width,height,totalX,totalY} = layout(page)
  const href = file => single ? '#' + anchor(file.slice(0,-5)) : file
  const arrow = 'arrow.' + id
  const lines = paths.map(p => `<path d="${p.d}" fill="none" stroke="#79828f" stroke-width="1.6" marker-end="url(#${arrow})"/>`)
  const labels = paths.filter(p=>p.label).map(p=>`<rect x="${p.x}" y="${p.y-8}" width="${p.w}" height="16" rx="4" fill="#f1f5fa"/>
<text x="${p.x+p.w/2}" y="${p.y+4}" text-anchor="middle" fill="#3d5069" font-size="12">${escape(p.label)}</text>`)
  const notes = []
  const cards = list.map((n,i) => {
    const note = `note.${id}.${i}`
    if (!n.page) {
      const body = [n.sub,...(n.note ?? [])].map(t => `<p>${escape(t)}</p>`).join('')
      notes.push(single ?
        `<details open id="${note}"><summary>${escape(n.label)}</summary>${body}</details>` :
        `<aside id="${note}"><a href="#${anchor(id)}">← 关闭说明</a><h2>${escape(n.label)}</h2>${body}</aside>`)
    }
    return `<a class="card" href="${n.page ? href(n.page) : '#'+note}" style="left:${n.x}px;top:${n.y}px;width:${width}px;height:${height}px;--tone:${tones[n.tone ?? 'accent']}">
<strong>${escape(n.label)}</strong><small>${escape(n.sub)}</small><em>${n.page ? '进入 →' : '说明'}</em></a>`
  })
  return `<section id="${anchor(id)}">
${page.crumb ? `<nav><a href="${href(page.crumb.href)}">← ${escape(page.crumb.text)}</a></nav>` : ''}
<h1>${escape(page.title)}</h1><p>${escape(page.sub ?? '')}</p>
<div class="scroll"><div class="chart" style="width:${totalX}px;height:${totalY}px">
<svg width="${totalX}" height="${totalY}" xmlns="http://www.w3.org/2000/svg">
<defs><marker id="${arrow}" viewBox="0 0 10 10" markerWidth="6" markerHeight="6" refX="10" refY="5" orient="auto">
<path d="M0 0L10 5L0 10Z" fill="#79828f"/></marker></defs>
${lines.join('\n')}
${labels.join('\n')}
</svg>
${cards.join('\n')}
</div></div>
${notes.join('\n')}
</section>`
}

function main() {
  check(process.argv.length === 3 && nonempty(process.argv[2]), '用法 node drill.mjs <主题目录>')
  const dir = resolve(process.argv[2])
  const pages = readPages(dir)
  const dist = join(dir,'dist')
  const files = new Map()
  const html = (title,content) => `${marker}<meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(title)}</title><style>${style}</style></head><body>${content}</body></html>\n`
  const first = pages.has('overview') ? 'overview' : pages.keys().next().value
  const models = prepare(pages,layout)
  const sections = []
  for (const [id,page] of pages) {
    files.set(id+'.html', html(page.title,interactive(models,id,render(id,page,false),false)))
    sections.push(render(id,page,true))
  }
  files.set('all.html',html(pages.get(first).title,interactive(models,first,sections.join('\n'),true)))
  if (!lstatSync(dist,{throwIfNoEntry:false})) mkdirSync(dist)
  check(lstatSync(dist).isDirectory(), 'dist 必须是普通目录')
  for (const file of files.keys()) {
    const path = join(dist,file)
    const stat = lstatSync(path,{throwIfNoEntry:false})
    check(!stat || (stat.isFile() && stat.nlink === 1 && readFileSync(path,'utf8').startsWith(marker)), '拒绝覆盖已有文件 ' + path)
  }
  for (const [file,content] of files) writeFileSync(join(dist,file),content)
  console.log(join(dist,'all.html'))
}

try {
  main()
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
