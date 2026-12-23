import test from 'node:test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {accounts} from './auth.mjs'

test('独立账号、设备撤销、角色隔离及开单员确认记账打印',{timeout:30000},async t=>{
 const port=18000+process.pid%10000,url='http://127.0.0.1:'+port
 const child=spawn(process.execPath,['server.mjs','--setup'],{env:{...process.env,LOCAL:'1',PORT:String(port),TESTDB:':memory:',LOCAL_AI:'0'}})
 t.after(()=>child.kill())
 await once(child.stdout,'data')
 const password=crypto.randomUUID()
 function browser(){
  let cookie='',key=''
  async function auth(action,fields={}){
   const r=await fetch(url+'/auth',{method:'POST',headers:{cookie,'x-factory':'1'},body:JSON.stringify({action,...fields})})
   if(r.headers.has('set-cookie')){
    const c=r.headers.get('set-cookie')
    assert.match(c,/HttpOnly; SameSite=Strict/)
    if(fields.trust)assert.match(c,/Max-Age=7776000/)
    cookie=c.split(';')[0]
   }
   const result=await r.json()
   if(result.id)key=result.id
   return result
  }
  async function api(op,fields={}){
   const r=await fetch(url+'/api',{method:op?'POST':'GET',headers:{cookie,'x-key':key},body:op?JSON.stringify({user:uid,role:'伪造',op,token:crypto.randomUUID(),...fields}):undefined})
   return r.json()
  }
  const uid=crypto.randomUUID()
  return {auth,api,async login(name){
   assert.deepEqual(await auth('login',{name,password,trust:true}),{})
   return auth('status')
  }}
 }
 const admin=browser(),staff=browser(),second=browser(),family=browser()
 assert.equal((await fetch(url+'/api')).status,401)
 assert.equal((await fetch(url+'/ai')).status,401)
 assert.equal((await fetch(url+'/order-ocr',{method:'POST'})).status,401)
 assert.deepEqual(await admin.auth('init',{name:'管理',next:password}),{})
 await admin.login('管理')
 for(const [name,level] of [['员工','开单员'],['家人','经营']])
  assert.deepEqual(await admin.auth('create',{name,level,next:password,password}),{})
 assert.ok((await staff.auth('login',{name:'员工',password:crypto.randomUUID()})).error)
 await staff.login('员工')
 await family.login('家人')
 assert.ok((await second.api()).error)
 const device=await second.login('员工')
 assert.ok((await staff.api()).notice)
 assert.ok((await staff.auth('disable',{name:'家人',password})).error)
 await admin.auth('revoke',{id:device.id})
 assert.ok((await second.api()).error)
 let d=await admin.api()
 for(const type of ['c','s','p'])d=await family.api('catalog',{type,rev:d.rev,name:'合成'+type,price:3})
 assert.ok((await family.api('backup')).error)
 d=await admin.api('backup')
 assert.ok((await admin.api('restore',{rev:d.rev,snapshot:d.snapshots[0],password:crypto.randomUUID()})).error)
 const before=d.snapshots[0]
 const lines=[{word:'件',q:2,p:d.p[0].id,name:d.p[0].name,price:3}]
 const form={lines,client:d.c[0].id,raw:'合成订单'}
 const other=await family.api('new',form)
 assert.ok((await staff.api('lock',{id:other.result})).error)
 d=await staff.api('new',form)
 assert.equal(d.o.length,1)
 assert.equal(d.o[0].role,'员工')
 assert.equal(d.s.length+d.audit.length+d.snapshots.length,0)
 for(const op of ['adjust','returnStock','receive','ship','entry','batch','restore','catalog','review','backup'])assert.ok((await staff.api(op,{rev:d.rev})).error)
 const id=d.result
 assert.ok((await staff.api('confirm',{...form,id,v:1,lines:[{...lines[0],price:1}]})).error)
 assert.equal((await admin.api()).entries.length,0)
 d=await staff.api('confirm',{...form,id,v:1})
 assert.equal(d.o[0].status,1)
 assert.deepEqual(d.entries,[])
 assert.equal((await staff.api('print',{id,v:2})).o[0].status,2)
 assert.ok((await staff.api('print',{id,v:3})).error)
 const ledger=await admin.api()
 assert.deepEqual(ledger.entries.map(x=>x.amount),[600])
 assert.equal(ledger.audit[0].role,'员工')
 assert.equal(ledger.moves,undefined)
 await family.api('release',{id:other.result})
 const receipt={party:ledger.s[0].id,product:ledger.p[0].id,qty:5,unit:125,ref:'TEST-1',token:crypto.randomUUID()}
 const run=async(op,fields)=>admin.api(op,{rev:(await admin.api()).rev,...fields})
 assert.ok((await run('ship',{id})).error)
 await run('receive',receipt)
 await run('receive',receipt)
 assert.ok((await run('receive',{...receipt,token:crypto.randomUUID()})).error)
 assert.ok((await run('ship',{id:other.result})).error)
 const shipped=await run('ship',{id})
 assert.deepEqual(shipped.moves.map(m=>m.qty),[5,-2])
 assert.deepEqual(shipped.entries.map(e=>e.amount),[600,625])
 const after=(await admin.api('backup')).snapshots[0]
 const reverted=await run('restore',{snapshot:before,password})
 assert.deepEqual(reverted.moves,[])
 assert.deepEqual(reverted.entries,[])
 const restored=await run('restore',{snapshot:after,password})
 assert.deepEqual(restored.moves,shipped.moves)
 assert.deepEqual(restored.entries,shipped.entries)
 assert.ok((await run('ship',{id})).error)
 assert.ok((await run('receive',{...receipt,token:crypto.randomUUID()})).error)
 const product=ledger.p[0].id
 const count=await run('adjust',{kind:'期初',product,qty:12,note:'已清点'})
 assert.equal(count.stockItems[product].slots[0].qty,12)
 assert.deepEqual(count.entries,ledger.entries.concat(shipped.entries.slice(1)))
 const correction={kind:'纠错',qty:-2,note:'复核',product,rev:count.rev}
 const racing=await Promise.all([admin.api('adjust',correction),family.api('adjust',correction)])
 assert.equal(racing.filter(r=>!!r.error).length,1)
 const back={id,rows:[{line:0,qty:1}],refund:300,note:'合格',accepted:true,token:crypto.randomUUID()}
 assert.ok((await run('returnStock',{...back,refund:400})).error)
 const ok=await run('returnStock',back)
 assert.equal(ok.stockItems[product].slots[0].qty,11)
 assert.equal(ok.entries.at(-1).amount,-300)
 assert.deepEqual((await run('returnStock',back)).moves,ok.moves)
 assert.ok((await run('returnStock',{...back,token:crypto.randomUUID(),refund:600,rows:[{line:0,qty:2}]})).error)
 assert.deepEqual((await admin.api()).entries,ok.entries)
 assert.equal((await staff.api()).stockItems[product].slots[0].qty,11)
 assert.equal((await staff.api()).moves,undefined)
 await second.login('员工')
 await staff.auth('password',{password,next:crypto.randomUUID()})
 assert.ok((await second.api()).error)
 assert.ok((await staff.api()).error)
 await admin.auth('disable',{name:'家人',password})
 assert.ok((await family.api()).error)
 assert.ok((await family.auth('login',{name:'家人',password})).error)
 await admin.auth('all',{name:'管理'})
 assert.ok((await admin.api()).error)
})

test('信任设备闲置期限与会话过期',t=>{
 const a=accounts(':memory:',true,9999,true)
 const req={headers:{},socket:{remoteAddress:'127.0.0.1'}}
 const res={setHeader(k,v){assert.match(v,/; Secure/);req.headers.cookie=v.split(';')[0]}}
 const password=crypto.randomUUID()
 a.action(req,res,{action:'init',name:'合成',next:password})
 t.mock.timers.enable({apis:['Date'],now:Date.now()})
 a.action(req,res,{action:'login',name:'合成',password,trust:true})
 t.mock.timers.tick(89*86400000)
 a.touch(req,res,a.read(req))
 t.mock.timers.tick(89*86400000)
 assert.ok(a.read(req))
 t.mock.timers.tick(2*86400000)
 assert.equal(a.read(req),undefined)
})

test('中断初始化可继续，重启保留受信会话，禁止重建管理员',async t=>{
 const {mkdtempSync,rmSync}=await import('node:fs')
 const {tmpdir}=await import('node:os')
 const {join}=await import('node:path')
 const dir=mkdtempSync(join(tmpdir(),'accounts-')),path=join(dir,'book.sqlite')
 t.after(()=>rmSync(dir,{recursive:true,force:true}))
 accounts(path,true,9998,false).close()
 const a=accounts(path,true,9998,false)
 const req={headers:{},socket:{remoteAddress:'127.0.0.1'}}
 const res={setHeader(k,v){req.headers.cookie=v.split(';')[0]}}
 const password=crypto.randomUUID()
 a.action(req,res,{action:'init',name:'合成',next:password})
 a.action(req,res,{action:'login',name:'合成',password,trust:true})
 a.close()
 assert.throws(()=>accounts(path,true,9998,false))
 const b=accounts(path,false,9998,false)
 assert.equal(b.read(req)?.name,'合成')
 b.action(req,res,{action:'logout'})
 assert.ok(!b.read(req))
 b.close()
})
