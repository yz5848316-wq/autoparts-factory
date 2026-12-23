import {randomUUID} from 'node:crypto'
export const blank=()=>({p:[],s:[],c:[],o:[],mem:[],nick:[],entries:[],audit:[],rev:0})
const valid=(v,m)=>{if(!v)throw Error(m)}
function txt(v,max=160){const t=String(v??'').trim();valid(t.length<=max,'字段过长');return t}
export function catalog(d,b){
 const {type,id,remove}=b
 valid(['c','s','p'].includes(type),'档案类型无效')
 const a=d[type],x=a.find(t=>t.id===id),name=txt(b.name),code=txt(b.code,80)
 valid(name,'名称不能为空')
 if(remove){
 valid(x&&!d.moves?.some(m=>m.p===id)&&!d.entries.some(e=>e.party===id)&&!d.o.some(o=>o.client===id||o.lines.some(l=>l.p===id))&&!d.nick.some(n=>n.c===id),'档案已关联单据，不能删除')
 a.splice(a.indexOf(x),1);return
 }
 valid(!id||x,'档案已变化')
 valid(!a.some(y=>y!==x&&(y.name===name||code&&code===y.code)),'名称或编码重复：'+name)
 if(type==='p'&&x&&b.saleUnit!=null&&txt(b.saleUnit)!==(x.saleUnit||'')&&d.moves?.some(m=>m.p===x.id))
  valid((txt(b.saleUnit)||'件')===(x.saleUnit||'件'),'已有库存流水，不可直接更改计量单位')
 const y=x||{id:type+randomUUID()}
 Object.assign(y,{name,code})
 if(type==='p'){
 valid(b.price===null||Number.isFinite(b.price)&&b.price>=0&&b.price<1e7&&Math.abs(b.price*100-Math.round(b.price*100))<0.00001,'售价须为非负数，最多两位小数')
 Object.assign(y,{origin:txt(b.origin??y.origin,24),saleUnit:txt(b.saleUnit??y.saleUnit,8),price:b.price,alias:txt(b.alias,500),cat:txt(b.cat,40)})
 }
 if(!x)a.unshift(y)
 return y
}
export function post(d,r){
 const party=txt(r.party),v=d.s.some(x=>x.id===party),date=txt(r.date),kind=txt(r.kind),ref=txt(r.ref),note=txt(r.note,500),other=!!r.other,base=txt(r.base),amount=r.amount
 valid(v||d.c.some(x=>x.id===party),'往来单位不存在')
 valid(/^\d{4}-\d\d-\d\d$/.test(date)&&!isNaN(Date.parse(date))&&new Date(date).toISOString().slice(0,10)===date,'日期无效')
 const kinds=['期初',v?'采购':'出货',v?'付款':'收款','退货','补差','返差']
 valid(kinds.includes(kind),'业务类型与账本不符')
 valid(Number.isSafeInteger(amount)&&Math.abs(amount)<=1e12&&(kind==='期初'||(kinds.indexOf(kind)===1||kind==='补差'?amount>0:amount<0)),'金额方向或数值错误')
 const a=d.entries.filter(e=>e.party===party&&e.other===other)
 valid(!a.some(e=>e.kind===kind&&e.date===date&&e.amount===amount&&e.note===note&&e.ref===ref&&e.base===base),'疑似重复流水，请补充不同单号或摘要')
 if(kind==='期初')valid(!a.some(e=>e.kind==='期初'||e.date<date),'已有期初或更早记录，请勿重复结转')
 else valid(!a.some(e=>e.kind==='期初'&&e.date>date),'日期早于期初')
 if(base){
 const src=a.find(e=>e.id===base&&e.kind===kinds[1])
 valid(src&&date>=src.date,'原单或日期无效')
 if(kind==='退货')valid(src.amount+a.filter(e=>e.base===base&&e.kind==='退货').reduce((n,e)=>n+e.amount,amount)>=0,'累计退货金额超过原单')
 }
 valid((r.qty==null||Number.isFinite(r.qty))&&(r.unit==null||Number.isSafeInteger(r.unit)),'无效数量或单价')
 d.entries.push({id:randomUUID(),qty:r.qty,unit:r.unit,party,date,kind,amount,ref,note,other,base})
}
export function batch(d,b){
 valid(b.rows?.length>0&&b.rows.length<=5000,'每批 1–5000 行')
 for(const [i,r] of b.rows.entries())try{
 if(['c','p','s'].includes(b.type))catalog(d,{...r,type:b.type,id:null,remove:false})
 else{
 valid(['our','their'].includes(b.type)&&['c','s'].includes(r.side)&&txt(r.name),'缺少往来单位')
 let party=d[r.side].find(x=>x.name===txt(r.name))||catalog(d,{type:r.side,name:r.name})
 post(d,{...r,party:party.id,other:b.type==='their'})
 }
 }catch(e){throw Error('第 '+(i+1)+' 条：'+e.message+'。整批未写入')}
}

// 库存只从流水回放，旧版整单按原销售行分配，绝不从历史销售额推算。
const sides=split=>split?['左','右']:['']
function defaultSplit(x){
 return /L\s*[/、&]\s*R|左\s*[/、和]?\s*右|右\s*[/、和]?\s*左/i.test(String(x.name||'').normalize('NFKC'))
}
const emptySlot=side=>({side,qty:0,known:false,limit:null})
export function inventory(d){
 const items=new Map(d.p.map(x=>[x.id,{p:x.id,slots:sides(defaultSplit(x)).map(emptySlot),locked:false}]))
 const entries=new Map(d.entries.map(e=>[e.id,e]))
 const orders=new Map(),seen=new Set(),credits=new Map(),receipts=new Set()
 for(const o of d.o)if(o.saleEntry)orders.set(o.saleEntry,o.lines.map(l=>({p:l.p,total:l.q,price:l.price,side:l.side||'',sent:0,back:0,bySide:{}})))
 valid(d.moves===undefined||Array.isArray(d.moves),'库存流水格式错误')
 for(const m of d.moves||[]){
  const item=items.get(m.p),q=m.qty,e=entries.get(m.entry)
  valid(item&&Number.isSafeInteger(q),'库存商品或数量异常')
  const legacy=m.kind===undefined,kind=legacy?(q>0?'采购':'发货'):m.kind
  const key=JSON.stringify([m.batch||m.entry,m.p,m.line,m.side])
  valid(!seen.has(key),'库存批次重复')
  seen.add(key)
  if(!legacy)valid(m.batch&&m.ref&&m.name&&m.role&&['','左','右'].includes(m.side),'库存流水缺少来源')
  else valid(!m.batch&&!m.side&&m.line===undefined,'旧流水格式异常')
  if(kind==='分侧实盘'){
   valid(item.slots.length===1&&[m.left,m.right].every(v=>Number.isSafeInteger(v)&&v>=0)&&q===m.left+m.right-item.slots[0].qty,'请核对左右实盘')
   item.slots=sides(true).map((side,i)=>({...emptySlot(side),known:true,qty:i?m.right:m.left}))
   item.locked=true
   continue
  }
  if(kind==='分侧设置'){
   valid(!item.locked&&q===0&&typeof m.split==='boolean','已有流水，不能直接切换分侧')
   item.slots=sides(m.split).map(emptySlot)
   continue
  }
  if(!item.locked)item.slots=sides(!legacy&&!!m.side).map(emptySlot)
  item.locked=true
  const slot=item.slots.find(s=>s.side===(m.side||''))
  valid(slot,'请核对库存方向')
  if(kind==='采购'){
   valid(q>0&&e&&!e.other&&e.ref===m.ref&&e.kind==='采购'&&e.qty===q&&e.amount===q*e.unit&&!receipts.has(e.id),'采购流水与应付不一致')
   receipts.add(e.id)
  }else if(kind==='发货'||kind==='退回'){
   const lines=orders.get(m.entry)
   valid(lines&&e&&!e.other&&e.kind==='出货'&&e.ref===m.ref,'缺少对应销售明细')
   if(legacy){
    const matches=lines.filter(l=>l.p===m.p)
    valid(q<0&&matches.reduce((n,l)=>n+l.total,0)===-q,'旧出库数量不符')
    for(const l of matches){l.sent=l.total;l.bySide['']=l.total}
   }else{
    const row=lines[m.line]
    valid(Number.isInteger(m.line)&&row?.p===m.p&&(!m.side||!row.side||row.side===m.side),'销售行或方向不符')
    const n=row.bySide[m.side]||0
    if(kind==='发货'){
     valid(q<0&&row.sent-q<=row.total,'超过订单待发数量')
     row.sent-=q
    }else{
     const credit=entries.get(m.credit)
     valid(q>0&&q<=n+(m.side?row.bySide['']||0:0)&&credit&&!credit.other&&credit.kind==='退货'&&credit.base===e.id&&credit.party===e.party,'请核对已发未退数量和退款单')
     row.back+=q
     credits.set(credit.id,(credits.get(credit.id)||0)+q*Math.round(row.price*100))
    }
    if(q>n){row.bySide['']-=q-n;row.bySide[m.side]=0}
    else row.bySide[m.side]=n-q
   }
  }else{
   valid(!m.entry&&m.note,'缺少操作说明')
   if(kind==='预警'){
    valid(q===0&&Number.isSafeInteger(m.limit)&&m.limit>=0,'预警值无效')
    slot.limit=m.limit
    continue
   }
   if(kind==='期初'||kind==='盘点'){
    valid(!slot.known||kind==='盘点','已盘点，请勿重复录期初')
    valid(m.actual===slot.qty+q&&m.actual>=0,'实盘数量异常')
    slot.known=true
   }else if(kind==='完工入库')valid(q>0,'入库数量无效')
   else valid(kind==='纠错'&&q!==0,'库存操作无效')
  }
  slot.qty+=q
  if(legacy)valid(slot.qty>=0,'旧流水出现负库存')
  valid(Number.isSafeInteger(slot.qty),'库存数量超限')
 }
 for(const [id,n] of credits)valid(entries.get(id).amount===-n,'退回金额与原单不符')
 return {items,orders}
}
export function stock(d,b){
 const {items,orders}=inventory(d)
 const moves=d.moves??=[],at=Date.now(),date=new Date(at+28800000).toISOString().slice(0,10)
 const batch=txt(b.token,100)
 valid(batch.length>8&&!moves.some(m=>m.batch===batch),'本次操作已保存，请刷新')
 const common={at,date,role:b.role,batch,note:txt(b.note,160)}
 const rows=[],products=new Map(d.p.map(x=>[x.id,x]))
 const build=(p,side='')=>{
  const x=products.get(p)
  valid(x&&items.get(p).slots.some(s=>s.side===side),'请核对商品和左右方向')
  return {...common,p,name:x.name,side,unit:x.saleUnit||'件'}
 }
 const amount=v=>Number.isSafeInteger(v)&&v>=0&&v<=9999999
 if(b.op==='receive'){
  const row=build(b.product,b.side),{party,qty,unit}=b,ref=txt(b.ref,80)
  valid(d.s.some(x=>x.id===party)&&ref,'请核对供应商和收货行号')
  valid(amount(qty)&&qty>0&&Number.isSafeInteger(unit)&&unit>0,'请核对数量和采购单价')
  valid(!d.entries.some(e=>!e.other&&e.party===party&&e.kind==='采购'&&e.ref===ref),'该供应商已有此采购编号，请核对')
  post(d,{party,qty,unit,date,ref,kind:'采购',amount:qty*unit,note:row.name+row.side})
  rows.push({...row,kind:'采购',qty,entry:d.entries.at(-1).id,ref})
 }else if(b.op==='adjust'){
  const p=b.product,item=items.get(p),kind=b.kind
  valid(item&&common.note,'请选择商品并填写操作原因')
  const row={...build(p,b.side),kind,ref:'KC-'+batch,qty:0}
  const slot=item.slots.find(s=>s.side===row.side)
  if(kind==='分侧设置'){
   valid(!item.locked&&typeof b.split==='boolean','已有流水，请按实盘分侧')
   row.split=b.split
  }else if(kind==='分侧实盘'){
   valid(item.slots.length===1&&amount(b.left)&&amount(b.right),'请录入左右实际数')
   Object.assign(row,{left:b.left,right:b.right,qty:b.left+b.right-slot.qty})
  }else if(kind==='期初'||kind==='盘点'){
   valid(amount(b.qty),'请输入非负整数')
   row.actual=b.qty
   row.qty=b.qty-slot.qty
  }else if(kind==='预警'){
   valid(amount(b.qty),'请核对预警下限')
   row.limit=b.qty
  }else{
   valid((kind==='完工入库'||kind==='纠错')&&amount(Math.abs(b.qty))&&Number.isInteger(b.qty)&&b.qty!==0,'请核对变动数量')
   row.qty=b.qty
  }
  rows.push(row)
 }else{
  const order=d.o.find(o=>o.id===b.id)
  valid(order?.status&&order.saleEntry,'仅支持已确认的销售单')
  const entry=order.saleEntry,lines=orders.get(entry),ref='XS-'+order.id
  const back=b.op==='returnStock'
  const requested=b.rows===undefined&&!back?lines.map((l,line)=>({line,side:l.side,qty:l.total-l.sent})).filter(r=>r.qty>0):b.rows
  valid(Array.isArray(requested)&&requested.length>0&&requested.length<=2000,'没有可提交的数量')
  let refund=0
  for(const r of requested){
   const l=lines[r.line]
   valid(Number.isInteger(r.line)&&l&&amount(r.qty)&&r.qty>0,'请核对订单行和数量')
   const row=build(l.p,r.side)
   valid(!row.side||!l.side||l.side===row.side,'与订单左右方向不符')
   rows.push({...row,entry,ref,line:r.line,kind:back?'退回':'发货',qty:back?r.qty:-r.qty})
   if(back)refund+=Math.round(l.price*100)*r.qty
  }
  if(back){
   valid(b.accepted===true&&common.note,'请确认合格并填写退货原因')
   const linked=new Set(moves.map(m=>m.credit))
   valid(!d.entries.some(e=>!e.other&&e.kind==='退货'&&e.party===order.client&&(e.base===entry||e.ref===ref)&&!linked.has(e.id)),'原单已有单独登记的退货，请先核对，避免重复冲减')
   valid(refund>0&&refund===b.refund,'请核对原单成交价和冲减金额')
   post(d,{date,party:order.client,kind:'退货',base:entry,ref:'TH-'+batch,amount:-refund,note:ref+' '+common.note})
   for(const r of rows)r.credit=d.entries.at(-1).id
  }
 }
 moves.push(...rows)
 const after=inventory(d)
 for(const row of rows)if(row.qty<0&&row.kind!=='分侧实盘'){
  const slot=after.items.get(row.p).slots.find(x=>x.side===row.side)
  valid(slot.qty>=0||b.allowNegative===true,row.name+' 将出现负库存，请再次核对')
 }
}
