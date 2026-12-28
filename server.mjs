import {health,cloudRequest} from './reliability.mjs'
import './learning.js'
import './order-check.js'
import {matchDraft,sourceLines,trustedText} from './kf-match.mjs'
import {post,batch,catalog,stock,inventory} from './ledger.mjs'
import {suggest,enabled,transcribe} from './ai.mjs'
import {schedule} from './archive.mjs'
import {openBook} from './safety.mjs'
import {access} from './access.mjs'
import {readFileSync} from 'node:fs'
import {accounts} from './auth.mjs'
import {execFile} from 'node:child_process'
import {botAuthorized,draftLines,parseText} from './bot-order.mjs'
import {extractSyntheticOrder,transcribeCloudImage} from './cloud-order.mjs'
import {extractPrivateOrder,transcribeTable} from './private-order.mjs'
process.chdir(import.meta.dirname)
process.umask(0o077)
const alarm='安全告警：账套或独立备份异常，已停止写入，请核对备份密钥、路径、完整性及磁盘空间'
const matchKey=process.env.KF_MATCH_KEY_FILE?readFileSync(process.env.KF_MATCH_KEY_FILE,'utf8').trim():''
const cloudKey=matchKey||process.env.BOT_MODEL_KEY||''
const cloudOrderEnabled=process.env.CLOUD_ORDER==='1'&&!!cloudKey
const aiEnabled=enabled||cloudOrderEnabled
function transcriptionOptions(signal){
 return {key:cloudKey,signal,request:(url,options)=>cloudRequest(url,options,fetch,'lines')}
}
async function readOrder(raw,client,signal){
 check(typeof raw==='string'&&raw.trim()&&raw.length<=3000&&!raw.includes('待核'),'请核对原文或分段提交')
 const trusted=trustedText(data,raw,client)
 if(trusted)return trusted
 // 明确的货号和数量可直接提供候选。仅有货号时仍需手动选品。
 const detail=raw.replace(/^(?:货号|商品编码|编号)\s+(?:品名|商品名称|名称)\s+数量(?:\s+单位)?[ \t]*\r?\n/,'')
 let parsed
 try{parsed=parseText(detail)}catch{}
 if(parsed?.length&&parsed.every(item=>item.word.length<=200)){
  const local=await matchDraft(data,draftLines(data,parsed),{raw,fresh:true})
  if(local.lines.every(line=>line.p||line.sourceCode&&line.word===line.sourceCode))return parsed
 }
 return extractPrivateOrder(raw,{request:cloudRequest,key:cloudKey,signal})
}
let previewing=false
const draftKey=process.env.KF_DRAFT_ONLY==='1'&&process.env.KF_KEY_FILE
 ?readFileSync(process.env.KF_KEY_FILE,'utf8').trim():process.env.BOT_KEY
const port=Number(process.env.PORT||8766),setup=process.argv.includes('--setup')
let network
try{network=access(process.env,setup,port)}
catch{console.error('网络配置异常，请检查本机证书、局域网地址及设备名单');process.exit(1)}
let book, stopped=false,warning=alarm
try{book=openBook(process.env.TESTDB??'试用.sqlite',process.env.BACKUP_DIR)}
catch(e){console.error(alarm,e.message==='备份空间不足'?'备份空间不足':'');process.exit(1)}
const {db}=book
let auth
try{auth=accounts(process.env.TESTDB??'试用.sqlite',setup,port,network.secure)}
catch{console.error('账号库不可用。仅首次初始化可使用 --setup，已有账号请核对文件。');process.exit(1)}
let data=book.data
function protect(fn){
 try{return fn()}catch(e){
  stopped=true
  warning=e.message==='备份空间不足'||e.code==='ENOSPC'?'安全告警：备份空间不足，已停止写入，请释放空间后重启核对':alarm
  console.error(warning)
  throw Error(warning)
 }
}
if(book.auto){
 const tick=()=>{if(!stopped)try{protect(book.checkpoint)}catch{/* 已报警停写 */}}
 schedule(tick)
 for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>{
  tick()
  process.exit(stopped?1:0)
 })
}
const save=db.prepare('UPDATE store SET data=? WHERE id=1')
const snapshots=()=>db.prepare('SELECT id FROM snapshots ORDER BY id DESC LIMIT 25').all().map(x=>x.id)
function snap(){db.prepare('INSERT INTO snapshots VALUES(?,?)').run(Date.now(),JSON.stringify(data))}
let stamp=0
const locks=Object.create(null),seen=new Set()
function check(x,msg='资料不完整'){if(!x)throw Error(msg)}
function hasRecognition(order){
 return order.recognized||order.botSource||order.lines.some(l=>l.ai)
}
function newDraft(d,{role,client='',raw,nick='',lines}){
 const order={owner:role,id:(d.o[0]?.id||0)+1,client,raw,nick,lines,status:0,v:1,time:Date.now(),role}
 if(lines.some(line=>line.ai)&&lines.some(line=>line.sourceRef==null)){
  const sources=orderCheck.sources(raw,lines)
  lines.forEach((line,i)=>line.sourceRef=sources[i]?.ref??-1)
 }
 d.o.unshift(order)
 return order
}
function apply(d,b){
 const {op,id,user,role}=b, now=Date.now()
 check(typeof user==='string'&&user.length>8&&role)
 if(op==='review')return learning.review(d,b)
 if(op==='catalog'){catalog(d,b);return}
 if(['receive','ship','adjust','returnStock'].includes(op))return stock(d,b)
 if(op==='entry'){post(d,b);return}
 if(op==='batch'){batch(d,b);return}
 if(op==='backup')return
 if(op==='restore'){
 check(!Object.keys(locks).length,'请先退出所有正在编辑的订单')
 const old=db.prepare('SELECT data FROM snapshots WHERE id=?').get(b.snapshot)
 check(old,'未找到快照')
 const v=JSON.parse(old.data)
 inventory(v)
 Object.assign(d,{learning:[],moves:[]},v,{audit:d.audit,rev:d.rev});return
 }
 if(['new','save','confirm'].includes(op)){
 check(Array.isArray(b.lines)&&b.lines.length>0&&b.lines.length<=1000,'订单行数无效')
 for(const line of b.lines){
 check(typeof line.word==='string'&&Number.isInteger(line.q)&&line.q>0&&line.q<=9999,'请核对品名及数量')
 if(line.ai)check(['','左','右'].includes(line.side)&&typeof line.unit==='string'&&line.unit.length<=8,'请核对方向与单位')
 if(line.p)check(typeof line.name==='string'&&Number.isFinite(line.price),'商品价格缺失')
 }
 }
 if(op==='new'){
 check(b.raw?.trim()&&b.raw.length<=3000&&Array.isArray(b.lines)&&b.lines.length)
 const order=newDraft(d,{role,client:b.client||'',raw:b.raw,nick:b.nick||'',lines:b.lines})
 if(b.recognized===true||hasRecognition(order))order.recognized=true
 locks[order.id]={user,role,end:now+45000};return order.id
 }
 const o=d.o.find(x=>x.id===id);check(o,'找不到订单')
 const l=locks[id]
 if(op==='release'){if(l?.user===user)delete locks[id];return}
 if(op==='ask'){if(l&&l.user!==user)l.ask=role;return}
 check(!l||l.user===user,'其他设备正在编辑')
 if(op==='lock'){check(!o.status);locks[id]={user,role,end:now+45000,ask:l?.ask};return}
 check(o.v===b.v,'订单已更新，请重新打开')
 if(op==='print'){check(o.status===1,'已经处理');o.status=2}
 else{
 check(!o.status&&l?.user===user,'编辑权限已失效，请重新打开')
 check(['save','confirm'].includes(op)&&Array.isArray(b.lines)&&b.lines.length)
 if(hasRecognition(o))o.recognized=true
 o.lines=b.lines;o.client=b.client
 for(const line of o.lines)check(Number.isInteger(line.q)&&line.q>0&&line.q<=9999,'数量范围 1–9999')
 if(op==='confirm'){
 check(d.c.some(c=>c.id===o.client),'请选择客户')
 const {items}=inventory(d)
 for(const line of o.lines){
 const x=d.p.find(p=>p.id===line.p);check(x,'请先确定全部配件')
 check(x.price!==null,'请先补全商品售价')
 if(items.get(x.id).slots.length===2)check(['左','右'].includes(line.side),'请为共用件选择左右方向')
 check(line.code==null||line.code===(x.code||''),'商品货号已变化，请重新选择')
 line.code=x.code||''
 line.origin=x.origin||''
 line.saleUnit=x.saleUnit||''
 line.cat=x.cat
 check(x.price===line.price&&x.name===line.name,'商品已更新，请重新选择')
 }
 if(hasRecognition(o)){
  const audit=orderCheck(o.raw,o.lines,d.p,x=>items.get(x.id).slots.length===2)
  check(!audit.blocked,'请先补全商品、方向和数量')
  if(audit.notes.length){
   check(b.checkedSource===true,'请先对照原文核对订单差异')
   o.checkedSource=true
  }
 }
 if(b.verified===true)learning.record(d,o,role)
 if(o.nick&&!d.nick.some(n=>n.name===o.nick&&n.c===o.client))d.nick.unshift({name:o.nick,c:o.client})
 const amount=o.lines.reduce((n,x)=>n+Math.round(x.price*100)*x.q,0)
 check(amount>0,'合计须大于零')
 const date=new Date(now+28800000).toISOString().slice(0,10)
 post(d,{date,party:o.client,kind:'出货',ref:'XS-'+id,amount,note:o.lines.map(x=>x.name+'×'+x.q).join('、').slice(0,480)})
 o.saleEntry=d.entries.at(-1).id
 o.issued=now;o.status=1;delete locks[id]
 }}
 o.time=now;o.v++
}
// 任务只存在于当前进程，按会话和单次请求隔离，不写账套。
const recognitions=new Map()
let salesTitle='销售单'
try{
 const title=readFileSync((process.env.TESTDB??'试用.sqlite')+'.title','utf8').trim()
 if(title&&title.length<=60)salesTitle=title
}catch(e){if(e.code!=='ENOENT')console.warn('未能读取本机单据抬头')}
const handler=async(req,res)=>{
 res.setHeader('Referrer-Policy','no-referrer')
 res.setHeader('X-Frame-Options','DENY')
 res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; object-src 'none'; base-uri 'none'; form-action 'none'")
 res.setHeader('Cache-Control','no-store')
 const send=x=>{res.setHeader('Content-Type','application/json;charset=utf-8');res.end(JSON.stringify(x))}
 try{
 res.setHeader('X-Content-Type-Options','nosniff')
 res.setHeader('Cross-Origin-Resource-Policy','same-origin')
 if(!network.accept(req)){res.statusCode=403;return send({error:'访问来源或设备未获授权'})}
 if(req.method==='POST'&&req.url==='/bot-order'){
  // 含间隔号，不能注册为登录账号。独立服务身份只允许创建草稿。
  const service=process.env.KF_DRAFT_ONLY==='1'&&!process.env.BOT_OWNER
  const owner=service?'微信·客服':process.env.BOT_OWNER
  const permitted=()=>service||auth.activeClerk(owner)
  if(!botAuthorized(req,draftKey)||!owner||!permitted()){
   res.statusCode=403;return send({error:'机器人未获授权'})
  }
  check(!stopped,warning)
  let body='';req.setEncoding('utf8')
  for await(const part of req){body+=part;check(body.length<=6000000,'订单过大')}
  const b=JSON.parse(body)
  check(typeof b.id==='string'&&/^[a-f0-9]{64}$/.test(b.id),'消息编号无效')
  const existing=()=>data.o.find(o=>o.botSource===b.id&&o.owner===owner)
  const receipt=o=>({orderId:o.id,count:o.lines.length,unmatched:o.lines.filter(l=>!l.p).length})
  const before=existing()
  if(before)return send(receipt(before))
  let raw=b.raw,items=b.items
  const synthetic=process.env.TESTDB===':memory:'&&process.env.BOT_SYNTHETIC_CLOUD==='1'
  if(b.table){
   check(cloudOrderEnabled,'请开启云端表格识别')
   raw=(await transcribeTable(b.table,{...transcriptionOptions(),keepOriginalOrder:true})).text
   items=await readOrder(raw,b.client)
  }else if(b.image){
   if(synthetic||cloudOrderEnabled){
    check(typeof b.image==='string'&&b.image.length<=5600000&&b.image.startsWith('/9j/'),'图片无效')
    if(synthetic){
     const content=[{type:'text',text:'转写图片清单'},{type:'image_url',image_url:{url:'data:image/jpeg;base64,'+b.image}}]
     items=await extractSyntheticOrder(content)
     raw=items.map(x=>[x.word,x.side,x.q,x.unit].filter(Boolean).join(' ')).join('\n')
    }else{
     raw=(await transcribeCloudImage(b.image,transcriptionOptions())).text
     items=await readOrder(raw,b.client)
    }
   }else{
    raw=(await transcribe(b.image)).text
    items=parseText(raw)
   }
  }else if(synthetic&&b.synthetic===true){
   check(typeof raw==='string'&&raw.length<=3000,'订单原文无效')
   items=await extractSyntheticOrder(raw)
  }else if(cloudOrderEnabled&&!b.items){
   check(typeof raw==='string'&&raw.trim()&&raw.length<=3000,'订单原文无效')
   items=await readOrder(raw,b.client)
  }
  check(!stopped,warning)
  check(permitted(),'机器人账号已停用')
  const after=existing()
  if(after)return send(receipt(after))
  check(typeof raw==='string'&&raw.trim()&&raw.length<=3000,'订单原文无效或过长')
  const snapshot=data
  let lines=draftLines(snapshot,items)
  if(service){
   const result=await matchDraft(snapshot,lines,{raw,fresh:true,key:matchKey,request:cloudRequest})
   const concurrent=existing()
   if(concurrent)return send(receipt(concurrent))
   check(!stopped,warning)
   lines=snapshot===data?result.lines:draftLines(data,items)
  }
  const d=structuredClone(data)
  for(const line of lines){
   const proposed=line.p||line.suggestions?.[0]
   if(proposed)line.proposed=proposed
  }
  const order=newDraft(d,{role:owner,raw,lines})
  order.botSource=b.id
  const orderId=order.id
  d.rev++
  d.audit.unshift({at:Date.now(),op:'new',role:owner,info:String(orderId)})
  protect(()=>{
   book.auto?.space()
   book.guard()
   db.exec('BEGIN IMMEDIATE')
   try{book.guard();check(save.run(JSON.stringify(d)).changes===1);db.exec('COMMIT')}
   catch(e){if(db.isTransaction)db.exec('ROLLBACK');throw e}
   book.saved()
  })
  data=d;stamp++
  return send(receipt(order))
 }
 const session=auth.read(req)
 if(req.method==='POST'&&req.url==='/auth'){
  check(req.headers['x-factory']==='1')
  let body='';req.setEncoding('utf8')
  for await(const part of req){body+=part;check(body.length<4096)}
  let fields
  try{fields=JSON.parse(body)}catch{return send({error:'请求格式错误'})}
  return send(auth.action(req,res,fields))
 }
 const admin=session?.level==='管理员', clerk=session?.level==='开单员'
 const local=admin&&req.socket.remoteAddress==='127.0.0.1'
 if(req.method==='GET'&&['/','/?recovered','/account'].includes(req.url)){
  res.setHeader('Content-Type','text/html;charset=utf-8')
  if(!session||req.url==='/account')return res.end(readFileSync('account.html'))
  return res.end(readFileSync('index.html','utf8').replace('/*ACCOUNT*/null',JSON.stringify({name:session.name,id:session.id,level:session.level})))
 }
 if(!session){res.statusCode=401;return send({error:'请重新登录'})}
 if(req.url==='/order-check.js'){res.setHeader('Content-Type','application/javascript');return res.end(readFileSync('order-check.js'))}
 if(req.url==='/learning.js'){res.setHeader('Content-Type','application/javascript');return res.end(readFileSync('learning.js'))}
 if(req.url==='/xlsx.js'){res.setHeader('Content-Type','application/javascript');return res.end(readFileSync('xlsx.full.min.js'))}
 check(req.headers['x-key']===session.id,'账号已切换，请刷新页面')
 if(req.method==='POST'&&req.url==='/kf-preview'){
  check(admin&&!previewing,'仅管理员可操作，请等待上一单完成')
  let body=''
  for await(const part of req){body+=part;check(body.length<128,'参数无效')}
  const {id,v}=JSON.parse(body)
  const o=data.o.find(x=>x.id===id&&x.v===v&&!x.status&&x.botSource)
  check(o,'请刷新草稿')
  const snapshot=data
  previewing=true
  try{
   const result=await matchDraft(snapshot,sourceLines(o),{raw:o.raw,key:matchKey,request:cloudRequest})
   check(snapshot===data&&auth.read(req)?.id===session.id,'数据已更新，请刷新重试')
   return send(result)
  }finally{previewing=false}
 }
 if(req.method==='GET'&&req.url==='/product-photos'){
  const file=(process.env.TESTDB??'试用.sqlite')+'.photos.json'
  let photos
  try{photos=JSON.parse(readFileSync(file,'utf8'))}
  catch(e){if(e.code==='ENOENT')return send({});return send({error:'商品图片包读取失败'})}
  return send(Object.fromEntries(data.p.filter(x=>Array.isArray(photos?.[x.id])).map(x=>[x.id,photos[x.id]])))
 }
 const taskId=req.headers['x-recognition']
 const taskKey=taskId&&JSON.stringify([session.id,taskId])
 if(req.url==='/stop-recognition'&&req.method==='POST'){
  recognitions.get(taskKey)?.controller.abort()
  return send({stopped:true})
 }
 const table=req.url==='/order-table'
 if(req.url==='/ai'||req.url==='/order-ocr'||table){
  if(table)check(cloudOrderEnabled,'请开启云端表格识别')
  if(req.method==='GET'&&req.url==='/ai')return send({enabled:aiEnabled})
  check(req.method==='POST'&&aiEnabled,'未开启 AI 识别')
  const picture=req.url==='/order-ocr'
  const controller=new AbortController()
  const task={controller,stage:picture?'正在转写图片':'正在读取原文'}
  if(taskKey){
   check(/^[a-zA-Z0-9-]{8,100}$/.test(taskId)&&!recognitions.has(taskKey),'任务编号无效')
   recognitions.set(taskKey,task)
  }
  res.once('close',()=>controller.abort())
  const runLocal=async snapshot=>{
   const resLocal=picture?await transcribe(body,controller.signal):
    await suggest(JSON.parse(body).input,snapshot,controller.signal,stage=>{task.stage=stage})
   return picture?resLocal:{...resLocal,catalogAI:true}
  }
  let body=''
  try{
   req.setEncoding('utf8')
   for await(const chunk of req){
    body+=chunk
    check(body.length<=(picture?5600000:24000),picture?'图片过大，请裁剪后重试':'请缩短订单')
   }
   controller.signal.throwIfAborted()
   check(auth.read(req)?.id===session.id,'登录已失效')
   const snapshot=data.p
   let result
   if(cloudOrderEnabled){
    try{
     const options=transcriptionOptions(controller.signal)
     if(table){
      result=await transcribeTable(JSON.parse(body),options)
     }else if(picture){
      result=await transcribeCloudImage(body,options)
     }else{
      const {input,client}=JSON.parse(body)
      task.stage='正在识别订单明细'
      const extracted=await readOrder(input,client,controller.signal)
      task.stage='正在匹配商品目录'
      const stateSnapshot={...data,p:snapshot}
      const matched=await matchDraft(stateSnapshot,draftLines(stateSnapshot,extracted),{raw:input,fresh:true,key:matchKey,request:cloudRequest})
      result={
       items:matched.lines.map(l=>({
        word:l.word,product:l.p||l.suggestions?.[0]||null,side:l.side,q:l.q,unit:l.unit,
        sourceCode:l.sourceCode,conflict:!l.p,suggestions:l.suggestions,recommendation:l.recommendation
       })),
       notes:matched.cloud==='已回退本机'?['云端排序超时，已回退本机规则']:[],
       catalogAI:true,cloudAI:true
      }
     }
    }catch(e){
     if(controller.signal.aborted||!enabled)throw e
     throw Error('DeepSeek 识别失败，请重试或人工核对')
    }
   }else{
    result=await runLocal(snapshot)
   }
   check(!controller.signal.aborted,'已停止识别')
   check(auth.read(req)?.id===session.id,'登录已失效')
   if(!picture)check(JSON.stringify(snapshot)===JSON.stringify(data.p),'商品档案已变化，请重新识别')
   return send(result)
  }finally{if(taskKey)recognitions.delete(taskKey)}
 }
 if(taskKey&&req.method==='GET'&&req.url==='/api'){
  const task=recognitions.get(taskKey)
  if(task)res.setHeader('X-Recognition-Stage',encodeURIComponent(task.stage))
 }
 check(req.url==='/api'&&['GET','POST'].includes(req.method))
 let raw='';req.setEncoding('utf8')
 for await(const s of req){raw+=s;check(raw.length<12000000)}
 check(auth.read(req)?.id===session.id,'登录已失效')
 auth.touch(req,res,session)
 check(!stopped,warning)
 for(const id in locks)if(locks[id].end<Date.now()){delete locks[id];stamp++}
 let result
 if(req.method==='POST'){
 const b=JSON.parse(raw)
 b.role=session.name
 if(clerk){
  b.verified=false
  check(['new','lock','ask','release','save','confirm','print'].includes(b.op),'开单员仅可开单和打印')
  check(b.op==='new'||data.o.some(o=>o.id===b.id&&o.owner===session.name),'无权操作该订单')
 }
 if(b.op==='restore'){check(local);auth.verify(req,session.name,b.password)}
 if(!seen.has(b.token)){
 check(typeof b.token==='string'&&b.token.length>8,'操作编号无效')
 const temp=['lock','release','ask'].includes(b.op)
 if(['review','batch','backup','restore'].includes(b.op))check(local,'请在 Mac 的 127.0.0.1 页面操作')
 if(['review','batch','catalog','entry','receive','ship','adjust','returnStock','restore'].includes(b.op))check(b.rev===data.rev,'数据已变动，请重新核对')
 const d=structuredClone(data);result=apply(d,b)
 if(['catalog','batch'].includes(b.op)&&d.learning?.length&&JSON.stringify(d.p)!==JSON.stringify(data.p))
 d.learning.push({action:'目录变更',role:b.role,at:Date.now()})
 if(!temp){
 d.rev++
 d.audit.unshift({at:Date.now(),op:b.op,role:b.role,info:String(b.rows?.length||b.name||b.ref||b.snapshot||b.id||result||'').slice(0,100)})
 }
 stamp++
 if(!temp)protect(()=>{
  book.auto?.space()
  if(['batch','backup','restore'].includes(b.op))book.checkpoint?.()
  book.guard(b.op==='backup')
  db.exec('BEGIN IMMEDIATE')
  try{
   book.guard()
   if(['batch','backup','restore'].includes(b.op))snap()
   check(save.run(JSON.stringify(d)).changes===1)
   db.exec('COMMIT')
  }catch(e){if(db.isTransaction)db.exec('ROLLBACK');throw e}
  book.saved()
 })
 data=d;seen.add(b.token)
 }}
 const runtime=admin?health():undefined
 const notice=auth.notice(session),automatic=admin?book.auto?.status:undefined
 if(req.method==='GET'&&req.headers['x-stamp']===String(stamp))return send({same:true,notice,runtime,automatic})
 const inv=inventory(data)
 const stockItems=Object.fromEntries(inv.items)
 const stockOrders=clerk?{}:Object.fromEntries(inv.orders)
 const visible=clerk?{p:data.p,c:data.c,o:data.o.filter(o=>o.owner===session.name),rev:data.rev,entries:[],audit:[],s:[],nick:[],mem:[]}:data
 const visibleLocks=clerk?Object.fromEntries(visible.o.map(o=>[o.id,locks[o.id]])):locks
 send({...visible,stockItems,stockOrders,salesTitle,notice,runtime,automatic,aiEnabled,cloudOrderEnabled,locks:visibleLocks,result,stamp,local,snapshots:local?protect(snapshots):[]})
 }catch(e){send({error:e.message})}
}
network.listen(handler,(url,local)=>{
 console.log(local?'电脑':'已授权设备',url)
 if(local&&process.argv.includes('--open'))execFile('open',[url])
})
