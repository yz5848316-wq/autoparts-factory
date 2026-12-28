// 只允许公开配件词、操作词、数量和标点进入云端，其余内容在本机映射。
import {extractCloudOrder,orderTableCells,TableOrderError} from './cloud-order.mjs'
const words=[
 '日间行车灯','水箱框架','前大灯总成','后视镜','倒车镜','前保险杠','后保险杠','保险杠',
 '大灯总成','尾灯总成','日行灯','雾灯','大灯','尾灯','中网','格栅','翼子板','叶子板',
 '龙门架','前杠','后杠','机盖','轮眉','内衬','导流板','底护板','防撞梁','门把手','雷达',
 '不带纸箱','带纸箱','高光黑','高配','低配','上体','下体','支架','盖板','堵盖','灯框',
 '饰条','亮条','外壳','加强件','总成','左','右','左右各','各','前','后','改成','改为','改到',
 '不要了','取消','不用了','不要','延后','待核','数量','货号','品名','车型','单位',
 '商品名称','商品编码','名称','编号','备注','规格','订货数量','单价','金额','合计','麻烦','帮我','再来','拿','发','来','要','件','个','只','套','块','根','片','条','盏','对','线'
].sort((a,b)=>b.length-a.length)
const units='件个只套块根片条盏对线'
const punctuation=/[\s，,。；;、\/×*：:（）()\-]/
export function redactOrderText(raw){
 if(typeof raw!=='string'||!raw.trim()||raw.length>3000)throw Error('订单原文无效')
 const s=raw.normalize('NFKC'),values=[],ids=new Map()
 const mask=value=>{
  if(!ids.has(value)){ids.set(value,values.length+1);values.push(value)}
  return '【X'+ids.get(value)+'】'
 }
 const wordAt=i=>words.find(w=>s.startsWith(w,i))
 let safe='',i=0
 while(i<s.length){
  const word=wordAt(i)
  if(word){safe+=word;i+=word.length;continue}
  if(punctuation.test(s[i])){safe+=s[i];i++;continue}
  const digits=s.slice(i).match(/^\d+/)?.[0]
  if(digits){
   const after=s.slice(i+digits.length)
   const isQuantity=digits.length<=4&&(
    new RegExp('^\\s*['+units+']').test(after)||
    /^\s*\/\s*\d{1,4}\s*[件个只套块根片条盏对]/.test(after)||
    /[×*]\s*$/.test(s.slice(0,i)))
   // 紧邻字母的数字属于编号或车型，整体掩码。
   if(isQuantity&&(i===0||!/[A-Za-z0-9]/.test(s[i-1]))){safe+=digits;i+=digits.length;continue}
  }
  const ascii=s.slice(i).match(/^[A-Za-z0-9_]+(?:[./*+-][A-Za-z0-9_]+)*/)?.[0]
  if(ascii){safe+=mask(ascii);i+=ascii.length;continue}
  let j=i+1
  while(j<s.length&&!wordAt(j)&&!punctuation.test(s[j])&&!/[A-Za-z0-9_]/.test(s[j]))j++
  safe+=mask(s.slice(i,j));i=j
 }
 return {text:safe,restore:value=>{
  if(typeof value!=='string'||/【(?!X\d+】)/.test(value))throw Error('模型占位符异常')
  return value.replace(/【X(\d+)】/g,(_,n)=>{
   const v=values[Number(n)-1]
   if(v===undefined)throw Error('模型占位符异常')
   return v
  })
 }}
}
export async function extractPrivateOrder(raw,options={}){
 const separated=raw.replace(/(\d{1,4}\s*[件个只套块根片条盏对])\s+(?=[A-Za-z]{1,5}\d{5,})/g,'$1\n')
 const masked=redactOrderText(separated)
 const items=await extractCloudOrder('以下 【X数字】为本机隐藏字段，每行独立商品，严格原样保留商品货号、车型及品名中的全部占位符，不得省略。忽略单独的联系信息占位符。\n'+masked.text,options)
 return items.map(x=>({...x,word:masked.restore(x.word)}))
}

export async function transcribeTable(rows,options){
 if(!Array.isArray(rows)||!rows.length||rows.some(row=>!Array.isArray(row)||!row.length||
  row.length>256||row.some(cell=>typeof cell!=='string'||/[\r\n\t]/.test(cell))||!row.some(cell=>cell.trim()))||
  rows.map(row=>row.join(' ')).join('\n').length>3000)throw Error('表格无效或过长，请分段导入')
 // 统一分配占位符，避免不同商品的货号都映射为同一编号。
 const masked=redactOrderText(rows.map(row=>row.join('\t')).join('\n')).text
  .split('\n').map(row=>row.split('\t'))
 let lines
 try{lines=await orderTableCells(masked,options)}
 catch(error){
  // 拒绝使用残缺的排列，微信可用完整原表继续脱敏提取。
  if(!options?.keepOriginalOrder||!(error instanceof TableOrderError))throw error
  return {text:rows.map(row=>row.join('\t')).join('\n')}
 }
 return {text:lines.map((line,i)=>line.map(n=>rows[i][n-1]).join(' ')).join('\n')}
}
