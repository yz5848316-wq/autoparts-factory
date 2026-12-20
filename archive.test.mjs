import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {spawnSync} from 'node:child_process'
import {mkdtempSync,readdirSync,rmSync,writeFileSync,copyFileSync,existsSync,renameSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {archive,readArchive,schedule} from './archive.mjs'
import {blank,post} from './ledger.mjs'

const cli=(...args)=>spawnSync(process.execPath,['safety.mjs',...args]).status
function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'factory-')),file=join(dir,'trial.sqlite')
 t.after(()=>rmSync(dir,{force:true,recursive:true}))
 assert.equal(cli('init',file,'确认首次建账'),0)
 process.env.BACKUP_KEY_FILE=join(dir,'demo.key')
 assert.equal(cli('keygen',process.env.BACKUP_KEY_FILE),0)
 const db=new DatabaseSync(file)
 t.after(()=>db.close())
 const a=archive(db,file,join(dir,'copies'))
 return {dir,db,file,a}
}
test('每日独立归档，块复用、无变更去重、重启、迁址与历史恢复',t=>{
 const {dir,db,file,a}=fixture(t)
 const d={...blank(),p:Array.from({length:5000},(_,i)=>({id:'p'+i,name:'合成件'+i,price:i})),s:[{id:'s'}],c:[{id:'c'}],o:[{id:1,lines:[{p:'p1',q:2}]}]}
 const save=()=>db.prepare('UPDATE store SET data=?').run(JSON.stringify(d))
 save()
 const time=Date.UTC(2026,0,1),src=join(a.dir,'2026-01-01.factory')
 a.run(time)
 a.run(time+300000)
 assert.equal(readArchive(src).length,1)
 function count(){
  const r=new DatabaseSync(src,{readOnly:true})
  try{return r.prepare('SELECT count(*) n FROM blocks').get().n}finally{r.close()}
 }
 const base=count()
 d.p[0].price=3
 d.rev++
 save()
 a.run(time+600000)
 const added=count()-base
 console.log('初始块数',base,'改单价新增块数',added)
 assert.ok(added>0&&added<base)
 db.prepare('INSERT INTO snapshots VALUES(1,?)').run(JSON.stringify(d))
 for(const [party,kind,amount] of [['c','出货',600],['c','收款',-200],['s','采购',300],['s','付款',-200]])post(d,{party,kind,amount,date:'2026-01-01'})
 d.rev++
 save()
 const restart=archive(db,file,join(dir,'copies'))
 restart.run(time+900000)
 assert.equal(readArchive(src).length,3)
 restart.run(time+86400000)
 assert.equal(readArchive(join(a.dir,'2026-01-02.factory')).length,1)
 const copy=join(dir,'moved.factory')
 copyFileSync(src,copy)
 rmSync(a.dir,{recursive:true})
 assert.equal(cli('list',copy),0)
 for(const point of [1,2,3]){
  const dest=join(dir,point+'.sqlite')
  assert.equal(cli('recover',copy,dest,...(point===3?[]:[String(point)])),0)
  assert.equal(cli('recover',copy,dest),1)
  const restored=new DatabaseSync(dest,{readOnly:true})
  const value=JSON.parse(restored.prepare('SELECT data FROM store').get().data)
  assert.equal(value.rev,point-1)
  assert.equal(value.p[0].price,point===1?0:3)
  assert.equal(restored.prepare('SELECT count(*) n FROM snapshots').get().n,point===3?1:0)
  if(point===3){
   assert.deepEqual(value,JSON.parse(JSON.stringify(d)))
   assert.deepEqual(['c','s'].map(id=>value.entries.filter(e=>e.party===id).reduce((n,e)=>n+e.amount,0)),[400,100])
  }
  restored.close()
 }
 const corrupt=new DatabaseSync(copy)
 corrupt.exec("UPDATE blocks SET payload=x'00'")
 corrupt.close()
 const dest=join(dir,'bad.sqlite')
 assert.equal(cli('recover',copy,dest),1)
 assert.ok(!existsSync(dest))
})
test('近30天及12个月留存，只清理本账套自动归档',t=>{
 const {a,dir}=fixture(t)
 const keep=join(a.dir,'manual.sqlite')
 writeFileSync(keep,'synthetic')
 const unrelated=join(dir,'other.sqlite')
 writeFileSync(unrelated,'synthetic')
 for(let m=0;m<=12;m++)a.run(Date.UTC(2025,m,1))
 for(let day=2;day<=31;day++)a.run(Date.UTC(2026,0,day))
 const files=readdirSync(a.dir)
 assert.ok(!files.includes('2025-01-01.factory'))
 assert.ok(files.includes('2025-02-01.factory'))
 assert.ok(!files.includes('2026-01-01.factory'))
 assert.ok(files.includes('2026-01-02.factory'))
 assert.equal(files.filter(x=>x.endsWith('.factory')).length,41)
 assert.ok(existsSync(keep)&&existsSync(unrelated))
})
test('空间不足、目录移走和损坏时拒绝归档，保留原恢复点',t=>{
 const {a,dir,db,file}=fixture(t)
 const time=Date.UTC(2026,0,1)
 a.run(time)
 const low=archive(db,file,join(dir,'copies'),Number.MAX_SAFE_INTEGER)
 assert.throws(()=>low.run(time),/空间不足/)
 const src=join(a.dir,'2026-01-01.factory')
 const invalid=new DatabaseSync(src)
 invalid.exec("UPDATE points SET hash='invalid'")
 invalid.close()
 assert.throws(()=>a.run(time+300000))
 assert.throws(()=>readArchive(src))
 renameSync(a.dir,a.dir+'-moved')
 assert.throws(()=>a.space())
})

test('内置定时器每五分钟检查，跨日无需业务变更也会另建完整归档',t=>{
 const {a,db}=fixture(t)
 t.mock.timers.enable({apis:['Date','setInterval'],now:Date.UTC(2026,1,1,23,51)})
 a.run()
 const cancel=schedule(()=>a.run())
 db.prepare('UPDATE store SET data=?').run(JSON.stringify({...blank(),rev:1}))
 t.mock.timers.tick(299999)
 assert.equal(a.status.rev,0)
 t.mock.timers.tick(1)
 assert.equal(a.status.rev,1)
 t.mock.timers.tick(300000)
 assert.equal(readdirSync(a.dir).length,2)
 cancel()
})
