// Shared by the browser and the single writer. Events are append-only.
globalThis.learning=(()=>{
 function key(raw,l){
  const word=l.word.trim()
  if(!word||/改成|改为|改到|不要|取消|不用|改量/.test(raw))return ''
  // Keep full context for inherited vehicle, year and specification.
  const context=raw.startsWith(word)&&/^(?:\s*\d+\s*(?:个|件|只|套))?$/.test(raw.slice(word.length))?word:raw
  return JSON.stringify([context,word,l.side||'',l.unit||''])
 }
 function record(d,o,role){
  const events=d.learning??=[]
  const seen=new Set()
  for(const l of o.lines){
   const k=key(o.raw,l),pair=JSON.stringify([k,l.p])
   if(!k||seen.has(pair)||events.some(e=>e.order===o.id&&e.k===k&&e.p===l.p))continue
   seen.add(pair)
   events.push({action:'确认',order:o.id,c:o.client,k,p:l.p,role,at:Date.now()})
  }
 }
 function states(d){
  const map=new Map(),events=d.learning||[]
  for(const [i,e] of events.entries()){
   if(e.action==='目录变更'){
    for(const s of map.values())if(s.status!=='撤销')Object.assign(s,{status:'失效',n:0,global:false})
    continue
   }
   const id=JSON.stringify([e.c,e.k]),old=map.get(id)
   if(e.action==='确认'){
    const same=old?.p===e.p
    const blocked=old&&old.status!=='撤销'&&(!same||['冲突','失效'].includes(old.status))
    const n=same?old.n+1:1
    map.set(id,{...e,i,n,status:blocked?'冲突':n>=5?'可预选':n>=3?'优先推荐':'候选',global:!!(same&&!blocked&&old.global)})
    if(blocked||[...map.values()].some(s=>s.global&&s.k===e.k&&s.p!==e.p))for(const s of map.values())if(s.k===e.k)s.global=false
   }else if(old){
    old.i=i
    if(e.action==='全局审核')old.global=true
    else Object.assign(old,{global:false,n:0,status:e.action==='撤销'?'撤销':'待积累'})
   }
  }
  return [...map.values()]
 }
 function review(d,b){
  const s=states(d).find(x=>x.i===b.index)
  if(!s||!['撤销','复核','全局审核'].includes(b.action)||s.status==='撤销')throw Error('请刷新学习中心')
  if(b.action==='全局审核'&&(s.n<5||s.status!=='可预选'||states(d).some(x=>x.k===s.k&&x.status!=='撤销'&&(x.p!==s.p||x.status==='冲突'))))throw Error('需连续五次且跨客户无冲突')
  d.learning.push({action:b.action,c:s.c,k:s.k,p:s.p,role:b.role,at:Date.now()})
 }
 function lookup(d,c,raw,l){
  if(!c)return
  const k=key(raw,l)
  const a=states(d).filter(s=>s.k===k)
  const s=a.find(s=>s.c===c)||a.find(s=>s.global)
  if(!s||s.status==='撤销')return
  const x=d.p.find(x=>x.id===s.p)
  const blocked=!x||x.price==null||['冲突','失效'].includes(s.status)
  return {...s,blocked,auto:!blocked&&s.n>=5,prior:!blocked&&s.n>=3}
 }
 // Retrieval only. Never use synonym similarity as proof of fit.
 function related(a,b){
  const concepts=[/龙门架|水箱框架|水箱架/,/叶子板|翼子板/,/引擎盖|机盖/,/前杠|前保险杠/,/后杠|后保险杠/,/倒车镜|后视镜/]
  return concepts.some(r=>r.test(a)&&r.test(b))
 }
 return {record,states,lookup,review,related}
})()
