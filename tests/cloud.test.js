const {test}=require('node:test')
const assert=require('node:assert/strict')
const vm=require('node:vm')
const fs=require('node:fs')
const path=require('node:path')
const {createService}=require('../cloud/service')
const config=require('../miniprogram/config')

test('云开发只在指定环境调用普通云函数，异常不回退到本地、演示或旧 HTTP 服务',async()=>{
  let app,env,call
  const wx={cloud:{
    init(o){env=o.env},
    async callFunction(opts){call=opts;return {result:{rows:[],watch:null}}}
  }}
  const ctx={wx,App(a){app=a},module:{},require:()=>({...config,cloud:true,local:false})}
  for(const file of ['app.js','lib/service.js']){
    vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../miniprogram',file),'utf8'),{...ctx})
  }
  app.onLaunch()
  assert.equal(env,'oran-laidian-d7gwy39hb59f24d53')
  const {request}=ctx.module.exports
  await request('/area?key=74677')
  assert.equal(call.config.env,env)
  assert.equal(call.name,'laidian')
  assert.equal(call.data.method,'GET')
  assert.equal(call.data.path,'/area?key=74677')
  wx.cloud.callFunction=async()=>({result:{error:'无权限'}})
  await assert.rejects(request('/watch','POST',{cancel:true}),/无权限/)
  wx.cloud.callFunction=async()=>{throw Error('断网')}
  await assert.rejects(request('/counts?keys=74677'),/云函数调用失败/)
})

test('云接口只允许清单内的查询，不能伪造身份、触发后台任务或提交错误坐标',async()=>{
  const calls=[]
  const db=async(op,p)=>{calls.push({op,p});return {watch:null}}
  const {api}=createService({db,read:async()=>[]})
  for(const path of ['/poll','/health','/login','/watch?op=claim','/area?key=42','/counts?keys=74677,74677']){
    assert.ok((await api('u',{path,method:'GET'})).error)
  }
  const watch={path:'/watch',method:'POST',body:{key:74677,target:61026,uid:'other',template:'x'}}
  assert.ok((await api('u',watch)).error)
  assert.ok((await api(null,watch)).error)
  assert.ok((await api('u',{path:'/coordinates',method:'POST',body:{stationId:0}})).error)
  assert.equal(calls.length,0)
  watch.body.target=74677
  await api('u',watch)
  assert.equal(calls[0].p.uid,'u')
  assert.equal(calls[0].op,'start')
})

test('云端并发认领失败、旧空位、查询异常都不能发送提醒',async()=>{
  const now=Date.now()
  const tasks=[{uid:'u',ticket:'a',key:74677,target:74677,until:now+7200000}]
  const events=[]
  let response
  const db=async op=>{
    events.push(op)
    if(op==='poll')return tasks.map(w=>({...w}))
    if(op==='take')return [response]
    if(op==='claim')return {claimed:false}
  }
  const {poll}=createService({db,read:async()=>{throw Error('超时')},now:()=>now})
  for(const row of [{id:74677,at:now-1,ports:[{state:'free',no:1}]},
    {id:74677,take:true},{id:74677,at:now,ports:[{state:'free',no:1}]}]){
    response=row
    await poll('template',async()=>events.push('send'))
  }
  assert.equal(events.filter(x=>x==='claim').length,1)
  assert.ok(!events.includes('send'))
  assert.ok(!events.includes('finish'))
})
