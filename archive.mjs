import {DatabaseSync} from 'node:sqlite'
import {createHash,randomUUID} from 'node:crypto'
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
function metadata(db){
 check(db.prepare('PRAGMA integrity_check').get().integrity_check==='ok')
 return db.prepare('SELECT owner,date FROM archive_v1').get()
}
function manifest(row){
 check(row&&sha(row.body)===row.hash)
 const m=JSON.parse(row.body)
 check(m.at===row.at&&m.rev===row.rev)
 return m
}
function unpack(db,m,put){
 const get=db.prepare('SELECT payload FROM blocks WHERE hash=?')
 for(const [id,hash,keys] of m.rows){
  const bytes=Buffer.concat(keys.map(k=>{
   const bytes=gunzipSync(get.get(k).payload,{maxOutputLength:65536})
   check(sha(bytes)===k)
   return bytes
  }))
  check(sha(bytes)===hash)
  put(id,bytes.toString('utf8'))
 }
}
export function readArchive(path,target,point){
 check(regular(path)>0)
 const db=new DatabaseSync(path,{readOnly:true})
 try{
  metadata(db)
  if(!target)return db.prepare('SELECT id,at,rev FROM points ORDER BY id DESC').all()
  const row=point==null?db.prepare('SELECT * FROM points ORDER BY id DESC LIMIT 1').get():db.prepare('SELECT * FROM points WHERE id=?').get(Number(point))
  const m=manifest(row)
  target.exec('BEGIN IMMEDIATE; DELETE FROM store')
  try{
   unpack(db,m,(id,raw)=>{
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
function append(file,owner,date,at,source){
 const fresh=!existsSync(file)
 if(fresh)writeFileSync(file,'',{flag:'wx',mode:0o600})
 else check(regular(file)>0)
 const db=new DatabaseSync(file)
 try{
  db.exec('PRAGMA synchronous=FULL; BEGIN IMMEDIATE')
  if(fresh){
   db.exec(`CREATE TABLE archive_v1(owner TEXT,date TEXT);
    CREATE TABLE blocks(hash TEXT PRIMARY KEY,payload BLOB);
    CREATE TABLE points(id INTEGER PRIMARY KEY,at INTEGER,rev INTEGER,body TEXT,hash TEXT)`)
   db.prepare('INSERT INTO archive_v1 VALUES(?,?)').run(owner,date)
  }
  const meta=metadata(db)
  check(meta.owner===owner&&meta.date===date)
  const last=db.prepare('SELECT * FROM points ORDER BY id DESC LIMIT 1').get()
  const previous=last&&manifest(last)
  const has=db.prepare('SELECT 1 FROM blocks WHERE hash=?')
  const insert=db.prepare('INSERT INTO blocks VALUES(?,?)')
  const rows=[]
  function add(id,raw){
   const bytes=Buffer.from(raw),keys=[]
   for(const part of blocks(bytes)){
    const hash=sha(part)
    if(!has.get(hash))insert.run(hash,gzipSync(part,{level:1}))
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
   const body=JSON.stringify(m)
   db.prepare('INSERT INTO points(at,rev,body,hash) VALUES(?,?,?,?)').run(at,rev,body,sha(body))
  }
  unpack(db,m,()=>{})
  db.exec('COMMIT')
  return {at:m.at,rev}
 }finally{db.close()}
}
function prune(dir,owner,date){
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
   const meta=metadata(old)
   owned=meta.owner===owner&&meta.date===stamp
  }finally{old.close()}
  if(!owned)continue
  if(!months.has(month)&&Date.parse(stamp)>=+cutoff)months.add(month)
  else unlinkSync(file)
 }
}
export function archive(source,path,root,minimum=512){
 check(Number.isSafeInteger(minimum)&&minimum>0)
 const marker=path+'.backup-id'
 if(!existsSync(marker))writeFileSync(marker,randomUUID(),{flag:'wx',mode:0o600})
 check(regular(marker)===36)
 const owner=readFileSync(marker,'utf8')
 check(/^[a-f0-9-]{36}$/.test(owner))
 const dir=join(root,'auto-'+owner)
 mkdirSync(dir,{recursive:true,mode:0o700})
 check(lstatSync(root).isDirectory()&&lstatSync(dir).isDirectory())
 const original=lstatSync(dir)
 const status={at:null,rev:null,checked:null,freeMB:null}
 function space(){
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
  const result=append(join(dir,date+'.factory'),owner,date,now,source)
  space()
  Object.assign(status,result,{checked:now})
  if(cleaned!==date){prune(dir,owner,date);cleaned=date}
  return status
 }
 return {run,status,space,dir}
}

export function schedule(checkpoint){
 const timer=setInterval(checkpoint,5*60*1000)
 timer.unref?.()
 return ()=>clearInterval(timer)
}
