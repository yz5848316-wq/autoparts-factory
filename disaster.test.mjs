import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {spawn,spawnSync} from 'node:child_process'
import {createServer} from 'node:net'
import {once} from 'node:events'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {readFileSync,copyFileSync,existsSync,mkdirSync,mkdtempSync,readdirSync,renameSync,rmSync} from 'node:fs'
import {randomUUID,createHash} from 'node:crypto'

const password=randomUUID()
const admin='演练管理'
const fingerprint=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex')
function fixture(t){
 const root=mkdtempSync(join(tmpdir(),'factory-drill-'))
 const children=new Set()
 t.after(async()=>{
  for(const p of children)if(p.exitCode===null&&p.signalCode===null){
   const done=once(p,'exit')
   p.kill('SIGKILL')
   await done
  }
  rmSync(root,{recursive:true,force:true})
 })
 function machine(name){
  const dir=join(root,name)
  mkdirSync(dir)
  const file=join(dir,'demo.sqlite'),copies=join(dir,'copies'),key=join(dir,'private.key')
  const env={LOCAL:'1',LOCAL_AI:'0',TESTDB:file,BACKUP_DIR:copies,BACKUP_KEY_FILE:key}
  function cli(tool,...args){
   const r=spawnSync(process.execPath,[tool,...args],{env,timeout:10000})
   assert.equal(r.status,0,tool+' '+args[0]+' 未完成')
  }
  function init(){
   cli('safety.mjs','keygen',key)
   cli('safety.mjs','init',file,'确认首次建账')
  }
  function child(args,vars={}){
   const p=spawn(process.execPath,args,{env:{...env,...vars}})
   children.add(p)
   p.once('exit',()=>children.delete(p))
   return p
  }
  async function start(setup=true){
   const probe=createServer()
   probe.listen(0,'127.0.0.1')
   await once(probe,'listening')
   const port=probe.address().port
   await new Promise(resolve=>probe.close(resolve))
   const p=child(['server.mjs',...(setup?['--setup']:[])],{PORT:String(port)})
   await Promise.race([once(p.stdout,'data'),once(p,'exit').then(()=>{throw Error('隔离服务启动失败')})])
   const url='http://127.0.0.1:'+port
   function browser(){
    const user=randomUUID()
    let cookie='',key=''
    async function auth(action,fields={}){
     const r=await fetch(url+'/auth',{method:'POST',headers:{cookie,'x-factory':'1'},body:JSON.stringify({action,...fields})})
     if(r.headers.has('set-cookie'))cookie=r.headers.get('set-cookie').split(';')[0]
     const x=await r.json()
     assert.ok(!x.error,'账号操作未完成 '+action)
     return x
    }
    async function login(name=admin,secret=password){
     await auth('login',{name,password:secret})
     const status=await auth('status')
     key=status.id
     return status
    }
    async function api(op,fields={},reject=false){
     const r=await fetch(url+'/api',{method:op?'POST':'GET',headers:{cookie,'x-key':key},body:op?JSON.stringify({token:randomUUID(),op,user,...fields}):undefined})
     const d=await r.json()
     if(!reject)assert.ok(!d.error,'业务操作未完成 '+(op||'同步')+' '+(d.error||''))
     return d
    }
    return {api,auth,login}
   }
   return {browser,stop:()=>stop(p)}
  }
  return {file,copies,key,dir,cli,child,start,init}
 }
 return {machine,root}
}
async function stop(p){
 const done=once(p,'exit')
 p.kill('SIGKILL')
 await done
}
async function setup(m){
 m.init()
 const service=await m.start()
 const boss=service.browser()
 await boss.auth('init',{name:admin,next:password})
 await boss.login()
 let d=await boss.api()
 for(const type of ['c','s','p'])d=await boss.api('catalog',{type,rev:d.rev,name:'合成'+type,price:3})
 const order={client:d.c[0].id,raw:'演练件两件',lines:[{word:'演练件',q:2,p:d.p[0].id,name:d.p[0].name,price:3}]}
 return {service,boss,order,d}
}
function balances(d){
 return [...d.c,...d.s].map(p=>d.entries.filter(e=>!e.other&&e.party===p.id).reduce((s,e)=>s+e.amount,0))
}
function business(d){
 return fingerprint([d.rev,d.o,d.moves,d.entries,d.audit,d.c,d.s,d.p,d.nick,d.mem,d.learning])
}
function archiveFile(m){
 const dir=join(m.copies,readdirSync(m.copies).find(x=>x.startsWith('encrypted-')))
 return join(dir,readdirSync(dir).filter(x=>x.endsWith('.factory')).sort().at(-1))
}
test('并发登录、多人开单、重复确认与打印、冲突收款及强制退出重启',{timeout:40000},async t=>{
 const m=fixture(t).machine('source')
 const {service,boss,order}=await setup(m)
 const people=Array.from({length:4},(_,n)=>({name:'演练员'+n,...service.browser()}))
 for(const {name} of people)await boss.auth('create',{name,password,next:password,level:'开单员'})
 const begin=performance.now()
 await Promise.all(people.map(p=>p.login(p.name)))
 const loginMs=Math.round(performance.now()-begin)
 const start=performance.now()
 await Promise.all(people.map(async p=>{
  const draft=await p.api('new',order)
  assert.equal(draft.o.length,1)
  assert.equal(draft.entries.length,0)
  const id=draft.result
  const payload={id,...order,v:1,token:randomUUID()}
  const responses=await Promise.all([p.api('confirm',payload),p.api('confirm',payload)])
  for(const x of responses)assert.equal(x.o[0].status,1)
  await p.api('print',{id,v:2})
  assert.ok((await p.api('print',{id,v:2},true)).error)
 }))
 const d=await boss.api()
 console.log('四人并发登录毫秒',loginMs,'开单至打印状态核对毫秒',Math.round(performance.now()-start))
 assert.equal(new Set(d.o.map(o=>o.id)).size,4)
 assert.equal(d.entries.length,4)
 assert.equal(new Set(d.entries.map(e=>e.ref)).size,4)
 assert.deepEqual(balances(d),[2400,0])
 const receipt={rev:d.rev,party:d.c[0].id,date:'2026-12-20',kind:'收款',amount:-300}
 const race=await Promise.all([boss.api('entry',receipt,true),boss.api('entry',receipt,true)])
 assert.equal(race.filter(x=>x.error).length,1)
 const last=await boss.api()
 assert.deepEqual(balances(last),[2100,0])
 await service.stop()
 const restart=performance.now()
 const newService=await m.start(false)
 const newBoss=newService.browser()
 await newBoss.login()
 const recovered=await newBoss.api()
 assert.equal(business(recovered),business(last))
 console.log('进程中断后重启登录核对毫秒',Math.round(performance.now()-restart))
})
test('误删后恢复历史点，模拟主机丢失，合并核对账号、订单、快照与双方余额',{timeout:40000},async t=>{
 const {machine,root}=fixture(t)
 const m=machine('source'),spare=machine('spare')
 const initial=await setup(m)
 const {order,d}=initial
 const copy=join(spare.copies,'safe.factory'),accounts=join(spare.copies,'safe.identity')
 mkdirSync(spare.copies)
 await initial.boss.auth('create',{name:'演练经营',password,next:password,level:'经营'})
 await initial.service.stop()
 m.cli('identity-backup.mjs','backup',m.file+'.accounts',accounts)
 copyFileSync(m.key,spare.key)
 const service=await m.start(false),boss=service.browser()
 await boss.login()
 const draft=await boss.api('new',order)
 assert.equal(draft.entries.length,0)
 await boss.api('confirm',{...order,id:draft.result,v:1})
 let state=await boss.api('print',{id:draft.result,v:2})
 state=await boss.api('receive',{rev:state.rev,product:d.p[0].id,party:d.s[0].id,qty:3,unit:100,ref:'SIM-1'})
 for(let i=0;i<2;i++)state=await boss.api('ship',{rev:state.rev,id:draft.result,rows:[{line:0,qty:1}]})
 assert.deepEqual(state.moves.map(m=>m.qty),[3,-1,-1])
 state=await boss.api('returnStock',{rev:state.rev,id:draft.result,rows:[{line:0,qty:1}],accepted:true,refund:300,note:'合格'})
 state=await boss.api('adjust',{rev:state.rev,kind:'期初',qty:7,product:d.p[0].id,note:'实盘'})
 assert.equal(state.stockItems[d.p[0].id].slots[0].qty,7)
 for(const [party,kind,amount] of [[d.c[0].id,'收款',-200],[d.s[0].id,'付款',-200]]){
  state=await boss.api('entry',{rev:state.rev,party,kind,amount,date:'2026-12-20'})
 }
 assert.deepEqual(balances(state),[100,100])
 const saved=await boss.api('backup')
 const point=saved.snapshots[0]
 const extra=await boss.api('catalog',{rev:saved.rev,type:'p',price:2,name:'演练备用件'})
 const preDelete=await boss.api('backup')
 const removed=await boss.api('catalog',{rev:preDelete.rev,type:'p',name:'演练备用件',id:extra.p[0].id,remove:true})
 assert.equal(removed.p.length,1)
 const undo=await boss.api('restore',{rev:removed.rev,password,snapshot:preDelete.snapshots[0]})
 assert.equal(undo.p.length,2)
 assert.deepEqual(undo.entries,state.entries)
 assert.deepEqual(undo.o,state.o)
 const checkpoint=await boss.api('backup')
 assert.equal(checkpoint.automatic.rev,undo.rev)
 // 在模拟丢失之前将当次自动归档一致性副本放到备用目录。
 const archive=new DatabaseSync(archiveFile(m),{readOnly:true})
 try{archive.prepare('VACUUM INTO ?').run(copy)}finally{archive.close()}
 const late=await boss.api('entry',{rev:checkpoint.rev,party:d.c[0].id,kind:'收款',date:'2026-12-20',amount:-50})
 assert.deepEqual(balances(late),[50,100])
 await service.stop()
 const lostAt=Date.now()
 renameSync(m.dir,join(root,'offline'))
 const start=performance.now()
 spare.cli('safety.mjs','recover',copy,spare.file)
 spare.cli('identity-backup.mjs','restore',accounts,spare.file+'.accounts')
 const target=await spare.start()
 const verify=target.browser(),next=randomUUID()
 assert.ok((await verify.auth('status')).restoring)
 await verify.auth('init',{name:admin,next})
 const status=await verify.login(admin,next)
 assert.equal(status.devices.length,1)
 assert.ok(status.users.find(x=>x.name==='演练经营').disabled)
 const recovered=await verify.api()
 assert.equal(business(recovered),business(undo))
 assert.ok(recovered.snapshots.includes(point))
 assert.deepEqual(balances(recovered),[100,100])
 assert.equal(late.entries.length-recovered.entries.length,1)
 assert.equal(late.rev-recovered.rev,2)
 console.log('备份点至中断毫秒',lostAt-checkpoint.automatic.at,'从备份恢复并登录核对毫秒',Math.round(performance.now()-start),'未归档业务流水',late.entries.length-recovered.entries.length)
 const reconciled=await verify.api('entry',{...late.entries.at(-1),rev:recovered.rev})
 assert.deepEqual(balances(reconciled),balances(late))
 assert.ok((await verify.api('entry',{...late.entries.at(-1),rev:reconciled.rev},true)).error)
})

test('备份盘脱离后报警停写，重新连接不自动解锁',{timeout:15000},async t=>{
 const m=fixture(t).machine('source')
 const {service,boss,d}=await setup(m)
 const offline=m.copies+'-offline'
 renameSync(m.copies,offline)
 const attempt=()=>boss.api('catalog',{rev:d.rev,type:'p',price:1,name:'合成新增'},true)
 assert.match((await attempt()).error,/安全告警/)
 renameSync(offline,m.copies)
 assert.match((await attempt()).error,/安全告警/)
 await service.stop()
 const restart=await m.start(false),user=restart.browser()
 await user.login()
 assert.equal(business(await user.api()),business(d))
})

test('未提交的 SQLite 写入中断，保留主库与日志后仅在副本核对回滚',{timeout:15000},async t=>{
 const {machine}=fixture(t)
 const m=machine('source'),copy=machine('rescue')
 m.init()
 const before=new DatabaseSync(m.file)
 const record=JSON.parse(before.prepare('SELECT data FROM store').get().data)
 record.p=Array.from({length:5000},(_,i)=>({id:'p'+i,name:'演练件'+i,price:i}))
 record.rev=1
 before.prepare('UPDATE store SET data=?').run(JSON.stringify(record))
 before.close()
 // 仅对本轮临时练习库，强制小缓存，模拟事务落盘一部分后进程丢失。
 const child=m.child(['--input-type=module','-e',`
  import {DatabaseSync} from 'node:sqlite'
  const db=new DatabaseSync(process.env.TESTDB)
  db.exec('PRAGMA cache_size=4; PRAGMA cache_spill=ON; BEGIN IMMEDIATE')
  db.prepare('UPDATE store SET data=?').run(JSON.stringify({rev:2,p:'x'.repeat(2048000)}))
  console.log('pending')
  setInterval(()=>{},10000)
 `])
 await once(child.stdout,'data')
 await stop(child)
 assert.ok(existsSync(m.file+'-journal'))
 const proof=()=>['','-journal'].map(s=>createHash('sha256').update(readFileSync(m.file+s)).digest('hex'))
 const beforeRescue=proof()
 const rescueArgs=['safety.mjs','rescue',m.file,copy.file]
 assert.equal(spawnSync(process.execPath,rescueArgs).status,1)
 assert.ok(!existsSync(copy.file))
 copy.cli(...rescueArgs,'确认停服副本')
 assert.deepEqual(proof(),beforeRescue)
 assert.equal(spawnSync(process.execPath,[...rescueArgs,'确认停服副本']).status,1)
 const rescue=new DatabaseSync(copy.file,{readOnly:true})
 try{
  assert.equal(rescue.prepare('PRAGMA integrity_check').get().integrity_check,'ok')
  assert.equal(fingerprint(JSON.parse(rescue.prepare('SELECT data FROM store').get().data)),fingerprint(record))
 }finally{rescue.close()}
 assert.ok(!existsSync(copy.file+'-journal'))
 assert.ok(existsSync(m.file+'-journal'))
})

test('万单归档最新数据块损坏，拒绝最新恢复并回退到完好的较早版本',{timeout:30000},async t=>{
 const {machine}=fixture(t)
 const m=machine('large'),copy=machine('alternative')
 m.init()
 const db=new DatabaseSync(m.file)
 const d=JSON.parse(db.prepare('SELECT data FROM store').get().data)
 d.c=[{id:'customer',name:'演练客户'}]
 d.p=[{id:'part',name:'演练件',price:2}]
 for(let id=10000;id>0;id--){
  d.o.push({id,client:'customer',status:2,v:3,lines:[{p:'part',word:'演练件',name:'演练件',q:2,price:2}]})
  d.entries.push({id:'sale'+id,party:'customer',kind:'出货',ref:'XS-'+id,amount:400,date:'2026-12-20',other:false})
 }
 d.rev=10000
 db.prepare('UPDATE store SET data=?').run(JSON.stringify(d))
 db.close()
 const start=performance.now()
 const service=await m.start()
 const boss=service.browser()
 await boss.auth('init',{name:admin,next:password})
 await boss.login()
 const startup=Math.round(performance.now()-start)
 const begin=performance.now()
 const latest=await boss.api('entry',{rev:d.rev,party:'customer',kind:'收款',amount:-500,date:'2026-12-20'})
 assert.equal(latest.entries.length,10001)
 const writeMs=Math.round(performance.now()-begin)
 await boss.api('backup')
 await service.stop()
 const archive=join(copy.dir,'damaged.factory')
 copyFileSync(archiveFile(m),archive)
 copyFileSync(m.key,copy.key)
 const temp=new DatabaseSync(archive)
 const first=temp.prepare('SELECT min(id) id FROM points').get().id
 assert.equal(temp.prepare('SELECT count(*) n FROM points').get().n,2)
 temp.exec("UPDATE blocks SET payload=x'00' WHERE rowid=(SELECT max(rowid) FROM blocks)")
 temp.close()
 const args=['safety.mjs','recover',archive,copy.file]
 assert.equal(spawnSync(process.execPath,args,{env:{BACKUP_KEY_FILE:copy.key}}).status,1)
 assert.ok(!existsSync(copy.file))
 const previous=performance.now()
 copy.cli(...args,String(first))
 const restored=new DatabaseSync(copy.file,{readOnly:true})
 try{
  const result=JSON.parse(restored.prepare('SELECT data FROM store').get().data)
  assert.equal(fingerprint(result),fingerprint(d))
  assert.deepEqual(balances(result),[4000000])
 }finally{restored.close()}
 console.log('万单首次归档建号登录毫秒',startup,'记账含返回全量数据毫秒',writeMs,'回退解密核对毫秒',Math.round(performance.now()-previous))
})
