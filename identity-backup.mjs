import {DatabaseSync} from 'node:sqlite'
import {randomBytes} from 'node:crypto'
import {dirname} from 'node:path'
import {existsSync,lstatSync,readFileSync,writeFileSync} from 'node:fs'
import {schema} from './auth.mjs'
import {vault,loadKey} from './vault.mjs'

process.umask(0o077)
function check(ok){if(!ok)throw Error('账号备份校验失败')}
function codec(master,salt){
 return vault(master,{salt,owner:'account-backup-v1',date:'offline'})
}
function read(master,path){
 const raw=readFileSync(path)
 const box=codec(master,raw.subarray(0,32))
 const data=JSON.parse(box.open('accounts',raw.subarray(32)).toString())
 check(data.users.some(u=>u.level==='管理员'&&!u.disabled))
 return data
}
function backup(source,dest){
 check(source.endsWith('.accounts')&&lstatSync(source).isFile()&&dest.endsWith('.identity'))
 const master=loadKey(undefined,dirname(dest))
 const db=new DatabaseSync(source,{readOnly:true})
 try{
  db.exec('BEGIN')
  check(db.prepare('PRAGMA integrity_check').get().integrity_check==='ok')
  const users=db.prepare('SELECT name,level,salt,hex(verifier) AS verifier,disabled FROM users ORDER BY rowid').all()
  check(users.some(u=>u.level==='管理员'&&!u.disabled))
  const events=db.prepare('SELECT * FROM events ORDER BY rowid').all()
  const salt=randomBytes(32)
  const body=Buffer.from(JSON.stringify({users,events}))
  const sealed=codec(master,salt).seal('accounts',body)
  writeFileSync(dest,Buffer.concat([salt,sealed]),{flag:'wx',mode:0o600,flush:true})
  check(JSON.stringify(read(master,dest))===body.toString())
 }finally{db.close()}
}
function restore(source,dest){
 check(dest.endsWith('.accounts')&&['','-shm','-wal','-journal'].every(s=>!existsSync(dest+s)))
 const {users,events}=read(loadKey(undefined,dirname(source)),source)
 writeFileSync(dest,'',{flag:'wx',mode:0o600})
 const db=new DatabaseSync(dest)
 try{
  db.exec('BEGIN IMMEDIATE;'+schema+'CREATE TABLE restore_pending(name TEXT PRIMARY KEY)')
  for(const u of users){
   db.prepare('INSERT INTO users VALUES(?,?,?,?,1)').run(u.name,u.level,u.salt,Buffer.from(u.verifier,'hex'))
   if(!u.disabled&&u.level==='管理员')db.prepare('INSERT INTO restore_pending VALUES(?)').run(u.name)
  }
  for(const e of events)db.prepare('INSERT INTO events VALUES(?,?,?,?)').run(e.at,e.name,e.action,e.detail)
  check(db.prepare('PRAGMA integrity_check').get().integrity_check==='ok')
  db.exec('COMMIT')
 }finally{db.close()}
}
try{
 const [mode,source,dest]=process.argv.slice(2)
 check(mode==='backup'||mode==='restore')
 if(mode==='backup')backup(source,dest)
 else restore(source,dest)
 console.log(mode==='backup'?'账号加密备份已核对':'已隔离恢复。请在本机初始化恢复管理员，其他账号保持停用。')
}catch{console.error('账号操作失败，请核对文件、密钥和目标路径。禁止使用失败产物。');process.exitCode=1}
