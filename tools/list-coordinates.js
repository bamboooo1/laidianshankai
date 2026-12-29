// 只在服务端本机查看待核对的坐标，不向小程序提供投稿列表。
const {DatabaseSync}=require('node:sqlite')
const {existsSync}=require('node:fs')
const {localReportFile}=require('../server/main')
const {stations}=require('../miniprogram/lib/geo')

const file=process.argv.includes('--local')?localReportFile:process.env.DB_PATH||'charge.db'
if(!existsSync(file)){
  console.log('未找到数据库，请检查启动模式和数据库路径。')
}else{
  const db=new DatabaseSync(file,{readOnly:true})
  const rows=db.prepare('SELECT * FROM coordinate_reports ORDER BY day DESC,station_id').all()
  db.close()
  if(!rows.length)console.log('暂无坐标投稿')
  else console.table(rows.map(r=>{
    const {area,station}=stations[r.station_id]
    return {日期:r.day,区域:area.name,桩号:station.label,站号:r.station_id,
      纬度:r.latitude,经度:r.longitude,方式:r.method==='map'?'地图选点':'现场定位',精度米:r.accuracy??'—'}
  }))
}
