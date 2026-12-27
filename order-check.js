// 网页与写入服务共用。独立读取原文数量，不复用模型返回的行数或合计。
globalThis.orderCheck=(()=>{
 const compact=value=>String(value||'').normalize('NFKC').toUpperCase().replace(/\s+/g,'')
 const quantity=/(?:\s*[×*]\s*|\s+|(?=\d+[件个只块根片条盏套对支台张箱包]$))(\d{1,4})\s*([件个只块根片条盏套对支台张箱包]?)$/
 function source(raw){
  const rows=[],notes=new Set()
  let total=null
  for(const part of raw.normalize('NFKC').split(/[,、。;；\n]+/)){
   const text=part.trim()
   if(!text||/^(?:(?:货号|商品编码|编号)\s+)?(?:品名|商品名称|名称)\s+数量(?:\s+单位)?$/.test(text))continue
   const sum=text.match(/^(?:合计|总计|总数量|数量合计)\s*:?\s*(\d+)\s*([件个只块根片条盏套对支台张箱包]?)$/)
   if(sum){
    if(total)notes.add('多处合计，请核对统计范围')
    total={q:Number(sum[1]),unit:sum[2]}
    continue
   }
   if(/改成|改为|改量|改到|取消|不要|不用|延后|追加|待核/.test(text)){
    notes.add('有改量、取消或待核内容，请逐项核实最终数量')
    continue
   }
   if(/左右各|各\s*\d|\d+\s*[/／]\s*\d+\s*[件个只块根片条盏套对]?$/.test(text)){
    notes.add('有拆分数量，请核对每个方向和规格')
    continue
   }
   const match=text.match(quantity)
   const label=match&&text.slice(0,match.index).trim()
   if(!label||!Number(match[1])||/[\d./+-]$/.test(label)&&!match[0].match(/^[\s×*]/)||
    /\d\s*[件个只块根片条盏套对]\s*\S|\d\s*[×*]\s*\d/.test(label)){
    notes.add('有标题、规格或数量不明确的行，请对照原文')
    continue
   }
   rows.push({label:compact(label),q:Number(match[1]),unit:match[2]})
  }
  return {rows,notes,total}
 }

 function inspect(raw,lines,products,split){
  const {rows,notes,total}=source(raw)
  const catalog=new Map(products.map(x=>[x.id,x]))
  const counts=new Map()
  const identity=l=>JSON.stringify([l.p,l.side||l.directionNote||''])
  for(const l of lines)if(l.p)counts.set(identity(l),(counts.get(identity(l))||0)+1)
  const comparable=!notes.size&&rows.length>0
  const units=new Set([...rows,...lines].map(x=>x.unit).filter(Boolean))
  if(total?.unit)units.add(total.unit)
  const mixed=units.size>1
  if(mixed)notes.add('单位不同，请分别核对各单位数量')
  const valid=lines.every(l=>Number.isInteger(l.q)&&l.q>0&&l.q<=9999)
  const sum=list=>list.reduce((n,l)=>n+l.q,0)
  const actual=valid&&!mixed?sum(lines):null
  const expected=comparable&&!mixed?sum(rows):null
  if(comparable&&rows.length!==lines.length)notes.add(rows.length>lines.length?'疑似漏行或合并，请核对原文':'疑似多行或拆分，请核对原文')
  if(expected!==null&&actual!==null&&expected!==actual)notes.add('数量相差 '+Math.abs(actual-expected))
  if(total&&actual!==null&&total.q!==actual)notes.add('原文标注合计 '+total.q+'，与当前数量不符')
  const remaining=new Set(rows)
  const result=lines.map(l=>{
   const product=catalog.get(l.p)
   const errors=[],warnings=[]
   if(!product)errors.push('待选商品')
   else if(product.price==null)errors.push('待补售价')
   else if(split(product)&&!['左','右'].includes(l.side))errors.push('缺少左右方向')
   if(!Number.isInteger(l.q)||l.q<1||l.q>9999)errors.push('数量无效')
   if(counts.get(identity(l))>1)warnings.push('商品重复')
   if(l.proposed&&l.p&&l.proposed!==l.p)warnings.push('已改选')
   if(l.conflict)warnings.push('规格或规则有冲突')
   if(l.sourceCode&&product&&!learning.matchesCode(product.code,l.sourceCode))warnings.push('货号不符')
   if(product?.saleUnit&&l.unit&&l.unit!==product.saleUnit)warnings.push('销售单位不同')
   const direction=l.side||l.directionNote||product?.name?.match(/-([LR])$/i)?.[1]?.toUpperCase()
   const word=compact(l.word)
   const labels=new Set([word,compact(l.sourceCode)+word])
   if(direction){
    const side=direction==='L'?'左':direction==='R'?'右':direction
    labels.add(word+side)
    labels.add(compact(l.sourceCode)+word+side)
    if(side==='左'&&word.includes('右')||side==='右'&&word.includes('左'))warnings.push('方向不符')
   }
   if(comparable){
    const matches=[...remaining].filter(row=>labels.has(row.label))
    const row=matches.find(r=>r.q===l.q)||matches[0]
    if(row){
     remaining.delete(row)
     if(row.q!==l.q)warnings.push('原文数量 '+row.q)
     if(row.unit&&row.unit!==l.unit)warnings.push('原文单位 '+row.unit)
    }else warnings.push('原文未逐行对应')
   }
   if(warnings.length)notes.add('请核对标记行')
   if(errors.length)return {level:'red',reason:errors.join(' · ')}
   if(warnings.length)return {level:'yellow',reason:warnings.join(' · ')}
   if(!comparable||mixed)return {level:'yellow',reason:'需对照原文'}
   if(l.learned||l.recommendation==='全厂共享规则预选')return {level:'green',reason:'共享规则一致'}
   if(word===compact(product.name)||l.recommendation==='货号与品名一致')
    return {level:'green',reason:l.sourceCode?'货号与品名一致':'品名一致'}
   return {level:'yellow',reason:'核对商品规格'}
  })
  if(comparable&&remaining.size)notes.add('未对应原文：'+[...remaining].slice(0,3).map(r=>r.label+' × '+r.q).join('、'))
  return {rows:result,notes:[...notes],expected,actual,count:comparable?rows.length:null,
   blocked:!lines.length||result.some(row=>row.level==='red')}
 }
 // 原文定位仅用于展示。引用原始片段，保留全角字符、前导零和改量说明。
 function sources(raw,lines){
  const fragments=raw.split(/[，,、。；;\r\n]+(?!\s*(?:改成|改为|改到|改量|不要了|取消|备注[:：]|(?:黑色|白色|银色|灰色|红色|高配|低配|不?带纸箱)\s*(?:$|[，,、。；;\r\n])))/u)
   .map(part=>part.trim()).filter(Boolean)
  let heading=''
  const parts=fragments.map((text,ref)=>{
   const normalized=text.normalize('NFKC')
   const match=normalized.match(quantity)
   const label=compact(match?normalized.slice(0,match.index):text)
   const split=/左右各|左\s*\/\s*右|右\s*\/\s*左|带纸箱\s*\/|\/\s*不?带纸箱/.test(normalized)
   const body=compact(text)
   if(/^(?:\d{2,4}款)?[A-Z]+\d+[A-Z]*(?:高配|低配)?$/.test(body))heading=text
   return {ref,text,label,body,heading,q:match?Number(match[1]):null,split}
  })
  // 同一商品在清单末尾另发改量时，原行和明确指向该商品的更正一起展示。
  for(const change of parts){
   const name=change.body.match(/^(.+?)(?:改成|改为|改到|取消|不要了)/)?.[1]
   if(!name)continue
   const targets=parts.filter(p=>p.ref<change.ref&&p.label===name)
   if(targets.length===1)targets[0].text+='\n'+change.text
  }
  function quote(part,line){
   if(!part)return null
   if(part.heading&&part.text!==part.heading&&compact(line.word).startsWith(compact(part.heading)))
    return {ref:part.ref,text:part.heading+'\n'+part.text}
   return {ref:part.ref,text:part.text}
  }
  const used=new Set(lines.map(l=>l.sourceRef).filter(Number.isInteger))
  return lines.map(l=>{
   if(Number.isInteger(l.sourceRef))return quote(parts[l.sourceRef],l)
   const word=compact(l.word),code=compact(l.sourceCode)
   if(!word&&!code)return null
   const labels=new Set([word])
   if(l.side){
    labels.add(word+l.side)
    labels.add(l.side+word)
   }
   const available=parts.filter(p=>!used.has(p.ref)||p.split)
   let matches=[]
   if(code){
    matches=available.filter(p=>compact(p.text.split(/[\s:：]+/)[0])===code||p.label===code+word)
    const named=matches.filter(p=>labels.has(p.label.slice(code.length)))
    if(named.length)matches=named
   }
   if(!matches.length)matches=available.filter(p=>labels.has(p.label)||labels.has(p.body))
   if(!matches.length)matches=available.filter(p=>p.heading&&labels.has(compact(p.heading)+p.label))
   if(!matches.length&&word){
    const base=word.replace(/(?:不带纸箱|带纸箱|左|右)$/,'')
    matches=available.filter(p=>{
     if(p.split&&base&&p.body.includes(base))return true
     const pos=p.body.indexOf(word)
     if(pos<0)return false
     // 仅允许前缀货号或车型，避免将「前杠」误指到「前杠支架」。
     const before=p.body.slice(0,pos),after=p.body.slice(pos+word.length)
     if(code&&before&&before!==code)return false
     return /^[A-Z0-9_./-]*$/.test(before)&&/^(?:$|[×*:\d]|改成|改为|取消|不要)/.test(after)
    })
   }
   const exact=matches.filter(p=>p.q===l.q)
   if(exact.length)matches=exact
   if(!matches.length||matches.some(p=>p.text!==matches[0].text))return null
   const part=matches[0]
   used.add(part.ref)
   return quote(part,l)
  })
 }
 inspect.sources=sources
 return inspect
})()
