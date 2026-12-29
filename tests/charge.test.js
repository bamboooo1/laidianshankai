const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const path=require('node:path')
const vm=require('node:vm')
const {areas,search,summarize,availability,demoRows,geo}=require('../miniprogram/lib/model')
const {createCore}=require('../server/core')
const {verify,source,wechat,parseList}=require('../server/providers')
const {api}=require('../server/main')
const key=74677
const all={key,target:0}
const one={key,target:key}
const free=[{no:2,state:'free'}]
const busy=[{no:2,state:'busy'}]
function setup(t,opts={}){
  const sent=[]
  const service=createCore({read:async()=>free,notify:async(uid,x)=>sent.push({uid,...x}),...opts})
  t.after(service.close)
  return {service,sent}
}
test('26 个区域及 121 个站点唯一，主楼编号与站序分开',()=>{
  assert.equal(areas.length,26)
  const ids=areas.flatMap(a=>a.stations.map(s=>s.id))
  assert.equal(ids.length,121)
  assert.equal(new Set(ids).size,121)
  assert.deepEqual(areas[0].stations.map(s=>s.id),[74677,74746,74719])
})
test('搜索按有空位的桩计数，未知、部分返回、过期不误报为满或空',()=>{
  const area=areas[0],now=100000
  const rows=area.stations.map(s=>({id:s.id,at:now,ports:busy}))
  const label=()=>availability(area,rows,now).text
  assert.equal(search('主楼',[])[0].totalStations,3)
  assert.equal(label(),'暂无空位')
  rows[0].ports=[...free,{no:3,state:'free'},{no:4,state:'unknown'}]
  assert.equal(label(),'已确认 1 组有 2 个空位')
  rows[1].ports=free
  assert.equal(label(),'已确认 2 组有 3 个空位')
  rows[0].ports.pop()
  rows[1].ports=[1,2,3,4].map(no=>({no,state:'free'}))
  assert.equal(label(),'其中 2 组有 6 个空位')
  rows[2].ports=[{no:1,state:'unknown'}]
  assert.equal(label(),'已确认 2 组有 6 个空位')
  rows[0].at=now-60000
  assert.equal(label(),'已确认 1 组有 4 个空位')
  rows[1].ports=[{no:1,state:'fault'}]
  assert.equal(label(),'空位未知')
  assert.equal(availability(area,[],now,true).text,'查询中…')
})
test('搜索只加载可见区域，分页返回后补齐、过期清空，断网和离开页面后不误报',async()=>{
  let page,time=100000,rects=[],reply,callback,stops=0
  const calls=[]
  const wx={
    stopPullDownRefresh(){stops++},showToast(){},
    getWindowInfo:()=>({windowWidth:375,windowHeight:700}),
    createSelectorQuery:()=>({
      selectAll(){return this},
      boundingClientRect(cb){callback=cb;return this},
      exec(){callback(rects)}
    })
  }
  const ctx={wx,Date:{now:()=>time},setTimeout(fn,delay){return {fn,delay}},clearTimeout(){},
    Page(p){page=p;p.setData=patch=>Object.assign(p.data,patch)},
    require(name){return {'../../config':{local:true,demo:false},'../../lib/service':{
      async request(url){calls.push(url);return reply()}
    },'../../lib/model':require('../miniprogram/lib/model')}[name]}}
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../miniprogram/pages/home/index.js'),'utf8'),ctx)
  page.rows=[]
  page.choose()
  const scan=async()=>{page.scanTimer.fn();await new Promise(resolve=>setImmediate(resolve))}
  const result=i=>page.data.results.find(r=>r.name===areas[i].name&&!r.id)
  const visible=(i,top)=>({dataset:result(i),top,bottom:top+70})
  rects=[visible(0,100),visible(2,200),visible(1,710)]
  const rows=areas[0].stations.map(s=>({id:s.id,at:time,ports:free}))
  reply=()=>({counts:[{key,...availability(areas[0],rows.slice(0,1),time,true)},
    {key:areas[2].stations[0].id,...availability(areas[2],[],time)}]})
  await scan()
  assert.equal(result(0).availability,'至少 1 组有空位，统计中…')
  reply=()=>({counts:[{key,...availability(areas[0],rows,time)}]})
  await scan()
  assert.equal(result(0).availability,'其中 3 组有 3 个空位')
  await scan()
  assert.deepEqual(calls,['/counts?keys=74677,252437','/counts?keys=74677'])
  page.stopCounts()
  page.choose()
  assert.equal(result(0).availability,'其中 3 组有 3 个空位')
  // 下拉时旧请求还在路上，不能让它盖住新结果或提前结束动画。
  let release
  reply=()=>new Promise(resolve=>{release=resolve})
  rects=[visible(1,0)]
  await scan()
  page.area=areas[0]
  page.rows=rows
  page.onPullDownRefresh()
  assert.equal(result(0).availability,'查询中…')
  release({counts:[]})
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(stops,0)
  rects=[visible(0,0)]
  reply=()=>({counts:[{key,...availability(areas[0],rows.map(r=>({...r,ports:busy})),time)}]})
  await scan()
  assert.equal(calls.at(-1),'/counts?keys=74677&refresh=1')
  assert.equal(stops,1)
  assert.equal(result(0).availability,'暂无空位')
  time+=page.countExpiry.delay
  page.countExpiry.fn()
  assert.equal(result(0).availability,'已过期')
  assert.equal(result(0).hasFree,false)
  rects=[visible(1,0)]
  reply=()=>{throw Error('断网')}
  page.onPullDownRefresh()
  await scan()
  assert.equal(stops,2)
  assert.equal(result(1).availability,'空位未知')
  rects=[visible(2,0)]
  reply=()=>{page.stopCounts();return {rows:[]}}
  await scan()
  assert.equal(result(2).availability,'查询中…')
})
test('地图仅收录有可用位置的桩，待核实站点仍可搜索且不参与距离推荐',()=>{
  const ids=geo.sites.flatMap(s=>s.ids)
  assert.equal(ids.length,109)
  assert.equal(new Set(ids).size,109)
  for(const site of geo.sites){
    assert.ok(geo.meters(site,{latitude:30.753,longitude:103.9305})<2200)
    assert.ok(site.ids.every(id=>geo.stations[id]))
  }
  const {distances}=geo.nearby(geo.sites[0])
  const list=search('',[],distances,true)
  assert.equal(list.length,121)
  const pending=areas.filter(a=>['西门','综合楼','学知苑','硕丰七组团','光电所'].includes(a.name))
    .flatMap(a=>a.stations.map(s=>s.id))
  assert.equal(geo.missingCount,12)
  assert.equal(pending.length,geo.missingCount)
  assert.deepEqual(list.slice(-12).map(r=>r.id).sort(),pending.sort())
  assert.ok(list.slice(-12).every(r=>r.distance==='距离未知'))
  assert.equal(search('西门',[],distances)[0].distance,'距离未知')
  for(const marker of geo.mapView(geo.sites[0],distances,key).markers){
    assert.ok(fs.existsSync(path.join(__dirname,'../miniprogram',marker.iconPath)))
  }
})
test('校正同区域约 930 米的偏差，四威产业园附近不再标出集成电路和学子餐厅',()=>{
  for(const [id,reference] of [[231328,73096],[252437,56934],[172669,164702],[172658,88945]]){
    assert.ok(geo.meters(geo.stations[id].site,geo.stations[reference].site)<16)
  }
  const origin={latitude:30.7583,longitude:103.93698}
  const {distances}=geo.nearby(origin)
  assert.ok(distances[231328]>500)
  assert.ok(geo.sites.every(site=>geo.meters(site,origin)>200))
  const view=geo.mapView(origin,distances,252479)
  assert.equal(view.markers[0].id,252479)
  assert.ok(distances[252479]>1000)
  assert.equal(search('252479',[],distances)[0].meters,distances[252479])
})
test('首屏按起点选最近三个不同点位，同址合并，选站后聚焦该处',()=>{
  const campus=geo.mapView(null,{},0)
  assert.equal(campus.caption,'校区中心附近')
  assert.equal(campus.markers.length,3)
  for(const start of [...geo.sites,{latitude:30.801,longitude:103.90}]){
    const {distances}=geo.nearby(start)
    const view=geo.mapView(start,distances,0)
    const expected=geo.sites.slice().sort((a,b)=>geo.meters(start,a)-geo.meters(start,b)).slice(0,3)
    assert.deepEqual(view.markers.filter(m=>m.label).map(m=>m.id),expected.map(s=>s.ids[0]))
    assert.equal(view.markers[3].id,0)
    const all=geo.expandMarkers(view.markers)
    assert.equal(new Set(all.map(m=>m.id)).size,geo.sites.length+1)
  }
  const start=geo.sites[1]
  const {distances}=geo.nearby(start)
  const main=geo.mapView(start,distances,74719)
  assert.equal(main.markers[0].label.content,'主楼C区停车场 1–3号')
  assert.ok(geo.mapView(start,distances,0).scale>main.scale)
})
test('三处图标与名称在不同手机宽度下均在默认视野内',()=>{
  for(const width of [320,375,390,430]){
    const w=width*686/750,h=Math.max(220,width*450/750)
    for(const start of geo.sites){
      const view=geo.mapView(start,geo.nearby(start).distances,0,width)
      const pixels=256*2**view.scale/360
      const labels=[]
      for(const m of view.markers.filter(m=>m.label)){
        const x=w/2+(m.longitude-view.longitude)*pixels
        const y=h/2-(m.latitude-view.latitude)*pixels/Math.cos(view.latitude*Math.PI/180)
        assert.ok(x>=15&&x<=w-15&&y>=15&&y<=h-15)
        const {content,anchorX,anchorY}=m.label
        assert.ok(content.includes(geo.stations[m.id].area.name))
        const left=x+anchorX,top=y+anchorY
        const right=left+Array.from(content).reduce((sum,c)=>sum+(c.charCodeAt(0)<128?6:12),14)
        assert.ok(left>=0&&top>=0&&right<=w&&top+26<=h)
        assert.ok(labels.every(r=>left>=r.right-1||right<=r.left+1||Math.abs(top-r.top)>=25))
        labels.push({left,right,top})
      }
    }
  }
})
test('距离以最近一座桩为准，收藏、切换单桩和关键词不打乱顺序',()=>{
  const start={latitude:30.744556,longitude:103.924938}
  const {distances,nearest}=geo.nearby(start)
  assert.equal(nearest.ids[0],74631)
  assert.equal(geo.distanceLabel(distances[74631]),'10 米内')
  assert.ok(geo.meters(start,{...start,latitude:start.latitude+0.01})>1100)
  assert.ok(geo.meters(start,{...start,latitude:start.latitude+0.01})<1120)
  const list=search('',['学知苑',key],distances)
  assert.equal(list[0].name,'众创空间')
  assert.equal(list[0].meters,distances[74631])
  assert.match(list[0].subtitle,/2号/)
  for(const rows of [list,search('',[key],distances,true),search('学院',[],distances)]){
    const d=rows.map(r=>r.meters??Infinity)
    assert.deepEqual(d,d.slice().sort((a,b)=>a-b))
  }
  assert.equal(geo.nearby({latitude:NaN,longitude:101}).nearest,null)
})
test('定位拒绝后可手动选点，标记联动页面，定位信息不写入缓存或发给后端',async()=>{
  let page,location,changed
  const calls=[],store={}
  const wx={getStorageSync:k=>store[k],setStorageSync:(k,v)=>{store[k]=v},
    getLocation:args=>{location=args},showActionSheet:args=>{changed=args}}
  const ctx={wx,clearTimeout(){},setTimeout(){},
    Page(p){page=p;p.setData=patch=>Object.assign(p.data,patch)},
    require(name){return {'../../config':{local:true,demo:false},'../../lib/service':{
      async request(url){calls.push(url);return {rows:[],watch:null}}
    },'../../lib/model':require('../miniprogram/lib/model')}[name]}}
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../miniprogram/pages/home/index.js'),'utf8'),ctx)
  page.onLoad({})
  page.choose()
  assert.equal(location.type,'gcj02')
  location.fail()
  location.complete()
  assert.equal(page.data.results.length,26)
  page.close()
  page.mapTap({detail:{latitude:30.744556,longitude:103.924938}})
  assert.match(page.data.nearest,/众创空间/)
  page.choose()
  page.switchList()
  assert.equal(page.data.results[0].id,74631)
  page.select({currentTarget:{dataset:page.data.results[0]}})
  assert.equal(page.data.target,74631)
  page.markerTap({detail:{markerId:120204}})
  assert.equal(changed.itemList.length,2)
  changed.success({tapIndex:1})
  assert.equal(page.data.area,'成电国际创新中心D区')
  page.locate()
  location.success({latitude:30.74591,longitude:103.92871})
  location.complete()
  assert.match(page.data.nearest,/主楼/)
  page.select({currentTarget:{dataset:{name:'集成电路与系统工程系',id:252479}}})
  assert.equal(page.data.positionPending,false)
  assert.equal(page.data.target,252479)
  page.select({currentTarget:{dataset:{name:'西门',id:61026}}})
  assert.equal(page.data.positionPending,true)
  page.select({currentTarget:{dataset:{name:'主楼C区停车场',id:key}}})
  assert.equal(page.data.positionPending,false)
  assert.deepEqual(Object.keys(store),['lastArea'])
  assert.ok(calls.every(url=>/^\/area\?key=\d+$/.test(url)))
})
test('模糊匹配、全角、别名、收藏和编号',()=>{
  for(const q of ['主楼','c区','主楼 Ｃ 区','清水河校区主楼c区停车场1号充电站','74677'])
    assert.equal(search(q,[])[0].name,areas[0].name)
  assert.equal(search('主楼2号',[])[0].id,74746)
  assert.equal(search('74719',[])[0].id,74719)
  assert.equal(search('硕丰10',[])[0].name,'硕丰十组团')
  assert.equal(search('', ['学知苑'])[0].name,'学知苑')
  assert.equal(search('无此地名',[]).length,0)
})
test('按平台桩号精确检索，区域和单桩可以分别收藏',()=>{
  for(const [q,id] of [['商业街1号',56934],['商业街10号',252437],['商业街19号',165000],
    ['经管楼4号',172658],['基础教学楼4号',137011],['硕丰十组团4号',73266]]){
    assert.equal(search(q,[])[0].id,id)
  }
  const list=search('',[areas[0].name,74746]).filter(r=>r.saved)
  assert.deepEqual(list.map(x=>x.id),[0,74746])
  assert.equal(search('74746',[areas[0].name])[0].saved,false)
  assert.equal(search('74746',[74746])[0].saved,true)
  assert.equal(summarize(areas[2],[],0,1000).cards[0].id,56934)
})
test('手动刷新有冷却时间，多次点击和并发读不重复访问上游',async t=>{
  let time=100000,reads=0
  const {service:s}=setup(t,{now:()=>time,read:async()=>{reads++;return busy}})
  await s.status('A',key)
  time+=29000
  await s.status('A',key,true)
  assert.equal(reads,3)
  time+=1000
  await Promise.all([s.status('A',key,true),s.status('B',key,true)])
  assert.equal(reads,6)
})
test('搜索手动刷新跨过冷却期后更新，不能被首页缓存覆盖或重复发起请求',async t=>{
  let time=100000,reads=0
  const {service:s}=setup(t,{now:()=>time,read:async(id,quick)=>{
    reads++
    return quick?free:busy
  }})
  await s.status('A',key)
  time+=29000
  assert.equal((await s.counts([key],true)).counts[0].reused,true)
  assert.equal(reads,3)
  time+=1000
  const [first]=await Promise.all([s.counts([key],true),s.counts([key],true)])
  assert.equal(first.counts[0].reused,false)
  assert.equal(first.counts[0].free,3)
  assert.equal((await s.counts([key])).counts[0].free,3)
  assert.equal(reads,6)
  time+=30000
  await s.counts([key],true)
  assert.equal(reads,9)
})
test('初步统计只显示组数，补齐后才显示空位总数',async t=>{
  let finish
  const wait=new Promise(resolve=>{finish=resolve})
  const {service:s}=setup(t,{read:async(id,quick,progress)=>{
    if(id===74719)return busy
    progress(free)
    await wait
    return [1,2,3].map(no=>({no,state:'free'}))
  }})
  const first=(await s.counts([key])).counts[0]
  assert.equal(first.pending,true)
  assert.equal(first.text,'2 组有空位，统计中…')
  finish()
  const final=(await s.counts([key])).counts[0]
  assert.equal(final.text,'其中 2 组有 6 个空位')
  assert.equal(final.pending,false)
})
test('可见区域按桩轮转，共享搜索缓存，提醒和首页只取完整采样',async t=>{
  let time=100000
  const runs=[]
  const {service:s,sent}=setup(t,{now:()=>time,read:async(id,quick)=>{
    runs.push([id,quick])
    return quick?free:busy
  }})
  const big=areas[2].stations[0].id
  const [{counts}]=await Promise.all([s.counts([big,key]),s.counts([key])])
  assert.deepEqual(runs.slice(0,2),[[big,true],[key,true]])
  assert.equal(runs.length,22)
  assert.deepEqual(counts.map(c=>c.available),[19,3])
  assert.equal(counts[0].expiresAt,time+60000)
  s.change('A',one)
  await s.tick()
  assert.equal(sent.length,0)
  assert.deepEqual(runs.at(-1),[key,false])
  const result=await s.status('A',key)
  assert.ok(result.rows.every(r=>r.ports[0].state==='busy'))
  assert.equal((await s.counts([key])).counts[0].available,0)
  assert.equal(runs.length,25)
  time+=60000
  assert.equal((await s.counts([key])).counts[0].available,3)
  assert.equal(runs.length,28)
})
test('过期状态不计入空闲',()=>{
  const rows=demoRows(areas[0])
  const fresh=summarize(areas[0],rows,0,Date.now())
  assert.equal(fresh.total,24)
  assert.equal(fresh.free,2)
  const old=summarize(areas[0],rows,key,Date.now()+151000)
  assert.equal(old.free,0)
  assert.equal(old.missing,3)
})
function detail(ref,record=0){
  return {curTime:Date.now(),station:{iStationId:key,iState:1,hardWareState:1},
    outlet:{vOutletNo:ref,iState:1,iCurrentChargingRecordId:record,iErrorCount:0}}
}
function entry(no,code=1){
  return {stationId:key,state:1,outletSerialNo:no,outletNo:'a'+no,currentChargingRecordId:code}
}
test('搜索先返回有空位的组，再核实剩余候选口，不重复查询',async()=>{
  const calls=[]
  const read=source(async url=>{
    const ref=url.split('/').pop()
    calls.push(ref)
    if(url.includes('outlets/'))return {code:1,data:[2,3,1,1,1,1,1,1].map((code,i)=>entry(i+1,code))}
    if(ref==='a3')throw Error('超时')
    const data=detail(ref)
    if(ref==='a4')data.station.hardWareState=0
    if(ref==='a5')data.curTime=0
    return {code:1,data}
  })
  let partial
  const ports=await read(key,true,checked=>{partial=checked})
  assert.deepEqual(calls,['74677','a3','a4','a5','a6','a7','a8'])
  assert.deepEqual(partial.map(p=>p.state),['busy','fault','unknown','unknown','unknown','free'])
  assert.equal(ports.filter(p=>p.state==='free').length,3)
  const screen=source(async()=>({code:1,data:[entry(1,2)]}))
  const row={id:key,ports:await screen(key,true),at:Date.now()}
  assert.equal(availability({stations:[{id:key}]},[row],Date.now()).text,'暂未发现空位')
})
test('按列表编号逐口核对，冲突、异常和未知值不会误报空闲',async()=>{
  let calls=0
  const read=source(async url=>{
    calls++
    if(url.includes('outlets/'))return {code:1,data:[1,1,2,3,4,1,2,1].map((s,i)=>entry(i+1,s)).reverse()}
    const ref=url.split('/').pop()
    if(ref==='a6')throw Error()
    const data=detail(ref,['a2','a3'].includes(ref)?88:0)
    if(ref==='a8')data.outlet.iErrorCount=6
    return {code:'1',data}
  })
  assert.deepEqual((await read(key)).map(x=>x.state),['free','busy','busy','fault','unknown','unknown','unknown','fault'])
  assert.equal(calls,9)
})
test('拒绝重复、串站、无效路径和插座映射错误',()=>{
  for(const rows of [[entry(2),entry(2)],[entry(1),{...entry(2),outletNo:'a1'}],
    [{...entry(1),stationId:74719}],[{...entry(1),outletNo:'../abc'}]]){
    assert.throws(()=>parseList(rows,key))
  }
  assert.equal(verify(detail('x'),key,'y'),'unknown')
  assert.equal(verify(detail('x'),74719,'x'),'unknown')
})
test('过期、离线、记录或错误次数无效都不能判空闲',()=>{
  const check=data=>assert.equal(verify(data,key,'x'),'unknown')
  const d=detail('x')
  for(const curTime of [null,Date.now()-31000,Date.now()+60000])check({...d,curTime})
  check({...d,station:{...d.station,hardWareState:0}})
  for(const v of [null,undefined,-1,'0',false]){
    check({...d,outlet:{...d.outlet,iCurrentChargingRecordId:v}})
    check({...d,outlet:{...d.outlet,iErrorCount:v}})
  }
  assert.equal(verify(d,key,'x'),'free')
})
test('慢查询从采样开始计时，过期后不展示也不推送',async t=>{
  let time=10000
  const {service:s,sent}=setup(t,{now:()=>time,read:async()=>{time+=60000;return free}})
  s.change('A',one)
  await s.tick()
  assert.equal(sent.length,0)
  assert.ok((await s.status('A',key)).rows.every(r=>r.ports.length===0))
})
test('多人并发请求共用同一批次，区域与单桩分别触发，每人一次',async t=>{
  let count=0,time=1000000
  const {service:s,sent}=setup(t,{read:async id=>{count++;return id===74746||time>1100000?free:busy},now:()=>time})
  s.change('A',one);s.change('B',all)
  assert.throws(()=>s.change('A',all))
  await Promise.all([s.status('A',key),s.status('B',key),s.tick(),s.tick()])
  assert.equal(count,3)
  assert.deepEqual(sent.map(x=>x.uid),['B'])
  assert.equal(sent[0].id,74746)
  time+=120000
  await s.tick();await s.tick()
  assert.deepEqual(sent.map(x=>x.uid),['B','A'])
  assert.equal(count,4)
  assert.equal(s.watch('A').state,'sent')
})
test('不使用订阅之前的缓存空位发提醒',async t=>{
  let time=1000000
  const {service:s,sent}=setup(t,{now:()=>time})
  await s.status('A',key)
  time+=1000
  s.change('A',one)
  await s.tick()
  assert.equal(sent.length,0)
  time+=60000
  await s.tick()
  assert.equal(sent.length,1)
})
test('取消、超时和无效目标均不发送',async t=>{
  let time=1000000
  const {service:s,sent}=setup(t,{now:()=>time})
  assert.throws(()=>s.change('A',{key,target:40167}))
  s.change('A',one);s.change('A',{cancel:true})
  s.change('B',all)
  time+=7200001
  await s.tick()
  assert.equal(s.watch('A'),null)
  assert.equal(s.watch('B').state,'expired')
  assert.equal(sent.length,0)
})
test('轮询期间取消，响应返回后不发消息',async t=>{
  let release
  const {service:s,sent}=setup(t,{read:()=>new Promise(r=>{release=r})})
  s.change('A',one)
  const tick=s.tick()
  await Promise.resolve()
  s.change('A',{cancel:true})
  release(free)
  await tick
  assert.equal(sent.length,0)
})
test('读失败不得沿用旧空位，推送超时不重复提交',async t=>{
  let time=1000000,attempts=0
  const {service:s}=setup(t,{read:async()=>{if(time===1100000)throw Error();return free},
    now:()=>time,notify:async()=>{attempts++;throw Error()}})
  await s.status('A',key)
  time=1100000
  s.change('A',one)
  await s.tick()
  assert.equal(s.watch('A').state,'active')
  time+=60000
  await s.tick();await s.tick()
  assert.equal(s.watch('A').state,'failed')
  assert.equal(attempts,1)
})
test('微信登录和订阅字段、跳转站点及令牌复用（模拟微信）',async()=>{
  const out=[]
  const wx=wechat({WX_APPID:'a',WX_SECRET:'b',WX_TEMPLATE:'c',WX_AREA_FIELD:'thing2',WX_PORT_FIELD:'thing5'},
    async(url,data)=>{
      out.push({url,data})
      if(url.includes('jscode2session'))return {openid:'user'}
      if(url.includes('stable_token'))return {access_token:'test',expires_in:7200}
      return {errcode:0}
    })
  const uid=await wx.login('abc')
  for(let i=0;i<2;i++)await wx.notify(uid,{id:key,area:'主楼',port:'1号桩 02口空闲'})
  assert.equal(out.length,4)
  assert.equal(out[2].data.page,'pages/home/index?id=74677')
  assert.equal(out[2].data.touser,'user')
  assert.equal(out[2].data.data.thing5.value,'1号桩 02口空闲')
})
test('HTTP 处理器只信微信身份、隔离用户并拒绝过期会话',async t=>{
  let time=10000
  const {service:s}=setup(t,{now:()=>time})
  const handle=api(s,async()=> 'A').listeners('request')[0]
  const send=async(url,token,body)=>{
    const req={url,method:body?'POST':'GET',headers:{authorization:'Bearer '+token},socket:{remoteAddress:'test'},
      async *[Symbol.asyncIterator](){yield JSON.stringify(body)}}
    const res={writeHead(code){this.code=code},end(text){this.body=JSON.parse(text)}}
    await handle(req,res)
    return res
  }
  const {token}=(await send('/login','',{code:'local'})).body
  assert.equal((await send('/watch',token,{...one,uid:'B'})).code,200)
  assert.equal(s.watch('B'),null)
  assert.equal((await send('/area?key=74677',token)).body.watch.target,key)
  assert.equal((await send('/area?key=0',token)).code,400)
  assert.equal((await send('/counts?keys=74677',token)).body.counts[0].available,3)
  time+=7200001
  assert.equal((await send('/area?key=74677',token)).code,401)
  assert.equal((await send('/counts?keys=74677',token)).code,401)
})
test('本地实例允许校内区域和本地任务，正式实例拒绝匿名查询',async t=>{
  const {service:s}=setup(t)
  for(const local of [true,false]){
    const server=api(s,null,{local})
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
    t.after(()=>server.close())
    const send=(path,method='GET',body)=>fetch('http://127.0.0.1:'+server.address().port+path,{
      method,headers:body?{'X-Local-Monitor':'1'}:{},body:JSON.stringify(body)})
    const r=await send('/area?key=74677&local=true')
    assert.equal(r.status,local?200:401)
    assert.equal((await send('/counts?keys=74677,252437')).status,local?200:401)
    if(!local){
      assert.equal((await send('/watch','POST',one)).status,401)
      continue
    }
    const body=await r.json()
    for(const keys of ['0','74677,74677',areas.slice(0,13).map(a=>a.stations[0].id).join(',')]){
      assert.equal((await send('/counts?keys='+keys)).status,400)
    }
    assert.deepEqual(body.rows.map(row=>row.id),[74677,74746,74719])
    assert.equal(body.watch,null)
    for(const area of areas){
      const reply=await send('/area?key='+area.stations[0].id)
      assert.deepEqual((await reply.json()).rows.map(r=>r.id),area.stations.map(s=>s.id))
    }
    assert.equal((await send('/area?key=7777777')).status,400)
    assert.equal((await send('/login','POST')).status,403)
    assert.equal((await send('/watch','POST')).status,403)
    const add=await send('/watch','POST',{...one,uid:'B'})
    assert.equal((await add.json()).watch.state,'active')
    assert.equal(s.watch('B'),null)
    assert.equal((await (await send('/watch')).json()).watch.target,key)
    assert.equal((await send('/watch','POST',all)).status,409)
    assert.equal((await (await send('/watch','POST',{cancel:true})).json()).watch,null)
  }
})
test('本地前端无需登录，体验版、正式版和真机不能使用联调入口',async()=>{
  const code=fs.readFileSync(path.join(__dirname,'../miniprogram/lib/service.js'),'utf8')
  let envVersion='develop',platform='devtools',calls=0
  const wx={
    getAccountInfoSync:()=>({miniProgram:{envVersion}}),
    getDeviceInfo:()=>({platform}),
    request(options){
      calls++
      assert.equal(options.header['X-Local-Monitor'],'1')
      if(options.url.endsWith('/watch'))assert.equal(options.data.target,key)
      assert.equal(options.header.Authorization,undefined)
      options.success({statusCode:200,data:{watch:null}})
    }
  }
  const ctx={wx,module:{},require:()=>({local:true,base:'http://127.0.0.1:8788'})}
  vm.runInNewContext(code,ctx)
  const {request}=ctx.module.exports
  const pathName='/area?key=74677'
  assert.equal((await request(pathName)).watch,null)
  await request('/counts?keys=74677,252437&refresh=1')
  await assert.rejects(request('/counts?keys=74677&extra=1'),/仅开放/)
  await request('/watch','POST',one)
  await request('/coordinates','POST',{stationId:key})
  await assert.rejects(request('/coordinates'),/仅开放/)
  await assert.rejects(request('/login','POST'),/仅开放/)
  platform='ios'
  await assert.rejects(request(pathName),/开发者工具/)
  platform='devtools'
  for(envVersion of ['trial','release'])await assert.rejects(request(pathName),/开发者工具/)
  assert.equal(calls,4)
})
test('本地首页满一分钟清除空位，断网后不沿用旧值或演示数据',async()=>{
  const code=fs.readFileSync(path.join(__dirname,'../miniprogram/pages/home/index.js'),'utf8')
  let page,time=100000,timeout,offline=false,reads=0
  const service={async request(){
    reads++
    if(offline)throw Error('网络异常')
    return {rows:[{id:key,at:time,ports:free}],watch:null}
  }}
  const ctx={
    wx:{getStorageSync(){},setStorageSync(){}},Date:{now:()=>time},
    setTimeout(fn,delay){return timeout={fn,delay}},clearTimeout(){},
    Page(p){page=p;p.setData=patch=>Object.assign(p.data,patch)},
    require(name){return {'../../config':{local:true,demo:false},'../../lib/service':service,
      '../../lib/model':require('../miniprogram/lib/model')}[name]}
  }
  vm.runInNewContext(code,ctx)
  page.onLoad({})
  await page.refresh()
  assert.equal(page.data.free,1)
  assert.equal(timeout.delay,60000)
  time+=timeout.delay
  const before=reads
  page.expiry.fn()
  assert.equal(reads,before+1)
  assert.equal(page.data.total,0)
  assert.equal(page.data.free,0)
  assert.equal(page.data.cards[0].ports[0].state,'unknown')
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(page.data.free,1)
  offline=true
  await page.refresh()
  assert.equal(page.data.free,0)
  assert.equal(page.data.error,'网络异常')
  assert.equal(page.data.cards[0].ports[0].num,'02')
  assert.equal(page.data.cards[0].ports[0].state,'unknown')
  const last=reads
  page.hidden=true
  page.autoRefresh()
  page.hidden=false
  page.choose()
  page.autoRefresh()
  assert.equal(reads,last)
})
test('本地任务只弹窗一次，后台不弹，返回后读取结果，无需微信授权',async()=>{
  const code=fs.readFileSync(path.join(__dirname,'../miniprogram/pages/home/index.js'),'utf8')
  const store=new Map(),modals=[]
  let page,watch={...one,state:'active',until:Date.now()+7200000}
  const ctx={
    wx:{getStorageSync:k=>store.get(k),setStorageSync:(k,v)=>store.set(k,v),showModal:m=>modals.push(m)},
    Page(p){page=p;p.setData=patch=>Object.assign(p.data,patch)},
    require(name){return {'../../config':{local:true,demo:false},'../../lib/service':{
      async request(url){assert.equal(url,'/watch');return {watch}}
    },'../../lib/model':require('../miniprogram/lib/model')}[name]}
  }
  vm.runInNewContext(code,ctx)
  page.seq=0
  page.applyWatch(watch)
  watch={...watch,state:'sent',message:'主楼C区停车场 1号桩 02口空闲'}
  page.hidden=true
  await page.checkWatch()
  assert.equal(modals.length,0)
  page.hidden=false
  await page.checkWatch()
  page.applyWatch(watch)
  assert.equal(page.data.watch,null)
  assert.equal(modals.length,1)
  assert.match(modals[0].content,/02口/)
})
test('离线预览使用真实页面控制器，支持选站、收藏、取消、模拟释放',async()=>{
  const code=fs.readFileSync(path.join(__dirname,'../preview.html'),'utf8').split('<script>')[1].split('</script>')[0]
  const root={querySelector(){return null},addEventListener(){}}
  const document={querySelector(){return root},addEventListener(){}}
  const ctx={document,window:{scrollTo(){}},setTimeout(){},clearTimeout(){}}
  vm.runInNewContext(code+'\nthis.p=controller',ctx)
  const p=ctx.p
  assert.match(root.innerHTML,/主楼C区停车场/)
  assert.equal((root.innerHTML.match(/class="port /g)||[]).length,24)
  p.star();assert.equal(p.data.saved,true)
  p.star({currentTarget:{dataset:{id:'74746'}}})
  assert.equal(p.data.target,0)
  assert.ok(p.data.cards[1].saved)
  assert.match(root.innerHTML,/data-tap="star"/)
  p.setScope({currentTarget:{dataset:{id:'74677'}}})
  await p.toggle()
  assert.match(root.innerHTML,/模拟释放/)
  await p.toggle()
  assert.equal(p.data.watch,null)
  await p.toggle()
  p.simulate()
  assert.equal(p.data.free,3)
  assert.match(root.innerHTML,/02 口已空闲/)
  assert.equal(p.data.watch,null)
  root.querySelector=()=>root.innerHTML.includes('<input')?{focus(){}}:null
  p.choose()
  assert.match(root.innerHTML,/共 3 组充电桩/)
  assert.equal(p.data.results.find(r=>r.name===areas[0].name&&!r.id).availability,'其中 2 组有 3 个空位')
  p.filter({detail:{value:'主楼2号'}})
  assert.match(root.innerHTML,/74746/)
  p.select({currentTarget:{dataset:p.data.results[0]}})
  assert.equal(p.data.target,74746)
})
