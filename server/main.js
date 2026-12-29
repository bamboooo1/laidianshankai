const http=require('node:http')
const path=require('node:path')
const {createCore,find}=require('./core')
const {source,wechat}=require('./providers')

function api(core,login,{local=false}={}){
  const windows=new Map()
  return http.createServer(async (req,res)=>{
    const reply=(status,body)=>{
      res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'})
      res.end(JSON.stringify(body))
    }
    try {
      const url=new URL(req.url,'http://localhost')
      const route=req.method+' '+url.pathname
      if(route==='GET /health')return reply(200,{running:true})
      const ip=req.socket.remoteAddress, minute=Math.floor(Date.now()/60000)
      const r=windows.get(ip)
      const state=r&&r.minute===minute?r:{minute,n:0}
      windows.set(ip,state)
      if(++state.n>120)return reply(429,{error:'请求过于频繁，请稍后再试'})
      if(windows.size>2048)for(const [k,v] of windows)if(v.minute!==minute)windows.delete(k)
      // 本地接口使用白名单，自定义请求头阻止网页表单直接提交。
      if(local && !['GET /area','GET /counts','GET /watch','POST /watch','POST /coordinates'].includes(route))
        return reply(403,{error:'本地模式不支持该操作'})
      if(local && req.method==='POST' && req.headers['x-local-monitor']!=='1')
        return reply(403,{error:'请从微信开发者工具提交'})
      let data={}
      if(req.method==='POST'){
        let s=''
        for await(const chunk of req){s+=chunk;if(s.length>2048)return reply(413,{error:'请求过长'})}
        try{data=JSON.parse(s)}catch{return reply(400,{error:'请求格式不正确'})}
        if(!data||typeof data!=='object')return reply(400,{error:'请求格式不正确'})
      }
      if(route==='POST /login'){
        if(typeof data.code!=='string'||!data.code)return reply(400,{error:'缺少登录码'})
        let uid
        try{uid=await login(data.code)}catch{return reply(401,{error:'微信登录失败，请重新打开小程序'})}
        return reply(200,{token:core.session(uid)})
      }
      const token=/^Bearer ([a-f0-9]{64})$/.exec(req.headers.authorization||'')
      const uid=local?'local':token&&core.auth(token[1])
      if(!uid)return reply(401,{error:'登录已过期'})
      if(route==='POST /coordinates'){
        const result=core.contribute(data)
        return reply(result.error?400:200,result)
      }
      if(local&&route==='GET /watch')return reply(200,{watch:core.watch(uid)})
      if(route==='GET /counts'){
        const keys=(url.searchParams.get('keys')||'').split(',').map(Number)
        if(keys.length>12||new Set(keys).size!==keys.length)return reply(400,{error:'区域列表无效'})
        try{keys.forEach(find)}catch{return reply(400,{error:'区域不存在'})}
        return reply(200,await core.counts(keys,url.searchParams.get('refresh')==='1'))
      }
      if(route==='GET /area'){
        const key=Number(url.searchParams.get('key'))
        try{find(key)}catch{return reply(400,{error:'区域不存在'})}
        return reply(200,await core.status(uid,key,url.searchParams.get('refresh')==='1'))
      }
      if(route==='POST /watch'){
        try{return reply(200,{watch:core.change(uid,data)})}
        catch(e){return reply(409,{error:e.message.startsWith('桩号')||e.message.startsWith('区域')||e.message.startsWith('已有')||e.message.startsWith('正在')?e.message:'无法修改提醒'})}
      }
      reply(404,{error:'地址不存在'})
    }catch{reply(500,{error:'服务暂时不可用'})}
  })
}
const localReportFile=path.join(__dirname,'coordinates.local.db')
if(require.main===module){
  const local=process.argv.includes('--local')
  if(local&&process.env.NODE_ENV!=='development')throw Error('本地联调必须设置 NODE_ENV=development')
  if(!local&&process.env.ENABLE_ISSKS!=='yes')throw Error('未启用站点数据源，请阅读 README')
  const wx=local?null:wechat(process.env)
  const file=local?':memory:':process.env.DB_PATH||'charge.db'
  const notify=local?(_,info)=>console.log('本地提醒',new Date().toLocaleString('zh-CN'),info.area,info.port):wx.notify
  const core=createCore({file,reportFile:local?localReportFile:null,read:source(),notify})
  const port=local?8788:Number(process.env.PORT||8787)
  api(core,wx?.login,{local}).listen(port,'127.0.0.1',()=>console.log((local?'本地监控':'微信认证')+' · 127.0.0.1:'+port))
  setInterval(()=>core.tick().catch(()=>console.error('轮询失败，请检查数据库及配置')),15000)
}
module.exports={api,localReportFile}
