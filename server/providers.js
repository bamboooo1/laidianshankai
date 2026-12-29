// 外部依赖只放在本文件。严禁将登录响应、密钥、原始插座详情写入日志。
async function json(url, body) {
  const response=await fetch(url,{
    signal:AbortSignal.timeout(4500),
    redirect:'error',
    ...(body ? {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)} : {})
  })
  if(!response.ok) throw Object.assign(Error('upstream http error'),{status:response.status})
  return response.json()
}

function parseList(rows,id) {
  if(!Array.isArray(rows)||!rows.length||rows.length>64) throw Error('bad list')
  const seen=new Set()
  const refs=new Set()
  return rows.map(row=>{
    const {outletSerialNo:no,outletNo:ref,currentChargingRecordId:code}=row
    if(row.stationId!==id||!Number.isInteger(no)||no<1||no>99||seen.has(no)) throw Error('bad serial')
    if(typeof ref!=='string'||!/^[a-zA-Z0-9_-]+$/.test(ref)||refs.has(ref))throw Error('bad outlet')
    seen.add(no)
    refs.add(ref)
    const list=row.state===1 && [1,2,3].includes(code) ? code : null
    return {no,ref,list}
  }).sort((a,b)=>a.no-b.no)
}
function verify(data,id,ref) {
  const {station,outlet,curTime}=data||{}
  if(station?.iStationId!==id||outlet?.vOutletNo!==ref) return 'unknown'
  if(!Number.isSafeInteger(curTime)||Math.abs(Date.now()-curTime)>30000) return 'unknown'
  if(station.iState!==1||station.hardWareState!==1||outlet.iState!==1)return 'unknown'
  const {iErrorCount:errors,iCurrentChargingRecordId:record}=outlet
  if(!Number.isSafeInteger(errors)||errors<0)return 'unknown'
  // 错误次数阈值是社区经验值，未得到平台确认。
  if(errors>5)return 'fault'
  if(!Number.isSafeInteger(record)||record<0)return 'unknown'
  return record===0?'free':'busy'
}
function limit(n) {
  const queue=[]
  let count=0
  return async fn=>{
    if(count>=n) await new Promise(resolve=>queue.push(resolve))
    else count++
    try{return await fn()}
    finally{if(queue.length)queue.shift()();else count--}
  }
}

const run=limit(4)
const {setTimeout:wait}=require('node:timers/promises')
let pauseUntil=0
function read(path,get=json){
  const queued=Date.now()
  return run(async()=>{
    if(Date.now()-queued>45000)throw Error('排队超时')
    if(Date.now()<pauseUntil)throw Error('上游暂不可用')
    const started=Date.now()
    try{
      const r=await get('https://wemp.issks.com/charge/v1/'+path)
      if(![1,'1'].includes(r.code)||r.success===false)throw Error('upstream rejected')
      return r.data
    }catch(e){
      if([401,403,429].includes(e.status))pauseUntil=Date.now()+300000
      throw e
    }finally{
      // 真实请求占用并发槽至少 350 毫秒，避免快速响应造成突发流量。
      const rest=350-(Date.now()-started)
      if(get===json&&rest>0)await wait(rest)
    }
  })
}
async function readList(id,get){
  return parseList(await read('outlet/station/outlets/'+id,get),id)
}
function readDetail(ref,get){
  return read('charging/outlet/'+ref,get)
}
async function inspectPort(id,{no,ref,list},get){
  let detail='unknown'
  try{detail=verify(await readDetail(ref,get),id,ref)}
  catch{ /* 单口请求失败不影响其他插座。 */ }
  // 列表可能滞后。故障优先，空闲须两边一致，冲突不推送。
  let state=detail
  if(list===3)state='fault'
  else if(detail==='free'&&list!==1)state='unknown'
  return {no,list,detail,state,at:Date.now()}
}
async function inspectStation(id,get=json) {
  const ports=await readList(id,get)
  return Promise.all(ports.map(port=>inspectPort(id,port,get)))
}
// 限制搜索队列同时处理的桩数，避免大量列表请求挤占详情和提醒。
const scan=limit(4)
function source(get=json) {
  return async (id,quick=false,progress)=>{
    if(!quick)return (await inspectStation(id,get)).map(({no,state})=>({no,state}))
    const queued=Date.now()
    const checked=[]
    const remaining=await scan(async()=>{
      if(Date.now()-queued>45000)throw Error('搜索排队超时')
      const ports=await readList(id,get)
      const candidates=ports.filter(p=>p.list===1)
      for(const {no,list} of ports){
        if(list!==1)checked.push({no,state:list===2?'busy':list===3?'fault':'unknown',listOnly:true})
      }
      while(candidates.length){
        const {no,state}=await inspectPort(id,candidates.shift(),get)
        checked.push({no,state})
        if(state==='free')break
      }
      return candidates
    })
    // 先让其他组查到第一个空位，再排队补齐本组，不重复读取已核实的插座。
    if(remaining.length){
      if(progress)progress(checked.slice())
      await scan(async()=>{
        for(const port of remaining){
          if(Date.now()-queued>45000)throw Error('搜索排队超时')
          const {no,state}=await inspectPort(id,port,get)
          checked.push({no,state})
        }
      })
    }
    return checked
  }
}

function wechat(env,get=json) {
  const {WX_APPID:appid,WX_SECRET:secret,WX_TEMPLATE:template}=env
  const fields=[env.WX_AREA_FIELD,env.WX_PORT_FIELD]
  if(!appid||!secret||!template||!fields.every(f=>/^thing[0-9]+$/.test(f))||fields[0]===fields[1])
    throw Error('请配置微信应用、订阅模板和两个不同的 thing 字段，详见 .env.example')
  const root='https://api.weixin.qq.com/'
  let token,until=0
  return {
    async login(code){
      const query=new URLSearchParams({appid,secret,js_code:code,grant_type:'authorization_code'})
      const r=await get(root+'sns/jscode2session?'+query)
      if(!r.openid||r.errcode)throw Error('login failed')
      return r.openid
    },
    async notify(openid,info){
      if(!token||Date.now()>=until){
        const res=await get(root+'cgi-bin/stable_token',{appid,secret,grant_type:'client_credential'})
        if(!res.access_token)throw Error('token failed')
        token=res.access_token
        until=Date.now()+Math.max(0,res.expires_in-300)*1000
      }
      const payload={touser:openid,template_id:template,page:'pages/home/index?id='+info.id,
        miniprogram_state:env.WX_STATE||'trial',data:{
          [fields[0]]:{value:info.area.slice(0,20)},[fields[1]]:{value:info.port.slice(0,20)}
        }}
      const r=await get(root+'cgi-bin/message/subscribe/send?access_token='+encodeURIComponent(token),payload)
      if(r.errcode!==0){until=0;throw Error('push failed')}
    }
  }
}
module.exports={source,parseList,verify,readList,readDetail,inspectStation,wechat}
