import {createHash,randomBytes,timingSafeEqual} from 'node:crypto'
import {request as httpsRequest} from 'node:https'
import {request as httpRequest} from 'node:http'
import {readFileSync,writeFileSync,mkdirSync,lstatSync,existsSync} from 'node:fs'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {execFile} from 'node:child_process'
import {parseText,parseWorkbook} from './bot-order.mjs'

export function localDraftClient(url,key,ca){
 const base=new URL(url)
 if(base.hostname!=='127.0.0.1'||!['http:','https:'].includes(base.protocol)||base.username||base.password)throw Error('机器人仅连接本机网站')
 const endpoint=new URL('/bot-order',base)
 return body=>new Promise((resolve,reject)=>{
  const transport=endpoint.protocol==='https:'?httpsRequest:httpRequest
  const req=transport(endpoint,{method:'POST',ca,timeout:180000,headers:{'Content-Type':'application/json',Authorization:'Bearer '+key}},res=>{
   let text=''
   res.setEncoding('utf8')
   res.on('data',chunk=>{text+=chunk;if(text.length>32000)req.destroy(Error('返回结果过长'))})
   res.on('end',()=>{try{const result=JSON.parse(text);if(res.statusCode!==200||result.error)throw Error(result.error||'网站请求失败');resolve(result)}catch(e){reject(e)}})
  })
  req.on('timeout',()=>req.destroy(Error('网站请求超时')))
  req.on('error',reject)
  req.end(JSON.stringify(body))
 })
}
export async function handleMessage(bot,msg,{allowed,createDraft}){
 if(!allowed.has(msg.userId)||msg.raw?.group_id)return
 try{
  const messageId=msg.messageId||msg.raw?.client_id
  if(messageId==null||String(messageId)==='')throw Error('缺少稳定消息编号，请重新发送')
  const id=createHash('sha256').update(JSON.stringify([msg.userId,String(messageId)])).digest('hex')
  const images=msg.images||[],files=msg.files||[]
  if(images.length+files.length>1)throw Error('请每次发送一张清单或一个表格')
  if((images.length||files.length)&&msg.raw?.item_list?.some(item=>item.text_item?.text?.trim()))throw Error('请单独发送订单附件')
  let payload
  if(files.length){
   const file=files[0]
   if(file.size>12*1024*1024)throw Error('表格超过 12 MB')
   if(!/\.(xlsx|xls|csv)$/i.test(file.fileName||file.filename||file.name||''))throw Error('请发送 Excel 或 CSV 表格')
   const media=await bot.download(msg)
   if(!media?.data)throw Error('附件下载失败')
   const bytes=media.data
   const items=parseWorkbook(bytes)
   payload={items,raw:items.map(x=>[x.code,x.name||x.word,x.side,x.q,x.unit].filter(Boolean).join(' ')).join('\n')}
  }else if(images.length){
   const media=await bot.download(msg)
   if(!media?.data)throw Error('附件下载失败')
   const bytes=media.data
   if(bytes.length>4*1024*1024||bytes[0]!==255||bytes[1]!==216)throw Error('请发送 4 MB 以内 JPEG 图片')
   payload={image:Buffer.from(bytes).toString('base64')}
  }else{
   payload={raw:msg.text,items:parseText(msg.text)}
  }
  const result=await createDraft({id,...payload})
  await bot.reply(msg,'已生成待确认订单 #'+result.orderId+'，共 '+result.count+' 行，'+result.unmatched+' 行待选商品。请在工厂网站核对客户、商品、数量与方向后确认。')
 }catch{
  await bot.reply(msg,'订单尚未处理完成。请先查看网站是否已有草稿，再检查订单格式、附件和联网情况后重试。')
 }
}
async function main(){
 process.umask(0o077)
 const storage=process.env.BOT_STORAGE
 if(!storage)throw Error('请设置独立凭证目录')
 mkdirSync(storage,{recursive:true,mode:0o700})
 const dir=lstatSync(storage)
 if(!dir.isDirectory()||(dir.mode&0o077)!==0)throw Error('机器人凭证目录必须仅本人可访问')
 const paired=join(storage,'wechat-user')
 const pairing=process.argv.includes('--pair')
 const key=process.env.BOT_KEY
 if(pairing&&existsSync(paired))throw Error('已有配对身份，请核对后另行解绑')
 const allowed=new Set(pairing?[]:[readFileSync(paired,'utf8').trim()])
 if(!pairing&&(![...allowed][0]||!/^[a-f0-9]{64}$/.test(key||'')))throw Error('请先配对微信员工及配置机器人专用凭证')
 const {WeChatBot}=await import('@wechatbot/wechatbot')
 const bot=new WeChatBot({storageDir:storage,logLevel:'silent',autoRelogin:false,loginCallbacks:{onQrUrl:url=>{
  if(process.platform!=='darwin'||!/^https:\/\//.test(url))throw Error('扫码入口不可用')
  execFile('open',[url])
 }}})
 await bot.login()
 if(pairing){
  if(!process.stdout.isTTY)throw Error('配对需要本机交互终端')
  const challenge='配对 '+randomBytes(12).toString('hex')
  console.log('请在已绑定的微信 ClawBot 私聊中发送以下一次性内容：\n'+challenge)
  const expected=Buffer.from(challenge)
  const timer=setTimeout(()=>bot.stop(),300000)
  bot.onMessage(async msg=>{
   if(msg.raw?.group_id||!msg.userId||typeof msg.text!=='string')return
   const received=Buffer.from(msg.text.trim())
   if(received.length!==expected.length||!timingSafeEqual(received,expected))return
   writeFileSync(paired,msg.userId,{flag:'wx',mode:0o600})
   clearTimeout(timer)
   await bot.reply(msg,'已绑定开单员工，请等待网站机器人启用。')
   await bot.stop()
  })
  try{await bot.start()}finally{clearTimeout(timer)}
  return
 }
 const createDraft=localDraftClient(process.env.BOT_SITE||'https://127.0.0.1:8878',key,
  process.env.BOT_CA_FILE?readFileSync(process.env.BOT_CA_FILE):undefined)
 let pending=Promise.resolve()
 bot.onMessage(msg=>{pending=pending.then(()=>handleMessage(bot,msg,{allowed,createDraft})).catch(()=>{})})
 await bot.start()
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
 main().catch(()=>{console.error('机器人启动失败，请检查白名单、凭证、SDK 和微信连接');process.exitCode=1})
