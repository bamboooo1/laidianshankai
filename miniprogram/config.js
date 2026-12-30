// 切换模式只改下一行。local 本地监控，demo 离线演示，cloud 微信云开发，wechat 自建服务。
const mode = 'cloud'

const local = mode === 'local'
module.exports = {
  demo: mode === 'demo',
  local,
  cloud: mode === 'cloud',
  env: 'oran-laidian-d7gwy39hb59f24d53',
  base: local ? 'http://127.0.0.1:8788' : '',
  template: ''
}
