const {areas,geo,fresh}=require('../miniprogram/lib/model')
const directory=new Map(areas.map(area=>[area.stations[0].id,area]))
function find(key){
  if(!directory.has(key)) throw new Error('区域不存在')
  return directory.get(key)
}

const duration=2*3600000
function validTarget(key,target){
  return directory.has(key)&&(target===0||find(key).stations.some(x=>x.id===target))
}
function displayWatch(w,now){
  if(!w)return null
  const {key,target,until,message}=w
  const state=w.state==='active'&&until<=now?'expired':w.state
  const a=find(key)
  const s=a.stations.find(x=>x.id===target)
  return {key,target,state,until,message,title:a.name+' · '+(s?s.label+'桩':'整片区域')}
}
function report(data,now){
  const error=geo.coordinateError(data)
  if(error)return {error}
  const {stationId,latitude,longitude,method,accuracy}=data
  return {station_id:stationId,latitude:+latitude.toFixed(6),longitude:+longitude.toFixed(6),method,
    accuracy:method==='location'?Math.ceil(accuracy):null,day:new Date(now+8*3600000).toISOString().slice(0,10)}
}
// 只接受订阅后新采集且未过期的完整采样。
function match(w,rows,now){
  if(w.until<=now)return null
  const a=find(w.key)
  for(const row of rows){
    if(!fresh(row.at,now)||row.at<w.until-duration||w.target&&row.id!==w.target)continue
    const s=a.stations.find(x=>x.id===row.id)
    const socket=row.ports.find(p=>p.state==='free')
    if(!s||!socket)continue
    const port=s.label+'桩 '+('0'+socket.no).slice(-2)+'口空闲'
    const time=new Date(row.at+8*3600000).toISOString().slice(11,16)
    return {at:row.at,info:{area:a.name,port,id:row.id},message:a.name+' '+port+' · '+time}
  }
  return null
}
module.exports={find,validTarget,displayWatch,report,match,duration}
