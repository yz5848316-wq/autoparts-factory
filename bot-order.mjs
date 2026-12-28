import './learning.js'
import {createRequire} from 'node:module'
import {createHash, timingSafeEqual} from 'node:crypto'
import {inventory} from './ledger.mjs'

const XLSX=createRequire(import.meta.url)('./xlsx.full.min.js')
const fail=(ok,message)=>{if(!ok)throw Error(message)}
const compact=s=>String(s??'').normalize('NFKC').replace(/\s+/g,'').toUpperCase()
const quantity=/^\d{1,4}$/
const maxRows=1000
export function botAuthorized(req,key){
 const actual=req.headers.authorization
 return req.socket.remoteAddress==='127.0.0.1'&&req.socket.localAddress==='127.0.0.1'&&
  typeof key==='string'&&/^[a-f0-9]{64}$/.test(key)&&typeof actual==='string'&&
  timingSafeEqual(createHash('sha256').update(actual).digest(),createHash('sha256').update('Bearer '+key).digest())
}
export function parseText(raw){
 fail(typeof raw==='string'&&raw.trim()&&raw.length<=3000,'请提供 1–3000 字订单')
 fail(!/待核|取消|不要|不用|改成|改为|改到|延后|左右各/.test(raw),'有改量、取消或不明确内容，请整理最终清单')
 // 仅在两个规格标签和两个数量均明确时按顺序拆分。
 const expanded=raw.normalize('NFKC').split(/[，,。；;\n]+/).map(row=>{
  const m=row.trim().match(/^(.+?)\s*(带纸箱|不带纸箱|左|右)\s*\/\s*(带纸箱|不带纸箱|左|右)\s*(?:[：:=×*]\s*)?(\d{1,4})\s*\/\s*(\d{1,4})\s*([件个只块根片条盏套对]?)$/)
  if(!m)return row
  const [,base,a,b,x,y,unit]=m
  const carton=[a,b].every(v=>v==='带纸箱'||v==='不带纸箱')
  const sides=[a,b].every(v=>v==='左'||v==='右')
  fail(a!==b&&(carton||sides)&&+x>0&&+y>0,'规格与数量对应关系需要核对')
  return base.trim()+' '+a+' '+x+unit+'\n'+base.trim()+' '+b+' '+y+unit
 }).join('\n')
 return expanded.split(/[，,、。；;\n]+/).filter(s=>s.trim()).map(s=>{
  const m=s.trim().match(/^(.+?)(?:\s*[×*]\s*|\s+|(?=\d+[件个只块根片条盏套对]$))(\d{1,4})\s*([件个只块根片条盏套对]?)$/)
  fail(m&&m[1].trim()&&+m[2]>0,'存在缺少明确数量的行，请核对原单')
  return {word:m[1].trim(),q:+m[2],unit:m[3],side:''}
 })
}
export function parseWorkbook(buffer,asRows=false,filename=""){
 fail(buffer.length<=12*1024*1024,'表格超过 12 MB')
 const csv=/\.csv$/i.test(filename)
 let source=buffer
 if(csv){
  source=new TextDecoder().decode(buffer)
  if(source.includes('�'))source=new TextDecoder('gb18030').decode(buffer)
 }
 const book=XLSX.read(source,{type:csv?'string':'buffer',sheetRows:5101,raw:true})
 const sheets=book.SheetNames.filter(name=>book.Sheets[name]?.['!ref'])
 fail(sheets.length===1,'机器人暂支持单个工作表，请拆分后发送')
 const ws=book.Sheets[sheets[0]],range=XLSX.utils.decode_range(ws['!fullref']||ws['!ref'])
 if(asRows===true)return learning.orderRows(ws,XLSX)
 // 微信结构化表格保留原表校验与公式检查，只有列含义明确才直接取值。
 const draft=asRows==='wechat'
 const table=draft?learning.orderRows(ws,XLSX):null
 fail(range.e.r<5100&&range.e.c<256,'工作表范围过大')
 const rows=XLSX.utils.sheet_to_json(ws,{header:1,raw:false,defval:'',blankrows:true})
 const headers=[
  /^(商品名称|产品名称|配件名称|品名|物料名称|名称|零件名称)$/,
  /^(编号\/货号|商品编码|货号|编号|编码|零件号|配件编号|物料号|SKU|OEM(?:号|编号|编码)?)$/,
  /^(数量|订货数量|出货数量|件数|需求数量|订单数量|采购数量)$/,
  /^(车型|适用车型|车辆型号|车系|车型名称)$/,
  /^(方向|左右|左右件)$/,
  /^(单位|计量单位)$/
 ]
 const columns=row=>headers.map(re=>row.findIndex(v=>re.test(compact(v).replace(/\((件|个|套|只|PCS)\)$/,''))))
 const start=rows.findIndex(row=>{const [name,code,q]=columns(row);return q>=0&&(name>=0||code>=0)})
 if(draft){
  if(start<0)return {table}
  const head=rows[start],mapped=columns(head)
  const extra=/^(序号|行号|单价|金额|总价|备注|说明|NO\.?)$/
  if(rows.slice(0,start).some(row=>row.filter(Boolean).length>1)||
     table.some(row=>row.some(v=>/改成|改为|改到|改量|取消|不要|不用|延后|追加|待核|左右各/.test(v))))return {table}
  for(let c=0;c<head.length;c++){
   if(mapped.includes(c))continue
   const title=compact(head[c])
   if(!extra.test(title)&&title)return {table}
   if(!title||/^(备注|说明)$/.test(title)){
    if(rows.slice(start+1).some(row=>compact(row[c])))return {table}
   }
  }
 }
 fail(start>=0,'未找到品名或货号及数量表头，请在网站手工映射')
 const cols=columns(rows[start]),result=[]
 for(let i=start+1;i<rows.length;i++){
  const row=rows[i]
  if(!row.some(v=>String(v).trim()))continue
  // 在读取公式前辨认独立总计行。只校验覆盖全部明细的简单求和，不执行公式。
  const first=row.findIndex(v=>String(v).trim())
  const total=compact(row[first]).replace(/:$/,'')
  if(/^(?:总计|合计|总数量|数量合计)$/.test(total)&&result.length&&
     [cols[0],cols[1]].every(c=>c<0||c===first||!compact(row[c]))){
   const at=c=>ws[XLSX.utils.encode_cell({r:i+range.s.r,c:c+range.s.c})]
   const count=at(cols[2]),col=XLSX.utils.encode_col(cols[2]+range.s.c)
   const sum=result.reduce((n,item)=>n+item.q,0)
   fail(!at(first)?.f&&!at(first)?.F&&count?.t!=='e'&&!count?.F,'合计行异常，请核对')
   if(count?.f){
    const formula=count.f.toUpperCase().replace(/\$/g,'')
    const firstRow=start+range.s.r+2,lastRow=i+range.s.r
    fail(formula==='SUM('+col+firstRow+':'+col+lastRow+')','合计公式范围需要核对')
   }
   if(count?.v!=null&&count.v!=='')fail(Number(count.v)===sum,'合计数量与明细不符')
   const footer=rows.slice(i+1)
   if(footer.every(r=>!r.some(v=>String(v).trim())))break
   if(total==='总计'&&count?.f&&count.v===sum){
    fail(footer.every(r=>[0,1,2,4,5].every(k=>cols[k]<0||!String(r[cols[k]]??'').trim())&&
     r.every(v=>!/^\s*\d+(?:[.,]\d+)?\s*$/.test(String(v)))),'总计后仍有疑似商品行，请核对')
    break
   }
  }
  const values=cols.map(c=>{
   if(c<0)return ''
   const cell=ws[XLSX.utils.encode_cell({r:i+range.s.r,c:c+range.s.c})]
   fail(!cell?.f&&!cell?.F&&cell?.t!=='e','表格包含公式或错误，请在网站核对')
   return String(row[c]??'').trim()
  })
  const [name,code,q,model,side,unit]=values
  if(draft&&(/[/／]/.test(q+side)||/^\d+\s*[个件套只块片根对条盏]$/.test(q)))return {table}
  if(draft&&[name,code,total].some(v=>/^(?:本单|本页|数量|金额)?(?:合计|小计|总计|总金额|总数量|数量合计)$/.test(compact(v))))throw Error('请核对表格汇总行')
  if(!draft&&[name,code,row.find(v=>String(v).trim())].some(v=>/^(?:本单|本页|数量|金额)?(?:合计|小计|总计|总金额|总数量)$/.test(compact(v))))continue
  fail((name||code)&&quantity.test(q)&&+q>0,'第 '+(i+1)+' 行需要人工核对')
  fail(['','左','右','L','R'].includes(side.toUpperCase()),'第 '+(i+1)+' 行方向需要核对')
  result.push({word:[model,name].filter(Boolean).join(' ')||code,code,name:[model,name].filter(Boolean).join(' '),q:+q,side:side.toUpperCase().replace('L','左').replace('R','右'),unit})
 }
 fail(result.length>0&&result.length<=maxRows,'有效明细须为 1–1000 行')
 if(draft){
  const raw=result.map(x=>[x.code,x.name,x.side,x.q,x.unit].filter(Boolean).join(' ')).join('\n')
  fail(raw.length<=3000,'订单过长，请分段导入')
  return {items:result,raw}
 }
 return result
}
export function draftLines(data,items){
 fail(Array.isArray(items)&&items.length>0&&items.length<=maxRows,'有效明细须为 1–1000 行')
 const {items:stock}=inventory(data)
 return items.map(item=>{
  const {word,q,side='',unit='',code='',name=''}=item
  fail(typeof word==='string'&&word.trim()&&word.length<=200&&Number.isInteger(q)&&q>0&&q<=9999&&
   ['','左','右'].includes(side)&&typeof unit==='string'&&unit.length<=8&&
   typeof code==='string'&&code.length<=100&&typeof name==='string'&&name.length<=200,'订单明细无效')
  const line={word,q,side,unit,ai:true,...(code?{sourceCode:code}:{})}
  const combined=!code&&word.match(/^(\S+)\s+(.+)$/)
  const identifier=code||(combined?.[1]||word)
  const label=name||(combined?.[2]||'')
  const codeHits=data.p.filter(x=>learning.matchesCode(x.code,identifier))
  if(codeHits.length){
   line.sourceCode=identifier
   if(label)line.word=label
  }
  const hits=codeHits.length===1?codeHits.filter(x=>label&&compact(x.name)===compact(label)):
   !code&&!codeHits.length?data.p.filter(x=>compact(x.name)===compact(word)):[]
  if(hits.length===1&&hits[0].price!=null){
   const x=hits[0]
   const slots=stock.get(x.id).slots
   const fixed=/-([LR])$/i.exec(x.name)?.[1]?.toUpperCase()
   if(slots.length===2?!!side:!side||(fixed&&side===(fixed==='L'?'左':'右')))
    Object.assign(line,{p:x.id,name:x.name,price:x.price,cat:x.cat,code:x.code||''})
  }
  return line
 })
}
