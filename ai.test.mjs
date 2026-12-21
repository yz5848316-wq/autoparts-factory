import test from 'node:test'
import assert from 'node:assert/strict'
process.env.LOCAL_AI='1'
const {suggest,review}=await import('./ai.mjs')
const products=[{id:'sample-a',name:'模拟上盖',price:17,alias:'内部别名'},{id:'sample-b',name:'模拟支架-L/R',price:22}]
const row={source:'架子',id:2,side:'左',unit:'只',q:7}
test('仅向本机发送目录名称和临时编号，复核时补全名称，冲突保留首次并提示',async t=>{
 let calls=0
 t.mock.method(globalThis,'fetch',async(url,{body,redirect})=>{
 assert.equal(url,'http://127.0.0.1:11434/api/chat')
 assert.equal(redirect,'error')
 assert.doesNotMatch(body,/sample-|内部别名|price/)
 const {messages,model}=JSON.parse(body)
 assert.equal(model,'qwen3.5:9b')
 assert.match(messages[0].content,/2 模拟支架-L\/R/)
 if(calls++)assert.match(messages[1].content,/模拟上盖/)
 return Response.json({done_reason:'stop',message:{content:JSON.stringify({items:[calls===1?{...row,id:1}:row]})}})
 })
 const out=await suggest('左边架子七只',products)
 assert.equal(calls,2)
 assert.equal(out.items[0].product,'sample-a')
 assert.equal(out.disputed,true)
 assert.equal(out.items[0].conflict,true)
 assert.equal(out.items[0].alternative,'sample-b')
 assert.match(out.notes[0],/模拟支架/)
})
test('目录外编号和数量不明不预选，异常结构拒绝',()=>{
 for(const patch of [{id:0},{id:4},{q:0}]){
 assert.equal(review([{...row,...patch}],products).items[0].product,null)
 }
 for(const patch of [{q:-1},{q:10000},{side:'上'},{id:'2'}])assert.throws(()=>review([{...row,...patch}],products))
})
test('非左右件被重复拆分时显示复核结果并要求人工确认',async t=>{
 let i=0
 const plain={...row,id:1,side:''}
 t.mock.method(globalThis,'fetch',async()=>Response.json({done_reason:'stop',message:{content:JSON.stringify({items:i++?[plain]:['左','右'].map(side=>({...plain,side}))})}}))
 const out=await suggest('上盖七只',products)
 assert.equal(out.items.length,1)
 assert.equal(out.items[0].q,7)
 assert.equal(out.disputed,true)
})
test('第二次调用失败不会静默通过',async t=>{
 let i=0
 t.mock.method(globalThis,'fetch',async()=>{
 if(i++)throw Error()
 return Response.json({done_reason:'stop',message:{content:JSON.stringify({items:[row]})}})
 })
 const out=await suggest('左架子七只',products)
 assert.equal(out.disputed,true)
 assert.match(out.notes[0],/未完成/)
})
test('异常重复空行拒绝展示',()=>{
 assert.throws(()=>review(Array(8).fill({...row,id:0,q:0}),products))
})
test('含套装说明的商品疑似拆套换算时清空数量和单位',()=>{
 const r=review([{...row,id:1,q:8,side:''}],[{id:'test',name:'模拟支架（1套4只）'}],'模拟支架2套')
 assert.equal(r.items[0].q,0)
 assert.equal(r.items[0].unit,'')
 assert.match(r.notes[0],/包装/)
})

test('清单图片仅发送给本机，保留待核标记，拒绝截断和空结果',async t=>{
 const {transcribe}=await import('./ai.mjs')
 const image='/9j/AAAA'
 let finish='stop',lines=['模拟盖板 2 件','模拟支架 【待核】只']
 t.mock.method(globalThis,'fetch',async(url,{body,redirect})=>{
  assert.equal(url,'http://127.0.0.1:11434/api/chat')
  assert.equal(redirect,'error')
  assert.deepEqual(JSON.parse(body).messages[1].images,[image])
  return {ok:true,json:async()=>({done_reason:finish,message:{content:JSON.stringify({lines})}})}
 })
 await assert.rejects(transcribe('x'),/图片/)
 assert.equal((await transcribe(image)).text,lines.join('\n'))
 finish='length'
 await assert.rejects(transcribe(image),/未完整/)
 finish='stop';lines=[]
 await assert.rejects(transcribe(image),/未完整/)
})

test('整单唯一品名和明确件数直接匹配，改量或重复品名不走捷径',async t=>{
 t.mock.method(globalThis,'fetch',async()=>{throw Error('unexpected')})
 const p=[{id:'1',name:'EU5前保险杠'},{id:'2',name:'U5PLUS左大灯'}]
 const r=await suggest('麻烦拿EU5前杠两件，U5PLUS左大灯 3 只',p)
 assert.equal(r.exact,true)
 assert.deepEqual(r.items.map(x=>[x.product,x.q]),[['1',2],['2',3]])
 for(const s of ['EU5前杠2件，改成3件','EU5前杠2件，EU5前杠1件','EU5前杠1.5件'])await assert.rejects(suggest(s,p))
})
test('筛选保留多行候选和原编号，未发送的编号不能预选',async t=>{
 const {shortlist}=await import('./ai.mjs')
 const all=Array.from({length:100},(_,i)=>({name:'合成件'+i,id:String(i)}))
 all[60].name='EU5前杠';all[93].name='U5PLUS大灯'
 const input='EU5前杠来两件吧，U5PLUS大灯来一件吧'
 assert.deepEqual(shortlist(input,all).map(x=>x[0]),[61,94])
 t.mock.method(globalThis,'fetch',async()=>Response.json({done_reason:'stop',message:{content:JSON.stringify({items:[row]})}}))
 assert.equal((await suggest(input,all)).items[0].product,null)
})
test('停止初识、复核和图片请求均中断模型并释放下一单',async t=>{
 const {transcribe}=await import('./ai.mjs')
 let skip=0
 const signals=[]
 t.mock.method(globalThis,'fetch',async(url,{signal})=>{
  signals.push(signal)
  if(skip-->0)return Response.json({done_reason:'stop',message:{content:JSON.stringify({items:[row]})}})
  return new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}))
 })
 for(const step of ['初识','复核','图片']){
  const controller=new AbortController()
  skip=step==='复核'?1:0
  const job=step==='图片'?transcribe('/9j/AAAA',controller.signal):suggest('架子',products,controller.signal)
  await new Promise(resolve=>setImmediate(resolve))
  controller.abort()
  await assert.rejects(job,/停止/)
  assert.equal(signals.at(-1).aborted,true)
 }
 assert.equal(signals.length,4)
 assert.notEqual(signals[1],signals[2])
})
test('两轮一致也须核对原文明示的完整品名',async t=>{
 t.mock.method(globalThis,'fetch',async()=>Response.json({done_reason:'stop',message:{content:JSON.stringify({items:[{...row,id:2,side:''}]})}}))
 const result=await suggest('模拟上盖麻烦来七只吧',products)
 assert.equal(result.disputed,true)
 assert.equal(result.items[0].conflict,true)
 assert.match(result.notes.join(''),/模拟上盖/)
})
