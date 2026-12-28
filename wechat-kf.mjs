import {createHash,createDecipheriv,timingSafeEqual} from 'node:crypto'
import {createServer} from 'node:http'
import {readFileSync,writeFileSync,renameSync,lstatSync} from 'node:fs'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {parseText,parseWorkbook} from './bot-order.mjs'
import {localDraftClient,imagePayload} from './wechat-order.mjs'

const fail=(ok,msg)=>{if(!ok)throw Error(msg)}
const hash=value=>createHash('sha256').update(value).digest('hex')
const apiHost='https://qyapi.weixin.qq.com'
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms))

// 只解析已验签的固定回调字段，不处理实体、DTD 或外部资源。
function xmlField(xml,name){
 const matches=[...xml.matchAll(new RegExp('<'+name+'>(?:<!\\[CDATA\\[([\\s\\S]*?)\\]\\]>|([^<>]*))</'+name+'>','g'))]
 fail(matches.length===1,'回调字段无效')
 return matches[0][1]??matches[0][2]
}
export function decryptKfCallback(query,encrypted,{token,aesKey,corpId}){
 const timestamp=query.get('timestamp'),nonce=query.get('nonce'),sig=query.get('msg_signature')
 fail(/^\d{1,12}$/.test(timestamp||'')&&nonce&&nonce.length<=128&&/^[a-f0-9]{40}$/.test(sig||''),'回调签名字段无效')
 fail(typeof encrypted==='string'&&encrypted.length<=100000&&/^[A-Za-z0-9+/]+={0,2}$/.test(encrypted),'回调密文无效')
 const calculated=createHash('sha1').update([token,timestamp,nonce,encrypted].sort().join('')).digest('hex')
 fail(timingSafeEqual(Buffer.from(sig),Buffer.from(calculated)),'回调验签失败')
 fail(/^[A-Za-z0-9+/]{43}$/.test(aesKey||''),'回调密钥无效')
 const key=Buffer.from(aesKey+'=','base64')
 const decoder=createDecipheriv('aes-256-cbc',key,key.subarray(0,16))
 decoder.setAutoPadding(false)
 const bytes=Buffer.concat([decoder.update(Buffer.from(encrypted,'base64')),decoder.final()])
 const pad=bytes.at(-1)
 fail(bytes.length>=32&&pad>=1&&pad<=32&&bytes.subarray(-pad).every(x=>x===pad),'回调填充无效')
 const data=bytes.subarray(0,-pad),length=data.readUInt32BE(16)
 fail(length<=data.length-20&&data.subarray(20+length).toString('utf8')===corpId,'回调企业身份不符')
 return data.subarray(20,20+length).toString('utf8')
}
export function kfEvent(xml,account){
 fail(typeof xml==='string'&&!/<!DOCTYPE|<!ENTITY/i.test(xml),'回调格式无效')
 fail(xmlField(xml,'MsgType')==='event'&&xmlField(xml,'Event')==='kf_msg_or_event','非微信客服消息回调')
 fail(xmlField(xml,'OpenKfId')===account,'客服账号不匹配')
 const token=xmlField(xml,'Token')
 fail(token.length>0&&token.length<=512,'回调凭证无效')
 return token
}
export function createKfClient({corpId,secret},request=fetch){
 let accessToken='',expires=0
 async function requestJson(path,query={},body){
  const url=new URL(path,apiHost)
  for(const [key,value] of Object.entries(query))url.searchParams.set(key,value)
  const response=await request(url,{method:body?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(20000),
   ...(body?{headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{})})
  fail(response.ok,'微信客服接口请求失败')
  return response.json()
 }
 async function access(){
  if(accessToken&&expires>Date.now())return accessToken
  const result=await requestJson('/cgi-bin/gettoken',{corpid:corpId,corpsecret:secret})
  fail(result.errcode===0&&typeof result.access_token==='string'&&Number.isFinite(result.expires_in),'微信客服授权失败')
  accessToken=result.access_token;expires=Date.now()+Math.max(1,result.expires_in-120)*1000
  return accessToken
 }
 async function api(path,body){
  let result=await requestJson(path,{access_token:await access()},body)
  if([40014,42001].includes(result.errcode)){
   expires=0
   result=await requestJson(path,{access_token:await access()},body)
  }
  fail(result.errcode===0,'微信客服 API 返回错误 '+String(Number(result.errcode)||0))
  return result
 }
 return {
  sync:(account,cursor,token)=>api('/cgi-bin/kf/sync_msg',{open_kfid:account,limit:100,...(cursor?{cursor}:{}),...(token?{token}:{})}),
  reply:(message,id,content)=>api('/cgi-bin/kf/send_msg',{touser:message.external_userid,open_kfid:message.open_kfid,msgid:id,msgtype:'text',text:{content}}),
  async download(mediaId,maxBytes){
   fail(typeof mediaId==='string'&&mediaId.length<=512,'媒体编号无效')
   const url=new URL('/cgi-bin/media/get',apiHost)
   url.searchParams.set('access_token',await access());url.searchParams.set('media_id',mediaId)
   const response=await request(url,{redirect:'error',signal:AbortSignal.timeout(240000)})
   fail(response.ok&&!response.headers.get('content-type')?.includes('application/json'),'媒体下载失败')
   const chunks=[];let size=0
   for await(const chunk of response.body){size+=chunk.length;fail(size<=maxBytes,'媒体过大');chunks.push(Buffer.from(chunk))}
   const disposition=response.headers.get('content-disposition')||''
   const encoded=disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1]
   const filename=encoded?decodeURIComponent(encoded):disposition.match(/filename="?([^";]+)"?/i)?.[1]||''
   return {bytes:Buffer.concat(chunks),filename}
  }
 }
}
export async function processKfMessage(message,{account,allowed,notBefore,api,createDraft,syntheticText=false,cloudText=false}){
 if(message.origin!==3||message.open_kfid!==account||!allowed.has(message.external_userid))return
 fail(Number.isInteger(message.send_time),'消息时间无效')
 if(message.send_time<notBefore)return
 fail(typeof message.msgid==='string'&&message.msgid.length<=256&&message.msgid,'消息编号无效')
 const id=hash('kf:'+JSON.stringify([message.open_kfid,message.msgid]))
 let payload
 if(message.msgtype==='text'){
  const raw=message.text?.content
  if(syntheticText){
   fail(typeof raw==='string'&&/^测试/.test(raw)&&raw.length<=3000,'隔离云端仅处理合成文字')
   payload={raw,synthetic:true}
  }else if(cloudText){
   fail(typeof raw==='string'&&raw.trim()&&raw.length<=3000,'请提供 1–3000 字订单');payload={raw,cloud:true}
  }else payload={raw,items:parseText(raw)}
 }else if(message.msgtype==='image'){
  const {bytes}=await api.download(message.image?.media_id,4*1024*1024)
  payload=await imagePayload(bytes)
 }else if(message.msgtype==='file'){
  const {bytes,filename}=await api.download(message.file?.media_id,12*1024*1024)
  if(/\.(jpe?g|png)$/i.test(filename))payload=await imagePayload(bytes)
  else{
   fail(/\.(xlsx|xls|csv)$/i.test(filename),'仅处理 Excel 或 CSV')
   if(cloudText)payload=parseWorkbook(bytes,'wechat',filename)
   else{
    const items=parseWorkbook(bytes,false,filename)
    payload={items,raw:items.map(x=>[x.code,x.name||x.word,x.side,x.q,x.unit].filter(Boolean).join(' ')).join('\n')}
   }
  }
 }else return
 const draft=await createDraft({id,...payload})
 await api.reply(message,id.slice(0,32),'已生成待确认订单 #'+draft.orderId+'，共 '+draft.count+' 行，'+draft.unmatched+' 行待选商品。请在工厂网站核对后确认。')
 return draft
}
// 每页完全处理后才推进游标。草稿来源编号与回复编号固定，重试不会新建第二份草稿。
export async function syncKf({api,account,state,save,processMessage,token}){
 for(let page=0;page<100;page++){
  const result=await api.sync(account,state.cursor,token)
  fail(Array.isArray(result.msg_list)&&typeof result.next_cursor==='string'&&[0,1].includes(result.has_more),'微信客服分页响应无效')
  for(const msg of result.msg_list)await processMessage(msg)
  const previous=state.cursor
  save({...state,cursor:result.next_cursor})
  state.cursor=result.next_cursor
  if(!result.has_more)return
  fail(state.cursor!==previous,'微信客服分页未推进')
 }
 throw Error('微信客服待处理页数过多')
}
async function main(){
 process.umask(0o077)
 const env=process.env
 const {KF_CORP_ID:corpId,KF_SECRET:secret,KF_ACCOUNT:account,KF_STATE_DIR:dir,KF_TOKEN:token,KF_AES_KEY:aesKey,BOT_KEY:botKey}=env
 const allowed=new Set((env.KF_ALLOWED_USERS||'').split(',').map(x=>x.trim()).filter(Boolean))
 fail(corpId&&secret&&account&&dir&&allowed.size&&/^[a-f0-9]{64}$/.test(botKey||''),'缺少微信客服或网站配置')
 const info=lstatSync(dir)
 fail(info.isDirectory()&&(info.mode&0o077)===0,'状态目录必须仅本人可访问')
 const filename=join(dir,'kf-state.json')
 let state
 try{state=JSON.parse(readFileSync(filename,'utf8'))}catch(e){if(e.code!=='ENOENT')throw e;state={account,cursor:'',notBefore:Math.floor(Date.now()/1000)}}
 fail(state.account===account&&typeof state.cursor==='string'&&Number.isInteger(state.notBefore),'状态配置与客服账号不符')
 const save=state=>{writeFileSync(filename+'.tmp',JSON.stringify(state),{mode:0o600});renameSync(filename+'.tmp',filename)}
 save(state)
 const api=createKfClient({corpId,secret})
 const createDraft=localDraftClient(env.BOT_SITE||'https://127.0.0.1:8878',botKey,env.BOT_CA_FILE?readFileSync(env.BOT_CA_FILE):undefined)
 let running=false,pendingToken=''
 async function cycle(){
  if(running)return
  running=true
  try{const current=pendingToken;pendingToken=''
   await syncKf({api,account,state,save,token:current,processMessage:async msg=>{
    try{await processKfMessage(msg,{account,allowed,notBefore:state.notBefore,api,createDraft,syntheticText:env.KF_SYNTHETIC_TEXT==='1',cloudText:env.KF_CLOUD_TEXT==='1'})}
    catch{console.error('微信客服消息处理失败，保留游标供重试');throw Error('处理失败')}
   }})
  }catch{console.error('微信客服同步异常，等待后续重试')}
  finally{running=false}
 }
 if(token||aesKey){
  fail(token&&aesKey,'回调配置不完整')
  const server=createServer(async(req,res)=>{
   try{
    const url=new URL(req.url,'http://127.0.0.1')
    fail(url.pathname==='/kf-callback','回调路径无效')
    let encrypted
    if(req.method==='GET')encrypted=url.searchParams.get('echostr')
    else if(req.method==='POST'){
     let body='';for await(const part of req){body+=part;fail(body.length<120000,'回调过大')}
     encrypted=xmlField(body,'Encrypt')
    }else throw Error('请求无效')
    const plain=decryptKfCallback(url.searchParams,encrypted,{token,aesKey,corpId})
    if(req.method==='GET')res.end(plain)
    else{pendingToken=kfEvent(plain,account);res.end('success');void cycle()}
   }catch{res.statusCode=400;res.end('invalid callback')}
  })
  server.listen(Number(env.KF_CALLBACK_PORT||18880),'127.0.0.1')
 }
 console.log('微信客服接收服务启动')
 for(;;){await cycle();await delay(60000)}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
 main().catch(()=>{console.error('微信客服启动失败，请核对配置');process.exitCode=1})

// 原站无公网入口。失败行不阻塞同页后续订单，重试沿用相同消息编号。
export async function pollDrafts({api,account,allowed,state,save,createDraft,notify,cloudText=false}){
 const silent={download:(...args)=>api.download(...args),reply:async()=>{}}
 const failed=new Set()
 await syncKf({api,account,state,processMessage:async message=>{
  if(message.origin!==3||message.open_kfid!==account||!allowed.has(message.external_userid)||
     message.send_time<state.notBefore||!['text','image','file'].includes(message.msgtype))return
  const id=hash(String(message.msgid))
  if(state.done?.includes(id))return
  state.received=Math.max(state.received||0,message.send_time*1000)
  let draft
  try{draft=await processKfMessage(message,{account,allowed,notBefore:state.notBefore,api:silent,createDraft,cloudText})}
  catch(error){
   const attempts=(state.retry?.[id]||0)+1
   state.retry={...state.retry,[id]:attempts}
   if(attempts<3){failed.add(id);return}
   // 只保存固定分类，禁止记录原文、响应或凭据。
   const reason=[
    [/表格|工作表|公式|单元格|合计|方向需要|行需要人工/,'sheet'],
    [/模型|云端|占位符/,'model'],
    [/原文|清单|明细|分段/,'input'],
    [/下载|媒体/,'download'],
    [/网站|机器人/,'site']
   ].find(([pattern])=>pattern.test(error?.message||''))?.[1]||'other'
   state.failures=[...(state.failures||[]),{at:Date.now(),kind:message.msgtype,id,reason}].slice(-50)
  }
  if(draft){
   state.replies??=[]
   if(!state.replies.some(r=>r.id===id)){
    state.replies.push({id,account,user:message.external_userid,attempts:0,orderId:draft.orderId})
    save(state)
   }
  }
  state.done=[...(state.done||[]),id]
  notify(draft)
 },save:next=>{
  if(failed.size){
   save(state)
   throw Error('稍后重试未完成的消息')
  }
  save({...next,done:[],retry:{}})
  state.done=[];state.retry={}
 }})
}

// 回复独立重试，微信回执失败不影响已生成的草稿。
export async function flushKfReplies({api,account,allowed,state,save,onFailure=()=>{}}){
 const remaining=[]
 for(const r of state.replies||[]){
  if(r.account!==account||!allowed.has(r.user))continue
  try{
   await api.reply({open_kfid:account,external_userid:r.user},r.id.slice(0,32),'订单已生成，请在工厂网站核对确认。')
   state.lastReply=Date.now()
   state.replyCount=(state.replyCount||0)+1
  }catch{
   r.attempts++
   if(r.attempts<3)remaining.push(r)
   else {
    state.failures=[...(state.failures||[]),{at:Date.now(),kind:'reply',id:r.id}].slice(-50)
    onFailure()
   }
  }
 }
 state.replies=remaining
 save(state)
}

import {publish,retryDelay} from './reliability.mjs'
export async function receiveLoop({folder,loadAllowed,notice,heartbeat,signal,...args}){
 const {state}=args
 let errors=0
 while(!signal?.aborted){
  try{
   const allowed=loadAllowed()
   const options={...args,allowed,onFailure:()=>notice('订单已生成，微信回复发送失败')}
   await flushKfReplies(options)
   await pollDrafts(options)
   await flushKfReplies(options)
   state.ok=Date.now()
   args.save(state)
   heartbeat(state.ok)
   errors=0
  }catch{
   if(++errors===3)notice('微信同步或订单处理连续失败，正在重试')
  }
  const failures=(state.failures||[]).map(({at,kind,reason})=>({at,kind,reason}))
  publish(folder,'wechat-health',{errors,ok:state.ok,received:state.received,failures,
   pending:Object.keys(state.retry||{}).length,replies:state.replies?.length||0,lastReply:state.lastReply,replyCount:state.replyCount||0})
  if(!signal?.aborted)await delay(retryDelay(errors))
 }
}
