import test from 'node:test'
import assert from 'node:assert/strict'
import {redactOrderText,extractPrivateOrder} from './private-order.mjs'

test('真实业务字段只在本地保留，公开词和数量可用',()=>{
 const raw='联系人王小明 13800138000\nA123456 前大灯总成-左 X25/EX360 左 2 个\nB987654 水箱框架 不带纸箱 70 件'
 const {text,restore}=redactOrderText(raw)
 for(const secret of ['王小明','13800138000','A123456','B987654','X25','EX360'])assert(!text.includes(secret))
 assert(text.includes('前大灯总成'))
 assert(text.includes('2 个'))
 assert(text.includes('70 件'))
 const code=text.match(/【X\d+】/g)[2]
 assert.equal(restore(code),'A123456')
 assert.throws(()=>restore('【X99999】'))
})
test('云端仅收到脱敏文字，返回占位符在本机恢复',async()=>{
 const raw='客户测试甲 A123456 前杠 X25 2件'
 const request=async(_,options)=>{
  const body=JSON.parse(options.body),content=body.messages[1].content
  assert.equal(typeof content,'string')
  for(const secret of ['客户测试甲','A123456','X25'])assert(!content.includes(secret))
  const code=content.match(/【X\d+】/g)[1]
  return {ok:true,json:async()=>({choices:[{finish_reason:'stop',message:{content:JSON.stringify({items:[{word:code+' 前杠',q:2,side:'',unit:'件'}]})}}]})}
 }
 const items=await extractPrivateOrder(raw,{key:'synthetic-key',request})
 assert.equal(items[0].word,'A123456 前杠')
 assert.equal(items[0].q,2)
})
test('超长输入及异常占位符停止处理',()=>{
 assert.throws(()=>redactOrderText('甲'.repeat(3001)))
 assert.throws(()=>redactOrderText('前杠 2件').restore('【X100】'))
})
