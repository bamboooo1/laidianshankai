// 本机运行打包产物与临时 PostgreSQL，禁止访问真实充电平台和微信接口。
const assert=require('node:assert/strict')
const fs=require('node:fs')
const path=require('node:path')
const dir=path.join(__dirname,'../outputs/cloud-check')
const {PGlite}=require(path.join(dir,'node_modules/@electric-sql/pglite'))
const sdk=require(path.join(dir,'node_modules/@cloudbase/node-sdk'))
const {appid}=require(path.join(dir,'function/identity.json'))
const {createService}=require(path.join(dir,'worker/cloud/service'))
const {env}=require('../miniprogram/config')
const schema=fs.readFileSync(path.join(__dirname,'../cloud/setup.sql'),'utf8')

async function check(pg){
  await pg.exec('create role anon; create role authenticated; create role service_role;')
  await pg.exec(schema)
  await pg.exec(schema)
  async function db(op,p={}){
    const {rows}=await pg.query('select public.laidian_service($1,$2::jsonb) r',[op,JSON.stringify(p)])
    return rows[0].r
  }
  for(const role of ['authenticated','anon']){
    await pg.exec('set role '+role)
    await assert.rejects(db('poll'),/permission denied/)
    await assert.rejects(pg.query('select * from laidian.reports'),/permission denied/)
    await pg.exec('reset role')
  }
  await pg.exec('set role service_role')
  console.log('通过：重复建表、客户端权限隔离')
  const reads=[],notifications=[]
  const read=async id=>{reads.push(id);return [{no:1,state:'free'}]}
  const notify=async uid=>notifications.push(uid)
  const {poll}=createService({read,db})
  process.env.TCB_ENV=env
  process.env.CLOUDBASE_APIKEY='test'
  process.env.ENABLE_ISSKS='yes'
  // 仅替换云数据库传输、充电数据源，保留 SDK 解析身份与云函数入口。
  let failOp
  sdk.init=()=>({rdb:()=>({rpc:async(name,{op,p})=>{
    assert.equal(name,'laidian_service')
    if(failOp===op)return {error:{code:'42501',message:'不应传出数据库原始错误'}}
    return {data:await db(op,p)}
  }})})
  require(path.join(dir,'function/server/providers')).source=()=>read
  const {main}=require(path.join(dir,'function/index'))
  const context=uid=>({environment:JSON.stringify({WX_OPENID:uid,WX_APPID:appid})})
  const call=(uid,path,body)=>main({path,body,method:body?'POST':'GET'},context(uid))
  assert.deepEqual(await main({path:'/health'},{}),{ready:true,sourceEnabled:true,version:'0.1.1'})
  assert.ok((await main({path:'/watch',uid:'fake',method:'POST'},{})).error)
  const area='/area?key=74677'
  const event={path:area,method:'GET',WX_APPID:appid,WX_OPENID:'fake'}
  const fields={WX_OPENID:'first',WX_APPID:appid}
  assert.match((await main(event,{})).error,/WX_ID/)
  assert.match((await main(event,{environment:{...fields,WX_APPID:'wrong'}})).error,/WX_APP/)
  failOp='take'
  const errors=[]
  const original=console.error
  try{
    console.error=(...items)=>errors.push(items.join(' '))
    for(const ctx of [context('first'),{environment:fields},{environ:fields},
      {environ:'WX_OPENID=first;WX_APPID='+appid}]){
      const failure=await main(event,ctx)
      assert.equal(failure.error,'云数据库操作失败（DB_TAKE/42501）')
    }
    assert.match((await main(event,{environment:'invalid'})).error,/WX_CONTEXT/)
    assert.deepEqual(errors,[...Array(4).fill('laidian DB_TAKE/42501'),'laidian WX_CONTEXT'])
  }finally{
    failOp=null
    console.error=original
  }
  assert.equal(reads.length,0)
  console.log('通过：字符串和对象上下文、拒绝伪造身份、区分身份解析与缓存错误、日志不含用户信息')
  const target={key:74677,target:74677,template:'demo',uid:'other'}
  assert.ok((await call('first','/watch',target)).error)
  const report={stationId:74677,method:'map',latitude:30.746138,longitude:103.928546}
  assert.ok((await call('first','/coordinates',{...report,latitude:0})).error)
  for(const uid of ['first','second'])assert.ok((await call(uid,'/coordinates',report)).pending)
  assert.equal((await pg.query('select * from laidian.reports')).rows.length,1)
  console.log('通过：部署包、平台身份、无监控时拒订、投稿校验与去重')
  await poll('demo',notify)
  assert.equal(reads.length,0)
  const start=await call('first','/watch',target)
  assert.equal(start.watch.state,'active')
  assert.equal(start.watch.uid,undefined)
  assert.ok((await call('first','/watch',target)).error)
  assert.equal((await call('second','/watch',target)).watch.state,'active')
  await call('second','/watch',{cancel:true})
  await Promise.all([poll('demo',notify),poll('demo',notify)])
  assert.deepEqual(notifications,['first'])
  assert.equal((await main(event,{environment:fields})).watch.state,'sent')
  assert.equal((await call('second',area)).watch,null)
  assert.equal(reads.length,3)
  assert.equal((await call('first','/counts?keys=74677')).counts[0].available,3)
  assert.equal(reads.length,3)
  console.log('通过：无任务不查桩、跨用户缓存、并发只发一次、取消和用户隔离')
  await pg.exec("update laidian.worker set heartbeat=0")
  assert.equal((await call('first',area)).template,null)
  assert.ok((await call('first','/watch',target)).error)
  await poll('demo',notify)
  await call('first','/watch',target)
  await poll('demo',notify)
  assert.equal(notifications.length,1)
  await pg.exec('update laidian.watches set until=1000')
  await poll('demo',notify)
  assert.equal((await call('first',area)).watch,null)
  const counts='/counts?keys=252437'
  let result
  for(let i=0;i<4;i++){
    result=(await call('first',counts)).counts[0]
    if(!result.pending)break
  }
  assert.equal(result.available,19)
  assert.equal(result.pending,false)
  console.log('通过：监控掉线、旧空位不推送、过期清理、商业街分批补齐')
}

const pg=new PGlite()
check(pg).catch(e=>{console.error(e.message,e.where);process.exitCode=1}).finally(()=>pg.close())
