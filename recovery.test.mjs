import test from 'node:test'
import assert from 'node:assert/strict'
import {accounts} from './auth.mjs'
import {generate} from './vault.mjs'
import {mkdtempSync,rmSync,mkdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {spawnSync} from 'node:child_process'
import {DatabaseSync} from 'node:sqlite'

function client(auth,local=true){
 const req={headers:{},socket:{remoteAddress:local?'127.0.0.1':'192.168.1.9'},deviceID:local?undefined:crypto.randomUUID()}
 const res={setHeader(_,v){req.headers.cookie=v.split(';')[0]}}
 return {req,act:(action,fields={})=>auth.action(req,res,{action,...fields})}
}
const password=crypto.randomUUID(),next=crypto.randomUUID(),admin='合成管理',staff='合成开单'
function prepare(a){
 const root=client(a)
 root.act('init',{name:admin,next:password})
 root.act('login',{name:admin,password})
 root.act('create',{name:staff,next:password,password,level:'开单员'})
 return root
}
test('员工一次性重置、失效、停用与管理员本机恢复',t=>{
 const a=accounts(':memory:',true,32022,false)
 t.after(()=>a.close())
 const root=prepare(a),employee=client(a,false),other=client(a,false)
 employee.act('login',{name:staff,password,trust:true})
 assert.throws(()=>employee.act('issue',{name:admin,password}))
 const {code}=root.act('issue',{name:staff,password})
 assert.ok(!a.read(employee.req))
 assert.throws(()=>employee.act('login',{name:staff,password}))
 employee.act('recover',{name:staff,code,next})
 assert.throws(()=>employee.act('recover',{name:staff,code,next:password}))
 employee.act('login',{name:staff,password:next})
 other.req.headers.cookie=employee.req.headers.cookie
 assert.ok(!a.read(other.req))
 const own=root.act('issue',{name:admin,password})
 assert.throws(()=>other.act('recover',{name:admin,code:own.code,next}))
 client(a).act('recover',{name:admin,code:own.code,next})
 assert.ok(!a.read(root.req))
 root.act('login',{name:admin,password:next})
 const revoked=root.act('issue',{name:staff,password:next})
 root.act('disable',{name:staff,password:next})
 root.act('enable',{name:staff,password:next})
 assert.throws(()=>other.act('recover',{name:staff,code:revoked.code,next}))
})
test('重置码到期、连续失败提醒、过期会话清理',t=>{
 t.mock.timers.enable({apis:['Date','setInterval'],now:Date.now()})
 const a=accounts(':memory:',true,32023,false)
 t.after(()=>a.close())
 const root=prepare(a),user=client(a,false)
 const {code}=root.act('issue',{name:staff,password})
 t.mock.timers.tick(900001)
 for(let n=0;n<6;n++)assert.throws(()=>user.act('recover',{name:staff,code,next}))
 assert.throws(()=>user.act('login',{name:staff,password}),/尝试过多/)
 assert.ok(a.notice(a.read(root.req)))
 assert.ok(root.act('status').events.some(e=>e.action==='连续验证失败'))
 t.mock.timers.tick(13*3600000)
 assert.ok(!a.read(root.req))
})
test('独立账号备份禁止覆盖，恢复需本机重设管理员，旧登录与恢复码不迁移',t=>{
 const dir=mkdtempSync(join(tmpdir(),'identity-'))
 t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const key=join(dir,'test.key'),out=join(dir,'copies'),file=join(dir,'test'),dest=join(dir,'new')
 mkdirSync(out)
 generate(key)
 const a=accounts(file,true,32024,false),root=prepare(a)
 const {code}=root.act('issue',{name:admin,password})
 a.close()
 const cli=(...args)=>spawnSync(process.execPath,['identity-backup.mjs',...args],{env:{...process.env,BACKUP_KEY_FILE:key}}).status
 const copy=join(out,'test.identity')
 assert.equal(cli('backup',file+'.accounts',copy),0)
 assert.equal(cli('restore',copy,dest+'.accounts'),0)
 assert.equal(cli('restore',copy,dest+'.accounts'),1)
 assert.throws(()=>accounts(dest,false,32024,false))
 const b=accounts(dest,true,32024,false)
 const local=client(b)
 assert.ok(!b.read(root.req))
 assert.throws(()=>local.act('init',{name:staff,next}))
 local.act('init',{name:admin,next})
 assert.throws(()=>local.act('recover',{name:admin,code,next:password}))
 assert.throws(()=>local.act('login',{name:staff,password}))
 local.act('login',{name:admin,password:next})
 assert.equal(local.act('status').devices.length,1)
 b.close()
 const db=new DatabaseSync(dest+'.accounts',{readOnly:true})
 assert.equal(db.prepare('SELECT count(*) n FROM recovery').get().n,0)
 db.close()
})
