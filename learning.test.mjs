import './learning.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {readFileSync} from 'node:fs'
import vm from 'node:vm'
const {record,lookup,review,related}=learning
test('独立确认、审核、冲突、重置、撤销和隔离',()=>{
 const d={p:['a','b'].map(id=>({id,price:1}))}
 const l={word:'旧称',p:'a'},o={client:'甲',raw:'21款车型 旧称',lines:[l,l]}
 const get=(c='甲')=>lookup(d,c,o.raw,l)
 for(let i=1;i<=5;i++){
  o.id=i;record(d,o,'爸爸');record(d,o,'爸爸')
  assert.equal(get().n,i);assert.equal(get().prior,i>=3);assert.equal(get().auto,i===5)
 }
 assert(get('乙').auto);assert(!lookup(d,'甲','22款车型 旧称',l))
 assert(!lookup(d,'甲',o.raw+'取消',l))
 const act=action=>review(d,{action,index:get().i,role:'妈妈'})
 act('全局审核');assert(get('乙').auto)
 l.p='b';o.id++;record(d,o,'爸爸')
 assert(get().blocked);assert.equal(get().n,1);assert(get('乙').blocked)
 assert.throws(()=>act('全局审核'))
 act('复核');assert.equal(get().n,0)
 d.learning.push({action:'目录变更'});assert(get().blocked)
 act('撤销');assert(!get())
})
test('整单处理改量和取消，同义词检索',()=>{
 const js=readFileSync('index.html','utf8').split('<script>')[1].split('</script>')[0]
 new vm.Script(js)
 const d={p:['前杠上体','前杠下体'].map(part=>({name:'21测试A1'+part,price:1}))}
 const parse=vm.runInNewContext(js.slice(js.indexOf('function catalogBlock'),js.indexOf('\n}',js.indexOf('function catalogBlock'))+2)+';catalogBlock',{d,sharedSides:()=>false})
 const r=parse('21测试A1，前杠上体1件，下体2件，前杠上体改为3件，前杠下体取消')
 assert.equal(r.items.length,1);assert.equal(r.items[0].q,3)
 assert(related('测试车倒车镜','测试车后视镜'));assert(!related('前杠','后保险杠'))
})
test('独立内存服务：草稿、确认、重试、打印和恢复',async t=>{
 const port=32000+process.pid%15000
 const child=spawn(process.execPath,['server.mjs','--setup'],{env:{...process.env,LOCAL:'1',LOCAL_AI:'0',PORT:String(port),TESTDB:':memory:'}})
 t.after(()=>child.kill())
 await once(child.stdout,'data')
 const password=crypto.randomUUID()
 const auth=body=>fetch('http://127.0.0.1:'+port+'/auth',{method:'POST',headers:{'x-factory':'1'},body:JSON.stringify({name:'合成管理',...body})})
 await auth({action:'init',next:password})
 const cookie=(await auth({action:'login',password})).headers.get('set-cookie').split(';')[0]
 const status=await fetch('http://127.0.0.1:'+port+'/auth',{method:'POST',headers:{cookie,'x-factory':'1'},body:JSON.stringify({action:'status'})})
 const key=(await status.json()).id
 let d={rev:0}
 async function post(op,fields={}){
  const b={op,user:'synthetic-user',role:'爸爸',rev:d.rev,token:crypto.randomUUID(),...fields}
  const r=await fetch('http://127.0.0.1:'+port+'/api',{method:'POST',headers:{'x-key':key,cookie},body:JSON.stringify(b)})
  const n=await r.json();assert(!n.error,n.error);d=n
 }
 await post('catalog',{type:'c',name:'合成甲'})
 await post('catalog',{type:'p',name:'另一件',price:3,code:'Q999'})
 await post('catalog',{type:'p',name:'测试件',price:2,origin:'B-1',code:'Q001',saleUnit:'只'})
 await post('backup')
 const snapshot=d.snapshots[0]
 const fields={client:d.c[0].id,lines:[{word:'别称',proposed:d.p[1].id,q:2,p:d.p[0].id,name:'测试件',price:2,ai:true,side:'',unit:'件'}]}
 await post('new',{...fields,raw:'别称2件'})
 assert.equal(d.entries.length,0);assert(!d.learning)
 const confirm={...fields,verified:true,id:d.result,v:1,token:crypto.randomUUID()}
 await assert.rejects(post('confirm',confirm),/核对订单差异/)
 const current=await (await fetch('http://127.0.0.1:'+port+'/api',{headers:{'x-key':key,cookie}})).json()
 assert.equal(current.entries.length,0)
 assert(!current.learning?.length)
 confirm.checkedSource=true
 await post('confirm',confirm);await post('confirm',confirm)
 assert.equal(d.learning[0].rejected,d.p[1].id)
 assert.equal(d.o[0].checkedSource,true)
 assert.equal(d.learning.length,1);assert.equal(d.entries.length,1)
 assert.equal(d.entries[0].amount,400)
 const before=d.entries
 const item=d.p[0]
 const savedEvents=structuredClone(d.learning)
 await post('review',{index:0,action:'纠错',product:d.p[1].id})
 assert.deepEqual(d.learning.slice(0,1),savedEvents)
 assert.equal(learning.states(d)[0].p,d.p[1].id)
 assert.deepEqual(d.entries,before)
 await post('catalog',{...item,type:'p',code:'Q002',origin:'B-2',saleUnit:'件'})
 const saved=d.o[0].lines[0]
 assert.deepEqual([saved.code,saved.origin,saved.saleUnit],['Q001','B-1','只'])
 const beforePrint=d.learning
 await post('print',{id:confirm.id,v:2})
 assert.deepEqual(d.entries,before);assert.deepEqual(d.learning,beforePrint)
 await post('review',{index:1,action:'撤销'})
 assert.deepEqual(d.entries,before)
 await post('restore',{snapshot,password})
 assert.equal(d.learning.length,0);assert.equal(d.entries.length,0)
})
test('合成留出订单对照：同客户改数量、异客户、异年款',async()=>{
 const js=readFileSync('index.html','utf8')
 const part={id:'p',price:2,name:'21测试A1前灯'}
 const d={p:[part],o:[]}
 const cases=[['甲','21测试A1小灯3件'],['乙','21测试A1小灯3件'],['甲','22测试A1小灯3件']]
 let client,raw,lines
 const ctx={recognition:null,learning,d,$:id=>({value:id==='raw'?raw:client}),api:async(_,b)=>{lines=b.lines;return false},prod:()=>part,toast:assert.fail}
 for(const name of ['rank','selectPart','bumperOrder','catalogBlock','createOrder']){
 const start=js.indexOf((name==='createOrder'?'async ':'')+'function '+name+'(')
 vm.runInNewContext(js.slice(start,js.indexOf(name==='selectPart'?'\n':'\n}',start)+1+(name==='selectPart'?0:1)),ctx)
 }
 for(const trained of [false,true]){
 if(trained)for(let id=1;id<=5;id++)record(d,{id,client:'甲',raw:'21测试A1小灯1件',lines:[{word:'21测试A1小灯',p:'p'}]},'爸爸')
 for([client,raw] of cases){
 await ctx.createOrder()
 assert.equal(lines.length,1);assert.equal(lines[0].q,3)
 assert.equal(lines[0].p,trained&&raw.startsWith('21')?'p':undefined)
 }
 }
})
test('历史按全厂已确认单去重，跨车型和规格不加权，俗称仅辅助排序',()=>{
 const x={id:'a',name:'24款星辰A1水箱框架带纸箱'}
 const o={client:'甲',lines:[{p:'a'},{p:'a'}],issued:100,status:1,id:1}
 const d={o:[o,{...o,status:0},{...o,client:'乙'},{...o,status:2,issued:200,id:2}]}
 const h=learning.history(d,'甲').get('a')
 assert.deepEqual(h,{count:2,last:200,order:2})
 assert.deepEqual(learning.history(d,'丙').get('a'),h)
 const score=(q,h)=>learning.evidence(q,x,h).bonus
 assert(score('A1龙门架',h)>score('A1龙门架'))
 for(const q of ['B2龙门架','23款星辰A1龙门架','A1水箱架不带纸箱']){
  assert(score(q,h)<0)
  assert.equal(learning.evidence(q,x,h).label,'')
 }
 assert.equal(learning.lookup(d,'甲','龙门架',{word:'龙门架'}),undefined)
})

test('商品图按商品编号匹配，支持多图，忽略无关及无效数据',async()=>{
 const js=readFileSync('index.html','utf8')
 const ctx={d:{p:[{id:'a'},{id:'b'}]},page:'总览',toast:()=>{},esc:String,Blob,URL,atob}
 const ui=vm.runInNewContext(js.slice(js.indexOf('let productPhotos='),js.indexOf('function partCard('))+';({loadPhotos,productThumb})',ctx)
 await ui.loadPhotos({text:async()=>JSON.stringify({a:['/9j/AAAA','/9j/BBBB'],b:['bad'],c:['/9j/AAAA']})})
 const thumb=ui.productThumb({id:'a'})
 assert.match(thumb,/2 张/)
 assert.match(thumb,/class="productPhoto".*showProduct.*src="blob:/)
 assert.equal(ui.productThumb({id:'a'}),thumb)
 for(const id of ['b','c'])assert.equal(ui.productThumb({id}),'')
})

test('选货车型折叠分组区分 PLUS、共用件和未识别件，分类可搜索',()=>{
 const js=readFileSync('index.html','utf8')
 const group=vm.runInNewContext(js.slice(js.indexOf('const defaults='),js.indexOf('let byBin='))+
  js.slice(js.indexOf('function shopModels('),js.indexOf('function pickModel('))+';shelfGroups',{learning})
 assert.equal(group([{name:'样件',code:'T000129/03'}],'T000103').get('').length,1)
 const shared={name:'26款极狐S3/EU8前轮内衬'}
 const parts=[shared,{name:'EU5前杠'},{name:'24款EU5 PLUS大灯'},{name:'U5PLUS机盖'},{name:'测试件',code:'EU5',cat:'紧固件'}]
 const all=group(parts,'')
 assert.equal(all.get('').length,5)
 assert.equal(all.get('EU5').length,1)
 assert.equal(all.get('EU5PLUS')[0],parts[2])
 assert.equal(all.get('U5PLUS')[0],parts[3])
 assert.equal(all.get('未识别车型')[0],parts[4])
 assert.equal(all.get('极狐 S3')[0],shared)
 assert.equal(all.get('EU8')[0],shared)
 assert.equal(group(parts,'车灯').get('')[0],parts[2])
 assert.equal(group(parts,'紧固件').get('')[0],parts[4])
})

test('开单导入仅唯一匹配，名称编码冲突不选，识图按形状相似度排序',()=>{
 const js=readFileSync('index.html','utf8')
 const {orderMatch,shapeDistance}=vm.runInNewContext(js.slice(js.indexOf('function partKey('),js.indexOf('function mapOrder('))+
  js.slice(js.indexOf('function shapeDistance('),js.indexOf('function orderImage('))+';({orderMatch,shapeDistance})',{learning})
 const products=[{id:'a',name:'甲',code:'A'},{id:'b',name:'乙',code:'B'}]
 assert.equal(orderMatch(products,'甲','A'),'a')
 assert.equal(orderMatch(products,'','B'),'b')
 assert.equal(orderMatch(products,'甲','B'),'')
 assert.equal(orderMatch(products,'',''),'')
 assert.equal(orderMatch([...products,...products],'乙',''),'')
 const shape=[1,0,1,1]
 assert.equal(shapeDistance(shape,shape),0)
 assert.ok(shapeDistance(shape,[1,.1,1,1])<shapeDistance(shape,[0,1,0,0]))
})

test('货号优先，保留前导零，数量分隔，冲突和未知项不自动选',()=>{
 const p=[{name:'示例前杠',id:'a',code:'B000123',price:3},{name:'示例灯',id:'b',code:'00042',price:5}]
 const order=s=>learning.codeOrder(s,p)
 const rows=order('ｂ０００１２３ × 3只，00042 2件').items
 assert.deepEqual(rows.map(x=>[x.candidates[0].x.id,x.q,x.auto]),[['a',3,true],['b',2,true]])
 assert.equal(order('B000123').items[0].q,0)
 assert.equal(order('B000123 示例前杠 5').items[0].auto,true)
 assert.equal(order('B000123 示例灯 5').items[0].auto,false)
 assert.equal(order('B000123 3，取消').items.length,0)
 assert.equal(order('B000124 3').items[0].auto,false)
 assert.equal(order('普通文字要货'),null)
 p.push({...p[0],code:'b000123'})
 assert.equal(order('B000123 2').items[0].auto,false)
})
test('销售单中文金额、缺省产地、快照货号、分页与单次总计',()=>{
 const js=readFileSync('index.html','utf8')
 const {upperYuan,salesSheet}=vm.runInNewContext(js.slice(js.indexOf('function upperYuan('),js.indexOf('let paperPrefs='))+';({upperYuan,salesSheet})',
  {paperPrefs:{slip:true},bins:[[]],binFor:()=>0,client:()=>'',d:{},prod:()=>({name:'示例件',code:'B2',origin:'新'}),esc:v=>String(v??'')})
 assert.equal(upperYuan(100010005),'壹佰万零壹佰元零伍分')
 assert.equal(upperYuan(10000000000),'壹亿元整')
 assert.equal(upperYuan(105),'壹元零伍分')
 const html=salesSheet({id:1,time:1,lines:Array(19).fill({name:'示例件',code:'B1',origin:'',price:1.05,q:3})})
 assert.equal(html.split('编号/货号').length,3)
 assert.equal(html.split('合计：').length,2)
 assert.match(html,/伍拾玖元捌角伍分/)
 assert.match(html,/<td><\/td><td>B1<\/td>/)
 assert.doesNotMatch(html,/B2/)
})

test('采购合同保留公式结果，隔离汇总与错误，继续读后续明细',()=>{
 const js=readFileSync('index.html','utf8')
 const parse=vm.runInNewContext(js.slice(js.indexOf('function partKey('),js.indexOf('function mapOrder('))+';contractItems',{
  learning,d:{p:[{id:'p',name:'样件',code:'T001'}]},
  XLSX:{utils:{encode_cell:({r,c})=>String.fromCharCode(65+c)+(r+1)}}
 })
 const rows=Array.from({length:25},()=>[])
 rows[7]=['甲','样件','2']
 rows[20]=['合计','','2']
 rows[21]=['付款方式：示例']
 rows[22]=['甲','样件','']
 rows[23]=['甲','','1','T001']
 rows[24]=['甲','样件','3']
 const ws={C8:{t:'n',f:'1+1',v:2},C21:{f:'SUM(C8:C20)',v:2},C23:{t:'e'},B24:{f:'A1'}}
 const read=()=>parse(ws,rows,7,[1,3,2],0)
 const {list}=read()
 assert.equal(list.length,6)
 assert.equal(list[0].cached[0],'C8')
 assert.equal(list[0].qty,'2')
 assert.equal(list[1].skip,'汇总')
 assert.equal(list[2].skip,'合同说明')
 assert.match(list[3].problems[0],/C23/)
 assert.match(list[4].problems[0],/B24/)
 assert.equal(list[4].id,'')
 assert.equal(list[5].id,'p')
 rows[24][0]='乙'
 assert.throws(read,/多个客户/)
 const split=[['T Plus','样件','3','T001'],['总计','','3'],['附加条款'],['T Plus','样件','2','T002']]
 const products=[{id:'a',name:'TPLUS样件',code:'T001'},{id:'b',name:'T样件',code:'T002'}]
 const byModel=vm.runInNewContext(js.slice(js.indexOf('function partKey('),js.indexOf('function mapOrder('))+';contractItems',{
  learning,d:{p:products},XLSX:{utils:{encode_cell:()=>''}}
 })
 const items=byModel({},split,0,[1,3,2,0],-1).list
 assert.equal(items[0].name,'T Plus 样件')
 assert.equal(items[0].id,'a')
 assert.equal(items[2].skip,'汇总后无商品明细')
 assert.equal(items[3].skip,'')
 assert.equal(items[3].id,'')
 assert.deepEqual([...items[3].recommendations],['b'])
 products.push({id:'c',name:'另一规格',code:'X000127/9'},{id:'d',name:'另一款',code:'X000129'})
 for(const code of ['X000129','X000127/9']){
  const row=byModel({},[['T','样件','2',code]],0,[1,3,2,0],-1).list[0]
  assert.equal(row.id,'')
  assert.deepEqual([...row.recommendations],['c','d'])
 }
})

test('斜杠货号按末位或末两位替换，冲突时不自动选货',()=>{
 const p=[{id:'a',name:'样件',code:'XYZ000127 / 9',price:1}]
 assert.deepEqual(learning.codeKeys('B000129／03'),['B000129/03','B000129','B000103'])
 assert.deepEqual(learning.codeKeys('L/R'),['L/R'])
 assert.equal(learning.matchesCode(p[0].code,'XYZ000128'),false)
 const order=s=>learning.codeOrder(s,p).items[0]
 for(const code of ['XYZ000127','xyz000129','XYZ000127／9']){
  const row=order(code+' 3件')
  assert.equal(row.auto,true)
  assert.equal(row.q,3)
 }
 const js=readFileSync('index.html','utf8')
 const match=vm.runInNewContext(js.slice(js.indexOf('function partKey('),js.indexOf('function contractCell('))+';orderMatch',{learning})
 assert.equal(match(p,'样件','XYZ000129'),'a')
 p.push({...p[0],id:'b',code:'XYZ000129'})
 assert.equal(order('XYZ000129 2').auto,false)
 assert.equal(order('XYZ000129 2').candidates.length,2)
 assert.equal(match(p,'样件','XYZ000129'),'')
})

test('旧记录逐件归并，跨数量与搭配，隔离方向、规格和车型，纠错只追加',()=>{
 const d={p:[{id:'a',price:3},{id:'b',price:2}],learning:[]}
 const line={word:'T1 左灯高配',side:'左',unit:'个',p:'a'}
 for(let id=1;id<=5;id++){
  const raw='T1 左灯高配 '+id+' 个，配件'+id+'件'
  d.learning.push({action:'确认',c:'甲',order:id,p:'a',k:JSON.stringify([raw,line.word,'左','个'])})
 }
 const before=structuredClone(d.learning)
 const query=(word='T1左灯高配',side='左')=>lookup(d,'甲','其他 3 件，'+word+' 9 个',{...line,word,side})
 assert.equal(query().n,5)
 assert(query().auto)
 assert(!query('T1左灯低配'))
 assert(!query('T1左灯高配','右'))
 assert(!query('T2左灯高配'))
 assert.deepEqual(before,d.learning)
 assert.throws(()=>review(d,{index:4,action:'纠错',product:'无此商品'}))
 review(d,{index:4,action:'纠错',product:'b'})
 assert.equal(query().p,'b')
 assert.equal(query().n,0)
 assert(!query().auto)
 assert.deepEqual(d.learning.slice(0,5),before)
 review(d,{index:5,action:'撤销'})
 assert(!query())
})
test('继承整单车型，重复行只算一次，异商品暂停学习',()=>{
 const d={p:[{id:'a',price:1},{id:'b',price:1}]}
 const l={word:'中网',p:'a'}
 record(d,{client:'甲',id:1,raw:'21款测试T1，灯1个，中网2个',lines:[l,l]},'合成')
 const get=model=>lookup(d,'甲',model+'，中网8个，后杠2个',l)
 assert.equal(get('21款测试T1').n,1)
 assert(!get('22款测试T1'))
 record(d,{client:'甲',id:2,raw:'21款测试T1，中网4个',lines:[{...l,p:'b'}]},'合成')
 assert(get('21款测试T1').blocked)
})

test('无换行的多货号清单不作为单个货号识别',()=>{
 const products=[{id:'a',code:'A12345',name:'合成前杠',price:1},{id:'b',code:'B12345',name:'合成后杠',price:2}]
 assert.equal(learning.codeOrder('A12345 合成前杠 2 个 B12345 合成后杠 3 个 × 3',products),null)
 assert.equal(learning.codeOrder('A12345 × 2',products).items[0].q,2)
})

test('原文独立核对行数、合计、错位数量、规格、重复与缺方向',async()=>{
 await import('./order-check.js')
 const p=[{id:'a',name:'前杠',code:'0001',price:1},{id:'b',name:'后杠',price:2},{id:'c',name:'倒车镜',price:3}]
 const a={word:'前杠',sourceCode:'0001',p:'a',q:2,unit:'件'}
 const b={word:'后杠',p:'b',q:3,unit:'件'}
 const raw='货号 品名 数量\n0001 前杠 2件\n后杠 3件\n合计5件'
 const inspect=(lines,text=raw)=>orderCheck(text,lines,p,x=>x.id==='c')
 const ok=inspect([a,b])
 assert.deepEqual(ok.notes,[])
 assert.equal(ok.expected,5)
 assert.deepEqual(ok.rows.map(x=>x.level),['green','green'])
 const missing=inspect([b])
 assert.equal(missing.count,2)
 assert.equal(missing.actual,3)
 assert.match(missing.notes.join(' '),/漏行.*相差 2.*0001前杠/)
 const swapped=inspect([{...a,q:3},{...b,q:2}])
 assert.equal(swapped.expected,swapped.actual)
 assert(swapped.rows.every(row=>row.level==='yellow'&&row.reason.includes('原文数量')))
 assert.match(inspect([a,a]).rows[0].reason,/重复/)
 assert.equal(inspect([{...a,q:0}]).rows[0].level,'red')
 assert(inspect([{...a,p:null}]).blocked)
 assert(inspect([{word:'倒车镜',p:'c',q:1}]).blocked)
 const pair=['左','右'].map(side=>({p:'c',side,word:'倒车镜',q:1}))
 const split=inspect(pair,'倒车镜左右各1件')
 assert(!split.blocked)
 assert.equal(split.count,null)
 assert(!split.rows.some(row=>row.reason.includes('重复')))
 assert.equal(inspect([a,{...b,unit:'套'}]).actual,null)
 for(const text of ['前杠2件改为3件','后杠取消','A001 2024款','前杠 10/20件','前杠 2.5件']){
  const audit=inspect([a],text)
  assert(audit.notes.length)
  assert.equal(audit.expected,null)
 }
})

test('商品原文保留原始写法，按货号和数量定位，改选、删行和分组不串行',async()=>{
 await import('./order-check.js')
 const raw='前杠 2件，Ａ００１  前杠 ２件，黑色\nB002 4件\n前杠 6件'
 const lines=[{word:'前杠',q:2,sourceCode:'A001'},{word:'B002',q:4},{word:'前杠',q:6},{word:'前杠',q:2}]
 const refs=orderCheck.sources(raw,lines)
 assert.deepEqual(refs.map(r=>r.text),['Ａ００１  前杠 ２件，黑色','B002 4件','前杠 6件','前杠 2件'])
 const edited=[{...lines[2],q:2,sourceRef:refs[2].ref},{...lines[0],p:'other',sourceRef:refs[0].ref}]
 assert.deepEqual(orderCheck.sources(raw,edited),[refs[2],refs[0]])
 assert.equal(orderCheck.sources(raw,[{sourceRef:-1,word:'前杠'}])[0],null)
 assert.equal(orderCheck.sources('前杠支架2件',[{word:'前杠'}])[0],null)
 assert.equal(orderCheck.sources('前杠2件，前杠3件',[{word:'前杠',q:4}])[0],null)
})
test('逐条原文可追溯车型、拆分、备注和明确改量',async()=>{
 await import('./order-check.js')
 const source=(raw,words)=>orderCheck.sources(raw,words.map(word=>({word}))).map(r=>r?.text)
 const split='U5PLUS水箱框架 带纸箱/不带纸箱 80/70件'
 assert.deepEqual(source(split,['U5PLUS水箱框架 带纸箱','U5PLUS水箱框架 不带纸箱']),[split,split])
 assert.deepEqual(source('U5PLUS\n前杠 3件\n中网 4件',['U5PLUS中网','U5PLUS前杠']),['U5PLUS\n中网 4件','U5PLUS\n前杠 3件'])
 assert.deepEqual(source('后杠 2件，改成 5件，前杠 3件',['后杠']),['后杠 2件，改成 5件'])
 assert.deepEqual(source('前杠 2件，后杠 2件，前杠改为3件',['前杠']),['前杠 2件\n前杠改为3件'])
})

test('逐项点选立即保存，仅成功后前进，分侧不猜、合并件清空方向',async()=>{
 const html=readFileSync('index.html','utf8')
 const js=html.slice(html.indexOf('let reviewStep=null'),html.indexOf('function confirmOrder()'))
 assert.match(js,/saveReviewStep\(this.dataset.product\)/)
 assert.doesNotMatch(js,/保存此项|保存并继续|confirm\(/)
 const step={id:1,v:1,ids:[1,0],pos:0}
 const order={v:1,lines:[{q:3},{q:4,p:'old',ai:true,side:'左'}]}
 const fields={reviewStep:{},stepProduct:{},stepDirection:{},stepAmount:{},stepMessage:{isConnected:true},
  choices:{querySelectorAll:()=>[]},stepQty:{value:'6',valueAsNumber:6,validity:{valid:true}},stepSide:{value:'左'},msg:{textContent:'未保存'}}
 let calls=0,advance=0
 const {click,direction}=vm.runInNewContext(js+';reviewStep=step;moveReview=next;({click:saveReviewStep,direction:reviewDirection})',{
  step,current:1,ord:()=>order,mine:()=>true,box:{open:true},$:k=>fields[k],structuredClone,
  prod:id=>({id,price:1}),divided:x=>x.id==='pair',selectPart:(line,x)=>line.p=x.id,money:String,
  next:()=>advance++,save:async({lines})=>{if(++calls===1)return false;order.lines=lines;order.v++;return true}
 })
 assert.equal(direction({word:'灯'},{text:'右灯 3件'}),'右')
 assert.equal(direction({word:'左右各'}),'')
 assert.equal(direction({side:'左',word:'左右各'}),'左')
 await click('single')
 assert.equal(advance,0)
 assert.equal(order.lines[1].p,'old')
 await Promise.all([click('single'),click('pair')])
 assert.equal(calls,2)
 assert.equal(advance,1)
 assert.equal(order.lines[1].side,'')
 assert.equal(order.lines[1].proposed,'old')
 assert.equal(order.lines[1].q,6)
 assert.equal(order.lines[0].q,3)
 await click('pair')
 assert.equal(order.lines[1].side,'左')
 fields.stepSide.value=''
 await click('pair')
 assert.equal(order.lines[1].side,'')
 fields.stepQty.validity.valid=false
 await click('pair')
 assert.equal(calls,4)
})
