// 切换模式只改下一行。local 本地监控，demo 离线演示，wechat 微信登录。
const mode = 'local'

const local = mode === 'local'
module.exports = {
  demo: mode === 'demo',
  local,
  base: local ? 'http://127.0.0.1:8788' : '',
  template: ''
}
