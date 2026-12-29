const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const os=require('node:os')
const path=require('node:path')
const vm=require('node:vm')
const {DatabaseSync}=require('node:sqlite')
const model=require('../miniprogram/lib/model')
const {createCore}=require('../server/core')
const {api}=require('../server/main')

test('核对表的七处高德坐标按站号匹配，硕丰四组团从十组团独立',()=>{
  const fixes=[
    ['集成电路与系统工程系',5,30.747017,103.924204],
    ['主楼C区停车场',3,30.746138,103.928546],
    ['基础教学楼',4,30.750930,103.930839],
    ['科研教学楼B区',3,30.752148,103.930900],
    ['紫荆餐厅',2,30.754167,103.930559],
    ['朝阳餐厅',9,30.755609,103.933884],
    ['硕丰四组团',3,30.755135,103.934733]
  ]
  for(const [name,count,latitude,longitude] of fixes){
    const area=model.areas.find(a=>a.name===name)
    assert.equal(area.stations.length,count)
    const {distances}=model.geo.nearby({latitude,longitude})
    for(const {id} of area.stations)assert.equal(distances[id],0)
  }
  assert.notEqual(model.geo.stations[135638].site,model.geo.stations[172927].site)
})

test('首页显示缺坐标数量，关闭提示后仍能打开征集页，离线演示隐藏入口',()=>{
  const pages=require('../miniprogram/app.json').pages
  for(const demo of [true,false]){
    let page,route
    const ctx={wx:{navigateTo:options=>{route=options.url}},
      Page(p){page=p;p.setData=patch=>Object.assign(p.data,patch)},
      require:name=>({'../../lib/model':model,'../../lib/service':{},'../../config':{local:!demo,demo}}[name])}
    vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../miniprogram/pages/home/index.js'),'utf8'),ctx)
    assert.equal(page.data.invite,!demo)
    if(demo)continue
    assert.equal(page.data.missingCount,12)
    page.dismissInvite()
    assert.equal(page.data.invite,false)
    page.contribute()
    assert.equal(route,'/pages/contribute/index')
    assert.ok(pages.includes(route.slice(1)))
  }
})

function openForm(){
  const calls=[],modals=[],locations=[]
  let page
  const wx={pageScrollTo(){},showModal:m=>modals.push(m),getLocation:p=>locations.push(p)}
  const service={async request(...args){
    calls.push(args)
    if(service.offline)throw Error('连接失败')
    return {pending:true}
  }}
  const ctx={wx,Page(p){page=p;p.setData=patch=>Object.assign(p.data,patch)},
    require:name=>({'../../lib/model':model,'../../lib/service':service,'../../config':{local:true}}[name])}
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../miniprogram/pages/contribute/index.js'),'utf8'),ctx)
  page.onShow()
  return {page,modals,calls,locations,service,select:id=>page.select({currentTarget:{dataset:{id}}})}
}
const point={latitude:30.75031,longitude:103.93128}
test('手动标记可选未上图的站号，无需授权，只有二次确认后才提交',async()=>{
  const {page,select,calls,modals,locations}=openForm()
  assert.equal(page.data.rows.length,121)
  assert.ok(page.data.rows.slice(0,12).every(r=>r.missing))
  page.toggleMissing()
  assert.equal(page.data.rows.length,12)
  page.filter({detail:{value:'61026'}})
  assert.equal(page.data.rows.length,1)
  select(61026)
  assert.equal(page.data.point,null)
  page.tapMap({detail:{...point,name:'忽略'}})
  page.submit()
  page.submit()
  assert.equal(modals.length,1)
  await modals.shift().success({confirm:false})
  assert.equal(calls.length,0)
  page.submit()
  await modals.shift().success({confirm:true})
  assert.deepEqual(JSON.parse(JSON.stringify(calls)),[['/coordinates','POST',{...point,stationId:61026,method:'map'}]])
  assert.equal(locations.length,0)
  assert.equal(page.data.done,true)
  assert.equal(model.geo.stations[61026].site,undefined)
})
test('现场确认后才请求高精度定位，拒绝、低精度和切站均不沿用旧坐标',async()=>{
  const {page,select,calls,modals,locations,service}=openForm()
  select(74677)
  page.submit()
  assert.equal(modals.length,0)
  page.locate()
  modals.shift().success({confirm:false})
  assert.equal(locations.length,0)
  function position(){
    page.locate()
    modals.shift().success({confirm:true})
    return locations.shift()
  }
  let p=position()
  p.fail()
  p.complete()
  assert.match(page.data.error,/权限/)
  p=position()
  p.success({...point,accuracy:80})
  p.complete()
  assert.equal(page.data.point,null)
  p=position()
  page.change()
  select(74746)
  p.success({...point,accuracy:5})
  p.complete()
  assert.equal(page.data.point,null)
  p=position()
  assert.equal(p.isHighAccuracy,true)
  assert.equal(p.type,'gcj02')
  assert.ok(p.highAccuracyExpireTime>3000)
  p.success({...point,horizontalAccuracy:8.2,accuracy:60,speed:5})
  p.complete()
  assert.equal(calls.length,0)
  assert.equal(page.data.point.accuracy,8.2)
  assert.equal(page.data.point.stationId,74746)
  assert.equal(page.data.point.speed,undefined)
  service.offline=true
  page.submit()
  await modals.shift().success({confirm:true})
  assert.equal(page.data.done,false)
  assert.equal(page.data.sending,false)
  assert.equal(page.data.error,'连接失败')
  service.offline=false
  page.submit()
  await modals.shift().success({confirm:true})
  assert.equal(page.data.done,true)
  assert.deepEqual(JSON.parse(JSON.stringify(calls[1][2])),{...point,method:'location',stationId:74746,accuracy:8.2})
})
test('投稿校验、鉴权与去重，数据库只保存审核需要的字段',async t=>{
  const file=path.join(os.tmpdir(),'ldsk-'+process.pid+'-'+Date.now()+'.db')
  const core=createCore({reportFile:file})
  const servers=[]
  t.after(()=>{
    for(const s of servers)s.close()
    core.close()
    fs.unlinkSync(file)
  })
  const payload={...point,stationId:61026,method:'map',uid:'不可信'}
  for(const local of [true,false]){
    const server=api(core,null,{local})
    servers.push(server)
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
    const url='http://127.0.0.1:'+server.address().port+'/coordinates'
    const headers=local?{'X-Local-Monitor':'1'}:{Authorization:'Bearer '+core.session('user')}
    const post=(data,header=headers)=>fetch(url,{method:'POST',body:JSON.stringify(data),headers:header})
    assert.equal((await post(payload,{})).status,local?403:401)
    assert.equal((await fetch(url,{headers})).status,local?403:404)
    for(const patch of [{stationId:1},{method:'raw'},{latitude:103},{longitude:'103.93'},
      {latitude:21.97239},{method:'location',accuracy:50},{method:'location'}]){
      assert.equal((await post({...payload,...patch})).status,400)
    }
    assert.deepEqual(await (await post(payload)).json(),{pending:true})
    assert.equal((await post({...payload,method:'location',accuracy:7.3})).status,200)
  }
  const db=new DatabaseSync(file,{readOnly:true})
  const rows=db.prepare('SELECT * FROM coordinate_reports ORDER BY method').all()
  db.close()
  assert.equal(rows.length,2)
  assert.equal(rows[0].accuracy,8)
  assert.equal(rows[1].accuracy,null)
  assert.deepEqual(Object.keys(rows[0]),['station_id','latitude','longitude','method','accuracy','day'])
})
