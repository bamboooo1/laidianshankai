const tcb=require('@cloudbase/node-sdk')
const {env}=require('../miniprogram/config')
const {source}=require('../server/providers')
const {createService}=require('./service')

let rdb
async function db(op,p={}){
  let dbStage='DB_CONFIG'
  try{
    if(!rdb){
      if(process.env.TCB_ENV&&process.env.TCB_ENV!==env)throw Error('云环境不匹配')
      const accessKey=process.env.CLOUDBASE_APIKEY
      if(!accessKey)throw Error('未配置服务端密钥')
      rdb=tcb.init({env,accessKey}).rdb()
    }
    dbStage='DB_'+op.toUpperCase()
    const {data,error}=await rdb.rpc('laidian_service',{op,p})
    if(error)throw error
    if(data==null||typeof data!=='object'||Array.isArray(data)!==(op==='take'||op==='poll')){
      throw Object.assign(Error('数据库响应格式异常'),{code:'RPC_FORMAT'})
    }
    return data
  }catch(e){
    const dbCode=/^(?:[A-Z0-9]{5}|PGRST\d{3}|RPC_FORMAT)$/.test(e?.code||'')?e.code:''
    throw Object.assign(Error('云数据库访问失败'),{dbStage,dbCode})
  }
}
const read=process.env.ENABLE_ISSKS==='yes'?source():null
module.exports={db,read,...createService({db,read})}
