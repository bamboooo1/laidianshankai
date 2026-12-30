const {areas,search,summarize,availability,demoRows,clock,fresh,maxAge,geo} = require('../../lib/model')
const {request,consent} = require('../../lib/service')
const {demo,local,cloud} = require('../../config')
const show = title=>wx.showToast({title,icon:'none',duration:2300})
const first = areas[0]
const areaKeys = {}
for(const area of areas)areaKeys[area.name]=area.stations[0].id
const windowWidth = !demo&&wx.getWindowInfo ? wx.getWindowInfo().windowWidth : 375

Page({
  data:{demo,local,cloud:!!cloud,cloudReady:false,area:first.name,free:0,total:0,missing:0,cards:[],stamp:'--:--',
    invite:!demo,missingCount:geo.missingCount,
    stars:[],saved:false,results:[],query:'',choosing:false, favoritesOnly:false,
    map:geo.mapView(null,{},0,windowWidth),nearest:'',originName:'',locating:false,locationHint:'',byStation:false,
    target:0,scope:'整片区域',watch:null,notice:'',error:'',pending:false,loading:false,more:false},
  onLoad(opts) {
    this.seq=0
    const stars=wx.getStorageSync('stars')||[]
    this.setData({stars})
    const id=Number(opts.id)
    this.openArea(areas.find(a=>a.stations.some(s=>s.id===id)) ||
      areas.find(a=>a.name===wx.getStorageSync('lastArea'))||first,id)
    // 已授权时复用前台单次定位，首次使用由用户主动选择。
    if(!demo&&wx.getSetting)wx.getSetting({success:res=>{
      if(!this.hidden&&!this.origin&&!this.triedLocation&&res.authSetting['scope.userLocation'])this.locate()
    }})
  },
  onShow() {
    const returning=this.hidden
    this.hidden=false
    if (returning) {
      this.pick(this.data.target)
      if(this.data.choosing)this.startCounts()
      else this.refresh()
    }
    if(local){
      clearInterval(this.watchTimer)
      this.watchTimer=setInterval(()=>this.checkWatch(),5000)
      if(returning)this.checkWatch()
    }
  },
  onHide(){
    this.hidden=true
    this.stopCounts()
    clearInterval(this.watchTimer)
    clearTimeout(this.timer)
    clearTimeout(this.expiry)
  },
  onUnload(){this.onHide();this.seq++;this.unloaded=true},
  onPullDownRefresh(){
    if(this.data.choosing)this.startCounts({},true)
    else this.refresh(true).finally(()=>wx.stopPullDownRefresh())
  },
  manual(){if(!this.data.loading)this.refresh(true)},
  dismissInvite(){this.setData({invite:false})},
  contribute(){wx.navigateTo({url:'/pages/contribute/index'})},
  openArea(area,id,focusId) {
    this.stopCounts()
    this.area=area
    this.rows=[]
    this.release=null
    wx.setStorageSync('lastArea',area.name)
    this.setData({area:area.name,choosing:false,saved:this.data.stars.includes(area.name),
      query:'',error:'',more:false,favoritesOnly:false})
    this.pick(area.stations.some(s=>s.id===id)?id:0)
    if(!demo&&(focusId||id||this.origin)){
      const closest=geo.closestStation(area,this.distances)
      this.setData({map:geo.mapView(this.origin,this.distances,focusId||id||(closest&&closest.id)||0,windowWidth)})
    }
    this.refresh()
  },
  locate(){
    if(demo||this.data.locating||!wx.getLocation)return
    this.triedLocation=true
    this.setData({locating:true,locationHint:''})
    wx.getLocation({
      type:'gcj02',
      success:p=>{
        if(this.unloaded||this.hidden)return
        if(geo.validPoint(p))this.useOrigin(p,'我的位置')
        else this.locationFailed()
      },
      fail:()=>{
        if(!this.unloaded)this.locationFailed()
      },
      complete:()=>{if(!this.unloaded)this.setData({locating:false})}
    })
  },
  locationFailed(){
    if(this.data.originName==='我的位置'){
      this.origin=null
      this.distances=null
      this.nearestId=0
      this.setData({originName:'',nearest:'',map:geo.mapView(null,{},0,windowWidth)})
      this.pick(this.data.target)
      if(this.data.choosing)this.updateResults()
    }
    this.setData({locationHint:'定位失败，可点地图选起点'})
  },
  mapTap(e){
    if(!this.data.locating&&geo.validPoint(e.detail))this.useOrigin(e.detail,'地图选点')
  },
  mapMoved(e){
    const detail=e.detail||{}
    const cause=e.causedBy||detail.causedBy
    const {markers}=this.data.map
    if((e.type==='end'||detail.type==='end')&&(cause==='drag'||cause==='scale')&&markers.length<geo.sites.length){
      this.setData({'map.markers':geo.expandMarkers(markers)})
    }
  },
  useOrigin(p,originName){
    this.origin={latitude:p.latitude,longitude:p.longitude}
    this.originTime=Date.now()
    const {distances,nearest}=geo.nearby(this.origin)
    this.distances=distances
    this.nearestId=nearest.ids[0]
    this.setData({originName,locationHint:'',
      nearest:geo.siteName(nearest)+' · '+geo.distanceLabel(distances[this.nearestId]),
      map:geo.mapView(this.origin,distances,0,windowWidth)})
    this.pick(this.data.target)
    if(this.data.choosing)this.updateResults()
  },
  nearestStation(){
    if(this.nearestId)this.openSite(this.nearestId)
  },
  markerTap(e){
    const id=Number(e.detail.markerId)
    if(id)this.openSite(id)
  },
  openSite(id){
    const site=geo.stations[id]&&geo.stations[id].site
    if(!site)return
    const choices=[]
    for(const sid of site.ids){
      const {area}=geo.stations[sid]
      if(!choices.some(c=>c.area===area))choices.push({area,sid})
    }
    const open=({area,sid})=>this.openArea(area,site.ids.length===1?sid:0,sid)
    if(choices.length===1)open(choices[0])
    else wx.showActionSheet({itemList:choices.map(c=>c.area.name),success:r=>open(choices[r.tapIndex])})
  },
  startCounts(patch={},force=false){
    this.stopCounts()
    this.counts={}
    this.pullingCounts=force
    const now=Date.now()
    // 搜索页重开先显示仍在有效期内的统计，始终使用后端原采样时间。
    if(force||!this.countCache)this.countCache={}
    for(const name of Object.keys(this.countCache)){
      const info=this.countCache[name]
      if(info.expiresAt>now)this.counts[name]=info
    }
    if(!force&&!demo&&!this.data.more&&this.rows.length&&this.rows.every(r=>fresh(r.at,now))){
      this.counts[this.area.name]=availability(this.area,this.rows,now)
    }
    this.updateResults(patch)
  },
  finishPull(){
    if(this.pullingCounts)wx.stopPullDownRefresh()
    this.pullingCounts=false
  },
  stopCounts(){
    this.finishPull()
    clearTimeout(this.scanTimer)
    clearTimeout(this.countExpiry)
    this.counts=null
  },
  updateResults(patch={}){
    const {query,stars,byStation,favoritesOnly}=Object.assign({},this.data,patch)
    const results=search(query,stars,this.distances,byStation).filter(x=>!favoritesOnly||x.saved)
    const now=Date.now()
    let expiry=Infinity
    for(const row of results){
      if(row.id)continue
      let info=this.counts&&this.counts[row.name]
      if(demo){
        const area=areas.find(a=>a.name===row.name)
        info=availability(area,demoRows(area,this.release),Date.now())
      }
      const expired=info&&info.expiresAt<=now
      row.availability=!info?'查询中…':expired?'已过期':info.text
      row.hasFree=!!(info&&!expired&&info.available)
      if(info&&!expired)expiry=Math.min(expiry,info.expiresAt)
    }
    this.setData(Object.assign({results},patch))
    clearTimeout(this.countExpiry)
    if(!demo&&Number.isFinite(expiry))this.countExpiry=setTimeout(()=>this.updateResults(),expiry-now)
    this.scheduleCounts()
  },
  onPageScroll(){this.scheduleCounts(150)},
  scheduleCounts(delay=80){
    clearTimeout(this.scanTimer)
    if(demo||!this.counts||!this.data.results.some(r=>!r.id))return this.finishPull()
    if(this.scanning)return
    // 等滚动和输入停下后再读取可见行，避免一次查询全校所有插座。
    this.scanTimer=setTimeout(()=>{
      const counts=this.counts
      const height=wx.getWindowInfo().windowHeight
      wx.createSelectorQuery().selectAll('.result').boundingClientRect((rects=[])=>{
        if(!counts||counts!==this.counts||this.scanning)return
        const names=rects.filter(r=>r.bottom>0&&r.top<height&&!Number(r.dataset.id)).map(r=>r.dataset.name)
        const batch=names.filter(n=>!counts[n]||counts[n].pending).slice(0,12)
        if(batch.length)this.loadCounts(batch,counts)
        else this.finishPull()
      }).exec()
    },delay)
  },
  async loadCounts(names,counts){
    this.scanning=true
    const force=this.pullingCounts
    let changed=false
    try{
      const {counts:items}=await request('/counts?keys='+names.map(n=>areaKeys[n]).join(',')+(force?'&refresh=1':''))
      if(counts!==this.counts)return
      if(force&&items.length){
        if(items.every(item=>item.reused))show('30 秒内已查询，已复用结果')
        else if(items.some(item=>item.pending))show('正在更新，结果将陆续显示')
        else show('已刷新可见区域')
      }
      for(const name of names){
        const info=items.find(item=>item.key===areaKeys[name])
        if(!info||!fresh(info.expiresAt-maxAge,Date.now())){
          counts[name]={text:'空位未知',available:0,expiresAt:Date.now()+maxAge}
          changed=true
          continue
        }
        if(!counts[name]||counts[name].text!==info.text||counts[name].pending!==info.pending)changed=true
        counts[name]=info
        if(!info.pending&&!info.missing)this.countCache[name]=info
      }
    }catch{
      for(const name of names)counts[name]={text:'空位未知',available:0,expiresAt:Date.now()+maxAge}
      if(force&&counts===this.counts)show('更新失败，请稍后重试')
      changed=true
    }finally{
      this.scanning=false
      if(counts===this.counts)this.finishPull()
      if(counts===this.counts&&changed)this.updateResults()
      else this.scheduleCounts(200)
    }
  },
  choose(){
    this.startCounts({choosing:true,query:'',favoritesOnly:false,byStation:false})
    if((!this.origin&&!this.triedLocation)||(this.data.originName==='我的位置'&&Date.now()-this.originTime>maxAge))this.locate()
  },
  close(){this.stopCounts();this.setData({choosing:false});this.refresh()},
  filter(e) {
    this.updateResults({query:e.detail.value})
  },
  favorites(){
    this.updateResults({favoritesOnly:!this.data.favoritesOnly})
  },
  switchList(){
    this.updateResults({byStation:!this.data.byStation})
  },
  select(e){
    const {name,id}=e.currentTarget.dataset
    const area=areas.find(a=>a.name===name)
    this.openArea(area,Number(id),Number(id)||(!this.origin?area.stations[0].id:0))
  },
  star(e) {
    const {area,stars}=this.data
    const key=Number(e&&e.currentTarget.dataset.id)||area
    const saved=stars.includes(key)
    const next=saved?stars.filter(x=>x!==key):[key].concat(stars)
    wx.setStorageSync('stars',next)
    this.setData({stars:next,saved:next.includes(area)})
    this.pick(this.data.target)
    show(saved?'已取消收藏':'已收藏，换站时优先显示')
  },
  pick(target) {
    const station=this.area.stations.find(s=>s.id===target)
    const now=Date.now()
    // 即使没有下一次请求，已显示的空位也会按采样时间失效。
    clearTimeout(this.expiry)
    if(!demo&&!this.hidden){
      const ages=this.rows.filter(r=>fresh(r.at,now)).map(r=>now-r.at)
      if(ages.length)this.expiry=setTimeout(()=>{
        this.pick(this.data.target)
        this.autoRefresh()
      },maxAge-Math.max(...ages))
    }
    const summary=summarize(this.area,this.rows,target,now,this.data.stars)
    if(this.distances)for(const card of summary.cards)card.distance=geo.distanceLabel(this.distances[card.id])
    const positionPending=!demo&&!geo.hasLocation(this.area,target)
    this.setData(Object.assign({target,scope:station?station.label+'桩':'整片区域',positionPending},summary))
  },
  autoRefresh(){
    if(!this.hidden&&!this.data.choosing&&!this.data.loading&&!this.data.pending)this.refresh()
  },
  setScope(e){
    const id=Number(e.currentTarget.dataset.id)
    this.pick(id===this.data.target?0:id)
    if(id&&!demo)this.setData({map:geo.mapView(this.origin,this.distances,id,windowWidth)})
  },
  applyWatch(w){
    let notice=''
    if(w && w.state==='active' && w.until<=Date.now()) w={state:'expired'}
    if(w && w.state==='sent'){
      notice=(demo?'模拟提醒 · ':local?'上次本地提醒 · ':'已通知 · ')+w.message
      if(local&&!this.hidden&&wx.getStorageSync('lastAlert')!==w.until){
        wx.setStorageSync('lastAlert',w.until)
        wx.showModal({title:'发现空闲插座',content:w.message+'。状态可能变化，请以现场为准。',showCancel:false})
      }
    }
    if(w && w.state==='failed') notice='微信发送失败，请检查订阅权限后重试'
    if(w && w.state==='expired') notice='上次提醒已到期，可以重新开启'
    if(w && w.state==='sending') notice=local?'正在生成本地提醒':'正在向微信提交提醒'
    const watch=w && w.state==='active'?Object.assign({},w,{end:clock(w.until)}):null
    this.setData({watch,notice})
  },
  async checkWatch(){
    // 只读取本机任务结果，不会请求充电平台。
    if(!this.data.watch||this.hidden||this.checking||this.data.pending||this.data.loading)return
    this.checking=true
    const seq=this.seq
    try{
      const {watch}=await request('/watch')
      if(seq===this.seq&&!this.hidden&&!this.data.pending)this.applyWatch(watch)
    }catch(e){
      if(seq===this.seq)this.setData({error:e.message})
    }finally{this.checking=false}
  },
  async refresh(force=false) {
    if(this.data.pending)return
    if(this.countCache)delete this.countCache[this.area.name]
    const seq=++this.seq
    clearTimeout(this.timer)
    let delay=maxAge
    this.setData({loading:true,error:''})
    try {
      const reply=demo ? {rows:demoRows(this.area,this.release),watch:this.demoWatch} :
        await request('/area?key='+this.area.stations[0].id+(force?'&refresh=1':''))
      if(seq!==this.seq)return
      if(!reply||!Array.isArray(reply.rows))throw new Error('充电站数据格式异常')
      this.setData({more:!!reply.pending})
      if(reply.pending)delay=2000
      this.rows=reply.rows.map(row=>{
        if(row.ports.length)return row
        const old=this.rows.find(r=>r.id===row.id)
        return old?{id:row.id,at:0,ports:old.ports}:row
      })
      if(cloud){
        this.template=reply.template
        this.setData({cloudReady:!!this.template})
      }
      this.applyWatch(reply.watch)
    } catch(e) {
      if(seq!==this.seq)return
      this.rows.forEach(row=>{row.at=0})
      if(cloud)this.setData({cloudReady:false})
      this.setData({error:e.message,more:false})
    } finally {
      if(seq===this.seq){
        this.pick(this.data.target)
        this.setData({loading:false})
        if(!this.hidden&&(!demo||this.data.watch))this.timer=setTimeout(()=>this.autoRefresh(),delay)
      }
    }
  },
  async toggle() {
    if(this.data.pending||this.data.loading)return
    const {watch,target,scope}=this.data
    if(cloud&&!watch&&!this.data.cloudReady)return
    const area=this.area
    this.setData({pending:true})
    try {
      if(!watch && !demo && !local) await consent(cloud?this.template:undefined)
      ++this.seq
      let next=null
      if(demo) {
        if(!watch) next={state:'active',key:area.stations[0].id,target,
          title:area.name+' · '+scope,until:Date.now()+7200000}
        this.demoWatch=next
      } else {
        const body=watch?{cancel:true}:{key:area.stations[0].id,target}
        if(cloud&&!watch)body.template=this.template
        const reply=await request('/watch','POST',body)
        next=reply.watch
      }
      this.applyWatch(next)
      show(watch?'已取消提醒':demo?'已开启模拟提醒':'已开启一次提醒')
    } catch(e) {show(e.message)}
    finally {
      this.setData({pending:false,loading:false})
      if(!demo&&!this.hidden)this.autoRefresh()
    }
  },
  jump() {
    const w=this.data.watch
    if(w)this.openArea(areas.find(a=>a.stations[0].id===w.key),w.target)
  },
  simulate() {
    const w=this.data.watch
    if(!demo||!w)return
    const area=areas.find(a=>a.stations[0].id===w.key)
    const s=area.stations.find(a=>a.id===w.target)||area.stations[0]
    this.demoWatch={state:'sent',message:area.name+' '+s.label+'桩 02 口已空闲'}
    this.openArea(area,w.target)
    this.release={id:s.id,no:2}
    this.refresh()
  }
})
