// 仅核对主楼三个站点，不登录、不轮询、不保存上游响应。
const {inspectStation}=require('../server/providers')
const area=require('../miniprogram/lib/areas').find(a=>a.stations[0].id===74677)
const names={free:'空闲',busy:'占用',fault:'故障',unknown:'未知'}
const codes={1:'free',2:'busy',3:'fault'}
const time=ms=>new Date(ms+8*3600000).toISOString().slice(0,19).replace('T',' ')

async function check(){
  console.log('# 主楼 C 区插座实测（北京时间）\n')
  console.log('| 站点名称 | stationId | 插座编号 | 列表值 | 详情判断 | 对照 | 插座状态 | 查询时间 |')
  console.log('| --- | --- | --- | --- | --- | --- | --- | --- |')
  let same=0,different=0,unknown=0
  for(const id of [74677,74746,74719]){
    const station=area.stations.find(s=>s.id===id)
    const title='清水河校区'+area.name+station.label+'充电桩'
    let ports=[]
    try{ports=await inspectStation(id)}
    catch{console.error(id+' 列表请求失败或编号校验失败')}
    const valid=ports.length===8&&ports.every((p,i)=>p.no===i+1)
    if(!valid)process.exitCode=1
    const serials=new Set([1,2,3,4,5,6,7,8,...ports.map(p=>p.no)])
    for(const no of serials){
      const p=ports.find(port=>port.no===no)
      const {list,detail='unknown',state='unknown',at=Date.now()}=p||{}
      let match
      if(!list||detail==='unknown'){unknown++;match='无法核对'}
      else if(codes[list]===detail){same++;match='一致'}
      else {different++;match='不一致'}
      console.log('| '+[title,id,String(no).padStart(2,'0'),list||'—',names[detail],match,names[state],time(at)].join(' | ')+' |')
    }
  }
  console.log('\n一致 '+same+' 口，不一致 '+different+' 口，无法核对 '+unknown+' 口。查询时间为本机收到结果或确认失败的时间。')
  console.log('\n列表值按 1 空闲候选、2 占用、3 故障解读。详情按记录 ID 为零、正数及错误次数判断。仅两边都确认空闲才计为空闲。结果是一次采样，未经现场核验。')
  if(unknown||different)process.exitCode=1
}
check()
