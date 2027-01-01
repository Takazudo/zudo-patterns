import {classify,timed} from './guard.mjs'
import assert from 'node:assert/strict'
for(const [reason,local,closing,label] of [
 ['net::ERR_ABORTED',true,false,'unexpected-abort'],
 ['net::ERR_ABORTED',true,true,'teardown'],
 ['net::ERR_ABORTED',false,true,'policy'],
 ['net::ERR_CONNECTION_REFUSED',true,true,'transport'],
 ['net::ERR_TIMED_OUT',true,false,'timeout'],
 ['net::ERR_BLOCKED_BY_CLIENT',true,false,'blocked'],
 ['unknown',true,false,'unknown']
])assert.equal(classify(reason,local,closing),label)
let stop
const steps=[]
await assert.rejects(timed(10,async()=>{
 try{await new Promise(resolve=>{stop=resolve})}
 finally{steps.push('settled')}
},e=>{assert(e.deadline);steps.push('interrupt');stop()}),{deadline:true})
assert.deepEqual(steps,['interrupt','settled'])
assert.equal(await timed(100,()=>42,()=>assert.fail()),42)
await assert.rejects(timed(100,()=>{throw Error('test')},()=>assert.fail()),/test/)
