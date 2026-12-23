import {DatabaseSync} from 'node:sqlite'
import {createHash,randomBytes,scryptSync,timingSafeEqual} from 'node:crypto'
import {writeFileSync,lstatSync} from 'node:fs'
import {pathToFileURL} from 'node:url'

const token=()=>randomBytes(32).toString('hex')
const hash=x=>createHash('sha256').update(x).digest('hex')
const derive=(p,s)=>scryptSync(p,s,64,{N:131072,r:8,p:1,maxmem:160*1024*1024})
const day=86400000
function valid(ok,msg='操作未获授权'){if(!ok)throw Error(msg)}
export const schema=`
 CREATE TABLE users(name TEXT PRIMARY KEY, level TEXT, salt TEXT, verifier BLOB, disabled INTEGER DEFAULT 0);
 CREATE TABLE sessions(id TEXT PRIMARY KEY, digest TEXT UNIQUE, name TEXT, device TEXT, started INTEGER, seen INTEGER, trusted INTEGER);
 CREATE TABLE events(at INTEGER,name TEXT,action TEXT,detail TEXT);
 `
export function accounts(file,setup,port,tls){
 const memory=file===':memory:'
 const path=file+'.accounts'
 let create=memory
 if(setup&&!memory){
  try{writeFileSync(path,'',{flag:'wx',mode:0o600});create=true}
  catch(e){if(e.code!=='EEXIST')throw e}
 }
 if(!memory)valid(lstatSync(path).isFile())
 const db=new DatabaseSync(memory?file:pathToFileURL(path).href+'?mode=rw')
 if(create&&setup)db.exec(schema)
 const q=sql=>db.prepare(sql)
 const empty=()=>!q('SELECT 1 FROM users').get()
 const pending=()=>!!q("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='restore_pending'").get()
 const needsSetup=()=>empty()||pending()
 if(setup!==needsSetup()){db.close();throw Error('请核对初始化状态')}
 db.exec('CREATE TABLE IF NOT EXISTS recovery(name TEXT PRIMARY KEY,digest TEXT NOT NULL,expires INTEGER NOT NULL)')
 const cookie=(tls?'__Host-':'')+'factory'+port
 const log=(name,action,detail)=>q('INSERT INTO events VALUES(?,?,?,?)').run(Date.now(),name,action,detail)
 const failures=new Map()
 const digest=(req,value)=>hash((req.deviceID||'local')+':'+value)
 function purge(){
  q('DELETE FROM sessions WHERE seen<=? - CASE trusted WHEN 1 THEN 7776000000 ELSE 43200000 END').run(Date.now())
  q('DELETE FROM recovery WHERE expires<=?').run(Date.now())
  for(const [ip,list] of failures)if(list.at(-1)<=Date.now()-300000)failures.delete(ip)
 }
 purge()
 const timer=setInterval(purge,3600000)
 timer.unref()
 function transaction(fn){
  db.exec('BEGIN IMMEDIATE')
  try{fn();db.exec('COMMIT')}catch(e){db.exec('ROLLBACK');throw e}
 }
 function attempt(req){
  const ip=req.socket.remoteAddress
  const recent=(failures.get(ip)||[]).filter(t=>Date.now()-t<300000)
  valid(recent.length<6,'尝试过多，请五分钟后再试')
  return ()=>{
   recent.push(Date.now())
   failures.set(ip,recent)
   if(recent.length===3||recent.length===6)log('系统','连续验证失败',recent.length+' 次 · '+(req.deviceID?'已授权设备':'本机'))
   throw Error('账号、密码或恢复凭证不正确')
  }
 }
 function read(req){
  const value=req.headers.cookie?.split(/; */).find(x=>x.startsWith(cookie+'='))?.slice(cookie.length+1)
  if(!value)return
  const s=q('SELECT s.*,level FROM sessions s JOIN users USING(name) WHERE digest=? AND disabled=0').get(digest(req,value))
  if(!s||Date.now()-s.seen>=day*(s.trusted?90:0.5))return
  return s
 }
 function issue(res,value,max){
  res.setHeader('Set-Cookie',cookie+'='+value+'; Path=/; HttpOnly; SameSite=Strict'+(tls?'; Secure':'')+(max==null?'':'; Max-Age='+max))
 }
 function touch(req,res,s){
  if(Date.now()-s.seen<60000)return
  q('UPDATE sessions SET seen=? WHERE id=?').run(Date.now(),s.id)
  if(s.trusted)issue(res,req.headers.cookie.split(/; */).find(x=>x.startsWith(cookie+'=')).split('=')[1],7776000)
 }
 function verify(req,name,password){
  const fail=attempt(req)
  const u=q('SELECT * FROM users WHERE name=?').get(name)
  const key=derive(typeof password==='string'?password:'',u?.salt||token())
  if(!u||u.disabled||!timingSafeEqual(key,u.verifier)){
   fail()
  }
 }
 function credential(p){
  valid(typeof p==='string'&&p.trim().length>=12&&p.length<=128,'密码需 12 至 128 个字符')
  const salt=token()
  return [salt,derive(p,salt)]
 }
 function action(req,res,b){
  const s=read(req),admin=s?.level==='管理员',a=b.action
  const name=String(b.name||'').trim()
  const local=req.socket.remoteAddress==='127.0.0.1'
  if(a==='recover'){
   valid(!s,'请先退出当前账号')
   const fail=attempt(req)
   const row=q('SELECT * FROM recovery JOIN users USING(name) WHERE name=? AND disabled=0').get(name)
   const code=String(b.code||'').trim().replaceAll('-','').toLowerCase()
   if(!row||row.expires<=Date.now()||(!local&&row.level==='管理员')||
    !timingSafeEqual(Buffer.from(hash(code)),Buffer.from(row.digest)))fail()
   const next=credential(b.next)
   transaction(()=>{
    valid(q('DELETE FROM recovery WHERE name=? AND digest=? AND expires>?').run(name,row.digest,Date.now()).changes)
    valid(q('UPDATE users SET salt=?,verifier=? WHERE name=? AND disabled=0').run(...next,name).changes)
    q('DELETE FROM sessions WHERE name=?').run(name)
    log(name,'恢复密码','已退出全部设备')
   })
   return {}
  }
  if(a==='issue'){
   valid(admin&&local,'仅本机管理员可签发')
   verify(req,s.name,b.password)
   const target=q('SELECT level FROM users WHERE name=? AND disabled=0').get(name)
   const self=name===s.name
   valid(target&&(self||target.level!=='管理员'),'不能重置其他管理员')
   const code=randomBytes(16).toString('hex')
   const expires=Date.now()+(self?365*day:900000)
   transaction(()=>{
    q('INSERT OR REPLACE INTO recovery VALUES(?,?,?)').run(name,hash(code),expires)
    if(!self){
     q('DELETE FROM sessions WHERE name=?').run(name)
     q('UPDATE users SET verifier=? WHERE name=?').run(randomBytes(64),name)
    }
    log(s.name,self?'签发本人恢复码':'重置员工密码',name)
   })
   return {code:code.match(/.{4}/g).join('-'),expires}
  }
  if(a==='status'&&!s)return {setup:setup&&needsSetup(),restoring:setup&&pending()}
  if(a==='init'||a==='create'){
   if(a==='init')valid(setup&&needsSetup()&&req.socket.remoteAddress==='127.0.0.1')
   else{valid(admin);verify(req,s.name,b.password)}
   valid(/^[\p{L}\d_-]{1,20}$/u.test(name),'账号请用中文、字母、数字、横线或下划线')
   const level=a==='init'?'管理员':b.level
   valid(['管理员','经营','开单员'].includes(level))
   if(a==='init'&&pending()){
    valid(q('SELECT 1 FROM restore_pending WHERE name=?').get(name),'请输入备份时有效的管理员账号')
    transaction(()=>{
     valid(q('UPDATE users SET salt=?,verifier=?,disabled=0 WHERE name=?').run(...credential(b.next),name).changes)
     db.exec('DROP TABLE restore_pending')
     log(name,'恢复管理员','其他账号保持停用，须核对后启用')
    })
    return {}
   }
   valid(!q('SELECT 1 FROM users WHERE name=?').get(name),'账号已存在')
   q('INSERT INTO users(name,level,salt,verifier) VALUES(?,?,?,?)').run(name,level,...credential(b.next))
   log(s?.name||name,'创建账号',name)
   return {}
  }
  if(a==='login'){
   valid(!s)
   verify(req,name,b.password)
   const raw=token(),now=Date.now(),device=(req.headers['user-agent']||'未知浏览器').slice(0,180)
   q('INSERT INTO sessions VALUES(?,?,?,?,?,?,?)').run(token(),digest(req,raw),name,device,now,now,+!!b.trust)
   issue(res,raw,b.trust?7776000:null)
   log(name,'新登录',device)
   return {}
  }
  valid(s,'请重新登录')
  if(a==='status'){
   touch(req,res,s)
   const scope=admin?[]:[s.name]
   return {name:s.name,level:s.level,id:s.id,local,recoveryUntil:admin&&local?q('SELECT expires FROM recovery WHERE name=? AND expires>?').get(s.name,Date.now())?.expires:undefined,
    users:admin?q('SELECT name,level,disabled FROM users').all():[],
    devices:q('SELECT id,name,device,started,seen,trusted FROM sessions WHERE seen>? - CASE trusted WHEN 1 THEN 7776000000 ELSE 43200000 END'+(admin?'':' AND name=?')+' ORDER BY seen DESC').all(Date.now(),...scope),
    events:q('SELECT * FROM events '+(admin?'':'WHERE name=?')+' ORDER BY rowid DESC LIMIT 20').all(...scope)}
  }
  if(a==='logout'||a==='revoke'){
   const id=a==='logout'?s.id:b.id
   valid(q('DELETE FROM sessions WHERE id=? AND (name=? OR ?)').run(id,s.name,+admin).changes)
   if(id===s.id)issue(res,'',0)
   log(s.name,'退出设备',id.slice(0,6))
   return {}
  }
  if(a==='all'||a==='password'||a==='disable'||a==='enable'){
   const target=a==='password'?s.name:name
   valid(target===s.name||admin)
   if(a!=='all')verify(req,s.name,b.password)
   db.exec('BEGIN IMMEDIATE')
   try{
    if(a==='password')q('UPDATE users SET salt=?,verifier=? WHERE name=?').run(...credential(b.next),target)
    if(a==='disable'||a==='enable'){
     valid(admin&&target!==s.name)
     valid(q('UPDATE users SET disabled=? WHERE name=?').run(+(a==='disable'),target).changes)
    }
    if(a!=='all')q('DELETE FROM recovery WHERE name=?').run(target)
    q('DELETE FROM sessions WHERE name=?').run(target)
    log(s.name,({all:'退出全部设备',password:'修改密码',disable:'停用',enable:'启用'})[a],target)
    db.exec('COMMIT')
   }catch(e){db.exec('ROLLBACK');throw e}
   if(target===s.name)issue(res,'',0)
   return {}
  }
  throw Error('无效操作')
 }
 function notice(s){
  return q("SELECT max(at) t FROM events WHERE action IN ('新登录','连续验证失败','恢复密码','重置员工密码','签发本人恢复码') AND at>? AND (name=? OR ?)").get(s.started,s.name,+(s.level==='管理员')).t
 }
 return {read,action,verify,touch,notice,activeClerk:name=>!!q("SELECT 1 FROM users WHERE name=? AND disabled=0 AND level='开单员'").get(name),close:()=>{clearInterval(timer);db.close()}}
}
