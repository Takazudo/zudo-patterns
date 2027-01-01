export function classify(reason,local,closing){
 if(!local)return 'policy'
 if(reason==='net::ERR_ABORTED')return closing?'teardown':'unexpected-abort'
 if(/TIMED_OUT|TIMEOUT/.test(reason))return 'timeout'
 if(/CONNECTION|ADDRESS|NETWORK|NAME_NOT_RESOLVED/.test(reason))return 'transport'
 if(/BLOCKED|DENIED|CERT/.test(reason))return 'blocked'
 return 'unknown'
}

// Never resume work after a deadline. Closing the only browser interrupts all
// contexts, including a pending shader evaluation. The host bounds native hangs.
export async function timed(ms,op,interrupt){
 let timer,expired,cleanup
 const work=Promise.resolve().then(op)
 const alarm=new Promise((_,reject)=>{
  timer=setTimeout(()=>{
   expired=Object.assign(Error('deadline '+ms),{deadline:true})
   cleanup=Promise.resolve().then(()=>interrupt(expired))
   reject(expired)
  },ms)
 })
 try{return await Promise.race([work,alarm])}
 finally{
  clearTimeout(timer)
  if(expired){
   const hard=setTimeout(()=>process.exit(124),10000)
   await Promise.allSettled([work,cleanup])
   clearTimeout(hard)
   throw expired
  }
 }
}
