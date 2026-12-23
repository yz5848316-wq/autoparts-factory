import test from 'node:test'
import assert from 'node:assert/strict'
import {createCipheriv,createHash,randomBytes} from 'node:crypto'
import {createRequire} from 'node:module'
import {pollDrafts,decryptKfCallback,kfEvent,createKfClient,processKfMessage,syncKf} from './wechat-kf.mjs'
const XLSX=createRequire(import.meta.url)('./xlsx.full.min.js')
const account='synthetic-account',user='synthetic-user'
const msg=(id,type,content)=>({origin:3,open_kfid:account,external_userid:user,send_time:100,msgid:id,msgtype:type,[type]:content})
test('微信客服加密回调验证、企业和账号隔离',()=>{
 const corpId='synthetic-corp',token='synthetic-token',key=randomBytes(32),aesKey=key.toString('base64').slice(0,-1)
 const plain='<xml><MsgType><![CDATA[event]]></MsgType><Event><![CDATA[kf_msg_or_event]]></Event><OpenKfId><![CDATA[synthetic-account]]></OpenKfId><Token><![CDATA[synthetic-event]]></Token></xml>'
 const length=Buffer.alloc(4);length.writeUInt32BE(Buffer.byteLength(plain))
 const raw=Buffer.concat([randomBytes(16),length,Buffer.from(plain),Buffer.from(corpId)])
 const pad=32-raw.length%32,cipher=createCipheriv('aes-256-cbc',key,key.subarray(0,16));cipher.setAutoPadding(false)
 const encrypted=Buffer.concat([cipher.update(Buffer.concat([raw,Buffer.alloc(pad,pad)])),cipher.final()]).toString('base64')
 const timestamp='123',nonce='nonce',sig=createHash('sha1').update([token,timestamp,nonce,encrypted].sort().join('')).digest('hex')
 const query=new URLSearchParams({timestamp,nonce,msg_signature:sig})
 const config={corpId,token,aesKey}
 assert.equal(decryptKfCallback(query,encrypted,config),plain)
 assert.throws(()=>decryptKfCallback(query,encrypted,{...config,corpId:'other'}))
 query.set('msg_signature','0'.repeat(40))
 assert.throws(()=>decryptKfCallback(query,encrypted,config))
 assert.equal(kfEvent(plain,account),'synthetic-event')
 assert.throws(()=>kfEvent(plain,'other'))
})
test('客服 API 模拟：访问凭证、分页拉取、媒体下载、回复',async()=>{
 const paths=[]
 const request=async(url,options)=>{
  paths.push(url.pathname)
  assert.equal(url.hostname,'qyapi.weixin.qq.com')
  if(url.pathname.endsWith('gettoken'))return new Response(JSON.stringify({errcode:0,access_token:'synthetic-token',expires_in:7200}))
  assert.equal(url.searchParams.get('access_token'),'synthetic-token')
  if(url.pathname.endsWith('sync_msg')){
   assert.equal(JSON.parse(options.body).open_kfid,account)
   return new Response(JSON.stringify({errcode:0,msg_list:[],has_more:0,next_cursor:'next'}))
  }
  if(url.pathname.endsWith('media/get'))return new Response(Buffer.from('synthetic'),{headers:{'content-disposition':'attachment; filename="test.xlsx"'}})
  const body=JSON.parse(options.body);assert.equal(body.touser,user);assert.equal(body.msgtype,'text')
  return new Response(JSON.stringify({errcode:0}))
 }
 const api=createKfClient({corpId:'synthetic',secret:'synthetic'},request)
 assert.equal((await api.sync(account,'cursor','event')).next_cursor,'next')
 assert.equal((await api.download('media',20)).filename,'test.xlsx')
 await api.reply(msg('a','text',{content:'synthetic'}),'id','synthetic')
 assert.deepEqual(paths,['/cgi-bin/gettoken','/cgi-bin/kf/sync_msg','/cgi-bin/media/get','/cgi-bin/kf/send_msg'])
})
test('三种客服消息转换为已有草稿接口，白名单与账号隔离，重试编号稳定',async()=>{
 const wb=XLSX.utils.book_new();XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet([['品名','数量'],['测试前杠',4],['测试后杠',5]]),'测试')
 const excel=XLSX.write(wb,{type:'buffer',bookType:'xlsx'}),created=[],replies=[]
 const api={download:async id=>id==='image'?{bytes:Buffer.from([255,216,255,217])}:{bytes:excel,filename:'test.xlsx'},reply:async(m,id)=>replies.push(id)}
 const options={account,allowed:new Set([user]),notBefore:90,api,createDraft:async payload=>{created.push(payload);return {orderId:1,count:2,unmatched:0}}}
 const text=msg('text','text',{content:'测试前杠 2件，测试后杠 3件'})
 await processKfMessage(text,options)
 await processKfMessage(msg('image','image',{media_id:'image'}),options)
 await processKfMessage(msg('excel','file',{media_id:'excel'}),options)
 await processKfMessage({...text,external_userid:'stranger'},options)
 await processKfMessage({...text,origin:5},options)
 await processKfMessage({...text,open_kfid:'other'},options)
 await processKfMessage({...text,send_time:80},options)
 await processKfMessage(text,options)
 assert.equal(created.length,4)
 assert.deepEqual(created[0].items.map(x=>x.q),[2,3])
 assert.ok(created[1].image.startsWith('/9j/'))
 assert.deepEqual(created[2].items.map(x=>x.q),[4,5])
 assert.equal(created[0].id,created[3].id)
 assert.equal(replies[0],replies[3])
})
test('分页仅在完整处理后保存游标，失败页可重试',async()=>{
 const state={cursor:'start'},saved=[]
 const api={sync:async(_,cursor)=>({msg_list:[cursor],next_cursor:cursor==='start'?'next':'done',has_more:cursor==='start'?1:0})}
 const save=s=>saved.push(s.cursor)
 await assert.rejects(syncKf({api,account,state,save,processMessage:async()=>{throw Error('failed')}}))
 assert.equal(state.cursor,'start')
 await syncKf({api,account,state,save,processMessage:async()=>{}})
 assert.deepEqual(saved,['next','done'])
})
test('原站静默轮询跳过历史、隔离发送者，失败重试不阻塞后单',async()=>{
 const state={cursor:'',notBefore:99},events=[]
 const bad=msg('bad','text',{content:'缺数量'}),good=msg('good','text',{content:'测试前杠 2件'})
 const api={sync:async()=>({msg_list:[bad,{...good,send_time:98},{...good,external_userid:'other'},good],next_cursor:'ok',has_more:0})}
 let calls=0
 const run=()=>pollDrafts({api,account,state,allowed:new Set([user]),save:()=>{},notify:d=>events.push(d),createDraft:async()=>({orderId:++calls})})
 await assert.rejects(run)
 await assert.rejects(run)
 assert.equal(state.cursor,'')
 await run()
 assert.deepEqual(events,[{orderId:1},undefined])
 assert.equal(state.cursor,'ok')
})
test('草稿成功后回复订单已生成，回执失败独立重试',async()=>{
 const {pollDrafts,flushKfReplies}=await import('./wechat-kf.mjs')
 const state={cursor:'',notBefore:99},saved=[],replies=[]
 const save=s=>saved.push(structuredClone(s))
 const api={sync:async()=>({msg_list:[msg('reply','text',{content:'测试前杠 2件'})],next_cursor:'next',has_more:0}),
  reply:async(m,id,text)=>{replies.push(text);if(replies.length===1)throw Error('网络异常')}}
 await pollDrafts({api,account,allowed:new Set([user]),state,save,createDraft:async()=>({orderId:7}),notify:()=>{}})
 assert.equal(state.replies.length,1)
 const args={api,account,allowed:new Set([user]),state,save}
 await flushKfReplies(args)
 assert.equal(state.replies.length,1)
 await flushKfReplies(args)
 assert.equal(state.replies.length,0)
 assert.deepEqual(replies,['订单已生成，请在工厂网站核对确认。','订单已生成，请在工厂网站核对确认。'])
})
