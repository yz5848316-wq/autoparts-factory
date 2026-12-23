import test from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {setTimeout as wait} from 'node:timers/promises'
import {cloudRequest,health,retryDelay} from './reliability.mjs'
import {createKfClient,receiveLoop} from './wechat-kf.mjs'

async function endpoint(t,handle){
 const server=createServer(handle)
 server.listen(0,'127.0.0.1')
 await once(server,'listening')
 t.after(()=>server.close())
 return server
}
test('DeepSeek 本地 HTTP 故障注入，503 重试，鉴权失败停止，恢复后清除告警',async t=>{
 let calls=0,status=503
 const server=await endpoint(t,(_,res)=>{
  calls++
  res.writeHead(status)
  res.end(JSON.stringify({choices:[{finish_reason:'stop',message:{content:'{"items":[]}'}}]}))
  if(status===503)status=200
 })
 const url='http://127.0.0.1:'+server.address().port
 await cloudRequest(url,{})
 assert.equal(calls,2)
 status=401
 await assert.rejects(cloudRequest(url,{}))
 assert.equal(calls,3)
 assert.equal(health().ai.problem,'授权失败')
 status=200
 await cloudRequest(url,{})
 assert.equal(health().ai.errors,0)
})
test('关闭微信测试端口再恢复，真实轮询循环重连并仅生成一单',async t=>{
 const folder=mkdtempSync(tmpdir()+'/kf-test-')
 t.after(()=>rmSync(folder,{recursive:true,force:true}))
 const server=await endpoint(t,(req,res)=>{
  res.setHeader('Connection','close')
  res.end(JSON.stringify({errcode:0,access_token:'mock',expires_in:7200,has_more:0,next_cursor:'next',
   msg_list:[{origin:3,open_kfid:'test',external_userid:'user',send_time:100,msgid:'one',msgtype:'text',text:{content:'前杠 2件'}}]}))
 })
 const port=server.address().port
 await new Promise(resolve=>server.close(resolve))
 const api=createKfClient({corpId:'test',secret:'mock'},(url,options)=>fetch('http://127.0.0.1:'+port+url.pathname,options))
 const ctrl=new AbortController()
 t.after(()=>ctrl.abort())
 let created=0
 const state={cursor:'start',notBefore:90}
 const running=receiveLoop({folder,signal:ctrl.signal,loadAllowed:()=>new Set(['user']),notice:()=>{},heartbeat:()=>ctrl.abort(),
  api,account:'test',state,save:()=>{},notify:()=>{},createDraft:async()=>({orderId:++created})})
 await wait(400)
 const stats=()=>JSON.parse(readFileSync(folder+'/wechat-health.json'))
 assert.equal(stats().errors,1)
 assert.equal(state.cursor,'start')
 server.listen(port,'127.0.0.1')
 await running
 assert.equal(created,1)
 assert.equal(state.cursor,'next')
 assert.equal(stats().errors,0)
 assert.equal(retryDelay(100),60000)
})
