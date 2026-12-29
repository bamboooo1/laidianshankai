const {geo,search}=require('../../lib/model')
const {request}=require('../../lib/service')
const {local,demo}=require('../../config')

function choices(query,onlyMissing){
  const rows=search(query,[],null,true).map(row=>({
    id:row.id,title:row.name+' '+geo.stations[row.id].station.label,
    missing:!geo.stations[row.id].site
  }))
  return onlyMissing?rows.filter(r=>r.missing):rows.sort((a,b)=>Number(b.missing)-Number(a.missing))
}

function marker(point,original){
  return {id:1,latitude:point.latitude,longitude:point.longitude,
    iconPath:original?'/assets/station.png':'/assets/selected.png',width:30,height:30,
    anchor:{x:0.5,y:0.5},callout:{display:'ALWAYS',content:original?'原标记':'待提交位置',
      color:'#ffffff',bgColor:original?'#57706c':'#096754',padding:6,borderRadius:6,fontSize:12}}
}

Page({
  data:{local,demo,query:'',onlyMissing:false,rows:choices('',false),selected:null,
    point:null,markers:[],error:'',locating:false,sending:false,done:false},
  onShow(){this.hidden=false},
  onHide(){
    this.hidden=true
    this.attempt=null
    if(this.data.locating)this.setData({locating:false})
  },
  onUnload(){this.unloaded=true;this.attempt=null},
  filter(e){
    const query=e.detail.value
    this.setData({query,rows:choices(query,this.data.onlyMissing)})
  },
  toggleMissing(){
    const onlyMissing=!this.data.onlyMissing
    this.setData({onlyMissing,rows:choices(this.data.query,onlyMissing)})
  },
  select(e){
    const selected=this.data.rows.find(r=>r.id===Number(e.currentTarget.dataset.id))
    if(!selected)return
    const site=geo.stations[selected.id].site
    const {latitude,longitude}=site||geo.campus
    this.setData({selected,latitude,longitude,scale:site?18:15,
      markers:site?[marker(site,true)]:[],point:null,error:''})
    wx.pageScrollTo({scrollTop:0,duration:0})
  },
  change(){
    if(this.data.sending)return
    this.attempt=null
    this.setData({selected:null,point:null,markers:[],locating:false,error:'',done:false})
    wx.pageScrollTo({scrollTop:0,duration:0})
  },
  tapMap(e){
    if(!this.data.selected||this.data.locating||this.data.sending)return
    this.preview(e.detail,'map')
  },
  preview(p,method){
    const point={stationId:this.data.selected.id,latitude:p.latitude,longitude:p.longitude,method}
    if(method==='location')point.accuracy=p.horizontalAccuracy>0?p.horizontalAccuracy:p.accuracy
    const error=geo.coordinateError(point)
    if(error){
      this.setData({point:null,markers:[],error})
      return
    }
    const latitude=point.latitude.toFixed(6),longitude=point.longitude.toFixed(6)
    point.latitude=Number(latitude)
    point.longitude=Number(longitude)
    const source=method==='map'?'地图选点':'现场定位，精度约 '+Math.ceil(point.accuracy)+' 米'
    this.setData({point,source,coords:latitude+'，'+longitude,error:'',
      latitude:point.latitude,longitude:point.longitude,scale:19,markers:[marker(point,false)]})
  },
  locate(){
    const {selected,locating,sending}=this.data
    if(demo||!selected||locating||sending)return
    const attempt={}
    this.attempt=attempt
    wx.showModal({
      title:'你现在就在这组充电桩旁吗？',
      content:selected.title+'（站号 '+selected.id+'）\n确认后会获取一次高精度定位。你可以先核对落点，再决定是否提交。',
      confirmText:'在桩旁',cancelText:'手动选点',
      success:r=>{
        if(!r.confirm||this.attempt!==attempt||this.hidden)return
        this.setData({locating:true,point:null,markers:[],error:''})
        wx.getLocation({
          type:'gcj02',isHighAccuracy:true,highAccuracyExpireTime:8000,
          success:p=>{if(this.attempt===attempt)this.preview(p,'location')},
          fail:()=>{
            if(this.attempt===attempt)this.setData({error:'未能获取准确位置，可直接点地图选点，或检查微信定位权限后重试。'})
          },
          complete:()=>{if(this.attempt===attempt)this.setData({locating:false})}
        })
      }
    })
  },
  submit(){
    const {point,selected,coords,source,sending}=this.data
    if(!point||sending||demo)return
    this.setData({sending:true,error:''})
    wx.showModal({
      title:'确认提交这个位置？',
      content:selected.title+'（站号 '+selected.id+'）\n'+source+'\n纬度、经度  '+coords+
        (local?'\n仅保存到本机测试库。':'\n核实后，坐标将用于公开的充电桩地图。'),
      confirmText:'确认提交',cancelText:'再检查',
      success:async r=>{
        if(this.unloaded)return
        if(!r.confirm||this.hidden){this.setData({sending:false});return}
        try{
          const result=await request('/coordinates','POST',point)
          if(!result||!result.pending)throw Error('提交未确认，请重试')
          if(!this.unloaded)this.setData({done:true,point:null,markers:[],coords:'',sending:false})
        }catch(e){
          if(!this.unloaded)this.setData({sending:false,error:e.message})
        }
      },
      fail:()=>{if(!this.unloaded)this.setData({sending:false})}
    })
  },
  back(){wx.navigateBack()}
})
