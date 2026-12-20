import test from 'node:test'
import assert from 'node:assert/strict'
import {access} from './access.mjs'
import {mkdtempSync,writeFileSync,readFileSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {spawnSync,spawn} from 'node:child_process'
import {once} from 'node:events'
import {request} from 'node:https'
import {X509Certificate} from 'node:crypto'

test('默认只接受本机同源访问，局域网配置不完整拒绝启动',()=>{
 const gate=access({},false,34012)
 const req={socket:{remoteAddress:'127.0.0.1',localAddress:'127.0.0.1'},headers:{host:'127.0.0.1:34012'}}
 assert.ok(gate.accept(req))
 req.headers.origin='https://invalid.example'
 assert.ok(!gate.accept(req))
 assert.throws(()=>access({LAN_IP:'192.168.1.11'},false,34012))
 assert.throws(()=>gate.deviceServer(()=>{}))
})
test('隔离 HTTPS 入口、客户端证书与设备名单',{timeout:20000},async t=>{
 const dir=mkdtempSync(join(tmpdir(),'access-'))
 t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const port=41000+process.pid%6000
 const key=join(dir,'test.key'),cert=join(dir,'cert.pem'),list=join(dir,'devices'),config=join(dir,'config')
 writeFileSync(config,'[req]\ndistinguished_name=dn\nx509_extensions=v3\nprompt=no\n[dn]\nCN=localhost\n[v3]\nbasicConstraints=critical,CA:TRUE\nsubjectAltName=IP:127.0.0.1,IP:192.168.1.11,DNS:localhost\n')
 const r=spawnSync('openssl',['req','-new','-newkey','rsa:2048','-nodes','-x509','-days','1','-config',config,'-keyout',key,'-out',cert])
 if(r.error?.code==='ENOENT'){t.skip('本机无 OpenSSL');return}
 assert.equal(r.status,0)
 const ca=readFileSync(cert),fingerprint256=new X509Certificate(ca).fingerprint256
 writeFileSync(list,fingerprint256)
 const env={TLS_CERT:cert,TLS_KEY:key,DEVICE_ALLOW:list,DEVICE_CA:cert,LAN_IP:'192.168.1.11'}
 const gate=access(env,false,port)
 const socket={remoteAddress:'192.168.1.20',localAddress:env.LAN_IP,encrypted:true,authorized:true,getPeerCertificate:()=>({fingerprint256})}
 const headers={host:env.LAN_IP+':'+port,origin:'https://'+env.LAN_IP+':'+port}
 assert.ok(gate.accept({socket,headers,method:'POST'}))
 assert.ok(!gate.accept({socket:{...socket,getPeerCertificate:()=>({fingerprint256:'invalid'})},headers}))
 assert.ok(!gate.accept({socket,headers:{host:headers.host},method:'POST'}))
 assert.ok(!gate.accept({socket:{...socket,authorized:false},headers}))
 const server=gate.deviceServer((req,res)=>res.end('ok'))
 server.listen(0,'127.0.0.1')
 await once(server,'listening')
 t.after(()=>server.close())
 const get=(port,extra={})=>new Promise((resolve,reject)=>{
  const req=request({hostname:'127.0.0.1',port,ca,agent:false,...extra},res=>{
   res.resume()
   res.on('end',()=>resolve(res.statusCode))
  })
  req.on('error',reject)
  req.end()
 })
 await assert.rejects(get(server.address().port))
 assert.equal(await get(server.address().port,{key:readFileSync(key),cert:ca}),200)
 const child=spawn(process.execPath,['server.mjs','--setup'],{env:{...process.env,...env,PORT:String(port),LOCAL:'1',TESTDB:':memory:',LOCAL_AI:'0'}})
 t.after(()=>child.kill())
 await once(child.stdout,'data')
 assert.equal(await get(port),200)
 assert.equal(await get(port,{path:'/?recovered'}),200)
 assert.equal(await get(port,{path:'/api'}),401)
 assert.equal(await get(port,{headers:{origin:'https://invalid.example'}}),403)
})
