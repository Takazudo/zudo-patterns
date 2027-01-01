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
async function orders(page,port,key){
 const grid=page.locator('#grid')
 for(const order of ['standard','created-asc','created-desc','updated-asc','updated-desc']){
  await page.selectOption('#grid-order',order)
  const expected=file('proof/'+port+'-'+order+'.json')
  const layout=gridLayout(await grid.evaluate(e=>e.clientWidth),380)
  for(const fraction of [0,.5,1]){
   await page.evaluate(f=>scrollTo(0,f*(document.documentElement.scrollHeight-innerHeight)),fraction)
   await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true)))))
   const visible=await grid.locator('.grid-cell').evaluateAll(xs=>xs.map(x=>({
    slug:x.dataset.slug,x:x.getBoundingClientRect().left-x.parentElement.getBoundingClientRect().left,
    y:x.getBoundingClientRect().top-x.parentElement.getBoundingClientRect().top,w:x.getBoundingClientRect().width
   })))
   assert(visible.length)
   for(const cell of visible){
    const col=Math.round((cell.x-layout.left)/(layout.cellWidth+14)),row=Math.round(cell.y/layout.rowStep)
    assert(Math.abs(cell.x-layout.left-col*(layout.cellWidth+14))<.2)
    assert(Math.abs(cell.w-layout.cellWidth)<.2&&Math.abs(cell.y-row*(layout.cellWidth*.525+46+14))<1)
    assert.equal(cell.slug,expected[row*layout.columns+col])
   }
   report('sort',{key,port,order,fraction,layout,visible})
  }
 }
 await page.selectOption('#grid-order','standard')
 await page.evaluate(()=>scrollTo(0,0))
}
async function inspect(ctx,port,slug,tag){
 const base=port===4174, site=(base?'base':'head')+'/.pattern-lab/site/'
 const current=base?subject.base:subject.head
 const cat=file(site+'api/catalog.json')
 const meta=cat.library.find(x=>x.slug===slug)
 const info=file(site+'api/patterns/'+slug+'.json')
 const url='http://127.0.0.1:'+port+'/'
 const p=await ctx.newPage()
 const key=tag+'-'+port
 const out='proof/web/'+key+'-'
 const shot=name=>p.screenshot({path:out+name+'.png',fullPage:true,timeout:10000})
 const issue=msg=>defects.push({key,msg})
 const log={key,slug,current,route:'#/patterns/'+slug,effects:{}}
 p.setDefaultTimeout(10000)
 let closing=false
 p.on('requestfailed',r=>{
  const u=new URL(r.url()),reason=r.failure()?.errorText??'unknown'
  const local=r.method()==='GET'&&u.origin===new URL(url).origin
  const category=classify(reason,local,closing)
  const data={key,step,reason,category,type:r.resourceType(),path:local?u.pathname:'external'}
  report('requestfailed',data)
  if(category!=='teardown')errors.push(data)
 })
 step=key+'/load'
 p.on('pageerror',e=>errors.push([key,e.name]))
 p.on('console',m=>{if(m.type()==='error')errors.push([key,'console error'])})
 p.on('response',r=>{if(r.status()>=400)errors.push([key,r.status(),new URL(r.url()).pathname])})
 try{
  await p.goto(url+'#/',{waitUntil:'domcontentloaded'})
  assert.equal(await p.getAttribute('html','data-site'),current)
  assert.deepEqual(await p.evaluate(()=>[navigator.language,devicePixelRatio,innerWidth,innerHeight,matchMedia('(prefers-color-scheme: dark)').matches]),
   ['en-US',1,p.viewportSize().width,p.viewportSize().height,tag.endsWith('-dark')])
  await p.locator('.grid-cell').first().waitFor()
  const theme=tag.endsWith("-dark")?"dark":"light"
  await p.locator("#theme-switch input[value="+theme+"]").check()
  assert.equal(await p.getAttribute("html","data-theme"),theme)
  step=key+'/changed'
  const countText=()=>p.textContent('#grid-count')
  const changed=p.locator('#grid-changed')
  assert.equal(await changed.isVisible(),!base)
  assert.equal(await changed.isChecked(),false)
  assert.equal(await countText(),base?'4454 patterns':'4504 patterns')
  if(!base){
   await changed.check()
   assert(await changed.isChecked())
   log.changed=await countText()
   assert.equal(log.changed,'50 of 4504 patterns')
   for(const id of slug==='truchet'?slugs:[slug]){
    await p.fill('#grid-query',id)
    assert.equal(await countText(),'1 of 4504 patterns')
    assert.equal(await p.locator('.grid-cell').getAttribute('data-slug'),id)
    assert.equal(await p.locator('.grid-tag.changed').count(),1)
   }
   await p.fill('#grid-query','truchet')
   await p.locator('#grid-empty').waitFor()
   log.excluded=await countText()
   assert.equal(log.excluded,'0 of 4504 patterns')
   assert.equal(await p.locator('.grid-cell').count(),0)
   await p.fill('#grid-query','')
   await changed.uncheck()
   assert.equal(await countText(),'4504 patterns')
  }
  step=key+'/orders'
  if(slug==='truchet'){
   await orders(p,port,key)
   if(base)for(const id of slugs){
    await p.fill('#grid-query',id)
    await p.locator('#grid-empty').waitFor()
   }
  }
  step=key+'/search'
  await p.fill('#grid-query','rv39-no-match-xyz')
  await p.locator('#grid-empty').waitFor()
  await p.fill('#grid-query','')
  await p.locator('.grid-cell').first().waitFor()
  await p.selectOption('#grid-kind','static')
  await p.selectOption('#grid-family',meta.family)
  const card=p.locator('.grid-cell[data-slug="'+slug+'"]')
  for(const query of [meta.displayName,slug]){
   await p.fill('#grid-query',query)
   await card.waitFor()
   assert.equal(await card.getAttribute('href'),log.route)
   await p.selectOption('#grid-kind','animated')
   assert.equal(await card.count(),0)
   await p.selectOption('#grid-kind','static')
  }
  await p.locator('.grid-cell[data-slug="'+slug+'"][data-state="drawn"]').waitFor()
  const selection=async()=>({
   query:await p.inputValue('#grid-query'),family:await p.inputValue('#grid-family'),
   kind:await p.inputValue('#grid-kind'),order:await p.inputValue('#grid-order'),
   palette:await p.inputValue('#grid-palette'),seed:await p.inputValue('#grid-seed'),
   changed:await changed.isChecked(),count:await countText(),
   selected:await card.getAttribute('data-slug'),href:await card.getAttribute('href')
  })
  log.before=await selection()
  assert.deepEqual([log.before.query,log.before.family,log.before.kind,log.before.order,log.before.changed,log.before.selected,log.before.href],
   [slug,meta.family,'static','standard',false,slug,log.route])
  log.thumbnail=await pixels(card.locator('canvas'))
  await card.focus()
  await p.keyboard.press('Shift+Tab')
  await p.keyboard.press('Tab')
  assert(await card.evaluate(x=>x.matches(':focus-visible')))
  await shot('grid')
  const cell='.grid-cell[data-slug="'+slug+'"]'
  log.grid=await measurements(p,[cell,cell+' .grid-picture',cell+' canvas',cell+' .grid-name',cell+' .grid-family','#grid-toolbar','#grid-query'])
  assert.equal(log.grid.bg,theme==="dark"?"rgb(36, 38, 41)":"rgb(242, 243, 242)")
  const boxes=log.grid.boxes
  const pic=boxes[cell+' .grid-picture']
  if(pic.borderBg<3||pic.borderSurface<3)defects.push({key,msg:'thumbnail frame contrast',ratio:Math.round(pic.borderBg*1000)})
  if(boxes[cell].focus<3||boxes[cell].outline.includes('none'))issue('focus')
  if(boxes[cell+' .grid-name'].text<4.5||boxes[cell+' .grid-family'].text<4.5)issue('caption')
  if(Math.abs(boxes[cell+' canvas'].w+2-pic.w)>1)issue('canvas width')
  step=key+'/detail'
  if(slug==="truchet")await p.keyboard.press("Enter");else await card.click()
  await p.waitForURL(url+log.route)
  const preview=p.locator('#preview')
  const wait=async n=>{
   await p.waitForFunction(before=>document.querySelector('#render-status').textContent==='Drawn'&&
    Number(document.querySelector('#preview').dataset.pictures)>before,n)
   return pixels(preview)
  }
  const change=async fn=>{
   const n=Number(await preview.getAttribute('data-pictures'))
   await fn()
   return wait(n)
  }
  log.initial=await wait(0)
  assert.equal(await p.textContent('#title'),meta.displayName)
  assert.equal(await p.textContent('#kind'),'Static')
  assert.equal(await p.textContent('#registered'),'Registered')
  const resolvedBefore=await p.textContent('#resolved-json')
  await p.reload()
  const reloaded=await wait(0)
  assert.equal(await p.textContent('#resolved-json'),resolvedBefore)
  assert.equal(reloaded,log.initial)
  assert.equal(await p.getAttribute("html","data-theme"),theme)
  assert.equal(await p.textContent('#title'),meta.displayName)
  const modify=(selector,v)=>change(()=>p.fill(selector,v))
  const preset=v=>change(()=>p.selectOption('#palette-preset',v))
  const button=id=>change(()=>p.click('#'+id))
  if(slug==="truchet")await shot("baseline")
  const seed42=await modify('#seed','42')
  assert.notEqual(seed42,log.initial)
  assert.notEqual(await modify('#seed','137'),seed42)
  assert.notEqual(await modify('#seed','2027'),seed42)
  assert.equal(await modify('#seed','42'),seed42)
  assert.notEqual(await preset('dark'),seed42)
  await preset('two')
  log.fixed=await button('defaults')
  assert.equal(await p.inputValue('#size'),'1200,630')
  await shot('detail')
  await p.screenshot({path:out+"viewport.png",timeout:10000})
  fs.writeFileSync(out+"raw.png",Buffer.from(await preview.evaluate(c=>c.toDataURL().split(",")[1]),"base64"))
  await preview.screenshot({path:out+'canvas.png'})
  log.inputs=JSON.parse(await p.textContent('#resolved-json'))
  assert.equal(log.inputs.seed,"42")
  assert.deepEqual(log.inputs.palette,["#f7f1e5","#23395b"])
  assert.equal(log.inputs.pattern,slug)
  for(const def of info.paramDefs)assert.equal(log.inputs.params[def.key],def.defaultValue)
  log.detail=await measurements(p,['#title','#stage','#preview','.inspector','#params','#seed','#palette-preset','#reset-inputs'])
  assert.equal(log.detail.bg,log.grid.bg)
  if(log.detail.boxes["#seed"].borderSurface<3||log.detail.boxes["#palette-preset"].borderSurface<3)issue("control border")
  if(log.detail.boxes["#seed"].text<4.5||log.detail.boxes["#palette-preset"].text<4.5)issue("control text")
  if(log.detail.boxes['#title'].text<4.5)issue('heading contrast')
  if(log.grid.overflow>0||log.detail.overflow>0)issue('horizontal overflow')
  if(slug!=='truchet')assert.equal(info.paramDefs.length,3)
  else await preset('light')
  for(const def of info.paramDefs){
   step=key+'/control/'+def.key
   const control=p.locator('#param-'+def.key)
   if(def.advanced&&!await control.isVisible())await p.click('#advanced summary')
   const before=Number(await control.inputValue())
   const move=async (value,key)=>{
    const hash=Number(await control.inputValue())===value?await pixels(preview):
     await change(()=>control.press(key))
    assert(Math.abs(Number(await control.inputValue())-value)<1e-7)
    return hash
   }
   const min=await move(def.min,'Home'),max=await move(def.max,'End')
   log.effects[def.key]={before,min,max}
   if(min===max)issue('no effect '+def.key)
   await button('defaults')
  }
  assert.equal(await button('reset-inputs'),log.initial)
  step=key+'/back'
  await p.goBack()
  await p.locator('#grid-page').waitFor()
  assert.equal(new URL(p.url()).hash,'#/')
  await p.locator('.grid-cell[data-slug="'+slug+'"][data-state="drawn"]').waitFor()
  log.after=await selection()
  report('restoration',{key,before:log.before,after:log.after})
  assert.deepEqual(log.after,log.before)
  assert.equal(await pixels(card.locator('canvas')),log.thumbnail)
  report('cases',log)
  return log
 }finally{closing=true;await p.close()}
}
async function runCase(slug,width,height,colorScheme){
 const tag=slug+'-'+width+'-'+colorScheme
 const ctx=await browser.newContext({viewport:{width,height},colorScheme,locale:'en-US',deviceScaleFactor:1,serviceWorkers:'block',acceptDownloads:false})
 try{
  await ctx.route('**/*',route=>{
   const r=route.request(),u=new URL(r.url())
   if(['http://127.0.0.1:4173','http://127.0.0.1:4174'].includes(u.origin)&&r.method()==='GET')return route.continue()
   errors.push([tag,'non-local or non-GET request'])
   return route.abort()
  })
  await ctx.routeWebSocket('**/*',ws=>{errors.push([tag,'socket']);return ws.close()})
  const head=await inspect(ctx,4173,slug,tag)
  if(slug==='truchet'){
   const base=await inspect(ctx,4174,slug,tag)
   for(const k of ['initial','fixed','thumbnail','effects'])assert.deepEqual(head[k],base[k])
   for(const section of ['grid','detail']){
    const canonical=obj=>JSON.stringify(obj,(_,v)=>typeof v==='number'?Math.round(v*100)/100:v)
    if(canonical(head[section])!==canonical(base[section])){
     const delta=[]
     for(const [i,q] of Object.keys(head[section].boxes).entries()){
      const a=base[section].boxes[q],b=head[section].boxes[q]
      for(const field of ['x','y','w','h','overflow']){
       if(canonical(a[field])!==canonical(b[field]))delta.push([i,field,Math.round(a[field]*100),Math.round(b[field]*100)])
      }
     }
     defects.push({tag,section,msg:'inspect existing geometry/styles',delta})
    }
   }
  }
  count++
 }finally{await ctx.close()}
}
try{
 await launch()
 stage=step='sandbox'
 await limit(30000,sandbox)
 stage=step='shader'
 try{await limit(600000,()=>shaders(browser))}
 catch(e){if(e.deadline)throw e;errors.push(['shader',e.message]);failure(e)}
 for(const [i,slug] of [...slugs,'truchet'].entries()){
  const modes=[[1440,900,'light'],[1440,900,'dark'],[390,844,'light'],[390,844,'dark']]
  for(const mode of i%5===0?modes:[modes[0]]){
   stage='case'
   step='context'
   try{await limit(slug==='truchet'?180000:90000,()=>runCase(slug,...mode))}
   catch(e){
    if(e.deadline||!browser.isConnected())throw e
    failure(e)
    errors.push(['case',e.name])
    if(errors.length>=4)throw Error('repeated case failures')
   }
  }
 }
 stage=step='totals'
 assert.equal(count,84)
 if(errors.length||defects.length)throw Error('inspect errors and defects')
}catch(e){
 if(!e.deadline)failure(e)
 process.exitCode=e.deadline?124:1
}finally{
 report('summary',{stage,step,count,errors,defects,manual:'PENDING'})
 stage=step='close'
 try{await limit(10000,()=>browser?.close())}
 catch(e){if(!e.deadline)failure(e);process.exitCode=e.deadline?124:1}
}
