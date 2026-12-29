// 每站只查一次列表、抽查一口详情，不记录插座标识或充电记录。
const {setTimeout:wait}=require('node:timers/promises')
const areas=require('../miniprogram/lib/areas')
const {readList,readDetail,verify}=require('../server/providers')

async function check(){
  const labels={free:'空闲',busy:'占用',fault:'疑似故障',unknown:'未知'}
  const time=()=>new Date(Date.now()+8*3600000).toISOString().slice(0,19).replace('T',' ')
  console.log('# 清水河校区站点核对记录\n')
  console.log('时间为北京时间。每站按序号抽查一口，优先核对空闲候选。详情状态仅代表抽样口，不能用于推断整站空闲数。\n')
  console.log('| 区域 | 桩号 | 站号 | 插座数 | 序号 | 详情站名 | 抽样口 | 列表 | 详情 | 查询时间 |')
  console.log('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |')
  let count=0,failed=0,valid=0,matched=0,total=0
  for(const area of areas){
    for(const {id,label} of area.stations){
      let ports,serials='—',name='—',sample,status='未知',stop=false
      try{
        await wait(800)
        ports=await readList(id)
        total+=ports.length
        valid++
        serials=ports.every((p,i)=>p.no===i+1)?'1–'+ports.length:ports.map(p=>p.no).join('、')
        sample=ports.find(p=>p.list===1)||ports[0]
        await wait(800)
        const data=await readDetail(sample.ref)
        if(data?.station?.iStationId===id&&data.outlet?.vOutletNo===sample.ref){
          matched++
          name=String(data.station.vStationName||'—').replace(/[|\r\n]/g,' ')
          status=labels[verify(data,id,sample.ref)]
        }else status='映射不符'
        failed=0
      }catch(e){
        status=ports?'详情失败':'列表失败'
        stop=[401,403,429].includes(e.status)||++failed>=3
      }
      console.log('| '+[area.name,label,id,ports?.length||'—',serials,name,sample?.no||'—',sample?.list||'—',status,time()].join(' | ')+' |')
      count++
      if(stop){console.error('访问受限或连续失败，已停止');process.exitCode=1;break}
    }
    if(process.exitCode)break
    console.error('已核对 '+count+' 站')
    await wait(1500)
  }
  console.log('\n共检查 '+count+' 站，列表有效 '+valid+' 站，合计 '+total+' 个插座，抽查详情站号和插座标识匹配 '+matched+' 站。')
  if(matched!==count)process.exitCode=1
}
check()
