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
 // Local concept matching and purchase evidence never select a SKU.
 function canonical(text){
  return text.normalize('NFKC').toUpperCase().replace(/\s+/g,'')
   .replace(/龙门架|水箱架/g,'水箱框架').replace(/引擎盖|发动机盖/g,'机盖')
   .replace(/叶子板/g,'翼子板').replace(/保险杠/g,'杠').replace(/倒车镜/g,'后视镜')
   .replace(/轮眉内衬|轮罩内衬/g,'轮内衬').replace(/上半截|上面那[个块]/g,'上体')
   .replace(/下半截|下面那[个块]/g,'下体').replace(/(EU5|U5)P(?!LUS)/g,'$1PLUS')
 }
 function history(d,c){
  const map=new Map()
  if(!c)return map
  for(const o of d.o){
   if(o.client!==c||![1,2].includes(o.status))continue
   for(const id of new Set(o.lines.map(l=>l.p))){
    const h=map.get(id)||{count:0,last:0}
    h.count++
    if(o.issued>h.last){h.last=o.issued;h.order=o.id}
    map.set(id,h)
   }
  }
  return map
 }
 function evidence(word,x,h){
  const a=canonical(word),b=canonical(x.name)
  if(!a)return {bonus:0,label:''}
  const models=t=>t.match(/[A-Z]+\d+[A-Z]*/g)||[]
  const model=models(a),target=models(b)
  const conflict=model.length&&!model.some(m=>target.includes(m))||
   [/\d{2}款/,/\d+孔/,/高配|低配|顶配/,/前|后/,/上体|下体/,/电镀|银灰|高光黑/,/不带纸箱|带纸箱/].some(re=>{
    const u=a.match(re),v=b.match(re)
    return u&&v&&u[0]!==v[0]
   })
  if(conflict)return {bonus:-100,label:''}
  const parts=/水箱框架|机盖|翼子板|后视镜|轮内衬|大灯|中网|日行灯|雾灯|前杠|后杠|雷达支架|亮条|格栅|尾灯/
  const part=a.match(parts)?.[0]
  const similar=!!part&&b.includes(part)
  const match=b.includes(a)||similar
  const label=h?'此客户买过 '+h.count+' 单'+(h.order?' · 最近单号 '+h.order:''):''
  return {bonus:(similar?40:0)+(b===a?80:0)+(match&&model.length?20:0)+(match&&h?Math.min(8,h.count*2):0),label}
 }
 // 先查完整货号，再分离数量，避免把货号尾数当作件数。
 function codeKey(value){return String(value??'').normalize('NFKC').trim().toUpperCase()}
 // 目录缩写仅替换尾数，不推断左右或中间编号。
 function codeKeys(value){
  const key=codeKey(value).replace(/\s*\/\s*/g,'/')
  const m=key.match(/^([A-Z]*\d{5,})\/(\d{1,2})$/)
  if(!m)return key?[key]:[]
  return [...new Set([key,m[1],m[1].slice(0,-m[2].length)+m[2]])]
 }
 function matchesCode(stored,input){
  return codeKeys(stored).includes(codeKey(input).replace(/\s*\/\s*/g,'/'))
 }
 function codeOrder(raw,products){
  const index=new Map()
  for(const x of products){
   for(const key of codeKeys(x.code))index.set(key,index.has(key)?null:x)
  }
  let found=false
  const items=raw.split(/[，,、。；;\n]+/).map(s=>s.trim()).filter(Boolean).map(word=>{
   const input=codeKey(word).replace(/\s*\/\s*/g,'/').replace(/^(?:编号\/货号|商品编码|货号|编号|编码)[:：]?\s*/,'')
   let key=input,q=0,unit='',label=''
   if(!index.has(key)){
    const m=input.match(/^(.+?)(?:\s*[×*X]\s*|\s+)(\d{1,4})\s*(件|个|对|只|套|台|支|张|根|条|片|盏|块)?$/)
    if(m){
     key=m[1].trim();q=Number(m[2]);unit=m[3]||''
     if(!index.has(key)){
      const split=key.match(/^(\S+)\s+(.+)$/)
      if(split&&index.has(split[1])){key=split[1];label=split[2]}
     }
    }
   }
   const coded=index.has(key)
   const looksLikeCode=/^(?:货号|商品编码|编号|编码)|^[A-Z]{1,5}[-]?\d{5,}/i.test(word)
   found||=coded||looksLikeCode
   const x=index.get(key)
   const names=products.filter(p=>codeKey(p.name)===key)
   const match=coded?x:!looksLikeCode&&names.length===1?names[0]:null
   const conflict=!!label&&codeKey(match?.name)!==label
   const auto=!!match&&match.price!=null&&q>0&&!conflict
   return {word,q,unit,side:'',auto,conflict,candidates:match?[{x:match}]:coded?products.filter(p=>matchesCode(p.code,key)).map(x=>({x})):[],
    reason:conflict?'货号与品名不一致':coded&&!x?'货号重复':!match?'未唯一匹配':!q?'请填写数量':match.price==null?'请补售价':coded?'货号匹配':'品名匹配'}
  })
  if(!found)return null
  if(/取消|改量|改到|改为|改成|不要|不用|延后/.test(raw))return {items:[],notes:['货号单含取消或改量，请先整理为最终清单']}
  return {items,byCode:true,notes:[]}
 }
 return {record,states,lookup,review,related,history,evidence,codeOrder,codeKey,codeKeys,matchesCode}
})()
