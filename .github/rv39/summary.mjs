// Parse completely before printing. Only fixed labels, validated counts,
// booleans and the digest of the proof index cross the log boundary.
import fs from 'node:fs'
import {createHash} from 'node:crypto'

function check(ok){if(!ok)throw Error()}
function record(x){check(x!==null&&typeof x==='object'&&!Array.isArray(x));return x}
function array(x){check(Array.isArray(x));return x}
function count(x){check(Number.isSafeInteger(x)&&x>=0);return x}
function string(x){check(typeof x==='string');return x}
const read=name=>fs.readFileSync('proof/'+name,'utf8')
function rows(name){
 const path=name+'.jsonl'
 if(!fs.existsSync('proof/'+path))return []
 const raw=read(path)
 check(raw.endsWith('\n'))
 return raw.slice(0,-1).split('\n').map(line=>record(JSON.parse(line)))
}
const phases=['preflight','host','lab-base','lab-head','build','servers','server-health','order','browser','manual-review-pending']
const stages=['launch','sandbox','shader','case','totals','close']
const steps=[...stages,'context','load','changed','orders','search','detail','back','control']
function fixed(values,input){return values.find(v=>v===string(input))??'other'}
function failure(x){
 check(typeof x.deadline==='boolean')
 if('message' in x)string(x.message)
 const step=string(x.step).split('/')
 const meta={}
 if('line' in x)meta.line=count(x.line)
 if('kind' in x)meta.kind=fixed(['AssertionError','Error','TimeoutError','TypeError'],x.kind)
 return {...meta,stage:fixed(stages,x.stage),step:fixed(steps,step[1]??step[0]),deadline:x.deadline}
}
function collect(){
 const cases=rows('cases'),restored=rows('restoration'),sort=rows('sort')
 const summaries=rows('summary'),env=rows('environment'),fail=rows('failures')
 check(summaries.length===1&&env.length<=1)
 const summary=summaries[0]
 for(const field of ['stage','step','manual'])if(field in summary)string(summary[field])
 const conditions=count(summary.count)
 const errors=array(summary.errors),defects=array(summary.defects)
 for(const x of errors)if(!Array.isArray(x))record(x)
 for(const x of defects)string(record(x).msg)
 const hasShader=fs.existsSync('proof/shaders.json')
 const shader=hasShader?record(record(JSON.parse(read('shaders.json'))).report):{compiled:0,failures:[]}
 const shaderCount=count(shader.compiled)
 const shaderFailures=array(shader.failures)
 for(const x of shaderFailures)record(x)
 const ids=fs.readFileSync('verifier/slugs','utf8').trim().split('\n')
 check(ids.length===50&&new Set(ids).size===50)
 const expected=new Set(),windows=new Set()
 const modes=['1440-light','1440-dark','390-light','390-dark']
 for(const [i,id] of [...ids,'truchet'].entries()){
  for(const mode of i%5===0?modes:[modes[0]]){
   for(const port of id==='truchet'?[4173,4174]:[4173]){
    const key=id+'-'+mode+'-'+port
    expected.add(key)
    if(id==='truchet')for(const order of ['standard','created-asc','created-desc','updated-asc','updated-desc']){
     for(const fraction of [0,.5,1])windows.add(JSON.stringify([key,port,order,fraction]))
    }
   }
  }
 }
 check(expected.size===88&&windows.size===120)
 for(const xs of [cases,restored]){
  const remaining=new Set(expected)
  for(const x of xs)check(remaining.delete(string(x.key)))
 }
 for(const x of sort)check(windows.delete(JSON.stringify([x.key,x.port,x.order,x.fraction])))
 const phase=fixed(phases,read('final-stage.tsv').split('\t')[0])
 const hashes=read('hashes')
 check(hashes.trim().length>0)
 const geometry=defects.filter(x=>x.msg==='inspect existing geometry/styles').map(x=>{
  const mode=['1440-light','1440-dark','390-light','390-dark'].find(m=>x.tag==='truchet-'+m)
  check(mode&&['grid','detail'].includes(x.section))
  const delta=array(x.delta).map(row=>{
   const [i,field,a,b]=array(row)
   check(count(i)<8&&['x','y','w','h','overflow'].includes(field)&&[a,b].every(n=>Number.isSafeInteger(n)&&Math.abs(n)<1000000))
   return [i,field,a,b]
  })
  return {mode,section:x.section,delta}
 })
 const ratios=[...new Set(defects.filter(x=>x.msg==='thumbnail frame contrast'&&'ratio' in x).map(x=>count(x.ratio)))]
 const report={geometry,ratios,
  phase,sandboxRecorded:env.length===1,conditions,caseRecords:count(cases.length),
  restorations:count(restored.length),sampledWindows:count(sort.length),shaderCount,
  shaderFailures:count(shaderFailures.length),errors:count(errors.length),defects:count(defects.length),
  frameContrastFailures:count(defects.filter(x=>x.msg==='thumbnail frame contrast').length),
  defectCounts:['focus','caption','canvas width','control border','control text','heading contrast','horizontal overflow','inspect existing geometry/styles'].map(msg=>count(defects.filter(x=>x.msg===msg).length)),
  failures:fail.map(failure),proofIndex:createHash('sha256').update(hashes).digest('hex'),manual:'PENDING'
 }
 const complete=conditions===84&&windows.size===0&&env.length===1&&shaderCount===564&&
  shaderFailures.length===0&&errors.length===0&&defects.length===0&&fail.length===0&&
  read('exit-code').trim()==='0'&&phase==='manual-review-pending'&&
  cases.length===88&&restored.length===88
 return {report,complete}
}
try{
 const {report,complete}=collect()
 process.stdout.write(JSON.stringify(report)+'\n')
 if(!complete)process.exitCode=1
}catch{
 process.stdout.write('RV39_SUMMARY_INVALID\n')
 process.exitCode=1
}
