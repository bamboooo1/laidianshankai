const {randomUUID}=require('node:crypto')
const {availability,fresh}=require('../miniprogram/lib/model')
const {find,validTarget,report,displayWatch,match}=require('../server/shared')

// 区域交替取桩，大区域不会挡住后面所有搜索结果。
function ordered(groups){
  const ids=[]
  for(let i=0;groups.some(g=>g.stations[i]);i++){
    for(const g of groups)if(g.stations[i])ids.push(g.stations[i].id)
  }
  return ids
}

function createService({db,read,now=Date.now}){
  // 整批等待读取和写入完成，避免无服务器环境在函数返回后冻结尚未完成的请求。
  async function sample(ids,quick=false,force=false){
    const lease=randomUUID()
    const cached=await db('take',{ids,quick,force,lease})
    const jobs=cached.filter(r=>r.take)
    const fetched=await Promise.all(jobs.map(async({id})=>{
      const at=now()
      try{
        const ports=await read(id,quick)
        if(ports.length&&fresh(at,now()))return {id,at,ports}
      }catch{ /* 失败只写入未知状态，等退避结束后再采样。 */ }
      return {id,at:0,ports:[]}
    }))
    if(fetched.length)await db('save',{rows:fetched,lease,quick})
    const rows=new Map()
    for(const row of cached.filter(r=>!r.take).concat(fetched)){
      rows.set(row.id,fresh(row.at,now())?row:{id:row.id,at:0,ports:[]})
    }
    return rows
  }

  async function api(uid,{method,path,body={}}){
    if(!uid)return {error:'请从已关联的微信小程序打开'}
    if(typeof path!=='string'||path.length>200||!body||typeof body!=='object')return {error:'请求格式无效'}
    if(method==='POST'&&path==='/coordinates'){
      const data=report(body,now())
      return data.error?data:db('report',data)
    }
    if(method==='POST'&&path==='/watch'){
      if(body.cancel===true)return db('cancel',{uid})
      const {key,target,template}=body
      if(!validTarget(key,target))return {error:'请选择有效的区域和桩号'}
      if(!read||!template)return {error:'提醒服务暂不可用'}
      const r=await db('start',{uid,key,target,template,ticket:randomUUID()})
      return r.error?r:{watch:displayWatch(r.watch,now())}
    }
    const query=method==='GET'&&/^\/(area\?key|counts\?keys)=(\d+(?:,\d+){0,11})(&refresh=1)?$/.exec(path)
    if(!query)return {error:'请求路径无效'}
    const quick=query[1]==='counts?keys'
    const keys=query[2].split(',').map(Number)
    if(new Set(keys).size!==keys.length||!quick&&keys.length!==1)return {error:'区域列表无效'}
    let groups
    try{groups=keys.map(find)}catch{return {error:'区域不存在'}}
    if(!read)return {error:'云端尚未启用充电数据源'}
    const started=now(),force=!!query[3]
    const ids=ordered(groups)
    const rows=await sample(ids,quick,force)
    if(quick){
      const time=now()
      return {counts:groups.map(({stations},i)=>{
        const list=stations.map(s=>rows.get(s.id)).filter(Boolean)
        const pending=list.length<stations.length
        const reused=force&&!pending&&list.every(r=>r.at>0&&r.at<started)
        return {key:keys[i],reused,...availability(groups[i],list,time,pending)}
      })}
    }
    const {watch,template}=await db('watch',{uid})
    return {rows:ids.map(id=>rows.get(id)||{id,at:0,ports:[]}),pending:rows.size<ids.length,
      watch:displayWatch(watch,now()),template}
  }

  // 仅由独立的提醒进程调用，小程序无法触发轮询或指定收件人。
  async function poll(template,notify){
    const tasks=await db('poll',{template})
    const remaining=new Set()
    for(const w of tasks){
      for(const s of find(w.key).stations)if(!w.target||s.id===w.target)remaining.add(s.id)
    }
    while(remaining.size){
      if(tasks.every(w=>w.done||w.until<=now()))break
      const batch=Array.from(remaining).slice(0,4)
      batch.forEach(id=>remaining.delete(id))
      const rows=Array.from((await sample(batch)).values())
      for(const w of tasks){
        if(w.done)continue
        const hit=match(w,rows,now())
        if(!hit)continue
        const ticket=w.ticket
        w.done=true
        const result=await db('claim',{ticket,at:hit.at})
        if(result.claimed!==true)continue
        let state='sent'
        try{await notify(w.uid,hit.info)}catch{state='failed'}
        await db('finish',{ticket,state,message:hit.message})
      }
    }
  }
  return {api,poll}
}
module.exports={createService}
