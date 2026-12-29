const areas = require('./areas')
const geo = require('./geo')
const maxAge = 60000

function fresh(at,now){
  return Number.isSafeInteger(at) && at>0 && at<=now && now-at<maxAge
}

// 支持大小写、全角字符、别名、分散关键词和数字编号。
function normalize(value) {
  return String(value).replace(/[！-～]/g, c => String.fromCharCode(c.charCodeAt(0)-65248))
    .toLowerCase().replace(/[\s·－-]/g,'').replace(/电子科技大学|电子科大|清水河校区|清水河|充电桩|充电站|电站/g,'')
    .replace(/十组团/g,'10组团').replace(/四组团/g,'4组团').replace(/七组团/g,'7组团')
    .replace(/经管楼/g,'经管学院')
}
function search(text, stars, distances=null, byStation=false) {
  const q = normalize(text)
  const list = []
  for (const area of areas) {
    const key = normalize(area.name)
    const byArea = key.includes(q)
    const exact=area.stations.find(s=>String(s.id)===q||!byArea&&key+normalize(s.label)===q)
    const matches = exact?[exact]:area.stations.filter(s => {
      if (byArea) return true
      const full = key + normalize(s.label)
      let pos = 0
      for (const char of q) {
        pos = full.indexOf(char,pos)
        if (pos === -1) return false
        pos++
      }
      return true
    })
    if(!matches.length)continue
    const single=!byArea&&matches.length===1
    if(!single&&!byStation){
      const closest=geo.closestStation(area,distances)
      list.push({key:area.name,name:area.name,saved:stars.includes(area.name),id:0,
        meters:closest?distances[closest.id]:null,
        totalStations:area.stations.length,subtitle:closest?'最近 '+closest.label+'桩':''})
    }
    for(const s of matches){
      if(byStation||single||stars.includes(s.id)){
        list.push({key:s.id,name:area.name,saved:stars.includes(s.id),id:s.id,
          meters:distances&&Number.isFinite(distances[s.id])?distances[s.id]:null,
          subtitle:s.label+'桩 · '+s.id})
      }
    }
  }
  if(distances){
    for(const row of list)row.distance=geo.distanceLabel(row.meters)
    list.sort((a,b)=>(a.meters===null?Infinity:a.meters)-(b.meters===null?Infinity:b.meters))
  }else list.sort((a,b)=>Number(b.saved)-Number(a.saved))
  return list
}

function clock(ms) {
  const t = new Date(ms)
  return [t.getHours(),t.getMinutes()].map(n=>('0'+n).slice(-2)).join(':')
}
function demoRows(area, release) {
  return area.stations.map(({id},idx)=>({
    id, at:Date.now(), ports:Array.from({length:8},(_,i)=>{
      const no = i+1
      const free = release && id === release.id && no === release.no ||
        (idx === 1 && [3,6].includes(no)) || (idx > 2 && (i+idx)%5===0)
      return {no,state:free?'free':(idx===2 && no===7?'fault':'busy')}
    })
  }))
}
function summarize(area, rows, target, now, stars=[]) {
  let free=0, total=0, missing=0, oldest=now, available=0, unconfirmed=0
  const cards = area.stations.map(s=>{
    const row = rows.find(r=>r.id===s.id)
    const valid = row && fresh(row.at,now) && Array.isArray(row.ports) && row.ports.length
    // 失效时只沿用插座编号，不能复用之前的状态。
    const ports = valid ? row.ports : row&&Array.isArray(row.ports)?row.ports.map(p=>({no:p.no,state:'unknown'})):[]
    if (valid) oldest = Math.min(oldest,row.at)
    const confirmed = ports.filter(p=>['free','busy','fault'].includes(p.state)).length
    const uncertain = !valid || confirmed<ports.length
    if (uncertain) missing++
    const count = ports.filter(p=>p.state==='free').length
    // 有空位的组数只计一次，空位数则逐个插座累计。
    if(count)available++
    else if(uncertain)unconfirmed++
    free += count
    total += confirmed
    return {id:s.id,label:s.label,saved:stars.includes(s.id),chosen:target===s.id,ports:ports.map(p=>({
      state:p.state, num:('0'+p.no).slice(-2), desc:({free:'空闲',busy:'使用中',fault:'故障',unknown:'未知'})[p.state]
    })), count, status:count ? count+' 个空闲' : uncertain?'状态未知':'暂无空闲'}
  })
  // 区域键沿用原清单首个站号，仅对界面卡片按实际桩号排序。
  if(cards.every(c=>/^\d+号$/.test(c.label)))cards.sort((a,b)=>parseInt(a.label,10)-parseInt(b.label,10))
  return {cards,free,total,missing,available,unconfirmed,expiresAt:oldest+maxAge,stamp:total?clock(oldest):'--:--'}
}
function availability(area,rows,now,pending=false){
  const {available,free,missing,unconfirmed,expiresAt}=summarize(area,rows,0,now)
  let text='暂无空位'
  if(available){
    if(pending)text=(unconfirmed?'至少 ':'')+available+' 组有空位，统计中…'
    else if(missing)text='已确认 '+available+' 组有 '+free+' 个空位'
    else text='其中 '+available+' 组有 '+free+' 个空位'
  }else if(unconfirmed)text=pending?'查询中…':'空位未知'
  else if(rows.some(r=>r.ports.some(p=>p.listOnly)))text='暂未发现空位'
  return {text,available,free,expiresAt,pending,unconfirmed,missing}
}
module.exports={areas,search,summarize,availability,demoRows,clock,fresh,maxAge,geo}
