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
 return inspect
})()
