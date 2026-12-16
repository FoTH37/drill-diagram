import { readFileSync } from 'node:fs'

const template = readFileSync(new URL('./player.html',import.meta.url),'utf8')
const controls = new Set([...template.matchAll(/\bid="([\w-]+)"/g)].map(m=>m[1]))
export const anchor = id => controls.has(id) ? 'page.'+id : id
const text = x => typeof x==='string' && x.trim().length>0
const dict = x => !!x && typeof x==='object' && !Array.isArray(x)
const scalar = x => text(x) || Number.isFinite(x)
const check = (ok,message) => { if (!ok) throw new Error(message) }

function diagram(page,layout) {
  const {list,paths,width,height,totalX,totalY} = layout(page,true)
  const nodes = list.map(({id,x,y,row,col,sub,label,note,page,tone,icon})=>
    ({id,x,y,row,col,sub,label,note,page,tone,icon:text(icon)?icon:undefined}))
  const edges = paths.map(({a,b,label,d,x,y})=>({from:a.id,to:b.id,label,d,x,y}))
  const {title,sub,columns,tab,eyebrow,crumb} = page
  const count = new Set(nodes.map(n=>n.col)).size
  check(columns===undefined || (Array.isArray(columns) && columns.length===count && columns.every(text)),title+' 的 columns 应与列数对应')
  for (const word of [tab,eyebrow]) check(word===undefined || text(word),title+' 的标题无效')
  return {title,sub,columns,tab,eyebrow,crumb,nodes,edges,width,height,totalX,totalY}
}

function automatic({nodes,edges}) {
  const byId = new Map(nodes.map(n=>[n.id,n]))
  function frame(indices,title) {
    const path = [edges[indices[0]].from,...indices.map(i=>edges[i].to)]
    const a = byId.get(path[0]), b = byId.get(path.at(-1))
    const name=edges[indices[0]].label
    return {path,indices,title:title||(text(name)?name:b.label),
      why:indices.length>1 ? (a.note?.[0] || a.sub) : b.sub,
      tag:indices.length>1 ? '整条路径' : '传递',
      metrics:{'起点':a.label,'终点':b.label}}
  }
  if (!edges.length) return [{name:'节点说明',steps:nodes.map(n=>({
    path:[n.id],title:n.label,tag:'节点',why:n.sub
  }))}]
  const incoming = new Set(edges.map(e=>e.to))
  const outgoing = new Map(edges.map((e,i)=>[e.from,i]))
  const chains = []
  if (incoming.size===edges.length && outgoing.size===edges.length) {
    for (const [from,i] of outgoing) {
      if (incoming.has(from)) continue
      const chain = [i]
      while (outgoing.has(edges[chain.at(-1)].to)) chain.push(outgoing.get(edges[chain.at(-1)].to))
      chains.push(chain)
    }
  }
  if (chains.flat().length!==edges.length) {
    return [{name:'逐条查看连线',unordered:true,steps:edges.map((_,i)=>frame([i]))}]
  }
  const scenarios = chains.map((chain,i)=>({
    name:chains.length===1?'完整路径':'路径 '+(i+1)+' · '+byId.get(edges[chain[0]].from).label,
    steps:chain.map(index=>frame([index]))
  }))
  if (chains.length>1) scenarios.unshift({
    name:'各条路径对照',unordered:true,
    steps:chains.map((chain,i)=>frame(chain,'路径 '+(i+1)))
  })
  return scenarios
}

function route(model,entry,where,auto) {
  const {path,values={},payload,progress={}} = entry
  const ids = new Set(model.nodes.map(n=>n.id))
  check(Array.isArray(path) && path.every(id=>ids.has(id)),where+' 的 path 应是本页节点编号数组')
  check(dict(values) && Object.entries(values).every(([id,v])=>ids.has(id)&&text(v)),where+' 的节点小字无效')
  check(dict(progress) && Object.entries(progress).every(([id,v])=>ids.has(id)&&Number.isFinite(v)&&v>=0&&v<=1),where+' 的进度应在 0 到 1 之间')
  check(payload===undefined || (path.length>1 && text(payload)),where+' 的 payload 需要一条传递路径')
  const indices = path.slice(1).map((to,i)=>{
    const from=path[i]
    if (auto && entry.indices) return entry.indices[i]
    const matches = model.edges.flatMap((edge,index)=>edge.from===from && edge.to===to ? [index] : [])
    const pick = entry.indices?.[i]
    check(pick===undefined ? matches.length===1 : matches.includes(pick),where+' 需要唯一的有向连线 '+from+' → '+to+'，平行边用 indices 指定')
    return pick??matches[0]
  })
  check(entry.indices===undefined || (Array.isArray(entry.indices)&&entry.indices.length===indices.length),where+' 的 indices 与路径不匹配')
  return {path,indices,values,progress,payload}
}

function sequence(id,page,models) {
  const r = page.replay
  const model = models.get(id)
  const auto = r===undefined
  check(auto || dict(r),id+' 的 replay 应为对象')
  const extra = r?.views ?? []
  check(Array.isArray(extra) && extra.every(key=>models.has(key)) && new Set([id,...extra]).size===extra.length+1,id+' 的回放视图不存在或重复')
  const views = [id,...extra]
  const list = auto ? automatic(model) : r.scenarios
  check(Array.isArray(list) && list.length,id+' 需要回放场景')
  const scenarios = list.map((scene,i)=>{
    const label = id+' 场景 '+(i+1)
    check(text(scene?.name) && Array.isArray(scene.steps) && scene.steps.length,label+' 缺少场景名或步骤')
    check(scene.unordered===undefined || typeof scene.unordered==='boolean',label+' 的 unordered 应是布尔值')
    const focus = (scene.focus??1)-1
    check(Number.isSafeInteger(scene.focus??1) && focus>=0 && focus<scene.steps.length,label+' focus 从 1 开始且不能超过总步数')
    const steps = scene.steps.map((s,j)=>{
      const at = label+' 第 '+(j+1)+' 步'
      check(text(s?.title)&&text(s.why),at+' 缺少 title 或 why')
      const {title,why,tag='本步',tone='green',metrics={}} = s
      check(text(tag) && ['green','blue','gold','red'].includes(tone),at+' 的 tag 或 tone 无效')
      check(dict(metrics) && Object.keys(metrics).length<=2 && Object.entries(metrics).every(([k,v])=>text(k) && (scalar(v) || (Array.isArray(v)&&v.length===2&&v.every(scalar)))),at+' 的 metrics 只能有一至两项，每项用单值或前后值')
      check(s.views===undefined || (dict(s.views) && Object.keys(s.views).every(key=>extra.includes(key))),at+' 存在未声明的视图')
      const routes = views.map(key=>{
        const spec = id===key ? s : s.views?.[key]
        check(dict(spec),at+' 缺少 '+key+' 视图路径，无传递时用空数组')
        return route(models.get(key),spec,at+' '+key,auto)
      })
      return {title,why,tag,tone,metrics:Object.entries(metrics),routes}
    })
    return {name:scene.name,focus,steps,unordered:!!scene.unordered}
  })
  return {views,scenarios}
}

export function prepare(pages,layout) {
  const models = new Map([...pages].map(([id,page])=>[id,diagram(page,layout)]))
  for (const [id,page] of pages) models.get(id).story=sequence(id,page,models)
  return models
}

export function interactive(models,id,original,single) {
  const subset = single ? models : models.get(id).story.views.map(key=>[key,models.get(key)])
  const json = JSON.stringify({id,single,pages:Object.fromEntries(subset)}).replaceAll('<','\\u003c')
  return template.replace(/@@(DATA|FALLBACK)@@/g,(_,type)=>type==='DATA'?json:original)
}
