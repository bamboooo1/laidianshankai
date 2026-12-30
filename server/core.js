const {DatabaseSync}=require('node:sqlite')
const {randomBytes}=require('node:crypto')
const {find,validTarget,displayWatch,report,match,duration}=require('./shared')
const {fresh,maxAge,availability}=require('../miniprogram/lib/model')
// 同一座桩的在途请求和缓存由所有用户共享，失败短暂退避，不沿用过期空位。
function createCore({file=':memory:',reportFile,read,notify,now=Date.now}){
  const db=new DatabaseSync(file)
  db.exec(`
    PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, uid TEXT, expires INTEGER);
    CREATE TABLE IF NOT EXISTS watches(
      uid TEXT PRIMARY KEY, key INTEGER, target INTEGER, state TEXT, until INTEGER, message TEXT);
    UPDATE watches SET state='failed' WHERE state='sending';
  `)
  const query=sql=>db.prepare(sql)
  // 本地联调单独持久化投稿，登录与提醒仍只保存在内存中。
  const reports=reportFile?new DatabaseSync(reportFile):db
  reports.exec(`CREATE TABLE IF NOT EXISTS coordinate_reports(
    station_id INTEGER NOT NULL,latitude REAL NOT NULL,longitude REAL NOT NULL,
    method TEXT NOT NULL,accuracy REAL,day TEXT NOT NULL,
    UNIQUE(station_id,latitude,longitude,method))`)
  function contribute(data){
    const r=report(data,now())
    if(r.error)return r
    reports.prepare(`INSERT OR IGNORE INTO coordinate_reports
      (station_id,latitude,longitude,method,accuracy,day) VALUES(?,?,?,?,?,?)`)
      .run(r.station_id,r.latitude,r.longitude,r.method,r.accuracy,r.day)
    return {pending:true}
  }
  const cache=new Map(),searchCache=new Map()
  function reusable(item,force){
    return item&&(item.pending||item.until>now()&&(!force||now()<item.refreshAt))
  }
  function station(id,force=false,quick=false){
    const full=cache.get(id)
    // 搜索可复用详情。手动更新超过冷却期后，旧详情也不能覆盖新的搜索结果。
    if(quick&&reusable(full,force))return full.promise
    const store=quick?searchCache:cache
    const saved=store.get(id)
    // 只允许手动刷新提前更新成功采样，不绕过在途请求和失败退避。
    if(reusable(saved,force))return saved.promise
    const item={pending:true}
    const start=now()
    if(quick)cache.delete(id)
    else searchCache.delete(id)
    const progress=ports=>{item.partial={id,at:start,ports}}
    item.promise=Promise.resolve().then(()=>read(id,quick,progress))
      .then(ports=>{
        if(!ports.length||!fresh(start,now()))throw Error('expired')
        return {id,at:start,ports}
      }).catch(()=>({id,at:0,ports:[]}))
      .then(row=>{
        item.pending=false
        item.partial=null
        item.until=row.at?start+maxAge:now()+30000
        item.refreshAt=row.at?start+30000:item.until
        return row
      })
    store.set(id,item)
    return item.promise
  }
  function session(uid){
    const token=randomBytes(32).toString('hex')
    query('INSERT INTO sessions VALUES(?,?,?)').run(token,uid,now()+7200000)
    return token
  }
  function auth(token){
    const r=query('SELECT uid FROM sessions WHERE token=? AND expires>?').get(token,now())
    return r && r.uid
  }
  function cleanup(){
    query('DELETE FROM sessions WHERE expires<=?').run(now())
    query("UPDATE watches SET state='expired' WHERE state='active' AND until<=?").run(now())
    query('DELETE FROM watches WHERE until<?').run(now()-86400000)
  }
  function watch(uid){
    const w=query('SELECT key,target,state,until,message FROM watches WHERE uid=?').get(uid)
    return displayWatch(w,now())
  }
  function change(uid,body){
    const prev=watch(uid)
    if(prev && prev.state==='sending')throw Error('正在发送提醒，请稍后刷新')
    if(body.cancel===true){
      query('DELETE FROM watches WHERE uid=?').run(uid)
      return null
    }
    if(prev && prev.state==='active')throw Error('已有提醒，请先取消')
    const {key,target}=body
    if(!validTarget(key,target))throw Error('桩号不属于当前区域')
    query("INSERT OR REPLACE INTO watches VALUES(?,?,?,'active',?,'')").run(uid,key,target,now()+duration)
    return watch(uid)
  }
  async function status(uid,key,force=false){
    // 大区域慢请求不阻塞整屏，已返回的卡片先显示，其余在下一次刷新时命中缓存。
    const rows=find(key).stations.map(s=>({id:s.id,at:0,ports:[]}))
    let timer
    let remaining=rows.length
    const cutoff=new Promise(resolve=>{timer=setTimeout(resolve,4500)})
    const all=Promise.all(rows.map(async(s,i)=>{rows[i]=await station(s.id,force);remaining--}))
    await Promise.race([all,cutoff])
    clearTimeout(timer)
    const time=now()
    return {rows:rows.map(r=>fresh(r.at,time)?r:{id:r.id,at:0,ports:[]}),pending:remaining>0,watch:uid?watch(uid):null}
  }

  async function counts(keys,force=false){
    const started=now()
    const groups=keys.map(key=>({key,area:find(key),rows:[]}))
    const jobs=[]
    // 每组轮流查一座，避免商业街等大区域占满整条队列。
    const max=Math.max(...groups.map(g=>g.area.stations.length))
    for(let i=0;i<max;i++){
      for(const {area,rows} of groups){
        const s=area.stations[i]
        if(s)jobs.push(station(s.id,force,true).then(row=>rows.push(row)))
      }
    }
    let timer
    await Promise.race([Promise.all(jobs),new Promise(resolve=>{timer=setTimeout(resolve,850)})])
    clearTimeout(timer)
    const time=now()
    return {counts:groups.map(({key,area,rows})=>{
      const pending=rows.length<area.stations.length
      if(pending){
        for(const s of area.stations){
          const partial=searchCache.get(s.id)?.partial
          if(partial&&!rows.some(r=>r.id===s.id))rows.push(partial)
        }
      }
      const reused=force&&!pending&&rows.every(row=>row.at>0&&row.at<started)
      return {key,reused,...availability(area,rows,time,pending)}
    })}
  }

  // 取回数据后再次认领同一条记录，避免取消、重新订阅和并发轮询造成误发。
  let running=false
  async function tick(){
    if(running)return
    running=true
    try {
      cleanup()
      const tasks=query("SELECT * FROM watches WHERE state='active'").all()
      for(const w of tasks){
        const a=find(w.key)
        const selected=a.stations.filter(x=>!w.target||x.id===w.target)
        const rows=await Promise.all(selected.map(x=>station(x.id)))
        const hit=match(w,rows,now())
        if(!hit)continue
        const claim=query("UPDATE watches SET state='sending' WHERE uid=? AND state='active' AND until=? AND until>? AND key=? AND target=?")
          .run(w.uid,w.until,now(),w.key,w.target)
        if(!claim.changes)continue
        let state='sent'
        try{await notify(w.uid,hit.info)}
        catch{state='failed'}
        // 网络超时时无法确定下发结果，不自动重发，防止误消耗授权。
        query('UPDATE watches SET state=?,message=? WHERE uid=?').run(state,hit.message,w.uid)
      }
    }finally{running=false}
  }
  function close(){
    if(reports!==db)reports.close()
    db.close()
  }
  return {session,auth,change,watch,status,counts,contribute,tick,close}
}
module.exports={createCore,find}
