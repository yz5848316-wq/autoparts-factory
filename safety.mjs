import {DatabaseSync} from 'node:sqlite'
import {unlinkSync,openSync,readSync,closeSync,lstatSync,readFileSync,writeFileSync,mkdirSync,copyFileSync,constants,existsSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import {resolve,join} from 'node:path'
import {createHash,randomUUID} from 'node:crypto'
import {archive,readArchive} from './archive.mjs'
import {blank} from './ledger.mjs'

function requireValid(ok){if(!ok)throw Error('账套校验失败')}
function unused(path){
 requireValid(path.endsWith('.sqlite') && ['', '-wal','-shm','-journal'].every(s=>!existsSync(path+s)))
}
function initialize(db){
 db.exec('CREATE TABLE store(id INTEGER PRIMARY KEY,data TEXT); CREATE TABLE snapshots(id INTEGER PRIMARY KEY,data TEXT)')
 db.prepare('INSERT INTO store VALUES(1,?)').run(JSON.stringify(blank()))
}
function decode(raw){
 const d=JSON.parse(raw)
 requireValid(Number.isSafeInteger(d.rev)&&d.rev>=0)
 for(const k of Object.keys(blank()))if(k!=='rev')requireValid(Array.isArray(d[k]))
 const parties=new Set([...d.c,...d.s].map(x=>x.id))
 for(const e of d.entries)requireValid(Number.isSafeInteger(e.amount)&&parties.has(e.party))
 for(const order of d.o)requireValid(order.id&&Array.isArray(order.lines))
 return d
}
function inspect(db){
 requireValid(db.prepare('PRAGMA integrity_check').get().integrity_check==='ok')
 requireValid(db.prepare("SELECT count(*) n FROM sqlite_schema WHERE type='table' AND name IN ('store','snapshots')").get().n===2)
 requireValid(!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='trigger'").get())
 for(const table of ['store','snapshots']){
  const cols=db.prepare('PRAGMA table_info('+table+')').all()
  requireValid(cols.length===2&&cols[0].name==='id'&&cols[0].pk===1&&cols[1].name==='data')
 }
 const rows=db.prepare('SELECT id,data FROM store').all()
 requireValid(rows.length===1&&rows[0].id===1)
 for(const row of db.prepare('SELECT id,data FROM snapshots').iterate())decode(row.data)
 return decode(rows[0].data)
}
function identity(path){
 const s=lstatSync(path,{bigint:true})
 requireValid(s.isFile()&&s.size>0&&s.nlink===1n)
 return [s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join('/')
}
function verify(path){
 identity(path)
 const db=new DatabaseSync(path,{readOnly:true})
 try{return inspect(db)}finally{db.close()}
}
function digest(path){
 const fd=openSync(path,'r'),buffer=Buffer.alloc(65536),hash=createHash('sha256')
 try{
  let size
  while((size=readSync(fd,buffer))>0)hash.update(buffer.subarray(0,size))
  return hash.digest('hex')
 }finally{closeSync(fd)}
}
function backup(db,dir){
 mkdirSync(dir,{recursive:true,mode:0o700})
 requireValid(lstatSync(dir).isDirectory())
 const file=join(dir,Date.now()+'-'+randomUUID()+'.sqlite')
 db.prepare('VACUUM INTO ?').run(file)
 verify(file)
 writeFileSync(file+'.sha256',digest(file),{flag:'wx',mode:0o600})
}
export function openBook(name,dir){
 const memory=name===':memory:',path=resolve(name)
 if(memory){
  const db=new DatabaseSync(':memory:')
  initialize(db)
  return {db,data:inspect(db),guard(){},saved(){}}
 }
 requireValid(name&&path.endsWith('.sqlite'))
 let expected=identity(path)
 verify(path)
 const db=new DatabaseSync(pathToFileURL(path).href+'?mode=rw')
 const data=inspect(db)
 const root=resolve(dir||path+'.backups')
 const auto=archive(db,path,root,Number(process.env.BACKUP_MIN_MB??512))
 function guard(copy=false){
  requireValid(identity(path)===expected)
  inspect(db)
  if(copy)backup(db,root)
  requireValid(identity(path)===expected)
 }
 function checkpoint(){
  guard()
  auto.run()
  requireValid(identity(path)===expected)
 }
 checkpoint()
 return {db,data,guard,auto,checkpoint,saved(){expected=identity(path)}}
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 process.umask(0o077)
 const [action,source,target]=process.argv.slice(2)
 try{
  if(action==='init'&&target==='确认首次建账'){
   unused(source)
   writeFileSync(source,'',{flag:'wx'})
   const db=new DatabaseSync(source)
   initialize(db)
   db.close()
   verify(source)
  }else if(action==='backup'){
   const db=new DatabaseSync(source,{readOnly:true})
   inspect(db)
   backup(db,target)
   db.close()
  }else if(action==='list'){
   for(const row of readArchive(source))console.log(row.id,new Date(row.at).toISOString(),'版本',row.rev)
  }else if(action==='recover'){
   unused(target)
   const tmp=target+'.'+randomUUID()+'.tmp'
   writeFileSync(tmp,'',{flag:'wx',mode:0o600})
   try{
    const db=new DatabaseSync(tmp)
    try{
     initialize(db)
     readArchive(source,db,process.argv[5])
     inspect(db)
    }finally{db.close()}
    verify(tmp)
    copyFileSync(tmp,target,constants.COPYFILE_EXCL)
    requireValid(digest(tmp)===digest(target))
    verify(target)
   }finally{unlinkSync(tmp)}
  }else if(action==='restore'){
   unused(target)
   const hash=readFileSync(source+'.sha256','utf8')
   requireValid(hash===digest(source))
   verify(source)
   copyFileSync(source,target,constants.COPYFILE_EXCL)
   requireValid(hash===digest(target))
   verify(target)
  }else throw Error()
  console.log('操作完成，校验通过')
 }catch{console.error('安全告警：操作失败，请检查确认参数、路径、文件完整性和磁盘空间。禁止启用失败产物。');process.exitCode=1}
}
