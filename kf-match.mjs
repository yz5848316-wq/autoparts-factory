import {orderInstruction} from './cloud-order.mjs'
import './learning.js'
import {inventory} from './ledger.mjs'

// 仅从固定公开词表重建分类信息，绝不把剩余自由文本交给模型。
const parts=['日间行车灯','日行灯','后视镜','倒车镜','后反光灯','反光片','后平灯','后弯灯','雾灯','大灯','尾灯','保险杠','前杠','后杠','中网','格栅','水箱框架','龙门架','翼子板','机盖','轮眉','内衬','导流板','底护板','防撞梁','雷达','门把手','亮条','支架']
const specs=['支架','安装','堵盖','盖板','灯框','饰条','亮条','外壳','总成','高配','低配','带纸箱','不带纸箱','上体','下体','电镀','高光黑','加强件']
const norm=s=>s.normalize('NFKC').toUpperCase().replace(/\s/g,'').replace(/(EU5|U5)P(?!LUS)/g,'$1PLUS')
function describe(text){
 const s=norm(text)
 const model=s.match(/^((?:[A-Z]+\d+[A-Z]*)(?:\/[A-Z]+\d+[A-Z]*)*)/)?.[0]||''
 const body=s.slice(model.length).replace(/-L\/R$/,'')
 const side=body.includes('左')?'左':body.includes('右')?'右':''
 const part=body.replace(/[左右（）()·]/g,'').replace(/^-+|-+$/g,'').replace(/(?<=框架|灯|支架|倒车镜|后视镜|盖板|中网)-(?=带纸箱|不带纸箱)/g,'').replace(/外后视镜|倒车镜/g,'后视镜').replace(/日间行车灯/g,'日行灯').replace(/保险杠/g,'杠').replace(/龙门架|水箱架/g,'水箱框架').replace(/叶子板/g,'翼子板').replace(/引擎盖/g,'机盖')
 const term=parts.find(t=>part.includes(t))
 const tags=specs.filter(t=>part.includes(t)&&!(t==='带纸箱'&&part.includes('不带纸箱')))
 const safe=term?[term,...(term==='雾灯'&&!/^[前后]/.test(part)?['位置未定']:[]),...tags.filter(t=>t!==term),...['前','后'].filter(t=>part.startsWith(t))]:[]
 return {model,part,side,safe,ambiguous:/左.*右|右.*左/.test(body)}
}
function relation(a,b){
 if(!a.model||!b.model)return 0
 if(a.model===b.model)return 2
 if(b.model.split('/').includes(a.model)||b.model==='U5/EU5PLUS'&&a.model==='U5PLUS')return 1
 return 0
}
function candidates(a,products,side){
 return products.flatMap(({x,b})=>{
  const fit=relation(a,b)
  if(!fit||x.price==null||!a.part||!b.part||b.side&&side&&b.side!==side)return []
  if(side&&x.name.endsWith(side==='左'?'-R':'-L'))return []
  for(const re of [/^前|^后/,/高配|低配/,/不带纸箱|带纸箱/,/上体|下体/,/\d+孔/]){
   const u=a.part.match(re),v=b.part.match(re)
   if(u&&v&&u[0]!==v[0])return []
  }
  const exact=a.part===b.part
  if(!exact&&(!a.safe.length||a.safe[0]!==b.safe[0]))return []
  if(!exact&&['支架','亮条','饰条','盖板','堵盖','灯框','加强件','外壳'].some(t=>a.part.includes(t)!==b.part.includes(t)))return []
  return [{x,b,exact,fit}]
 }).sort((u,v)=>Number(v.exact)-Number(u.exact)||v.fit-u.fit)
}
async function rank(tasks,key,request){
 if(!tasks.length||!key)return new Map()
 const response=await request('https://api.deepseek.com/v1/chat/completions',{
  method:'POST',redirect:'error',signal:AbortSignal.timeout(18000),
  headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},
  body:JSON.stringify({model:'deepseek-flash',thinking:{type:'disabled'},response_format:{type:'json_object'},max_tokens:1500,
   messages:[{role:'system',content:orderInstruction('汽配候选排序。按部件和规格判断，灯与支架、盖板与灯、前后不可混淆。只返回 JSON {"items":[{"row":1,"pick":1}]}。pick 为该行 choices 从1开始的序号，缺少配置、多个规格难区分或无合适项填0。')},
   {role:'user',content:JSON.stringify(tasks)}]})})
 if(!response.ok)throw Error()
 const choice=(await response.json()).choices[0]
 if(choice.finish_reason!=='stop')throw Error()
 const result=JSON.parse(choice.message.content).items
 if(!Array.isArray(result)||result.length>tasks.length)throw Error()
 const picks=new Map()
 for(const {row,pick} of result){
  if(!Number.isInteger(row)||!Number.isInteger(pick)||!tasks[row-1]||pick<0||pick>tasks[row-1].choices.length||picks.has(row))throw Error()
  picks.set(row,pick)
 }
 return picks
}
export async function matchDraft(data,lines,{key,request=fetch,raw='',fresh=false}={}){
 const rules=learning.states(data)
 const memories=new Map()
 const products=data.p.map(x=>({x,b:describe(x.name)}))
 const stock=inventory(data).items
 const tasks=[],pending=[]
 const result=lines.map(original=>{
  const l={...original}
  if(l.p&&!fresh)return l
  const memory=learning.lookup(data,'',raw||l.word,l,rules)
  if(memory?.blocked||memory&&l.p&&l.p!==memory.p){
   const suggestions=data.p.filter(x=>l.sourceCode&&learning.matchesCode(x.code,l.sourceCode)).map(x=>x.id)
   if(!memory.blocked)suggestions.push(memory.p)
   if(!memory.excluded.includes(l.p))suggestions.push(l.p)
   for(const field of ['p','price','name','cat','code'])delete l[field]
   l.suggestions=[...new Set(suggestions.filter(Boolean))].slice(0,5)
   l.conflict=true
   l.recommendation='共享规则存在冲突或已失效，请人工核对'
   return l
  }
  if(l.p)return l
  if(memory?.n)memories.set(l,memory)
  delete l.suggestions
  delete l.recommendation
  const a=describe(l.word)
  const ambiguous=a.ambiguous||l.side&&a.side&&l.side!==a.side
  const side=l.side||a.side
  const coded=l.sourceCode?products.filter(o=>learning.matchesCode(o.x.code,l.sourceCode)):[]
  // 错选项仍可手动查找。明确货号保留在首位，冲突时禁止预选。
  const excluded=memory?.excluded||[]
  const options=ambiguous?[]:candidates(a,products,side).filter(o=>!excluded.includes(o.x.id))
  if(ambiguous&&!coded.length)return l
  if((memory?.n||excluded.length)&&!ambiguous&&!l.sourceCode){
   const learned=products.find(o=>o.x.id===memory.p)
   const pair=stock.get(memory.p).slots.length===2
   const compatible=learning.evidence(l.word,learned.x).bonus>=0&&
    (pair?!!side:!side||learned.x.name.endsWith(side==='左'?'-L':'-R'))
   const different=options.some(o=>o.exact&&o.x.id!==memory.p)
   if(memory.auto&&compatible&&!different){
    const x=learned.x
    return {...l,p:x.id,name:x.name,price:x.price,cat:x.cat,code:x.code||'',side:pair?side:'',recommendation:'全厂共享规则预选'}
   }
   if(compatible&&!options.some(o=>o.x.id===memory.p))options.push({...learned,exact:false,fit:0})
   if((memory.prior||excluded.length)&&compatible)options.unshift(...options.splice(options.findIndex(o=>o.x.id===memory.p),1))
   if(different)l.conflict=true
  }
  const same=coded.length===1&&options.find(o=>o.x.id===coded[0].x.id)
  if(coded.length&&(!same||!same.exact)){
   l.suggestions=[...new Set([...coded.filter(o=>o.x.price!=null).map(o=>o.x.id),...options.map(o=>o.x.id)])].slice(0,5)
   l.recommendation='货号与规格需复核'
   l.conflict=true
   const choices=l.suggestions.map(id=>products.find(o=>o.x.id===id).b.safe)
   if(tasks.length<40&&a.safe.length&&choices.length&&choices.every(t=>t.length)){
    tasks.push({row:tasks.length+1,part:a.safe,choices})
    pending.push(l)
   }
   return l
  }
  if(!options.length)return l
  if(same)options.unshift(...options.splice(options.indexOf(same),1))
  const top=options[0]
  const pair=stock.get(top.x.id).slots.length===2
  const certain=!l.conflict&&top.exact&&(top.fit===2||same&&top.b.model==='U5/EU5PLUS')&&
   (same||!l.sourceCode&&options.filter(o=>o.exact).length===1)&&
   (pair?!!side:!top.b.side&&(!side||same&&!l.side))
  if(certain){
   delete l.conflict
   const x=top.x
   Object.assign(l,{p:x.id,name:x.name,cat:x.cat,price:x.price,code:x.code||'',side:pair?side:'',directionNote:pair?'':side,recommendation:same?'货号与品名一致':'规格一致'})
   return l
  }
  if(same)l.conflict=true
  const shortlist=options.slice(0,5)
  l.suggestions=shortlist.map(o=>o.x.id)
  l.recommendation=l.sourceCode&&!same?'核对外部货号':top.fit===1?'核对共用车型':side?'核对方向及配置':'核对配置'
  if(tasks.length<40&&a.safe.length&&shortlist.every(o=>o.b.safe.length)){
   tasks.push({row:tasks.length+1,part:a.safe,choices:shortlist.map(o=>o.b.safe)})
   pending.push(l)
  }
  return l
 })
 // 模型只看到当前候选的临时序号和去重确认数。
 pending.forEach((line,i)=>{
  const memory=memories.get(line)
  if(!memory)return
  const choice=line.suggestions.indexOf(memory.p)+1
  if(choice)tasks[i].memory={choice,confirmed:memory.n}
 })
 let cloud='未调用'
 if(tasks.length&&key){
  try{
   const picks=await rank(tasks,key,request)
   cloud='已复核'
   pending.forEach((l,i)=>{
    const pick=picks.get(i+1)
    if(pick&&!l.conflict&&!memories.get(l)?.prior){
     l.suggestions.unshift(...l.suggestions.splice(pick-1,1))
     l.recommendation='DeepSeek 建议 · '+l.recommendation
    }
   })
  }catch{cloud='已回退本机'}
 }
 return {lines:result,cloud}
}

// 早期微信草稿的原文逐行保存了外部货号。只接受与本行原词严格对齐的前缀。
export function sourceLines(order){
 const rows=order.raw.split('\n')
 return order.lines.map((line,i)=>{
  if(line.sourceCode||rows.length!==order.lines.length)return line
  const prefix=rows[i].match(/^([A-Za-z0-9./_-]{3,100}) /)?.[0]
  return prefix&&rows[i].startsWith(prefix+line.word+' ')?{...line,sourceCode:prefix.trim()}:line
 })
}

// 全厂共享确认次数，保留完整货号和品名校验。
export function trustedText(data,raw,client){
 try{
  const rows=parseTrustedRows(raw)
  const known=learning.states(data),out=[]
  for(const {code,name,q,unit,side} of rows){
   const hits=data.p.filter(x=>learning.matchesCode(x.code,code)&&
    x.name.normalize('NFKC').toUpperCase().replace(/\s/g,'')===name.normalize('NFKC').toUpperCase().replace(/\s/g,''))
   if(hits.length!==1||hits[0].price==null)return null
   const memory=learning.lookup(data,client,raw,{word:name,side,unit},known)
   if(!memory?.auto||memory.p!==hits[0].id)return null
   out.push({word:name,name,code,q,unit,side})
  }
  return out.length?out:null
 }catch{return null}
}
function parseTrustedRows(raw){
 if(typeof raw!=='string'||raw.length>3000)throw Error()
 return raw.split(/[，,。；;\n]+/).filter(s=>s.trim()).map(s=>{
  const m=s.trim().match(/^([A-Za-z0-9][A-Za-z0-9/_-]{2,99})\s+(.+?)\s+(\d{1,4})\s*([件个只块根片条盏套对]?)$/)
  if(!m||+m[3]<1||/[\/／]|待核|取消|改量|改为|不要/.test(m[2]))throw Error()
  const sides=[...m[2].matchAll(/[左右]/g)]
  if(sides.length>1)throw Error()
  return {code:m[1],name:m[2],q:+m[3],unit:m[4],side:sides[0]?.[0]||''}
 })
}
