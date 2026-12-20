import {DatabaseSync} from 'node:sqlite'
import {loadKey,vault} from './vault.mjs'
import {createHash,randomBytes,randomUUID} from 'node:crypto'
import {gzipSync,gunzipSync} from 'node:zlib'
import {join} from 'node:path'
import {existsSync,lstatSync,mkdirSync,readFileSync,readdirSync,statfsSync,unlinkSync,writeFileSync} from 'node:fs'

const sha=bytes=>createHash('sha256').update(bytes).digest('hex')
const day=86400000
function check(ok){if(!ok)throw Error('自动归档校验失败')}
function regular(file){
 const s=lstatSync(file)
 check(s.isFile()&&s.nlink===1)
 return s.size
}
// 滚动哈希寻找内容边界，插入一条记录后可重新对齐未变的后续数据。
const gear=Array.from({length:256},(_,i)=>createHash('sha256').update(String(i)).digest().readInt32LE())
function* blocks(bytes){
 let start=0,h=0
 for(let i=0;i<bytes.length;i++){
  h=(h<<1)+gear[bytes[i]]
  if(i-start>=65535||(i-start>=2047&&(h&8191)===0)){
   yield bytes.subarray(start,i+1)
   start=i+1
  }
 }
 if(start<bytes.length)yield bytes.subarray(start)
}
function metadata(db,master,legacy=false){
 check(db.prepare('PRAGMA integrity_check').get().integrity_check==='ok')
 if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='archive_v2'").get()){
  check(legacy)
  return {...db.prepare('SELECT owner,date FROM archive_v1').get(),box:null}
 }
 const meta=db.prepare('SELECT * FROM archive_v2').get()
 check(meta.salt.length===32)
 const box=vault(master||loadKey(),meta)
 const head=box.open('header',meta.proof).toString()
 const latest=db.prepare('SELECT id,hash FROM points ORDER BY id DESC LIMIT 1').get()
 check(head===JSON.stringify(latest||null))
 return {...meta,box}
}
const label=row=>JSON.stringify(['point',row.id,row.at,row.rev])
function manifest(row,box){
 check(row&&sha(row.body)===row.hash)
 const m=JSON.parse(box?box.open(label(row),row.body).toString():row.body)
 check(m.at===row.at&&m.rev===row.rev)
 return m
}
function unpack(db,m,box,put){
 const get=db.prepare('SELECT payload FROM blocks WHERE hash=?')
 for(const [id,hash,keys] of m.rows){
  const bytes=Buffer.concat(keys.map(k=>{
   const payload=get.get(k).payload
   const bytes=gunzipSync(box?box.open('block:'+k,payload):payload,{maxOutputLength:65536})
   check((box?box.index(bytes):sha(bytes))===k)
   return bytes
  }))
  check(sha(bytes)===hash)
  put(id,bytes.toString('utf8'))
 }
}
export function readArchive(path,target,point,legacy=false){
 check(regular(path)>0)
 const db=new DatabaseSync(path,{readOnly:true})
 try{
  const {box}=metadata(db,null,legacy)
  check(legacy?box===null:!!box)
  if(!target){
   const list=[]
   for(const row of db.prepare('SELECT * FROM points ORDER BY id DESC').iterate()){
    manifest(row,box)
    list.push({id:row.id,at:row.at,rev:row.rev})
   }
   check(list.length)
   return list
  }
  const row=point==null?db.prepare('SELECT * FROM points ORDER BY id DESC LIMIT 1').get():db.prepare('SELECT * FROM points WHERE id=?').get(Number(point))
  const m=manifest(row,box)
  target.exec('BEGIN IMMEDIATE; DELETE FROM store')
  try{
   unpack(db,m,box,(id,raw)=>{
    if(id===null){
     check(JSON.parse(raw).rev===m.rev)
     target.prepare('INSERT INTO store VALUES(1,?)').run(raw)
    }else target.prepare('INSERT INTO snapshots VALUES(?,?)').run(id,raw)
   })
   check(target.prepare('SELECT 1 FROM store').get())
   target.exec('COMMIT')
  }catch(e){target.exec('ROLLBACK');throw e}
 }finally{db.close()}
}
function append(file,owner,date,at,source,master){
 const fresh=!existsSync(file)
 if(fresh)writeFileSync(file,'',{flag:'wx',mode:0o600})
 else check(regular(file)>0)
 const db=new DatabaseSync(file)
 try{
  db.exec('PRAGMA synchronous=FULL; BEGIN IMMEDIATE')
  if(fresh){
   db.exec(`CREATE TABLE archive_v2(owner TEXT,date TEXT,salt BLOB,proof BLOB);
    CREATE TABLE blocks(hash TEXT PRIMARY KEY,payload BLOB);
    CREATE TABLE points(id INTEGER PRIMARY KEY,at INTEGER,rev INTEGER,body BLOB,hash TEXT)`)
   const salt=randomBytes(32)
   const proof=vault(master,{owner,date,salt}).seal('header',Buffer.from('null'))
   db.prepare('INSERT INTO archive_v2 VALUES(?,?,?,?)').run(owner,date,salt,proof)
  }
  const meta=metadata(db,master),box=meta.box
  check(meta.owner===owner&&meta.date===date)
  const last=db.prepare('SELECT * FROM points ORDER BY id DESC LIMIT 1').get()
  const previous=last&&manifest(last,box)
  const has=db.prepare('SELECT 1 FROM blocks WHERE hash=?')
  const insert=db.prepare('INSERT INTO blocks VALUES(?,?)')
  const rows=[]
  function add(id,raw){
   const bytes=Buffer.from(raw),keys=[]
   for(const part of blocks(bytes)){
    const hash=box.index(part)
    if(!has.get(hash))insert.run(hash,box.seal('block:'+hash,gzipSync(part,{level:1})))
    keys.push(hash)
   }
   rows.push([id,sha(bytes),keys])
  }
  const raw=source.prepare('SELECT data FROM store WHERE id=1').get().data
  add(null,raw)
  for(const row of source.prepare('SELECT id,data FROM snapshots ORDER BY id').iterate())add(row.id,row.data)
  const rev=JSON.parse(raw).rev
  let m=previous
  if(!previous||JSON.stringify(previous.rows)!==JSON.stringify(rows)){
   m={at,rev,rows}
   const id=(last?.id||0)+1
   const body=box.seal(label({id,at,rev}),Buffer.from(JSON.stringify(m)))
   db.prepare('INSERT INTO points VALUES(?,?,?,?,?)').run(id,at,rev,body,sha(body))
   const saved=db.prepare('SELECT * FROM points WHERE id=?').get(id)
   m=manifest(saved,box)
   const proof=box.seal('header',Buffer.from(JSON.stringify({id,hash:saved.hash})))
   db.prepare('UPDATE archive_v2 SET proof=?').run(proof)
  }
  unpack(db,m,box,()=>{})
  db.exec('COMMIT')
  return {at:m.at,rev}
 }finally{db.close()}
}
function prune(dir,owner,date,master){
 const today=Date.parse(date),months=new Set()
 const cutoff=new Date(today)
 cutoff.setUTCDate(1)
 cutoff.setUTCMonth(cutoff.getUTCMonth()-11)
 for(const name of readdirSync(dir).filter(x=>/^\d{4}-\d\d-\d\d\.factory$/.test(x)).sort().reverse()){
  const stamp=name.slice(0,10),month=stamp.slice(0,7)
  if(stamp>=date||!Number.isFinite(Date.parse(stamp)))continue
  if(Date.parse(stamp)>=today-29*day){months.add(month);continue}
  const file=join(dir,name)
  if(!regular(file)||['-journal','-shm','-wal'].some(s=>existsSync(file+s)))continue
  const old=new DatabaseSync(file,{readOnly:true})
  let owned=false
  try{
   const meta=metadata(old,master)
   owned=meta.owner===owner&&meta.date===stamp
  }finally{old.close()}
  if(!owned)continue
  if(!months.has(month)&&Date.parse(stamp)>=+cutoff)months.add(month)
  else unlinkSync(file)
 }
}
function boundKey(path,root){
 const master=loadKey(undefined,root)
 const pin=path+'.backup-key-id'
 if(!existsSync(pin))writeFileSync(pin,master.fingerprint,{flag:'wx',mode:0o600,flush:true})
 check(regular(pin)===64&&readFileSync(pin,'utf8')===master.fingerprint)
 return master
}
export function manualBackup(source,root,path){
 mkdirSync(root,{recursive:true,mode:0o700})
 check(lstatSync(root).isDirectory())
 const master=boundKey(path,root),now=Date.now(),owner=randomUUID()
 const file=join(root,now+'-'+owner+'.factory')
 append(file,owner,new Date(now).toISOString().slice(0,10),now,source,master)
}
export function archive(source,path,root,minimum=512){
 mkdirSync(root,{recursive:true,mode:0o700})
 const master=boundKey(path,root)
 const pin=path+'.backup-key-id'
 function verifyKey(){
  check(regular(pin)===64&&readFileSync(pin,'utf8')===master.fingerprint)
  check(loadKey(undefined,root).fingerprint===master.fingerprint)
 }
 verifyKey()
 check(Number.isSafeInteger(minimum)&&minimum>0)
 const marker=path+'.backup-id'
 if(!existsSync(marker))writeFileSync(marker,randomUUID(),{flag:'wx',mode:0o600})
 check(regular(marker)===36)
 const owner=readFileSync(marker,'utf8')
 check(/^[a-f0-9-]{36}$/.test(owner))
 const dir=join(root,'encrypted-'+owner)
 mkdirSync(dir,{recursive:true,mode:0o700})
 check(lstatSync(root).isDirectory()&&lstatSync(dir).isDirectory())
 const original=lstatSync(dir)
 const status={encrypted:true,at:null,rev:null,checked:null,freeMB:null}
 function space(){
  verifyKey()
  check(regular(marker)===36&&readFileSync(marker,'utf8')===owner)
  const s=lstatSync(dir)
  check(s.isDirectory()&&s.ino===original.ino&&s.dev===original.dev)
  const {bavail,bsize}=statfsSync(dir)
  status.freeMB=Math.floor(bavail*bsize/1048576)
  if(status.freeMB<minimum)throw Error('备份空间不足')
 }
 let cleaned
 function run(now=Date.now()){
  space()
  const date=new Date(now).toISOString().slice(0,10)
  const result=append(join(dir,date+'.factory'),owner,date,now,source,master)
  space()
  Object.assign(status,result,{checked:now})
  if(cleaned!==date){prune(dir,owner,date,master);cleaned=date}
  return status
 }
 return {run,status,space,dir}
}

export function schedule(checkpoint){
 const timer=setInterval(checkpoint,5*60*1000)
 timer.unref?.()
 return ()=>clearInterval(timer)
}
