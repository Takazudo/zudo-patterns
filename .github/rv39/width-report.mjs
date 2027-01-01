import fs from 'node:fs'
try{
 const {rows,fault,diagnostics}=JSON.parse(fs.readFileSync('proof/widths.json','utf8'))
 if(!Number.isSafeInteger(fault)||fault<0||!Array.isArray(rows)||rows.length>56)throw Error()
 for(const row of rows)if(!Array.isArray(row)||row.length!==16||!row.every(x=>Number.isSafeInteger(x)&&Math.abs(x)<100000))throw Error()
 if(diagnostics.length!==8||diagnostics.some(r=>!Array.isArray(r)||r.length!==8||r.some(n=>!Number.isSafeInteger(n)||Math.abs(n)>10000)))throw Error()
 console.log('::notice::RV112 overflow '+JSON.stringify(diagnostics))
 const seen=new Set(rows.map(r=>r.slice(0,4).join()))
 const sizes=rows.filter(r=>r[2]===1).every(r=>rows.some(b=>b[0]===r[0]&&b[1]===r[1]&&!b[2]&&b[3]===r[3]&&b.slice(12).join()===r.slice(12).join()))
 console.log('::notice::RV112 '+JSON.stringify({count:rows.length,fault,sizes}))
 for(const w of [320,360,390,599,600,601,1440]){
  const group=rows.filter(r=>r[0]===w)
  console.log('::notice::RV112 '+JSON.stringify([w,group.map(r=>r.slice(1,12))]))
  if(group.length!==8)process.exitCode=1
 }
 if(fault||!sizes||seen.size!==56||rows.some(r=>r[2]&&(r[6]<3000||r[7]<3000||r[8]>0||r[9]<0||(r[0]<=600&&r[4]!==200))))process.exitCode=1
}catch{console.log('::notice::RV112 invalid');process.exitCode=1}
