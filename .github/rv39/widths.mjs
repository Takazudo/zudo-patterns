import {chromium,pin,subject} from './preflight.mjs'
import {shaders} from './shaders.mjs'
import fs from 'node:fs'
import assert from 'node:assert/strict'
import {resolve} from 'node:path'
const {gridLayout}=await import(resolve('head/packages/lab/workbench/grid-model.ts'))
const slugs=fs.readFileSync('slugs','utf8').trim().split('\n')
const errors=[], defects=[]
const report=(name,v)=>fs.appendFileSync('proof/'+name+'.jsonl',JSON.stringify(v)+'\n')
const file=s=>JSON.parse(fs.readFileSync(s))
import {classify,timed} from './guard.mjs'
let browser,stage='launch',step='launch'
function failure(e){
 const line=Number(e.stack?.match(/\/(?:browser|shaders)\.mjs:(\d+):\d+/)?.[1]??0)
 report('failures',{stage,step,message:e.message,deadline:!!e.deadline,line,kind:e.name})
}
function limit(ms,op){
 return timed(ms,op,async e=>{
  failure(e)
  await browser?.close({reason:e.message})
 })
}
async function launch(){browser=await chromium.launch({channel:pin.channel,headless:false,args:['--enable-automation','--disable-accelerated-2d-canvas','--use-gl=angle','--use-angle=swiftshader'],chromiumSandbox:true,ignoreDefaultArgs:['--enable-unsafe-swiftshader'],timeout:30000})}
let count=0
async function sandbox(){
 assert.equal(browser.version(),pin.browserVersion)
 const page=await browser.newPage()
 try{
  await page.goto('chrome://sandbox/',{timeout:10000})
  const cdp=await browser.newBrowserCDPSession()
  const args=(await cdp.send("Browser.getBrowserCommandLine")).arguments
  assert(!args.some(s=>/^--(no-sandbox|disable-.*sandbox|enable-unsafe-swiftshader|disable-web-security)(=|$)/.test(s)))
  await cdp.detach()
  const status=await page.locator('body').innerText({timeout:5000})
  report('environment',{pin,status,head:subject.head,base:subject.base})
  assert(/adequately sandboxed/i.test(status)&&!/not adequately sandboxed/i.test(status))
  assert(/Seccomp-BPF sandbox\s+Yes/i.test(status))
  assert(/(SUID sandbox|Namespace sandbox|PID namespaces)\s+Yes/i.test(status))
 }finally{await page.close()}
}
async function pixels(c){
 return c.evaluate(async canvas=>{
  const {width:w,height:h}=canvas
  const ctx=canvas.getContext('2d')
  const raw=ctx.getImageData(0,0,w,h).data
  const u=new Uint32Array(raw.buffer)
  if(w<=1||h<=1||!u.some(x=>x!==u[0]))throw Error('flat canvas')
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',raw))).map(x=>x.toString(16).padStart(2,'0')).join('')
 })
}
async function measurements(page,selectors){
 return page.evaluate(sel=>{
  const probe=document.createElement('canvas').getContext('2d',{willReadFrequently:true})
  const lum=(...layers)=>{
   probe.clearRect(0,0,1,1)
   for(const value of layers){
    if(!CSS.supports('color',value))throw Error('unsupported color')
    probe.fillStyle=value
    probe.fillRect(0,0,1,1)
   }
   const pixel=probe.getImageData(0,0,1,1).data
   if(pixel[3]!==255)throw Error('unresolved background')
   return [...pixel.slice(0,3)].reduce((s,v,i)=>{const x=v/255;return s+[.2126,.7152,.0722][i]*(x<=.04045?x/12.92:((x+.055)/1.055)**2.4)},.05)
  }
  const ratio=(a,b)=>{
   const first=lum(bg,b,a),second=lum(bg,b)
   return Math.max(first,second)/Math.min(first,second)
  }
  const token=k=>{
   const probe=document.createElement('span')
   probe.style.color='var(--theme-'+k+')'
   document.body.append(probe)
   const rgb=getComputedStyle(probe).color
   probe.remove()
   return rgb
  }
  const bg=token('bg'),surface=token('surface')
  const result={bg,surface,overflow:document.documentElement.scrollWidth-innerWidth,boxes:{}}
  for(const q of sel){
   const e=document.querySelector(q)
   if(!e)throw Error(q)
   const s=getComputedStyle(e),r=e.getBoundingClientRect()
   let parent=e,back='rgba(0, 0, 0, 0)'
   while(parent&&back==='rgba(0, 0, 0, 0)'){back=getComputedStyle(parent).backgroundColor;parent=parent.parentElement}
   if(back==='rgba(0, 0, 0, 0)')back=bg
   const border=s.borderTopColor
   result.boxes[q]={x:r.x,y:r.y,w:r.width,h:r.height,whiteSpace:s.whiteSpace,
    overflow:e.scrollWidth-e.clientWidth,wrap:s.flexWrap,color:s.color,back,
    text:ratio(s.color,back),border,borderBg:ratio(border,bg),borderSurface:ratio(border,surface),
    outline:s.outline,focus:ratio(s.outlineColor,bg)}
  }
  return result
 },selectors)
}
const widths=[320,360,390,599,600,601,1440]
const rows=[],diagnostics=[]
let fault=0
async function inspect(port,patched,colorScheme){
 const ctx=await browser.newContext({viewport:{width:390,height:844},locale:'en-US',deviceScaleFactor:1,colorScheme,serviceWorkers:'block',acceptDownloads:false})
 const origin='http://127.0.0.1:'+port
 try{
  await ctx.route('**/*',route=>{
   const r=route.request(),u=new URL(r.url())
   if(u.origin!==origin||r.method()!=='GET'){fault++;return route.abort()}
   if(patched&&u.pathname==='/styles.css')return route.fulfill({path:'candidate.css',contentType:'text/css'})
   return route.continue()
  })
  const p=await ctx.newPage()
  p.setDefaultTimeout(15000)
  p.on('pageerror',()=>fault++)
  p.on('response',r=>{if(r.status()>=400)fault++})
  await p.goto(origin+'/#/')
  await p.locator('.grid-cell').first().waitFor()
  assert.equal(await p.getAttribute('html','data-site'),port===4173?subject.head:subject.base)
  await p.locator('#theme-switch input[value='+colorScheme+']').check()
  await p.selectOption('#grid-order','updated-desc')
  await p.fill('#grid-query','truchet')
  const changed=p.locator('#grid-changed')
  assert.equal(await changed.isVisible(),port===4173)
  if(port===4173){
   await changed.check()
   await p.locator('#grid-empty').waitFor()
   await changed.press('Space')
   assert(!await changed.isChecked())
  }
  const card=p.locator('.grid-cell').nth(2)
  for(const width of widths){
   await p.setViewportSize({width,height:width>600?900:844})
   await p.evaluate(()=>scrollTo(0,0))
   await p.waitForTimeout(350)
   await card.waitFor()
   const slug=await card.getAttribute('data-slug')
   await p.locator('.grid-cell[data-slug="'+slug+'"][data-state="drawn"]').waitFor()
   if(width===601){
    const sample=()=>p.evaluate(()=>[document.documentElement.scrollWidth-innerWidth,...['topbar','grid-toolbar','grid-changed-filter'].map(id=>{const x=document.getElementById(id);return x.scrollWidth-x.clientWidth})])
    const full=await sample()
    const short=patched?'PR 112 · 56b401f':port===4173?'PR 109 · 0f7e339':'main · 0f99996'
    await p.evaluate(label=>document.getElementById('environment').textContent=label,short)
    diagnostics.push([...full,...await sample()])
   }
   const pic='.grid-cell[data-slug="'+slug+'"] .grid-picture'
   const m=await measurements(p,[pic,pic+' canvas','#grid-toolbar','#grid-order','#grid-changed-filter'])
   const b=m.boxes,t=b['#grid-toolbar'],o=b['#grid-order'],c=b['#grid-changed-filter']
   const gap=port===4173&&patched&&width<=600?Math.round(c.x-o.x-o.w):0
   const [kind,sort]=await p.evaluate(()=>['grid-kind','grid-order'].map(id=>{
    const e=document.getElementById(id),s=getComputedStyle(e),g=document.createElement('canvas').getContext('2d')
    g.font=s.font
    return Math.floor(e.clientWidth-parseFloat(s.paddingLeft)-parseFloat(s.paddingRight)-g.measureText(e.selectedOptions[0].text).width)
   }))
   await card.focus()
   await p.keyboard.press('Shift+Tab')
   await p.keyboard.press('Tab')
   assert(await card.evaluate(e=>e.matches(':focus-visible')))
   const y=Math.round((await p.locator('#grid-query').boundingBox()).y)
   await pixels(card.locator('canvas'))
   await p.screenshot({path:'proof/web/'+[port,Number(patched),colorScheme,width].join('-')+'.png'})
   rows.push([width,port,Number(patched),Number(colorScheme==='dark'),Math.round(t.h),y,
    Math.round(b[pic].borderBg*1000),Math.round(b[pic].borderSurface*1000),
    Math.max(m.overflow,t.overflow,c.overflow,0),gap,kind,sort,
    ...[b[pic],b[pic+' canvas']].flatMap(x=>[Math.round(x.w*100),Math.round(x.h*100)])])
  }
 }finally{await ctx.close()}
}
try{
 await launch()
 await sandbox()
 for(const dark of ['light','dark'])for(const patched of [false,true])for(const port of [4174,4173])
  await limit(180000,()=>inspect(port,patched,dark))
}finally{
 fs.writeFileSync('proof/widths.json',JSON.stringify({rows,fault,diagnostics}))
 await browser?.close()
}
