import {createHash,randomBytes,timingSafeEqual} from 'node:crypto'
import {request as httpsRequest} from 'node:https'
import {request as httpRequest} from 'node:http'
import {readFileSync,writeFileSync,mkdirSync,lstatSync,existsSync,mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {promisify} from 'node:util'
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
export async function imagePayload(bytes){
 if(bytes.length>4*1024*1024)throw Error('图片过大')
 if(bytes[0]===255&&bytes[1]===216)return {image:Buffer.from(bytes).toString('base64')}
 if(process.platform!=='darwin'||!Buffer.from(bytes).subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))throw Error('图片格式无法读取')
 const dir=mkdtempSync(join(tmpdir(),'factory-bot-image-'))
 try{
  const source=join(dir,'source.png'),target=join(dir,'order.jpg')
  writeFileSync(source,bytes,{mode:0o600})
  await promisify(execFile)('/usr/bin/sips',['-s','format','jpeg','-Z','2000',source,'--out',target],{timeout:15000})
  const converted=readFileSync(target)
  if(converted.length>4*1024*1024)throw Error('转换后图片过大')
  return {image:converted.toString('base64')}
 }finally{rmSync(dir,{recursive:true,force:true})}
}
export async function handleMessage(bot,msg,{allowed,createDraft,onEvent=()=>{}}){
 if(!allowed.has(msg.userId)||msg.raw?.group_id)return
 let stage='消息校验'
 const images=msg.images||[],files=msg.files||[]
 const kind=images.length?'图片':files.length?'附件':'文字'
 try{
  onEvent(kind,'收到')
  const messageId=msg.messageId||msg.raw?.client_id
  if(messageId==null||String(messageId)==='')throw Error('缺少稳定消息编号，请重新发送')
  const id=createHash('sha256').update(JSON.stringify([msg.userId,String(messageId)])).digest('hex')
  if(images.length+files.length>1)throw Error('请每次发送一张清单或一个表格')
  if((images.length||files.length)&&msg.raw?.item_list?.some(item=>item.text_item?.text?.trim()))throw Error('请单独发送订单附件')
  let payload
  if(files.length||images.length){
   const file=files[0]
   const filename=file?.fileName||file?.filename||file?.name||''
   const picture=!!images.length||/\.(jpe?g|png)$/i.test(filename)
   if(file&&(!picture&&!/\.(xlsx|xls|csv)$/i.test(filename)||file.size>(picture?4:12)*1024*1024))throw Error('文件格式或大小无效')
   stage='下载附件'
   const media=await bot.download(msg)
   if(!media?.data)throw Error('附件下载失败')
   stage='解析附件'
   if(picture)payload=await imagePayload(media.data)
   else{
    const items=parseWorkbook(media.data)
    payload={items,raw:items.map(x=>[x.code,x.name||x.word,x.side,x.q,x.unit].filter(Boolean).join(' ')).join('\n')}
   }
  }else{
   stage='解析文字'
   payload={raw:msg.text,items:parseText(msg.text)}
  }
  stage='网站生成草稿'
  const result=await createDraft({id,...payload})
  onEvent(kind,'草稿已保存')
  stage='微信回复'
  await bot.reply(msg,'已生成待确认订单 #'+result.orderId+'，共 '+result.count+' 行，'+result.unmatched+' 行待选商品。请在工厂网站核对客户、商品、数量与方向后确认。')
  onEvent(kind,'已回复')
 }catch{
  onEvent(kind,stage+'失败')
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
 bot.onMessage(msg=>{pending=pending.then(()=>handleMessage(bot,msg,{allowed,createDraft,onEvent:process.env.BOT_DIAGNOSTIC==='1'?((kind,state)=>console.log(kind,state)):undefined})).catch(()=>{})})
 await bot.start()
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
 main().catch(()=>{console.error('机器人启动失败，请检查白名单、凭证、SDK 和微信连接');process.exitCode=1})
