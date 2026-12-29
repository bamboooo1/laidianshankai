const areas = require('./areas')
const points = require('./points')

const campus = { latitude:30.753, longitude:103.9305 }
const stations = {}
for(const area of areas){
  for(const station of area.stations) stations[station.id]={area,station}
}
const sites = points.map(([latitude,longitude,...ids])=>({latitude,longitude,ids}))
for(const site of sites){
  for(const id of site.ids)stations[id].site=site
}
const missingCount=Object.values(stations).filter(s=>!s.site).length
const maxAccuracy=30
function hasLocation(area,id){
  return area.stations.some(s=>(!id||s.id===id)&&stations[s.id].site)
}

function validPoint(p){
  return !!p && Number.isFinite(p.latitude) && Math.abs(p.latitude)<=90 &&
    Number.isFinite(p.longitude) && Math.abs(p.longitude)<=180
}

// 微信定位与站点统一使用 GCJ-02，计算两点间的球面直线距离（米）。
function meters(a,b){
  const rad=Math.PI/180
  const x=Math.sin((a.latitude-b.latitude)*rad/2)
  const y=Math.sin((a.longitude-b.longitude)*rad/2)
  const h=x*x+Math.cos(a.latitude*rad)*Math.cos(b.latitude*rad)*y*y
  return 12742000*Math.asin(Math.sqrt(Math.min(1,h)))
}
// 范围仅用于拦截明显偏离校区的定位，最终点位仍需人工核实。
function coordinateError(p){
  if(!Number.isInteger(p.stationId)||!stations[p.stationId])return '请选择清单中的充电桩'
  if(!validPoint(p)||meters(campus,p)>2200)return '位置超出清水河校区附近，请在校内重新选点'
  if(p.method==='map')return ''
  if(p.method!=='location')return '请选择有效的定位方式'
  if(!Number.isFinite(p.accuracy)||p.accuracy<=0||p.accuracy>maxAccuracy){
    return '定位精度不足，请重试或在地图上手动选点'
  }
  return ''
}
function distanceLabel(value){
  if(!Number.isFinite(value))return '距离未知'
  if(value<10)return '10 米内'
  return value<1000?Math.round(value)+' 米':(value/1000).toFixed(1)+' 公里'
}
function nearby(origin){
  const distances={}
  let nearest=null
  if(validPoint(origin)){
    for(const site of sites){
      const d=meters(origin,site)
      for(const id of site.ids)distances[id]=d
      if(!nearest||d<distances[nearest.ids[0]])nearest=site
    }
  }
  return {distances,nearest}
}
function closestStation(area,distances){
  if(!distances)return null
  return area.stations.reduce((best,s)=>
    Number.isFinite(distances[s.id])&&(!best||distances[s.id]<distances[best.id])?s:best,null)
}

function siteName(site,id=site.ids[0]){
  const {area,station}=stations[id]
  if(site.ids.length===1)return area.name+(station.label==='未编号'?'':' '+station.label)
  const other=site.ids.some(sid=>stations[sid].area!==area)
  const numbers=site.ids.map(sid=>Number(stations[sid].station.label.replace(/号$/,''))).sort((a,b)=>a-b)
  if(!other&&numbers.every((n,i)=>n===numbers[0]+i)){
    return area.name+' '+numbers[0]+'–'+numbers[numbers.length-1]+'号'
  }
  return area.name+(other?'等':'')+' · '+site.ids.length+'桩'
}

// 按地图实际尺寸换算墨卡托投影的像素跨度，预留图标和底部地图署名的空间。
function frame(group,width,height){
  const lat=group.map(p=>p.latitude),lng=group.map(p=>p.longitude)
  const midLat=(Math.min(...lat)+Math.max(...lat))/2
  const longitude=(Math.min(...lng)+Math.max(...lng))/2
  const cos=Math.cos(midLat*Math.PI/180)
  const dx=Math.max(...lng)-Math.min(...lng)
  const dy=(Math.max(...lat)-Math.min(...lat))/cos
  const span=Math.max(dx/(width-54),dy/(height-110))
  const scale=Math.min(20,Math.floor(Math.log2(360/(256*span))))
  const pixels=256*Math.pow(2,scale)/360
  const latitude=midLat-8*cos/pixels
  const project=p=>({x:width/2+(p.longitude-longitude)*pixels,
    y:height/2-(p.latitude-latitude)*pixels/cos})
  return {latitude,longitude,scale,project}
}

// 仅三个标签，依次尝试上下、左右和偏移位置，选择不遮挡图标和其他名称的组合。
function labelPositions(pins,width,height){
  const options=pins.map(({x,y,title})=>{
    const w=14+title.replace(/[\x00-\x7f]/g,'').length*6+title.length*6,h=26
    const left=a=>Math.max(6,Math.min(width-w-6,a))
    const aboveBelow=a=>[[left(a),Math.max(5,y-h-18)],[left(a),Math.min(height-20-h,y+18)]]
    return [...aboveBelow(x-w/2),[x+18,y-h/2],[x-w-18,y-h/2],
      ...aboveBelow(x-2),...aboveBelow(x-w+2),
      [x+18,y-h],[x-w-18,y-h],[x+18,y],[x-w-18,y]]
      .filter(([a,b])=>a>=5&&a+w<=width-5&&b>=5&&b+h<=height-20)
      .map(([x,y])=>({x,y,w,h}))
  })
  const icons=pins.map(p=>({x:p.x-16,y:p.y-16,w:32,h:32}))
  const apart=(a,b)=>a.x+a.w<=b.x||b.x+b.w<=a.x||a.y+a.h<=b.y||b.y+b.h<=a.y
  function fit(chosen){
    if(chosen.length===pins.length)return chosen
    for(const r of options[chosen.length]){
      if(!chosen.every(b=>apart(r,b))||!icons.every(b=>apart(r,b)))continue
      const result=fit(chosen.concat(r))
      if(result)return result
    }
  }
  return fit([])||options.map(list=>list[0])
}

function mapView(origin,distances,focusId,windowWidth=375){
  const focus=stations[focusId]&&stations[focusId].site
  const ranking=focus||!origin?nearby(focus||campus).distances:distances
  const group=sites.slice().sort((a,b)=>ranking[a.ids[0]]-ranking[b.ids[0]]).slice(0,3)
  const width=windowWidth*686/750,height=Math.max(220,windowWidth*450/750)
  const view=frame(group,width,height)
  const pins=group.map(site=>({...view.project(site),title:siteName(site,site===focus?focusId:site.ids[0])}))
  const positions=labelPositions(pins,width,height)
  const markers=group.map((site,index)=>{
    const active=index===0
    const {x,y,title}=pins[index]
    const label={content:title,anchorX:Math.round(positions[index].x-x),anchorY:Math.round(positions[index].y-y),
      fontSize:12,color:active?'#ffffff':'#065444',bgColor:active?'#114349':'#ffffff',
      padding:4,borderRadius:6,borderWidth:1,borderColor:active?'#114349':'#78b9a8'}
    return {...siteMarker(site,active?30:24,active),label,zIndex:10-index}
  })
  if(origin){
    markers.push({id:0,latitude:origin.latitude,longitude:origin.longitude,
      iconPath:'/assets/origin.png',width:16,height:16,anchor:{x:0.5,y:0.5},zIndex:7})
  }
  return {markers,latitude:view.latitude,longitude:view.longitude,scale:view.scale,
    // 切换点位组时重建原生地图，避免旧的地名残留。
    key:group.map(site=>site.ids[0]).join('-'),
    caption:focus?siteName(focus,focusId)+'附近':'校区中心附近'}
}
function siteMarker(site,size=16,active=false){
  return {id:site.ids[0],latitude:site.latitude,longitude:site.longitude,
    iconPath:active?'/assets/selected.png':'/assets/station.png',
    width:size,height:size,anchor:{x:0.5,y:0.5},zIndex:1}
}
function expandMarkers(markers){
  const others=sites.filter(site=>!markers.some(m=>m.id===site.ids[0]))
  return markers.concat(others.map(site=>siteMarker(site)))
}
module.exports={campus,sites,stations,missingCount,coordinateError,hasLocation,validPoint,meters,distanceLabel,nearby,closestStation,siteName,mapView,expandMarkers}
