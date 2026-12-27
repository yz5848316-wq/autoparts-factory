import {readFileSync,writeFileSync,renameSync} from 'node:fs'
import {join} from 'node:path'
import {setTimeout as pause} from 'node:timers/promises'
import {execFile} from 'node:child_process'

const directory=process.env.FACTORY_STATUS_DIR
export function publish(folder,name,value){
 const file=join(folder,name+'.json')
 writeFileSync(file+'.tmp',JSON.stringify(value),{mode:0o600})
 renameSync(file+'.tmp',file)
}
function read(name){
 if(!directory)return {}
 try{return JSON.parse(readFileSync(join(directory,name+'.json'),'utf8'))||{}}
 catch{return {}}
}
const ai=read('ai-health')
function record(problem){
 ai.last=Date.now()
 ai.errors=problem?(ai.errors||0)+1:0
 ai.problem=problem
 if(!problem)ai.success=ai.last
 if(!directory)return
 try{publish(directory,'ai-health',ai)}catch{console.warn('识别状态保存失败')}
 if(ai.errors===3)execFile('/usr/bin/osascript',['-e','display notification "连续三次云端请求失败，请检查运行状态" with title "工厂开单"'],()=>{})
}
export async function cloudRequest(url,options,request=fetch,field='items'){
 const signal=options.signal
 for(let attempt=0;;attempt++){
  signal?.throwIfAborted()
  let status=0
  try{
   const response=await request(url,{...options,signal:AbortSignal.any([AbortSignal.timeout(40000),...(signal?[signal]:[])])})
   status=response.status||0
   if(!response.ok){
    await response.body?.cancel()
    throw Error('云端请求失败')
   }
   const result=await response.json()
   const choice=result.choices?.[0]
   if(choice?.finish_reason!=='stop'||!Array.isArray(JSON.parse(choice.message.content)?.[field]))throw Error('返回异常')
   record('')
   return {ok:true,json:async()=>result}
  }catch(error){
   if(signal?.aborted&&signal.reason?.name!=='TimeoutError')throw error
   const transient=!status||status===429||status===408||status>=500||error.name==='TimeoutError'||error instanceof TypeError
   if(!attempt&&transient&&!signal?.aborted){
    await pause(status===429?2000:600,undefined,{signal})
    continue
   }
   record(signal?.aborted?'超时':status===402?'余额不足':status===401||status===403?'授权失败':status===429?'限流':status>=500?'服务异常':status?'响应异常':'连接异常')
   throw error
  }
 }
}
export function health(){
 const wx=read('wechat-health')
 return {started:Math.round(Date.now()-process.uptime()*1000),ai,wx,configured:!!directory}
}
export function retryDelay(errors){
 return errors?Math.min(60000,3000*2**Math.min(errors-1,5)):12000
}
