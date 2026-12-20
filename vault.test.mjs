import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {spawnSync} from 'node:child_process'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {createHash} from 'node:crypto'
import {gzipSync} from 'node:zlib'
import {chmodSync,copyFileSync,existsSync,mkdtempSync,readdirSync,rmSync,renameSync} from 'node:fs'
import {blank} from './ledger.mjs'
import {openBook} from './safety.mjs'

function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'vault-'))
 t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const file=join(dir,'trial.sqlite'),root=join(dir,'copies'),key=join(dir,'test.key')
 process.env.BACKUP_KEY_FILE=key
 function cli(...args){
  const r=spawnSync(process.execPath,['safety.mjs',...args],{encoding:'utf8'})
  assert.ok(!r.stdout.includes(dir)&&!r.stderr.includes(dir))
  return r.status
 }
 assert.equal(cli('init',file,'确认首次建账'),0)
 return {dir,file,key,root,cli}
}
test('缺钥、换错密钥、密钥与归档混放、权限过宽均不输出明文',t=>{
 const {dir,file,key,root,cli}=fixture(t)
 assert.equal(cli('backup',file,root),1)
 assert.equal(cli('keygen',key),0)
 assert.equal(cli('keygen',key),1)
 assert.equal(cli('backup',file,dir),1)
 if(process.platform!=='win32'){
  chmodSync(key,0o644)
  assert.equal(cli('backup',file,root),1)
  chmodSync(key,0o600)
 }
 assert.deepEqual(readdirSync(root),[])
 const book=openBook(file,root)
 t.after(()=>book.db.close())
 renameSync(key,key+'.saved')
 assert.throws(()=>book.auto.space())
 assert.equal(cli('keygen',key),0)
 assert.throws(()=>book.checkpoint())
 assert.equal(cli('backup',file,root),1)
 assert.equal(readdirSync(root).length,1)
})
test('手动归档、密钥迁移及篡改拒绝，恢复失败不生成业务库',t=>{
 const {dir,file,key,root,cli}=fixture(t)
 const db=new DatabaseSync(file)
 const raw=JSON.stringify({...blank(),p:[{id:'p',name:'合成检验零件'}]})
 db.prepare('UPDATE store SET data=?').run(raw)
 db.prepare('INSERT INTO snapshots VALUES(1,?)').run(raw)
 db.close()
 assert.equal(cli('keygen',key),0)
 for(let i=0;i<2;i++)assert.equal(cli('backup',file,root),0)
 const files=readdirSync(root)
 assert.equal(files.length,2)
 assert.ok(files.every(x=>x.endsWith('.factory')))
 function payload(name){
  const r=new DatabaseSync(join(root,name),{readOnly:true})
  const bytes=r.prepare('SELECT payload FROM blocks').get().payload
  assert.ok(!Buffer.from(bytes).equals(gzipSync(Buffer.from(raw),{level:1})))
  assert.throws(()=>JSON.parse(Buffer.from(r.prepare('SELECT body FROM points').get().body).toString()))
  r.close()
  return Buffer.from(bytes).toString('hex')
 }
 assert.ok(payload(files[0])!==payload(files[1]))
 const copy=join(dir,'moved.factory'),dest=join(dir,'verify.sqlite')
 copyFileSync(join(root,files[0]),copy)
 const moved=join(dir,'moved.key')
 renameSync(key,moved)
 assert.equal(cli('recover',copy,dest),1)
 assert.equal(cli('keygen',key),0)
 assert.equal(cli('list',copy),1)
 assert.equal(cli('recover',copy,dest),1)
 assert.ok(!existsSync(dest))
 process.env.BACKUP_KEY_FILE=moved
 assert.equal(cli('recover',copy,dest),0)
 const restored=new DatabaseSync(dest,{readOnly:true})
 for(const table of ['store','snapshots'])assert.ok(restored.prepare('SELECT data FROM '+table).get().data===raw)
 restored.close()
 const edited=new DatabaseSync(copy)
 const body=Buffer.from(edited.prepare('SELECT body FROM points').get().body)
 body[15]^=1
 edited.prepare('UPDATE points SET body=?,hash=?').run(body,createHash('sha256').update(body).digest('hex'))
 edited.close()
 assert.equal(cli('recover',copy,dest+'.sqlite'),1)
 assert.ok(!existsSync(dest+'.sqlite'))
})
test('历史未加密归档只允许显式旧版读取',t=>{
 const {dir,cli}=fixture(t)
 const old=join(dir,'legacy.factory'),dest=join(dir,'recovered.sqlite')
 const db=new DatabaseSync(old)
 db.exec('CREATE TABLE archive_v1(owner,date);CREATE TABLE blocks(hash,payload);CREATE TABLE points(id INTEGER PRIMARY KEY,at,rev,body,hash)')
 db.prepare('INSERT INTO archive_v1 VALUES(?,?)').run('sample','2026-12-20')
 const hash=x=>createHash('sha256').update(x).digest('hex')
 const raw=JSON.stringify(blank()),k=hash(raw)
 db.prepare('INSERT INTO blocks VALUES(?,?)').run(k,gzipSync(raw))
 const body=JSON.stringify({at:1,rev:0,rows:[[null,k,[k]]]})
 db.prepare('INSERT INTO points VALUES(1,1,0,?,?)').run(body,hash(body))
 db.close()
 assert.equal(cli('recover',old,dest),1)
 assert.equal(cli('list-v1',old),0)
 assert.equal(cli('recover-v1',old,dest),0)
})
