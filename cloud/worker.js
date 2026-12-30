const http=require('node:http')
const {poll,read}=require('./runtime')
const {wechat}=require('../server/providers')
const {appid}=require('../identity.json')

if(!read||process.env.WX_APPID!==appid||!process.env.CLOUDBASE_APIKEY)throw Error('请检查监控服务配置')
const {notify}=wechat(process.env)
let lastSuccess=0
// 一轮完成后再调度下一轮，健康检查端口不接收任务。
async function loop(){
  const start=Date.now()
  try{
    await poll(process.env.WX_TEMPLATE,notify)
    lastSuccess=Date.now()
  }catch{console.error('本轮监控未完成，请检查云数据库连接和服务配置')}
  setTimeout(loop,Math.max(5000,60000-(Date.now()-start)))
}
http.createServer((req,res)=>{
  const ready=Date.now()-lastSuccess<150000
  res.writeHead(req.url==='/health'?(ready?200:503):404)
  res.end()
}).listen(Number(process.env.PORT||8080),'0.0.0.0')
loop()
