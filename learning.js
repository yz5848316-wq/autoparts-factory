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
 // 保留事件原文，只在读取时生成单件关系。模糊上下文继续按原文隔离。
 function partIdentity(k){
  const [raw,word,side,unit]=JSON.parse(k)
  const norm=v=>v.normalize('NFKC').toUpperCase().replace(/\s+/g,'')
  const text=norm(word),source=norm(raw)
  const model=/(?:EU5|U5)(?:PLUS|P)?|[A-Z]+\d+[A-Z]*/g
  const lines=raw.split(/[，,、。；;\n]+/).map(norm).filter(Boolean)
  const head=lines[0]||''
  const header=lines.length>1&&/^(?:\d{2,4}款?)?[\u4e00-\u9fff]*[A-Z]+\d+[A-Z]*(?:高配|低配)?$/.test(head)
  const own=text.match(model)||[]
  const vehicles=new Set(source.match(model)||[])
  let context=''
  if(raw!==word){
   const pos=source.indexOf(text)
   if(header&&vehicles.size===1)context=head
   else if(pos<0||(!own.length&&source.slice(0,pos).match(model))||(!own.length&&/年款|\d{2}款|高配|低配|新款|老款/.test(source.slice(0,pos))))context=raw
   else {
    const prefix=source.slice(0,pos)
    const qualifier=prefix.match(/(?:\d{2,4}款?|新款|老款|高配|低配|左|右)+$/)
    if(qualifier)context=qualifier[0]
   }
  }
  return JSON.stringify([context,text,side,unit])
 }
 function states(d){
  const map=new Map(),events=d.learning||[],seen=new Set()
  for(const [i,e] of events.entries()){
   if(e.action==='目录变更'){
    for(const s of map.values())if(s.status!=='撤销')Object.assign(s,{status:'失效',n:0,global:false})
    continue
   }
   const part=partIdentity(e.k)
   const id=JSON.stringify([e.c,part]),old=map.get(id)
   if(e.action==='确认'){
    const pair=JSON.stringify([id,e.order,e.p])
    if(e.order!=null&&seen.has(pair))continue
    seen.add(pair)
    const same=old?.p===e.p
    const blocked=old&&old.status!=='撤销'&&(!same||['冲突','失效'].includes(old.status))
    const n=same?old.n+1:1
    map.set(id,{...e,part,i,n,status:blocked?'冲突':n>=5?'可预选':n>=3?'优先推荐':'候选',global:!!(same&&!blocked&&old.global),globalKey:old?.globalKey})
    if(blocked||[...map.values()].some(s=>s.global&&s.part===part&&s.p!==e.p))for(const s of map.values())if(s.part===part)s.global=false
   }else if(old){
    old.i=i
    if(e.action==='全局审核'){
     if(old.p===e.p&&old.status==='可预选')Object.assign(old,{global:true,globalKey:e.perPart?'':e.k})
    }else if(e.action==='纠错')Object.assign(old,{p:e.p,global:false,n:0,status:'待积累'})
    else if(!e.perPart&&old.k!==e.k)Object.assign(old,{global:false,n:0,status:'冲突'})
    else Object.assign(old,{global:false,n:0,status:e.action==='撤销'?'撤销':'待积累'})
    if(e.action==='纠错')for(const rule of map.values())if(rule.part===part&&rule.p!==e.p)rule.global=false
   }
  }
  return [...map.values()]
 }
 function review(d,b){
  const s=states(d).find(x=>x.i===b.index)
  if(!s||!['撤销','复核','全局审核','纠错'].includes(b.action)||s.status==='撤销')throw Error('请刷新学习中心')
  if(b.action==='全局审核'&&(s.n<5||s.status!=='可预选'||states(d).some(x=>x.part===s.part&&x.status!=='撤销'&&(x.p!==s.p||x.status==='冲突'))))throw Error('需连续五次且跨客户无冲突')
  const p=b.action==='纠错'?b.product:s.p
  if(b.action==='纠错'&&(p===s.p||!d.p.some(x=>x.id===p&&x.price!=null)))throw Error('请选择另一件有售价的商品')
  d.learning.push({action:b.action,c:s.c,k:s.k,p,role:b.role,at:Date.now(),perPart:true})
 }
 function lookup(d,c,raw,l,known){
  if(!c)return
  const k=key(raw,l)
  if(!k)return
  const part=partIdentity(k)
  const a=(known||states(d)).filter(s=>s.part===part)
  const s=a.find(s=>s.c===c)||a.find(s=>s.global&&(!s.globalKey||s.globalKey===k))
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
  // 微信复制可能丢失换行。多个货号挤在同一段时交给整单识别。
  if(raw.split(/[，,、。；;\n]+/).some(part=>(part.match(/\b[A-Z]{1,5}\d{5,}/gi)||[]).length>1))return null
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

// 同一客户的旧记录可能缺单位。仅作候选提示，不合并学习次数、不跨客户推断。
learning.orderHistory=function(d,order){
 const norm=s=>s.normalize('NFKC').toUpperCase().replace(/\s/g,'')
 const states=learning.states(d)
 return order.lines.map(l=>{
  const word=norm(l.word)
  const matches=states.filter(s=>{
   if(!order.client||s.c!==order.client||s.n<1||!['候选','优先推荐','可预选'].includes(s.status))return false
   const [context,text,side,unit]=JSON.parse(s.part)
   if(context||!text||unit&&unit!==l.unit||side&&side!==(l.side||word.match(/[左右]/)?.[0]))return false
   return word===text
  })
  const exact=learning.lookup(d,order.client,order.raw,l,states)
  if(exact?.blocked)return null
  const s=exact?.n?exact:matches.length===1?matches[0]:null
  if(!s||!d.p.some(x=>x.id===s.p&&x.price!=null))return null
  return {p:s.p,n:s.n,label:exact?.n?s.status:'历史叫法相同，核对单位'}
 })
}

// 微信与网页使用相同的单元格显示值，保留空列、货号前导零和备注。
learning.orderRows=function(ws,xlsx){
 if(!ws?.['!ref'])throw Error('工作表为空')
 const range=xlsx.utils.decode_range(ws['!fullref']||ws['!ref'])
 if(range.e.r>=5100||range.e.c>=256)throw Error('工作表范围过大')
 const rows=[]
 let size=0
 for(let r=range.s.r;r<=range.e.r;r++){
  const row=[]
  for(let c=range.s.c;c<=range.e.c;c++){
   const cell=ws[xlsx.utils.encode_cell({r,c})]
   if(cell?.t==='e'||(cell?.f||cell?.F)&&cell.v==null)throw Error('请核对公式和错误单元格')
   row.push(xlsx.utils.format_cell(cell).replace(/[\r\n\t]+/g,' ').trim())
  }
  if(!row.some(Boolean))continue
  size+=row.join(' ').length+1
  if(size>3001)throw Error('订单过长，请分段导入')
  rows.push(row)
 }
 if(!rows.length)throw Error('工作表为空')
 return rows
}
