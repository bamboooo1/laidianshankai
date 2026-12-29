// 将本项目使用的 WXML 子集预编译为静态演示，复用页面控制器和 WXSS，无后端和密钥。
const fs=require('node:fs')
const path=require('node:path')
const read=file=>fs.readFileSync(path.join(__dirname,'../miniprogram',file),'utf8')
const page='pages/home/index'
const css=read(page+'.wxss').replace(/\bpage\b/g,'body').replace(/\bview\b/g,'div')
  .replace(/(\d+)rpx/g,(_,n)=>Number(n)/20+'rem')
const template=read(page+'.wxml')
const code=['let out=""','with(data){']
const stack=[]
function expr(s) {
  return s.split(/(\{\{.*?\}\})/g).map(v=>v.startsWith('{{')?
    'escapeHtml('+v.slice(2,-2)+')':JSON.stringify(v)).join('+')
}
for(const [part] of template.matchAll(/<[^>]+>|[^<]+/g)){
  if(!part.trim())continue
  if(part.startsWith('</')){
    const end=stack.pop()
    if(!end||end.name!==part.slice(2,-1))throw Error('WXML 标签不匹配 '+part)
    code.push('out+='+JSON.stringify('</'+end.tag+'>')+';'+end.tail)
  } else if(part.startsWith('<')){
    const name=part.match(/^<(\w+)/)[1]
    const tag={view:'div',text:'span',button:'button',input:'input',map:'div'}[name]
    if(!tag)throw Error(name)
    const attrs=Object.fromEntries(Array.from(part.matchAll(/([\w:-]+)="([^"]*)"/g),m=>[m[1],m[2]]))
    let tail=''
    if(attrs['wx:for']){
      code.push('for(const '+(attrs['wx:for-item']||'item')+' of '+attrs['wx:for'].slice(2,-2)+'){')
      tail+='}'
    }
    if(attrs['wx:if']){code.push('if('+attrs['wx:if'].slice(2,-2)+'){');tail+='}'}
    code.push('out+="<'+tag+'";')
    for(let [attr,value] of Object.entries(attrs)){
      if(attr.startsWith('wx:')||attr==='focus')continue
      if(attr==='disabled'){code.push('if('+value.slice(2,-2)+')out+=" disabled";');continue}
      if(attr==='bindtap'||attr==='catchtap')attr='data-tap'
      if(attr==='bindinput')attr='data-input'
      code.push('out+='+JSON.stringify(' '+attr+'="')+'+'+expr(value)+'+String.fromCharCode(34);')
    }
    code.push('out+=">";')
    if(!part.endsWith('/>'))stack.push({name,tag,tail})
    else if(tail)code.push(tail)
  }else code.push('out+='+expr(part.trim())+';')
}
if(stack.length)throw Error('未闭合标签')
code.push('}return out')
const html=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>来电闪开 · 离线体验</title>
<style>${css}
html{font-size:min(2.666667vw,12px);background:#e1e9e6}
body{max-width:450px;margin:0 auto;min-height:100vh}
header{font-size:1.65rem;text-align:center;padding:1.7rem 0 .4rem;font-weight:700;letter-spacing:.06em}
.bottom{max-width:450px;margin:auto}
button,input{font-family:inherit;border:none;background:none;outline-offset:2px}
button{cursor:pointer}
input{min-width:0}
[data-tap]{cursor:pointer;user-select:none}
[data-tap]:active{opacity:.7}
#toast{position:fixed;top:45%;left:50%;transform:translate(-50%,-50%);color:white;background:#142e31ee;border-radius:12px;padding:14px 20px;font-size:14px;z-index:8;pointer-events:none}
#toast:empty{display:none}
</style><body><header>来电闪开</header><main></main><div id="toast"></div>
<script>
const escapeHtml=x=>String(x).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
function render(data){${code.join('\n')}}
const modules={}
function require(id){return modules[id.split('/').pop()]}
function define(name,fn){let m={};fn(m);modules[name]=m.exports}
define("areas",function(module){${read('lib/areas.js')}});
define("points",function(module){${read('lib/points.js')}});
define("geo",function(module){${read('lib/geo.js')}});
define("model",function(module){${read('lib/model.js')}});
modules.config={demo:true,local:false};modules.service={}
let last={},timer,controller
const wx={
  getStorageSync(k){try{return JSON.parse(localStorage.getItem('ldsk.'+k))||last[k]}catch{return last[k]}},
  setStorageSync(k,v){last[k]=v;try{localStorage.setItem('ldsk.'+k,JSON.stringify(v))}catch{}},
  showToast({title}){clearTimeout(timer);document.querySelector('#toast').textContent=title;timer=setTimeout(()=>document.querySelector('#toast').textContent='',1800)}
}
const root=document.querySelector('main')
function Page(p){
  controller=p
  p.setData=patch=>{
    const change='choosing' in patch && patch.choosing!==p.data.choosing
    Object.assign(p.data,patch)
    const markup=render(p.data)
    const field=root.querySelector('input')
    if(field && p.data.choosing && !change && !('query' in patch)){
      const tmp=document.createElement('div');tmp.innerHTML=markup
      tmp.querySelector('.finder').firstElementChild.replaceWith(root.querySelector('.searchrow'))
      root.replaceChildren(tmp.firstElementChild)
    }else root.innerHTML=markup
    if(change)window.scrollTo(0,0)
    if(p.data.choosing)root.querySelector('input').focus()
  }
  p.onLoad({})
}
root.addEventListener('click',e=>{
  const el=e.target.closest('[data-tap]')
  if(el&&!el.disabled)controller[el.dataset.tap]({currentTarget:el})
})
root.addEventListener('input',e=>{
  const field=e.target
  if(!e.isComposing&&field.dataset.input){
    const pos=field.selectionStart
    controller[field.dataset.input]({detail:{value:field.value}})
    root.querySelector('input').setSelectionRange(pos,pos)
  }
})
root.addEventListener('compositionend',e=>e.target.dispatchEvent(new Event('input',{bubbles:true})))
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&controller.data.choosing)controller.close()})
;(function(){${read(page+'.js')}})()
</script></body></html>`
fs.writeFileSync(path.join(__dirname,'../preview.html'),html)
