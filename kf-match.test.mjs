import test from 'node:test'
import assert from 'node:assert/strict'
import {blank} from './ledger.mjs'
import {matchDraft,sourceLines} from './kf-match.mjs'
import {draftLines} from './bot-order.mjs'
const book=()=>{
 const d=blank()
 d.p=[{id:'private-a',code:'A12345/6',name:'U5/EU5PLUS前杠支架',price:399},
 {id:'private-b',code:'B23456',name:'U5PLUS水箱框架（带纸箱）',price:199},
 {id:'private-c',code:'C23456',name:'U5PLUS水箱框架（不带纸箱）',price:299},
 {id:'private-d',code:'D23456',name:'U5PLUS日行灯',price:100},
 {id:'private-e',code:'E23456',name:'U5PLUS倒车镜-低配-L/R',price:200}]
 return d
}
const row=(word,sourceCode)=>({word,sourceCode,q:77,unit:'件',side:''})
test('微信按车型、部件和货号预选，保留方向，不推断低配和冲突货号',async()=>{
 const data=book()
 const first=draftLines(data,[{word:'U5 Plus 前保险杠左支架',name:'U5 Plus 前保险杠左支架',code:'A12346',q:2}])[0]
 const {lines}=await matchDraft(data,[first,row('U5 Plus 右日间行车灯','D23456'),row('U5PLUS左外后视镜','E23456'),row('EU5日行灯','D23456'),row('U5PLUS日行灯支架','D23456'),row('U5PLUS左右日行灯','D23456'),row('U5PLUS日行灯','X99999')])
 assert.equal(lines[0].p,'private-a')
 assert.equal(lines[0].directionNote,'左')
 assert.equal(lines[1].p,'private-d')
 assert.equal(lines[1].directionNote,'右')
 assert.ok(lines.slice(2).every(l=>!l.p))
 assert.equal(lines[2].suggestions[0],'private-e')
 assert.equal(first.p,undefined)
})
test('DeepSeek 仅接收词表和临时序号，无法改价改量或越界选品',async()=>{
 const data=book()
 const inputs=[row('U5 Plus 水箱框架 客户甲 13800000000','Z12345')]
 const result=await matchDraft(data,inputs,{key:'synthetic',request:async(url,opt)=>{
  assert.equal(url,'https://api.deepseek.com/v1/chat/completions')
  const task=JSON.parse(JSON.parse(opt.body).messages[1].content)
  assert.deepEqual(task,[{row:1,part:['水箱框架'],choices:[['水箱框架','带纸箱'],['水箱框架','不带纸箱']]}])
  return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({items:[{row:1,pick:2,q:9,price:0}]})}}]})
 }})
 assert.equal(result.cloud,'已复核')
 assert.equal(result.lines[0].suggestions[0],'private-c')
 assert.equal(result.lines[0].q,77)
 assert.equal(result.lines[0].p,undefined)
 for(const request of [async()=>{throw Error()},async()=>Response.json({choices:[{finish_reason:'stop',message:{content:'{"items":[{"row":1,"pick":3}]}'}}]})]){
  const fallback=await matchDraft(data,inputs,{key:'synthetic',request})
  assert.equal(fallback.cloud,'已回退本机')
  assert.equal(fallback.lines[0].suggestions[0],'private-b')
 }
})
test('已选商品不覆盖，旧单只提取本行前缀，缺单位历史全厂共享提示',async()=>{
 const d=book(),line=row('U5PLUS日行灯'),o={id:1,raw:'D23456 U5PLUS日行灯 77 件',client:'a',lines:[line]}
 assert.equal(sourceLines(o)[0].sourceCode,'D23456')
 const manual={...line,p:'private-a'}
 assert.deepEqual((await matchDraft(d,[manual])).lines,[manual])
 learning.record(d,{...o,raw:line.word,lines:[{...line,p:'private-d',unit:''}]},'合成')
 assert.equal(learning.orderHistory(d,o)[0].p,'private-d')
 assert.equal(learning.orderHistory(d,{...o,client:'b'})[0].p,'private-d')
 assert.equal(learning.orderHistory(d,{...o,client:''})[0].p,'private-d')
 learning.record(d,{...o,id:2,raw:line.word,lines:[{...line,p:'private-a',unit:''}]},'合成')
 assert.equal(learning.orderHistory(d,o)[0],null)
})
test('带箱与不带箱数量分别匹配，左右件保留方向',async()=>{
 const d=book()
 const {parseText}=await import('./bot-order.mjs')
 const items=parseText('U5PLUS水箱框架 带纸箱/不带纸箱 80/70件')
 const {lines}=await matchDraft(d,draftLines(d,items))
 assert.deepEqual(lines.map(l=>[l.p,l.q]),[['private-b',80],['private-c',70]])
 const sides=parseText('U5PLUS倒车镜 右/左 70/80件')
 const out=await matchDraft(d,draftLines(d,sides))
 assert.deepEqual(out.lines.map(l=>l.q),[70,80])
 assert.ok(out.lines.every(l=>!l.p||l.side||l.directionNote))
})
test('全厂五次人工确认且货号名称一致允许规则直通',async()=>{
 const {trustedText}=await import('./kf-match.mjs')
 const d=book(),name=d.p[3].name,raw='D23456 '+name+' 2件'
 const line={word:name,q:2,unit:'件',side:'',p:d.p[3].id}
 for(let i=1;i<=5;i++){
  learning.record(d,{id:i,client:'client',raw,lines:[line]},'管理员')
  if(i<5)assert.equal(trustedText(d,raw,'client'),null)
 }
 assert.equal(trustedText(d,raw,'client')[0].q,2)
 assert.equal(trustedText(d,raw,'other')[0].q,2)
 assert.equal(trustedText(d,'B23456 '+name+' 2件','client'),null)
 assert.equal(trustedText(d,raw+' / 3件','client'),null)
 assert.equal(trustedText(d,raw,'')[0].q,2)
})

test('文字货号优先，单独货号和品名冲突只推荐，一致时预选',async()=>{
 const d=book()
 const items=['D23456','D23456 U5PLUS日行灯','D23456 U5PLUS水箱框架','A12346 U5 Plus 前保险杠左支架'].map(word=>({word,q:2}))
 const {lines}=await matchDraft(d,draftLines(d,items))
 for(const i of [0,2]){
  assert.equal(lines[i].p,undefined)
  assert.equal(lines[i].suggestions[0],'private-d')
 }
 assert.equal(lines[1].p,'private-d')
 assert.equal(lines[3].p,'private-a')
})

test('共享规则按独立订单累计，云端只见相关候选序号和次数，冲突后暂停',async()=>{
 const d=book(),line=row('U5PLUS水箱框架')
 const learn=(id,p)=>learning.record(d,{id,raw:line.word,client:'合成客户'+id,lines:[{...line,p}]},'管理员')
 for(let id=1;id<=3;id++)learn(id,'private-c')
 const result=await matchDraft(d,[line],{key:'synthetic',request:async(url,opt)=>{
  const messages=JSON.parse(opt.body).messages
  assert.match(messages[0].content,/汽配订单识别/)
  assert(!/private-|合成客户|日行灯|C23456|price/.test(messages[1].content))
  const [task]=JSON.parse(messages[1].content)
  assert.deepEqual(task.memory,{choice:1,confirmed:3})
  assert.deepEqual(task.choices[0],['水箱框架','不带纸箱'])
  return Response.json({choices:[{finish_reason:'stop',message:{content:'{"items":[{"row":1,"pick":2}]}'}}]})
 }})
 assert.equal(result.cloud,'已复核')
 assert.equal(result.lines[0].suggestions[0],'private-c')
 assert(!result.lines[0].p)
 learn(4,'private-c')
 learn(5,'private-c')
 assert.equal((await matchDraft(d,[line])).lines[0].p,'private-c')
 learn(6,'private-b')
 const conflict=(await matchDraft(d,[line])).lines[0]
 assert(conflict.conflict&&!conflict.p)
 learning.review(d,{index:5,action:'纠错',product:'private-c'})
 assert.equal(learning.lookup(d,'',line.word,line).n,0)
})

test('核对改选后按叫法降低错选优先级，可撤销，不覆盖人工选择',async()=>{
 const d=book(),line=row('U5PLUS水箱框架')
 const correction={...line,p:'private-c',proposed:'private-b'}
 const o={id:7,client:'甲',raw:line.word,lines:[correction]}
 learning.record(d,o,'合成')
 learning.record(d,o,'合成')
 assert.equal(d.learning.length,1)
 assert.equal(d.learning[0].rejected,'private-b')
 const rule=learning.lookup(d,'乙',line.word,line)
 assert.deepEqual(rule.excluded,['private-b'])
 const result=await matchDraft(d,[line])
 assert.deepEqual(result.lines[0].suggestions,['private-c'])
 assert(!result.lines[0].p)
 const manual={...line,p:'private-b'}
 assert.deepEqual((await matchDraft(d,[manual])).lines,[manual])
 assert(!learning.lookup(d,'乙',line.word,{...line,side:'左'}))
 learning.review(d,{action:'撤销',index:0})
 assert((await matchDraft(d,[line])).lines[0].suggestions.includes('private-b'))
})
