// Fixed synthetic holdout. Only names and raw messages reach the local model.
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {performance} from 'node:perf_hooks'
import {fileURLToPath} from 'node:url'
const names=['星辰A1前杠上体六孔','星辰A1前杠下体黑色','星辰A1大灯高配','星辰A1大灯低配','星辰A1水箱框架','星辰A1前轮内衬-L/R','星辰A1后轮内衬-L/R','星辰A1中网','星辰A1中网亮条','星辰A1后杠','星辰A1后杠雷达支架（1套4只）','星辰B2中网','星辰B2大灯低配','星辰B2后杠']
const cases=[
 ['星辰A1六孔前保险杠上体两根，黑色下体也两根',[[1,2,'根'],[2,2,'根']]],
 ['星辰A1龙门架来仨，中网亮条一根',[[5,3,''],[9,1,'根']]],
 ['星辰A1前轮内衬左右各2只，后轮内衬右边1只',[[6,2,'只','左'],[6,2,'只','右'],[7,1,'只','右']]],
 ['星辰A1后杠2根，中网4个。后杠先不要了，中网改成3个',[[8,3,'个']]],
 ['星辰B2低配大灯1只，A1高配大灯2只，B2中网3个',[[13,1,'只'],[3,2,'只'],[12,3,'个']]],
 ['星辰A1大灯两只',[[0,2,'只']]],
 ['星辰A1后杠雷达支架2套，后杠1根',[[11,2,'套'],[10,1,'根']]]
]
// Match product and direction before comparing quantities. Each fixture has unique pairs.
function compare(gold,rows){
 const left=rows.slice()
 const missed=[]
 let changes=0
 for(const [id,q,unit,side=''] of gold){
  const i=left.findIndex(r=>r[0]===id&&r[3]===side)
  if(i<0){missed.push(id);continue}
  const [,amount,u]=left.splice(i,1)[0]
  if(amount!==q||u!==unit)changes++
 }
 const omitted=Math.max(0,missed.length-left.length)
 const wrong=left.filter(r=>r[0]).length
 return {wrongOrExtra:wrong,omitted,edits:changes+Math.max(missed.length,left.length)}
}
const scores=[]
const port=30000+process.pid%20000
const child=spawn(process.execPath,[fileURLToPath(new URL('./server.mjs',import.meta.url))],{env:{...process.env,TESTDB:':memory:',LOCAL:'1',LOCAL_AI:'1',PORT:String(port)}})
try{
 const [out]=await Promise.race([once(child.stdout,'data'),once(child,'exit').then(()=>{throw Error('服务退出')})])
 const key=String(out).trim().split('#')[1]
 async function call(path,b){
  const res=await fetch('http://127.0.0.1:'+port+path,{headers:{'x-key':key},method:b?'POST':'GET',body:JSON.stringify(b),signal:AbortSignal.timeout(90000)})
  const d=await res.json()
  if(d.error)throw Error(d.error)
  return d
 }
 const d=await call('/api',{op:'batch',type:'p',rows:names.map(name=>({name,price:1})).reverse(),rev:0,user:'synthetic',role:'爸爸',token:crypto.randomUUID()})
 const ids=new Map(d.p.map(p=>[p.id,names.indexOf(p.name)+1]))
 for(const [i,[input,gold]] of cases.entries()){
  if(process.argv[2]&&Number(process.argv[2])!==i+1)continue
  const start=performance.now()
  try{
   const r=await call('/ai',{input})
   const rows=r.items.map(l=>[l.conflict?0:ids.get(l.product)||0,l.q,l.unit,l.side])
   const score={...compare(gold,rows),seconds:+((performance.now()-start)/1000).toFixed(2)}
   scores.push(score)
   console.log(JSON.stringify({i:i+1,...score,gold,rows,disputed:!!r.disputed}))
  }catch{console.log(JSON.stringify({i:i+1,error:true,seconds:(performance.now()-start)/1000}))}
 }
 const sum=k=>scores.reduce((n,s)=>n+s[k],0)
 console.log({completed:scores.length,failed:(process.argv[2]?1:cases.length)-scores.length,wrongOrExtra:sum('wrongOrExtra'),omitted:sum('omitted'),estimatedEdits:sum('edits'),meanSeconds:scores.length?sum('seconds')/scores.length:null})
 const end=await call('/api')
 if(end.rev!==d.rev||end.o.length||end.entries.length||end.learning?.length)throw Error('预览意外写入')
}finally{child.kill()}
