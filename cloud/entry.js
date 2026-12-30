const {parseContext}=require('@cloudbase/node-sdk')
const {appid}=require('./identity.json')
const {version}=require('./package.json')
const {api,db}=require('./cloud/runtime')

// 部分运行时已将上下文解析成对象，SDK 的 parseContext 只接受序列化字段。
function identity(context){
  const fields=context?.environment||context?.environ
  if(fields&&typeof fields==='object')return fields
  const parsed=parseContext(context)
  return parsed.environment||parsed.environ||{}
}

// 仅信任当前请求的平台上下文，不从客户端参数或上一次调用取身份。
exports.main=async(event,context)=>{
  let stage='WX_CONTEXT'
  try{
    if(event?.path==='/health'){
      const result=await db('check')
      return {...result,sourceEnabled:process.env.ENABLE_ISSKS==='yes',version}
    }
    const {WX_APPID,WX_OPENID}=identity(context)
    if(!WX_APPID||typeof WX_OPENID!=='string'||!WX_OPENID)return {error:'未获取微信身份，请从关联的小程序打开（WX_ID）'}
    if(WX_APPID!==appid)return {error:'微信应用与云函数不匹配（WX_APP）'}
    stage='API'
    return await api(WX_OPENID,event)
  }catch(e){
    // 只记录固定阶段和错误码，避免把用户标识、密钥及查询内容带入日志。
    const code=[e?.dbStage||stage,e?.dbCode].filter(Boolean).join('/')
    console.error('laidian',code)
    const message=e?.dbStage?'云数据库操作失败':stage==='WX_CONTEXT'?'微信身份解析失败':'云端处理失败'
    return {error:message+'（'+code+'）'}
  }
}
