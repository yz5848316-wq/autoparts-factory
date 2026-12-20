import {createServer} from 'node:http'
import {createServer as https} from 'node:https'
import {readFileSync} from 'node:fs'
import {isIPv4} from 'node:net'
import {X509Certificate} from 'node:crypto'

function check(ok){if(!ok)throw Error('请核对网络入口配置')}
function privateIP(ip){
 return isIPv4(ip)&&/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip)
}
export function access(env,setup,port){
 const {TLS_CERT,TLS_KEY,LAN_IP,DEVICE_CA,DEVICE_ALLOW}=env
 const secure=!!(TLS_CERT||TLS_KEY)
 const remote=!setup&&!env.LOCAL&&!!LAN_IP
 const hosts=['127.0.0.1','localhost']
 const options=secure?{cert:readFileSync(TLS_CERT),key:readFileSync(TLS_KEY),minVersion:'TLSv1.2'}:null
 if(secure){
  const cert=new X509Certificate(options.cert)
  check(Date.parse(cert.validFrom)<=Date.now()&&Date.now()<Date.parse(cert.validTo))
  check(cert.checkIP('127.0.0.1')||cert.checkHost('localhost'))
  if(!cert.checkIP('127.0.0.1'))hosts.reverse()
  if(remote)check(privateIP(LAN_IP)&&cert.checkIP(LAN_IP))
 }
 let client,allowed
 if(remote){
  check(secure&&DEVICE_CA&&DEVICE_ALLOW)
  client={...options,ca:readFileSync(DEVICE_CA),requestCert:true,rejectUnauthorized:true}
  allowed=new Set(readFileSync(DEVICE_ALLOW,'utf8').split(/\s+/).filter(Boolean).map(x=>x.replaceAll(':','').toUpperCase()))
  check(allowed.size&&[...allowed].every(x=>/^[A-F0-9]{64}$/.test(x)))
 }
 const authority=host=>host+((secure?443:80)===port?'':':'+port)
 const origin=host=>(secure?'https':'http')+'://'+authority(host)
 function accept(req){
  const {socket,headers}=req
  const local=socket.remoteAddress==='127.0.0.1'&&socket.localAddress==='127.0.0.1'
  if(secure!==!!socket.encrypted)return false
  if(local){
   if(!hosts.some(h=>authority(h)===headers.host))return false
  }else{
   if(!remote||socket.localAddress!==LAN_IP||!privateIP(socket.remoteAddress)||!socket.authorized||headers.host!==authority(LAN_IP))return false
   const fp=socket.getPeerCertificate()?.fingerprint256?.replaceAll(':','')
   if(!fp||!allowed.has(fp))return false
   req.deviceID=fp
  }
  if(headers['sec-fetch-site']&& !['none','same-origin'].includes(headers['sec-fetch-site']))return false
  if(headers.origin&&headers.origin!==(secure?'https':'http')+'://'+headers.host)return false
  if(!local&&req.method==='POST'&&!headers.origin)return false
  return true
 }
 function deviceServer(handler){
  check(remote)
  return https(client,handler)
 }
 function listen(handler,ready){
  function start(host,server){
   server.headersTimeout=15000
   server.requestTimeout=60000
   server.maxHeadersCount=64
   server.on('error',()=>{console.error('网络入口启动失败，请检查端口与地址');process.exit(1)})
   server.listen(port,host,()=>ready(origin(host==='127.0.0.1'?hosts[0]:host)+'/',host==='127.0.0.1'))
  }
  start('127.0.0.1',secure?https(options,handler):createServer(handler))
  if(remote)start(LAN_IP,deviceServer(handler))
 }
 return {secure,accept,listen,deviceServer}
}
