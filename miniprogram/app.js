const config=require('./config')
App({
  onLaunch(){
    if(config.cloud&&wx.cloud)wx.cloud.init({env:config.env})
  }
})
