const config = require('../config')
let token = ''
let pending
function call(path, method, data) {
  return new Promise((resolve,reject)=>wx.request({
    url:config.base+path, method, data, timeout:18000,
    header:config.local?{'X-Local-Monitor':'1'}:token?{Authorization:'Bearer '+token}:{},
    success:r=>r.statusCode===200 ? resolve(r.data) :
      reject(Object.assign(new Error((r.data && r.data.error)||'请求失败，请稍后重试'),{status:r.statusCode})),
    fail:()=>reject(new Error(config.local?'连接失败，请检查本地 8788 服务':'连接失败，请检查网络或服务域名'))
  }))
}
function login() {
  if (!pending) pending=new Promise((resolve,reject)=>wx.login({
    success:r=>r.code?resolve(r.code):reject(new Error('微信登录失败')),
    fail:()=>reject(new Error('微信登录失败'))
  })).then(code=>call('/login','POST',{code})).then(r=>{token=r.token})
    .finally(()=>{pending=null})
  return pending
}
async function request(path, method='GET', data) {
  if(config.cloud){
    if(!wx.cloud)throw new Error('请更新微信后使用云开发')
    let reply
    try{
      reply=await wx.cloud.callFunction({
        name:'laidian',config:{env:config.env},data:{path,method,body:data||{}}
      })
    }catch{
      throw new Error('云函数调用失败，请检查网络和云环境配置')
    }
    const result=reply&&reply.result
    if(!result||result.error)throw new Error(result&&result.error||'云函数未返回结果')
    return result
  }
  if(config.local){
    if(wx.getAccountInfoSync().miniProgram.envVersion!=='develop'||wx.getDeviceInfo().platform!=='devtools')
      throw new Error('本地联调仅支持微信开发者工具')
    if(!(method==='GET'&&/^\/(area\?key=\d+|counts\?keys=\d+(,\d+){0,11})(&refresh=1)?$/.test(path))&&
       !(path==='/watch'&&['GET','POST'].includes(method))&&
       !(path==='/coordinates'&&method==='POST'))throw new Error('本地仅开放状态、监控和坐标提交')
    return call(path,method,data)
  }
  if (!/^https:\/\//.test(config.base)) throw new Error('请配置 HTTPS 后端地址')
  if (!token) await login()
  try {return await call(path,method,data)}
  catch(e) {
    if (e.status!==401) throw e
    await login()
    return call(path,method,data)
  }
}
function consent(template=config.template) {
  return new Promise((resolve,reject)=>{
    if (!template) return reject(new Error('请先配置微信订阅模板'))
    wx.requestSubscribeMessage({tmplIds:[template],
      success:r=>r[template]==='accept'?resolve():reject(new Error('未授权，未开启提醒')),
      fail:()=>reject(new Error('微信订阅失败，请检查模板和权限'))})
  })
}
module.exports={request,consent}
