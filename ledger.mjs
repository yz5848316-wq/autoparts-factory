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
 valid(x&&!d.entries.some(e=>e.party===id)&&!d.o.some(o=>o.client===id||o.lines.some(l=>l.p===id))&&!d.nick.some(n=>n.c===id),'档案已关联单据，不能删除')
 a.splice(a.indexOf(x),1);return
 }
 valid(!id||x,'档案已变化')
 valid(!a.some(y=>y!==x&&(y.name===name||code&&code===y.code)),'名称或编码重复：'+name)
 const y=x||{id:type+randomUUID()}
 Object.assign(y,{name,code})
 if(type==='p'){
 valid(b.price===null||Number.isFinite(b.price)&&b.price>=0&&b.price<1e7&&Math.abs(b.price*100-Math.round(b.price*100))<0.00001,'售价须为非负数，最多两位小数')
 Object.assign(y,{price:b.price,alias:txt(b.alias,500),cat:txt(b.cat,40)})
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
