import {request as httpsRequest} from 'node:https'
import {request as httpRequest} from 'node:http'
import {writeFileSync,readFileSync,mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {promisify} from 'node:util'
import {execFile} from 'node:child_process'

export function localDraftClient(url,key,ca){
 const base=new URL(url)
 if(base.hostname!=='127.0.0.1'||!['http:','https:'].includes(base.protocol)||base.username||base.password)throw Error('机器人仅连接本机网站')
 const endpoint=new URL('/bot-order',base)
 return body=>new Promise((resolve,reject)=>{
  const transport=endpoint.protocol==='https:'?httpsRequest:httpRequest
  const req=transport(endpoint,{method:'POST',ca,timeout:275000,headers:{'Content-Type':'application/json',Authorization:'Bearer '+key}},res=>{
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
