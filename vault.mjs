import {randomBytes,createCipheriv,createDecipheriv,createHash,createHmac,hkdfSync} from 'node:crypto'
import {lstatSync,readFileSync,writeFileSync,realpathSync} from 'node:fs'
import {dirname,resolve,relative,isAbsolute,sep} from 'node:path'

function requireKey(ok){if(!ok)throw Error('备份密钥不可用')}
function outside(dir,file){
 const p=relative(dir,file)
 return isAbsolute(p)||p==='..'||p.startsWith('..'+sep)
}
function location(file){
 requireKey(file&&isAbsolute(file))
 const path=resolve(file)
 requireKey(outside(realpathSync(import.meta.dirname),realpathSync(dirname(path))))
 return path
}
const id=key=>createHash('sha256').update(key).digest('hex')
export function generate(file){
 const path=location(file)
 requireKey(path.endsWith('.key'))
 const bytes=randomBytes(32)
 writeFileSync(path,'factory-v2:'+bytes.toString('hex')+':'+id(bytes),{mode:0o600,flag:'wx',flush:true})
}
export function loadKey(file=process.env.BACKUP_KEY_FILE,root){
 const path=location(file)
 const stat=lstatSync(path)
 requireKey(stat.isFile()&&stat.nlink===1&&stat.size===140)
 requireKey(process.platform==='win32'||(stat.mode&0o077)===0)
 if(root)requireKey(outside(realpathSync(root),realpathSync(path)))
 const [prefix,hex,checksum]=readFileSync(path,'utf8').split(':')
 const key=Buffer.from(hex,'hex')
 requireKey(prefix==='factory-v2'&&key.length===32&&checksum===id(key))
 return {key,fingerprint:checksum}
}
// 每份归档独立派生加密和索引密钥，记录类型及标识作为认证附加数据。
export function vault(master,meta){
 const context=JSON.stringify(['factory-v2',meta.owner,meta.date])
 const material=Buffer.from(hkdfSync('sha256',master.key,meta.salt,context,64))
 const key=material.subarray(0,32)
 return {
  index(bytes){return createHmac('sha256',material.subarray(32)).update(bytes).digest('hex')},
  seal(label,bytes){
   const nonce=randomBytes(12)
   const cipher=createCipheriv('aes-256-gcm',key,nonce,{authTagLength:16})
   cipher.setAAD(Buffer.from(label))
   return Buffer.concat([nonce,cipher.update(bytes),cipher.final(),cipher.getAuthTag()])
  },
  open(label,bytes){
   requireKey(bytes.length>=28)
   const cipher=createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12),{authTagLength:16})
   cipher.setAAD(Buffer.from(label))
   cipher.setAuthTag(bytes.subarray(-16))
   return Buffer.concat([cipher.update(bytes.subarray(12,-16)),cipher.final()])
  }
 }
}
