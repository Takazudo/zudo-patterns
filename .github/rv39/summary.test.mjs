import {spawnSync} from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'rv39-summary-'))
const source=n=>fs.readFileSync(new URL(n,import.meta.url),'utf8')
const write=(name,s)=>fs.writeFileSync(path.join(dir,name),s)
const marker='RV_PRIVATE_'+process.pid
const invalid='RV39_SUMMARY_INVALID\n'
const line=x=>JSON.stringify(x)+'\n'
const list=xs=>xs.map(line).join('')
const passed=[]
function run(name,expected,wrapper=false){
 const child=spawnSync(wrapper?'bash':process.execPath,[wrapper?'tail.sh':'verifier/summary.mjs'],{cwd:dir,encoding:'utf8',timeout:5000})
 assert.equal(child.stderr,'',name)
 assert(!child.stdout.includes(marker),name)
 if(expected==='invalid'){
  assert(child.status>0,name)
  assert.equal(child.stdout,invalid,name)
 }else{
  assert.equal(child.status,expected,name)
  const record=JSON.parse(child.stdout)
  for(const k of ['caseRecords','conditions','restorations','sampledWindows','shaderCount','shaderFailures','errors','defects','frameContrastFailures'])
   assert(Number.isSafeInteger(record[k])&&record[k]>=0,name)
  assert.equal(record.manual,'PENDING')
  if(name==='untrusted-stage')assert.deepEqual(record.failures,[{stage:'other',step:'other',deadline:false}])
 }
 passed.push(name)
}
try{
 fs.mkdirSync(path.join(dir,'verifier'))
 fs.mkdirSync(path.join(dir,'proof'))
 for(const f of ['slugs','summary.mjs'])write('verifier/'+f,source(f))
 const tail=source('hosted.sh').split('summary_code=0\n')
 assert.equal(tail.length,2)
 write('tail.sh','set -euo pipefail\ncode=0\nsummary_code=0\n'+tail[1])
 const ids=source('slugs').trim().split('\n')
 const records=[],windows=[]
 for(const port of [4174,4173])for(const width of [390,1440])for(const theme of ['dark','light']){
  const key='truchet-'+width+'-'+theme+'-'+port
  records.push({key})
  for(const fraction of [1,.5,0])for(const order of ['updated-desc','created-desc','standard','updated-asc','created-asc'])
   windows.push({order,fraction,port,key})
  if(port===4173)ids.forEach((slug,i)=>{
   if(i%5===0||(width===1440&&theme==='light'))records.push({key:slug+'-'+width+'-'+theme+'-4173'})
  })
 }
 const summary={count:84,errors:[],defects:[],stage:'totals',step:'totals'}
 const shader={compiled:564,failures:[]}
 const fixtures={
  'summary.jsonl':line(summary),'shaders.json':line({report:shader}),'cases.jsonl':list(records),
  'restoration.jsonl':list(records),'environment.jsonl':line({status:marker}),'sort.jsonl':list(windows),
  'hashes':marker+'\n','exit-code':'0\n','final-stage.tsv':'manual-review-pending\t0\n'
 }
 for(const [name,v] of Object.entries(fixtures))write('proof/'+name,v)
 function vary(name,file,v,expected='invalid',wrapper=false){
  write('proof/'+file,v)
  run(name,expected,wrapper)
  if(file in fixtures)write('proof/'+file,fixtures[file])
  else fs.unlinkSync(path.join(dir,'proof',file))
 }
 run('complete',0)
 run('wrapper-complete',0,true)
 for(const [name,value] of [['string',marker],['negative',-1],['decimal',1.5],['unsafe',2**53],['object',{value:marker}],['null',null],['bool',true]]){
  vary('count-'+name,'summary.jsonl',line({...summary,count:value}))
  vary('compiled-'+name,'shaders.json',line({report:{...shader,compiled:value}}))
 }
 for(const field of ['errors','defects'])vary('bad-'+field,'summary.jsonl',line({...summary,[field]:{length:marker}}))
 vary('shader-failures','shaders.json',line({report:{...shader,failures:{length:marker}}}))
 vary('shader-cut','shaders.json','{"report":"'+marker)
 for(const field of ['cases','summary','environment','sort','restoration','failures']){
  vary('cut-'+field,field+'.jsonl','{"text":"'+marker+'\n')
  vary('bad-row-'+field,field+'.jsonl',line(marker))
 }
 vary('missing-lf','summary.jsonl',JSON.stringify(summary))
 vary('extra-summary','summary.jsonl',line(summary)+line(summary))
 vary('summary-stage','summary.jsonl',line({...summary,stage:[marker]}))
 vary('bad-stage','failures.jsonl',line({stage:[marker],step:'load',deadline:false}))
 vary('bad-deadline','failures.jsonl',line({stage:'shader',step:'shader',deadline:marker}))
 vary('untrusted-stage','failures.jsonl',line({stage:marker,step:marker,deadline:false,message:marker}),1)
 vary('window-duplicate','sort.jsonl',list([...windows.slice(1),windows[1]]))
 vary('wrong-port','sort.jsonl',list([{...windows[0],port:4173},...windows.slice(1)]))
 vary('wrong-fraction','sort.jsonl',list([{...windows[0],fraction:'1'},...windows.slice(1)]))
 vary('wrong-mode','sort.jsonl',list([{...windows[0],key:marker},...windows.slice(1)]))
 vary('wrong-order','sort.jsonl',list([{...windows[0],order:marker},...windows.slice(1)]))
 vary('missing-window','sort.jsonl',list(windows.slice(1)),1)
 vary('duplicate-case','cases.jsonl',list([...records.slice(1),records[1]]))
 vary('contrast','summary.jsonl',line({...summary,defects:[{msg:'thumbnail frame contrast'}]}),1)
 vary('shader-incomplete','shaders.json',line({report:{...shader,compiled:563}}),1)
 vary('wrapper-cut','summary.jsonl','{"text":"'+marker+'\n','invalid',true)
 write('verifier/summary.mjs','console.error('+JSON.stringify(marker)+');process.exit(2)')
 run('wrapper-stderr','invalid',true)
 assert(fs.readFileSync(path.join(dir,'summary.stderr'),'utf8').includes(marker))
 write('verifier/summary.mjs','throw Error('+JSON.stringify(marker)+')')
 run('wrapper-uncaught','invalid',true)
 console.log(JSON.stringify({node:process.version,synthetic:true,total:passed.length,passed},null,2))
}finally{fs.rmSync(dir,{recursive:true,force:true})}
