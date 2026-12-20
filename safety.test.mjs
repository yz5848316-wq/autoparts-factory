import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,existsSync,writeFileSync,readdirSync,renameSync,readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {spawn,spawnSync} from 'node:child_process'
import {once} from 'node:events'
import {DatabaseSync} from 'node:sqlite'
import {openBook} from './safety.mjs'
import {blank,post} from './ledger.mjs'

test('磁盘账套拒绝异常启动、隔离恢复及运行中停写',{timeout:15000},async t=>{
 const dir=mkdtempSync(join(tmpdir(),'book-')),file=join(dir,'a.sqlite'),copies=join(dir,'copies')
 process.env.BACKUP_KEY_FILE=join(dir,'demo.key')
 const port=48000+process.pid%9000
 const env={...process.env,LOCAL:'1',LOCAL_AI:'0',PORT:String(port),TESTDB:file,BACKUP_DIR:copies}
 t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const cli=(...args)=>spawnSync(process.execPath,['safety.mjs',...args]).status
 function blocked(){
  const r=spawnSync(process.execPath,['server.mjs'],{env,timeout:3000})
  assert.equal(r.status,1)
  assert.match(String(r.stderr),/安全告警/)
 }
 assert.equal(cli('keygen',process.env.BACKUP_KEY_FILE),0)
 blocked()
 assert.equal(cli('init',file),1)
 assert(!existsSync(file))
 env.TESTDB=join(dir,'missing','a.sqlite')
 blocked()
 env.TESTDB=file
 writeFileSync(file,'bad')
 blocked()
 assert.equal(readFileSync(file,'utf8'),'bad')
 rmSync(file)
 assert.equal(cli('init',file,'确认首次建账'),0)
 assert.equal(cli('init',file,'确认首次建账'),1)
 const db=new DatabaseSync(file)
 db.exec("UPDATE store SET data='{}'")
 blocked()
 const d={...blank(),c:[{id:'c'}],s:[{id:'s'}],p:[{id:'p'}],o:[{id:'o',lines:[{p:'p',q:2}]}]}
 for(const [party,kind,amount] of [['c','出货',500],['c','收款',-100],['s','采购',300],['s','付款',-200]])
  post(d,{party,kind,amount,date:'2026-12-18'})
 db.prepare('UPDATE store SET data=?').run(JSON.stringify(d))
 db.close()
 const server=spawn(process.execPath,['server.mjs','--setup'],{env})
 t.after(()=>server.kill())
 await once(server.stdout,'data')
 const password=crypto.randomUUID()
 const auth=body=>fetch('http://127.0.0.1:'+port+'/auth',{method:'POST',headers:{'x-factory':'1'},body:JSON.stringify({name:'合成管理',...body})})
 await auth({action:'init',next:password})
 const cookie=(await auth({action:'login',password})).headers.get('set-cookie').split(';')[0]
 const status=await fetch('http://127.0.0.1:'+port+'/auth',{method:'POST',headers:{cookie,'x-factory':'1'},body:JSON.stringify({action:'status'})})
 const key=(await status.json()).id
 async function save(op='backup'){
  const res=await fetch('http://127.0.0.1:'+port+'/api',{method:'POST',headers:{'x-key':key,cookie},body:JSON.stringify({op,rev:2,type:'c',name:'合成测试客户',user:'synthetic-user',role:'爸爸',token:crypto.randomUUID()})})
  return res.json()
 }
 assert.equal((await save()).rev,1)
 assert.equal((await save()).rev,2)
 const ordinary=await save('catalog')
 assert.equal(ordinary.automatic.encrypted,true)
 assert.equal(ordinary.rev,3)
 assert.equal(ordinary.automatic.rev,1)
 const files=readdirSync(copies).filter(x=>x.endsWith('.factory')).sort()
 assert.equal(files.length,2)
 const src=join(copies,files[0]),dest=join(dir,'restore.sqlite')
 renameSync(file,file+'.old')
 assert.match((await save()).error,/安全告警/)
 renameSync(file+'.old',file)
 assert.match((await save()).error,/安全告警/)
 const start=performance.now()
 assert.equal(cli('recover',src,dest),0)
 const restored=openBook(dest,join(dir,'check'))
 assert.deepEqual(restored.data,JSON.parse(JSON.stringify(d)))
 assert.deepEqual(['c','s'].map(id=>restored.data.entries.filter(e=>e.party===id).reduce((n,e)=>n+e.amount,0)),[400,100])
 restored.db.close()
 console.log('恢复与核对毫秒',Math.round(performance.now()-start))
 assert.equal(cli('recover',src,dest),1)
 writeFileSync(src,'bad')
 assert.equal(cli('recover',src,join(dir,'bad.sqlite')),1)
 writeFileSync(join(dir,'occupied'),'x')
 env.BACKUP_DIR=join(dir,'occupied')
 blocked()
})
