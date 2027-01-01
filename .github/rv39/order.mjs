import {gridEntries,filterGrid,gridLayout} from './packages/lab/workbench/grid-model.ts';
import {parseRoute,patternHref} from './packages/lab/workbench/routes.ts';
import {PATTERN_LOADERS} from './packages/patterns/dist/loaders.js';
import fs from 'node:fs';
import assert from 'node:assert/strict';
const read=p=>fs.readFileSync(p), readJson=p=>JSON.parse(read(p)), newIds=read('../slugs').toString().trim().split('\n'), results={};
const fetchBuf=async(port,path)=>{const r=await fetch('http://127.0.0.1:'+port+'/'+path,{redirect:"error",signal:AbortSignal.timeout(10000)});assert.equal(r.status,200);return Buffer.from(await r.arrayBuffer())}
import {createHash} from 'node:crypto'
import {PATTERN_SEARCH_METADATA as original} from '../base/packages/patterns/src/search-metadata.ts'
import {patternRegistry} from './packages/patterns/dist/index.js'
// Search generation and registry declaration use different historical orders.
// Each pin hashes UTF-8 slugs separated and terminated by LF, before sorting.
const digest=ids=>createHash('sha256').update(ids.join('\n')+'\n').digest('hex')
const originalIds=original.map(x=>x.id)
assert.equal(originalIds.length,4454)
assert.equal(digest(originalIds),'950fe1980dc64b4bd939d27c52be8a8456719e5737f776fc2270dd215a36ad59','base search metadata order')
assert.equal(newIds.length,50)
assert.equal(new Set([...originalIds,...newIds]).size,4504)
const registered=patternRegistry.map(p=>p.name)
assert.equal(registered.length,4504)
const prefix=registered.slice(0,4454)
assert.equal(digest(prefix),'01b059817b911b935ee2a0898a529cb3d5eb17cbe2b16c047a0700e9d129d0a1','legacy registry order')
assert.deepEqual(registered.slice(4454),newIds,'W01–05 registry suffix')
assert.equal(digest(registered),'d18af3eebe684f71a7cc9f54ab487fd9df412d95b433c4e94a70a82935c9d44a','head registry order')
assert.deepEqual(prefix.toSorted(),originalIds.toSorted(),'legacy membership')
const old=originalIds.toSorted()
const additions=newIds.toSorted()
const dates=readJson('../base/scripts/pattern-dates.json'), dt={...dates.legacy,...dates.registered}
for(const id of newIds)dt[id]=['2027-01-01','2027-01-01']
const headDates=readJson('scripts/pattern-dates.json')
assert.deepEqual({...headDates.legacy,...headDates.registered},dt)
const sites=[];
for(const port of [4174,4173]){
 const main=port===4174, n=main?4454:4504;
 const site=(main?'../base/':'')+'.pattern-lab/site/';
 const c=JSON.parse(await fetchBuf(port,'api/catalog.json'));
 sites.push(c);
 const list=gridEntries(c.library,c.patterns),keys=ar=>ar.map(x=>x.slug);
 const entries=new Map(list.map(x=>[x.slug,x]));
 assert.equal(entries.size,n);assert.equal(c.library.length,n);assert.equal(c.patterns.length,n-4454);
 const filter={query:'',family:'all',kind:'all',changedOnly:false};
 const f=options=>filterGrid(list,{...filter,...options});
 assert.equal(f({kind:'animated'}).length,1034);assert.equal(f({kind:'static'}).length,n-1034);
 assert.deepEqual(keys(f({changedOnly:true})).sort(),main?[]:[...newIds].sort());
 for(const e of list)assert.deepEqual([e.createdDate??null,e.updatedDate??null],dt[e.slug],e.slug);
 const changed=main?[]:additions
 const st=[...changed,...old]
 assert(!c.listError)
 assert.deepEqual(keys(c.library),st.toSorted())
 assert.deepEqual(keys(c.patterns),changed)
 assert.deepEqual(keys(f({changedOnly:true})),changed)
 assert.deepEqual(keys(f({kind:'static'})),[...changed,...original.filter(x=>x.kind==='static').map(x=>x.id).sort()])
 const sort=[];
 for(const order of ['standard','created-asc','created-desc','updated-asc','updated-desc']){
  let expected=[...st];
  if(order!=='standard'){
   const i=order.startsWith('created')?0:1;
   const buckets=Map.groupBy(expected,s=>dt[s][i]);
   const sorted=[...buckets.keys()].filter(Boolean).sort();if(order.endsWith('desc'))sorted.reverse();
   expected=[...sorted.flatMap(d=>buckets.get(d)),...(buckets.get(null)??[])];
  }
  assert.deepEqual(keys(f({order})),expected);fs.writeFileSync("../proof/"+port+"-"+order+".json",JSON.stringify(expected));sort.push(order)
 }
 assert.deepEqual(parseRoute('#/'),{page:'grid'});
 for(const s of newIds){
  if(main){assert(!entries.has(s));continue}
  const e=entries.get(s)
  assert(e&&!e.animated&&e.changed)
  assert.deepEqual(dt[s],['2027-01-01','2027-01-01'])
  for(const query of [s,e.displayName]){
   assert.deepEqual(keys(f({query,kind:'static',family:e.family})),[s])
   assert(!f({query,kind:'animated'}).length)
  }
  const dist=await PATTERN_LOADERS[s]()
  assert.equal(dist.displayName,e.displayName)
  assert.equal(dist.description,c.patterns.find(t=>t.slug===s).description)
 }
}
assert.deepEqual(sites[1].library.filter(e=>!newIds.includes(e.slug)),sites[0].library)
