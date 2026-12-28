import crypto from 'node:crypto'
import test from 'node:test'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {parseText,parseWorkbook,draftLines} from './bot-order.mjs'
import {modelSettings,extractSyntheticOrder,extractCloudOrder,transcribeCloudImage} from './cloud-order.mjs'
import {processKfMessage} from './wechat-kf.mjs'
import {localDraftClient} from './wechat-order.mjs'
import {blank} from './ledger.mjs'

const XLSX=createRequire(import.meta.url)('./xlsx.full.min.js')
const workbook=rows=>{
 const wb=XLSX.utils.book_new()
 XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet(rows),'合成')
 return XLSX.write(wb,{type:'buffer',bookType:'xlsx'})
}
test('文字与 Excel 解析、重号及方向留待确认',()=>{
 const data=blank()
 data.p=[{id:'a',code:'A12345/6',name:'合成前杠',price:3,cat:'外观'},{id:'b',name:'合成后杠',code:'B12345',price:4,cat:'外观'}]
 assert.deepEqual(parseText('合成前杠 2件\nA12346 × 3').map(x=>x.q),[2,3])
 assert.throws(()=>parseText('合成前杠 2件，改为3件'))
 const items=parseWorkbook(workbook([['合成合同'],['货号','品名','数量'],['A12346','合成前杠',2],['B12345','合成后杠',3],['合计','',5]]))
 assert.equal(items.length,2)
 assert.deepEqual(draftLines(data,items).map(x=>x.p),['a','b'])
 data.p.push({...data.p[0],id:'c'})
 assert.equal(draftLines(data,items)[0].p,undefined)
 assert.throws(()=>parseWorkbook(workbook([['品名','数量'],['合成前杠','']])))
})
test('DeepSeek 默认模型、替换模型及严格校验（模拟请求）',async()=>{
 assert.equal(modelSettings({}).model,'deepseek-flash')
 assert.equal(modelSettings({BOT_MODEL:'alternate',BOT_MODEL_URL:'https://example.invalid/v1/chat/completions'}).model,'alternate')
 assert.throws(()=>modelSettings({BOT_MODEL_URL:'http://example.invalid'}))
 const env={BOT_MODEL_KEY:'synthetic-key',BOT_SYNTHETIC_CLOUD:'1'}
 let requestBody
 const request=async(url,options)=>{
  assert.equal(url,'https://api.deepseek.com/v1/chat/completions')
  requestBody=JSON.parse(options.body)
  return {ok:true,json:async()=>({choices:[{finish_reason:'stop',message:{content:JSON.stringify({items:[{word:'合成前杠',q:2,side:'',unit:'件'}]})}}]})}
 }
 assert.equal((await extractSyntheticOrder('合成订单',{env,request}))[0].q,2)
 assert.equal(requestBody.model,'deepseek-flash')
 assert.equal(requestBody.thinking.type,'disabled')
 assert.match(requestBody.messages[0].content,/每个 word 中完整保留该标题/)
 assert.match(requestBody.messages[0].content,/未写单位输出空字符串/)
 await assert.rejects(extractSyntheticOrder('合成订单',{env:{},request}))
 await assert.rejects(extractSyntheticOrder('合成订单',{env,request:async()=>({ok:true,json:async()=>({choices:[{finish_reason:'stop',message:{content:'{"items":[{"word":"合成","q":0}]}'}}]})})}))
})
test('本机草稿接口、账号权限、并发防重且不记账',{timeout:30000},async t=>{
 const port=32000+process.pid%5000,url='http://127.0.0.1:'+port,key='a'.repeat(64)
 const child=spawn(process.execPath,['server.mjs','--setup'],{env:{...process.env,LOCAL:'1',PORT:String(port),TESTDB:':memory:',LOCAL_AI:'0',BOT_KEY:key,BOT_OWNER:'合成员工',BOT_SYNTHETIC_CLOUD:'0'}})
 t.after(()=>child.kill())
 await once(child.stdout,'data')
 const password=crypto.randomUUID()
 let cookie='',session=''
 async function auth(action,fields={}){
  const r=await fetch(url+'/auth',{method:'POST',headers:{cookie,'x-factory':'1'},body:JSON.stringify({action,...fields})})
  if(r.headers.has('set-cookie'))cookie=r.headers.get('set-cookie').split(';')[0]
  const result=await r.json()
  if(result.id)session=result.id
  return result
 }
 const api=async(op,fields={})=>(await fetch(url+'/api',{method:op?'POST':'GET',headers:{cookie,'x-key':session},body:op?JSON.stringify({user:crypto.randomUUID(),op,token:crypto.randomUUID(),...fields}):undefined})).json()
 const post=localDraftClient(url,key)
 const payload={id:'b'.repeat(64),raw:'合成前杠 2件',items:parseText('合成前杠 2件')}
 await assert.rejects(post(payload))
 assert.deepEqual(await auth('init',{name:'合成管理',next:password}),{})
 assert.deepEqual(await auth('login',{name:'合成管理',password}),{})
 await auth('status')
 assert.deepEqual(await auth('create',{name:'合成员工',level:'开单员',next:password,password}),{})
 let data=await api()
 data=await api('catalog',{type:'p',rev:data.rev,name:'合成前杠',price:3})
 assert.equal(data.p.length,1)
 await assert.rejects(localDraftClient(url,'c'.repeat(64))(payload))
 const results=await Promise.all([post(payload),post(payload)])
 assert.deepEqual(results[0],results[1])
 assert.equal(results[0].unmatched,0)
 data=await api()
 assert.equal(data.o.length,1)
 assert.equal(data.o[0].status,0)
 assert.equal(data.o[0].client,'')
 assert.equal(data.o[0].lines[0].q,2)
 assert.equal(data.o[0].lines[0].price,3)
 assert.equal(data.entries.length,0)
 assert.equal(data.moves,undefined)
 assert.deepEqual(data.locks,{})
 assert.deepEqual(await auth('disable',{name:'合成员工',password}),{})
 await assert.rejects(post({...payload,id:'d'.repeat(64)}))
})

test('微信客服独立身份仅写草稿，不需要登录账号',{timeout:30000},async t=>{
 const port=38000+process.pid%5000,url='http://127.0.0.1:'+port,key='e'.repeat(64)
 const child=spawn(process.execPath,['server.mjs','--setup'],{env:{...process.env,LOCAL:'1',PORT:String(port),TESTDB:':memory:',LOCAL_AI:'0',BOT_KEY:key,BOT_OWNER:'',KF_DRAFT_ONLY:'1',BOT_SYNTHETIC_CLOUD:'0'}})
 t.after(()=>child.kill())
 await once(child.stdout,'data')
 const password=crypto.randomUUID()
 let cookie='',session=''
 async function auth(action,fields={}){
  const r=await fetch(url+'/auth',{method:'POST',headers:{cookie,'x-factory':'1'},body:JSON.stringify({action,...fields})})
  if(r.headers.has('set-cookie'))cookie=r.headers.get('set-cookie').split(';')[0]
  const result=await r.json()
  if(result.id)session=result.id
  return result
 }
 const api=async(op,fields={})=>(await fetch(url+'/api',{method:op?'POST':'GET',headers:{cookie,'x-key':session},body:op?JSON.stringify({user:crypto.randomUUID(),op,token:crypto.randomUUID(),...fields}):undefined})).json()
 const post=localDraftClient(url,key)

 await auth('init',{name:'合成管理',next:password})
 await auth('login',{name:'合成管理',password})
 await auth('status')
 const payload={id:'f'.repeat(64),raw:'合成前杠 2件',items:parseText('合成前杠 2件')}
 await assert.rejects(localDraftClient(url,'c'.repeat(64))(payload))
 assert.deepEqual(await post(payload),await post(payload))
 const data=await api()
 assert.equal(data.o.length,1)
 assert.equal(data.o[0].owner,'微信·客服')
 const preview=await fetch(url+'/kf-preview',{method:'POST',headers:{cookie,'x-key':session},body:JSON.stringify({id:data.o[0].id,v:data.o[0].v})})
 assert.equal(preview.status,200)
 assert.equal((await preview.json()).lines.length,1)
 assert.deepEqual((await api()).o,data.o)
 assert.equal(data.o[0].status,0)
 assert.equal(data.entries.length,0)
 assert.equal(data.moves,undefined)
})
test('合同总计公式和尾部条款与商品明细分开，禁止跳过不明数量',()=>{
 const make=(formula='SUM(C2:C4)',sum=5,extra=[],detail=false)=>{
  const sheet=XLSX.utils.aoa_to_sheet([['车型','品名','数量','单位'],['甲型','前杠',2,'件'],['乙型','后杠',3,'件'],[],['总计','',sum],['合成合同条款'],extra])
  sheet.C5.f=formula
  if(detail)sheet.C2.f='1+1'
  const wb=XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb,sheet,'合成')
  return XLSX.write(wb,{type:'buffer',bookType:'xlsx'})
 }
 assert.deepEqual(parseWorkbook(make()).map(x=>x.q),[2,3])
 assert.deepEqual(parseWorkbook(make(),'wechat').items.map(x=>x.q),[2,3])
 assert.throws(()=>parseWorkbook(make(undefined,6),'wechat'),/不符/)
 assert.throws(()=>parseWorkbook(make(undefined,5,[],true),'wechat'),/公式/)
 assert.throws(()=>parseWorkbook(make('SUM(C3:C4)')))
 assert.throws(()=>parseWorkbook(make(undefined,6)))
 assert.throws(()=>parseWorkbook(make(undefined,5,['丙型','侧杠',1])))
 assert.throws(()=>parseWorkbook(make(undefined,5,[],true)))
})
test('云端整单提取、看图转写及微信客服口语透传（模拟请求）',async()=>{
 const fakeJpeg=Buffer.from([255,216,255,217]).toString('base64')
 let calls=0
 const request=async(url,options)=>{
  calls++
  const body=JSON.parse(options.body)
  if(body.messages[0].content.includes('lines')){
   return {ok:true,json:async()=>({choices:[{finish_reason:'stop',message:{content:JSON.stringify({lines:['合成前杠 2件','合成后杠 3个']})}}]})}
  }
  return {ok:true,json:async()=>({choices:[{finish_reason:'stop',message:{content:JSON.stringify({items:[{word:'合成前杠',q:3,side:'',unit:'件'}]})}}]})}
 }
 const ocr=await transcribeCloudImage(fakeJpeg,{key:'override-key',request})
 assert.equal(ocr.text,'合成前杠 2件\n合成后杠 3个')
 const extracted=await extractCloudOrder('合成前杠2件改成3件',{key:'override-key',request})
 assert.equal(extracted[0].q,3)
 assert.equal(calls,2)
 await assert.rejects(transcribeCloudImage('not-jpeg',{key:'override-key',request}))
 const ac=new AbortController()
 ac.abort()
 await assert.rejects(extractCloudOrder('合成前杠 2件',{key:'override-key',signal:ac.signal,request:async(_,o)=>{o.signal.throwIfAborted()}}))
 const drafts=[]
 await processKfMessage({origin:3,open_kfid:'kf1',external_userid:'u1',send_time:200,msgid:'m1',msgtype:'text',text:{content:'合成前杠 2件改成3件'}},{
  account:'kf1',allowed:new Set(['u1']),notBefore:100,
  api:{download:async()=>{},reply:async()=>{}},
  createDraft:async p=>{drafts.push(p);return {orderId:9,count:1,unmatched:0}},
  cloudText:true
 })
 assert.equal(drafts.length,1)
 assert.equal(drafts[0].cloud,true)
 assert.equal(drafts[0].raw,'合成前杠 2件改成3件')
})
test('CLOUD_ORDER 微信与网页图片表格共用本地识别，改量请求云端',{timeout:30000},async t=>{
 const port=39000+process.pid%5000,url='http://127.0.0.1:'+port
 const botKey=crypto.randomBytes(32).toString('hex')
 const mock=`globalThis.fetch=async(url,opt)=>{
  const content=JSON.parse(opt.body).messages[1].content
  let result
  if(Array.isArray(content))result={lines:['A0001 合成前杠 2件']}
  else if(content.startsWith('[['))result={lines:[[2,1,3],[2,1,3]]}
  else if(content.includes('改成'))result={items:[{word:'【X1】 【X2】前杠',q:3,unit:'件',side:''}]}
  else return new Response('',{status:400})
  return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(result)}}]})
 }`
 const child=spawn(process.execPath,['--import','data:text/javascript,'+encodeURIComponent(mock),'server.mjs','--setup'],{
  env:{...process.env,LOCAL:'1',PORT:String(port),TESTDB:':memory:',LOCAL_AI:'0',CLOUD_ORDER:'1',BOT_MODEL_KEY:'synthetic-cloud-key',
   BOT_KEY:botKey,KF_DRAFT_ONLY:'1',BOT_OWNER:'',KF_MATCH_KEY_FILE:'',BOT_SYNTHETIC_CLOUD:'0'}})
 t.after(()=>child.kill())
 await once(child.stdout,'data')
 const password=crypto.randomUUID()
 let cookie='',session=''
 async function auth(action,fields={}){
  const r=await fetch(url+'/auth',{method:'POST',headers:{cookie,'x-factory':'1'},body:JSON.stringify({action,...fields})})
  if(r.headers.has('set-cookie'))cookie=r.headers.get('set-cookie').split(';')[0]
  const result=await r.json()
  if(result.id)session=result.id
  return result
 }
 const api=async(op,fields={})=>(await fetch(url+'/api',{method:op?'POST':'GET',headers:{cookie,'x-key':session},body:op?JSON.stringify({user:crypto.randomUUID(),op,token:crypto.randomUUID(),...fields}):undefined})).json()
 await auth('init',{name:'合成管理',next:password})
 await auth('login',{name:'合成管理',password})
 await auth('status')
 const data=await api()
 await api('catalog',{type:'p',rev:data.rev,name:'合成前杠',code:'A0001',price:3})
 const statusRes=await (await fetch(url+'/ai',{headers:{cookie,'x-key':session}})).json()
 assert.equal(statusRes.enabled,true)
 const post=async(path,body)=>(await fetch(url+path,{method:'POST',headers:{cookie,'x-key':session},body})).json()
 const sheet=await post('/order-table',JSON.stringify([['品名','货号','数量'],['合成前杠','A0001','2']]))
 assert.equal(sheet.text,'货号 品名 数量\nA0001 合成前杠 2')
 const photo=await post('/order-ocr','/9j/2Q==')
 assert.equal(photo.text,'A0001 合成前杠 2件')
 for(const input of [sheet.text,photo.text]){
  const result=await post('/ai',JSON.stringify({input}))
  assert.equal(result.items[0].product,(await api()).p[0].id)
  assert.equal(result.items[0].conflict,false)
 }
 const only=await post('/ai',JSON.stringify({input:'A0001 2件'}))
 assert.equal(only.items[0].conflict,true)
 assert.equal(only.items[0].product,(await api()).p[0].id)
 const changed=await post('/ai',JSON.stringify({input:'A0001 合成前杠 2件 改成3件'}))
 assert.equal(changed.items[0].q,3)
 const create=localDraftClient(url,botKey)
 for(const payload of [{image:'/9j/2Q=='},{table:[['品名','货号','数量'],['合成前杠','A0001','2']]}]){
  const receipt=await create({id:crypto.randomBytes(32).toString('hex'),...payload})
  assert.equal(receipt.unmatched,0)
  assert.equal(receipt.count,1)
 }
 // 模型只返回两行，不能让它截断或阻塞结构明确的长表。
 const {pollDrafts,flushKfReplies}=await import('./wechat-kf.mjs')
 const rows=[['货号','品名','方向','数量','单位'],...Array.from({length:12},(_,i)=>
  ['00'+(100+i),'合成支架',i%2?'右':'左',i+1,'个']),['合计','','',78,'']]
 const state={notBefore:0,cursor:''},replies=[]
 const message={origin:3,open_kfid:'kf',external_userid:'u',send_time:1,msgid:'long-file',msgtype:'file',file:{media_id:'f'}}
 const client={sync:async()=>({msg_list:[message,message],next_cursor:'end',has_more:0}),
  download:async()=>({filename:'synthetic.xlsx',bytes:workbook(rows)}),reply:async(...args)=>replies.push(args)}
 const opts={api:client,account:'kf',allowed:new Set(['u']),state,save:()=>{},notify:()=>{},createDraft:create,cloudText:true}
 const before=(await api()).o.length
 await pollDrafts(opts)
 await flushKfReplies(opts)
 const orders=(await api()).o
 assert.equal(orders.length,before+1)
 assert.equal(orders[0].status,0)
 assert.deepEqual(orders[0].lines.map(l=>[l.sourceCode,l.side,l.q,l.unit]),rows.slice(1,-1).map(r=>[r[0],r[2],r[3],r[4]]))
 assert.equal(replies.length,1)
 assert.match(replies[0][2],/订单已生成/)
 assert.equal(state.cursor,'end')

})
test('纸箱和左右规格按原顺序拆分数量',()=>{
 assert.deepEqual(parseText('U5水箱框架 带纸箱/不带纸箱 80/70件').map(x=>[x.word,x.q]),[['U5水箱框架 带纸箱',80],['U5水箱框架 不带纸箱',70]])
 assert.deepEqual(parseText('前杠支架 右/左 70/80').map(x=>[x.word,x.q]),[['前杠支架 右',70],['前杠支架 左',80]])
 assert.deepEqual(parseText('倒车镜 左/右 80/70个').map(x=>x.q),[80,70])
 assert.throws(()=>parseText('水箱框架 带纸箱/带纸箱 80/70'))
 assert.throws(()=>parseText('前杠 左/右 80/0'))
 assert.throws(()=>parseText('水箱框架 80/70'))
})

test('网页状态返回云端识别开关',{timeout:30000},async t=>{
 const port=41000+process.pid%5000,url='http://127.0.0.1:'+port
 const child=spawn(process.execPath,['server.mjs','--setup'],{env:{...process.env,LOCAL:'1',PORT:String(port),TESTDB:':memory:',LOCAL_AI:'0',CLOUD_ORDER:'1',BOT_MODEL_KEY:'synthetic-key',KF_MATCH_KEY_FILE:''}})
 t.after(()=>child.kill())
 await once(child.stdout,'data')
 const password=crypto.randomUUID()
 const auth=body=>fetch(url+'/auth',{method:'POST',headers:{'x-factory':'1'},body:JSON.stringify({name:'合成管理',...body})})
 await auth({action:'init',next:password})
 const cookie=(await auth({action:'login',password})).headers.get('set-cookie').split(';')[0]
 const session=await (await fetch(url+'/auth',{method:'POST',headers:{cookie,'x-factory':'1'},body:JSON.stringify({action:'status'})})).json()
 const status=await (await fetch(url+'/api',{headers:{cookie,'x-key':session.id}})).json()
 assert.equal(status.cloudOrderEnabled,true)
 assert.equal(status.aiEnabled,true)
})

test('长清单网页预览与微信草稿联调（可选真实云端，隔离账套）',{skip:!process.env.FACTORY_SYNTHETIC_TEST_KEY,timeout:90000},async t=>{
 const {pollDrafts,flushKfReplies}=await import('./wechat-kf.mjs')
 const port=42000+process.pid%5000,url='http://127.0.0.1:'+port,key='b'.repeat(64)
 const child=spawn(process.execPath,['server.mjs','--setup'],{env:{...process.env,LOCAL:'1',PORT:String(port),TESTDB:':memory:',LOCAL_AI:'0',CLOUD_ORDER:'1',BOT_MODEL_KEY:process.env.FACTORY_SYNTHETIC_TEST_KEY,KF_MATCH_KEY_FILE:'',BOT_KEY:key,KF_DRAFT_ONLY:'1',BOT_OWNER:''}})
 t.after(()=>child.kill())
 await once(child.stdout,'data')
 const password=crypto.randomUUID()
 const auth=body=>fetch(url+'/auth',{method:'POST',headers:{'x-factory':'1'},body:JSON.stringify({name:'合成管理',...body})})
 await auth({action:'init',next:password})
 const cookie=(await auth({action:'login',password})).headers.get('set-cookie').split(';')[0]
 const session=await (await fetch(url+'/auth',{method:'POST',headers:{cookie,'x-factory':'1'},body:JSON.stringify({action:'status'})})).json()
 const headers={cookie,'x-key':session.id}
 const parts=['前杠支架 左','前杠支架 右','大灯总成 左','大灯总成 右','尾灯总成 左','尾灯总成 右','后雾灯','中网总成','前杠上体','中网支架','右前轮眉','前大灯总成']
 const raw=parts.map((p,i)=>'S'+(900000+i)+' '+p+' Z'+(99+i)+' '+(i+1)+' 个').join(' ')
 const preview=await (await fetch(url+'/ai',{method:'POST',headers,body:JSON.stringify({input:raw})})).json()
 assert.equal(preview.error,undefined)
 assert.deepEqual(preview.items.map(x=>x.q),parts.map((_,i)=>i+1))
 const state={notBefore:0,cursor:''},replies=[]
 const api={sync:async()=>({msg_list:[{origin:3,open_kfid:'test',external_userid:'test',send_time:100,msgid:'test-long',msgtype:'text',text:{content:raw}}],next_cursor:'done',has_more:0}),reply:async(...a)=>replies.push(a)}
 const opts={api,account:'test',allowed:new Set(['test']),state,save:()=>{},notify:()=>{},createDraft:localDraftClient(url,key),cloudText:true}
 await pollDrafts(opts)
 await flushKfReplies(opts)
 const data=await(await fetch(url+'/api',{headers})).json()
 assert.equal(data.o.length,1)
 assert.equal(data.o[0].status,0)
 assert.deepEqual(data.o[0].lines.map(x=>x.q),parts.map((_,i)=>i+1))
 assert.equal(replies.length,1)
 assert.equal(state.replyCount,1)
 assert.equal(state.replies.length,0)
})

test('微信表格保留货号、空列和备注，转写仅允许逐行无损排列',async()=>{
 const {transcribeTable}=await import('./private-order.mjs')
 const {cloudRequest}=await import('./reliability.mjs')
 const rows=[['品名','货号','','数量','备注'],['前杠','00031','','2','改成3件']]
 assert.deepEqual(parseWorkbook(Buffer.from('货号,品名,数量\n00031,前杠,2'),true,'清单.csv'),
  [['货号','品名','数量'],['00031','前杠','2']])
 const bytes=workbook(rows)
 const drafts=[]
 await processKfMessage({origin:3,open_kfid:'kf',external_userid:'u',send_time:200,msgid:'table',msgtype:'file',file:{media_id:'file'}},{
  account:'kf',allowed:new Set(['u']),notBefore:100,cloudText:true,
  api:{download:async()=>({filename:'order.xlsx',bytes}),reply:async()=>{}},
  createDraft:async payload=>{drafts.push(payload);return {orderId:1,count:1,unmatched:0}}
 })
 assert.deepEqual(drafts[0].table,rows)
 let lines=[[2,1,4,5],[2,1,4,5]]
 const mock=async(url,opt)=>{
  assert(!opt.body.includes('00031'))
  return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({lines})}}]})
 }
 const options={key:'synthetic',request:(url,opt)=>cloudRequest(url,opt,mock,'lines')}
 assert.equal((await transcribeTable(rows,options)).text,'货号 品名 数量 备注\n00031 前杠 2 改成3件')
 lines.pop()
 await assert.rejects(transcribeTable(rows,options),/行数/)
 assert.equal((await transcribeTable(rows,{...options,keepOriginalOrder:true})).text,rows.map(r=>r.join('\t')).join('\n'))
 lines.push([2,1,4,4])
 await assert.rejects(transcribeTable(rows,options),/不完整/)
 lines[1]=[1,2,4,6]
 await assert.rejects(transcribeTable(rows,options),/不完整/)
})
