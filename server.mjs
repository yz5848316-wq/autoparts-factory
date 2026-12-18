import './learning.js'
import {post,batch,catalog} from './ledger.mjs'
import {suggest,enabled} from './ai.mjs'
import {openBook} from './safety.mjs'
import {createServer} from 'node:http'
import {readFileSync} from 'node:fs'
import {randomBytes} from 'node:crypto'
import {networkInterfaces} from 'node:os'
import {execFile} from 'node:child_process'
process.chdir(import.meta.dirname)
process.umask(0o077)
const alarm='安全告警：账套或独立备份异常，已停止写入，请核对路径、完整性及磁盘空间'
let book, stopped=false
try{book=openBook(process.env.TESTDB??'试用.sqlite',process.env.BACKUP_DIR)}
catch{console.error(alarm);process.exit(1)}
const {db}=book,key=randomBytes(16).toString('hex'),port=Number(process.env.PORT||8766)
let data=book.data
function protect(fn){
 try{return fn()}catch{stopped=true;console.error(alarm);throw Error(alarm)}
}
const save=db.prepare('UPDATE store SET data=? WHERE id=1')
const snapshots=()=>db.prepare('SELECT id FROM snapshots ORDER BY id DESC LIMIT 25').all().map(x=>x.id)
function snap(){db.prepare('INSERT INTO snapshots VALUES(?,?)').run(Date.now(),JSON.stringify(data))}
let stamp=0
const locks=Object.create(null),seen=new Set()
function check(x,msg='资料不完整'){if(!x)throw Error(msg)}
function apply(d,b){
 const {op,id,user,role}=b, now=Date.now()
 check(typeof user==='string'&&user.length>8&&['爸爸','妈妈'].includes(role))
 if(op==='review')return learning.review(d,b)
 if(op==='catalog'){catalog(d,b);return}
 if(op==='entry'){post(d,b);return}
 if(op==='batch'){batch(d,b);return}
 if(op==='backup')return
 if(op==='restore'){
 check(!Object.keys(locks).length,'请先退出所有正在编辑的订单')
 const old=db.prepare('SELECT data FROM snapshots WHERE id=?').get(b.snapshot)
 check(old,'未找到快照')
 const v=JSON.parse(old.data)
 Object.assign(d,{learning:[]},v,{audit:d.audit,rev:d.rev});return
 }
 if(['new','save','confirm'].includes(op)){
 check(Array.isArray(b.lines)&&b.lines.length>0&&b.lines.length<=1000,'订单行数无效')
 for(const line of b.lines){
 check(typeof line.word==='string'&&Number.isInteger(line.q)&&line.q>0&&line.q<=9999,'请核对品名及数量')
 if(line.ai)check(['','左','右'].includes(line.side)&&typeof line.unit==='string'&&line.unit.length<=8,'请核对方向与单位')
 if(line.p)check(typeof line.name==='string'&&Number.isFinite(line.price),'商品价格缺失')
 }
 }
 if(op==='new'){
 check(b.raw?.trim()&&b.raw.length<=3000&&Array.isArray(b.lines)&&b.lines.length)
 const order={id:(d.o[0]?.id||0)+1,client:b.client||'',raw:b.raw,nick:b.nick||'',lines:b.lines,status:0,v:1,time:now,role}
 d.o.unshift(order);locks[order.id]={user,role,end:now+45000};return order.id
 }
 const o=d.o.find(x=>x.id===id);check(o,'找不到订单')
 const l=locks[id]
 if(op==='release'){if(l?.user===user)delete locks[id];return}
 if(op==='ask'){if(l&&l.user!==user)l.ask=role;return}
 check(!l||l.user===user,'其他设备正在编辑')
 if(op==='lock'){check(!o.status);locks[id]={user,role,end:now+45000,ask:l?.ask};return}
 check(o.v===b.v,'订单已更新，请重新打开')
 if(op==='print'){check(o.status===1,'已经处理');o.status=2}
 else{
 check(!o.status&&l?.user===user,'编辑权限已失效，请重新打开')
 check(['save','confirm'].includes(op)&&Array.isArray(b.lines)&&b.lines.length)
 o.lines=b.lines;o.client=b.client
 for(const line of o.lines)check(Number.isInteger(line.q)&&line.q>0&&line.q<=9999,'数量范围 1–9999')
 if(op==='confirm'){
 check(d.c.some(c=>c.id===o.client),'请选择客户')
 for(const line of o.lines){
 const x=d.p.find(p=>p.id===line.p);check(x,'请先确定全部配件')
 check(x.price!==null,'请先补全商品售价')
 line.cat=x.cat
 check(x.price===line.price&&x.name===line.name,'商品已更新，请重新选择')
 }
 if(b.verified===true)learning.record(d,o,role)
 if(o.nick&&!d.nick.some(n=>n.name===o.nick&&n.c===o.client))d.nick.unshift({name:o.nick,c:o.client})
 const amount=o.lines.reduce((n,x)=>n+Math.round(x.price*100)*x.q,0)
 check(amount>0,'合计须大于零')
 const date=new Date(now+28800000).toISOString().slice(0,10)
 post(d,{date,party:o.client,kind:'出货',ref:'XS-'+id,amount,note:o.lines.map(x=>x.name+'×'+x.q).join('、').slice(0,480)})
 o.issued=now;o.status=1;delete locks[id]
 }}
 o.time=now;o.v++
}
const server=createServer(async(req,res)=>{
 res.setHeader('Referrer-Policy','no-referrer')
 res.setHeader('X-Frame-Options','DENY')
 res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; object-src 'none'; base-uri 'none'; form-action 'none'")
 res.setHeader('Cache-Control','no-store')
 const send=x=>res.end(JSON.stringify(x))
 try{
 const local=req.socket.remoteAddress==='127.0.0.1'
 if(req.url==='/learning.js'){res.setHeader('Content-Type','application/javascript');return res.end(readFileSync('learning.js'))}
 if(req.url==='/xlsx.js'){res.setHeader('Content-Type','application/javascript');return res.end(readFileSync('xlsx.full.min.js'))}
 if(req.url==='/ai'&&req.headers['x-key']===key){
 if(req.method==='GET')return send({enabled})
 check(req.method==='POST'&&enabled,'本机未开启 AI')
 let body='';req.setEncoding('utf8')
 for await(const chunk of req){body+=chunk;check(body.length<=8000,'请缩短订单')}
 const snapshot=data.p
 const result=await suggest(JSON.parse(body).input,snapshot)
 check(JSON.stringify(snapshot)===JSON.stringify(data.p),'商品档案已变化，请重新识别')
 return send({...result,catalogAI:true})
 }
 if(req.url==='/'&&req.method==='GET'){res.setHeader('Content-Type','text/html;charset=utf-8');return res.end(readFileSync('index.html'))}
 check(req.url==='/api'&&req.headers['x-key']===key,'连接码已失效，请从 Mac 重新打开链接')
 let raw='';req.setEncoding('utf8')
 for await(const s of req){raw+=s;check(raw.length<12000000)}
 check(!stopped,alarm)
 for(const id in locks)if(locks[id].end<Date.now()){delete locks[id];stamp++}
 let result
 if(req.method==='POST'){
 const b=JSON.parse(raw)
 if(!seen.has(b.token)){
 check(typeof b.token==='string'&&b.token.length>8,'操作编号无效')
 const temp=['lock','release','ask'].includes(b.op)
 if(['review','batch','backup','restore'].includes(b.op))check(local,'请在 Mac 的 127.0.0.1 页面操作')
 if(['review','batch','catalog','entry','restore'].includes(b.op))check(b.rev===data.rev,'数据已变动，请重新核对')
 const d=structuredClone(data);result=apply(d,b)
 if(['catalog','batch'].includes(b.op)&&d.learning?.length&&JSON.stringify(d.p)!==JSON.stringify(data.p))
 d.learning.push({action:'目录变更',role:b.role,at:Date.now()})
 if(!temp){
 d.rev++
 d.audit.unshift({at:Date.now(),op:b.op,role:b.role,info:String(b.rows?.length||b.name||b.ref||b.snapshot||b.id||result||'').slice(0,100)})
 }
 stamp++
 if(!temp)protect(()=>{
  book.guard(true)
  db.exec('BEGIN IMMEDIATE')
  try{
   book.guard()
   if(['batch','backup','restore'].includes(b.op))snap()
   check(save.run(JSON.stringify(d)).changes===1)
   db.exec('COMMIT')
  }catch(e){if(db.isTransaction)db.exec('ROLLBACK');throw e}
  book.saved()
 })
 data=d;seen.add(b.token)
 }}
 if(req.method==='GET'&&req.headers['x-stamp']===String(stamp))return send({same:true})
 send({...data,aiEnabled:enabled,locks,result,stamp,local,snapshots:local?protect(snapshots):[]})
 }catch(e){send({error:e.message})}
})
server.on('error',e=>{console.error('启动失败',e.message);process.exit(1)})
server.listen(port,process.env.LOCAL?'127.0.0.1':'0.0.0.0',()=>{
 const link=ip=>'http://'+ip+':'+port+'/#'+key
 console.log('电脑',link('127.0.0.1'))
 if(!process.env.LOCAL)for(const [name,list] of Object.entries(networkInterfaces()))for(const a of list)
 if(name.startsWith('en')&&a.family==='IPv4'&&!a.internal)console.log('同一 Wi-Fi 手机',link(a.address))
 if(process.argv.includes('--open'))execFile('open',[link('127.0.0.1')])
})
