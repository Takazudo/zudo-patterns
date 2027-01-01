import fs from 'node:fs'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {createRequire} from 'node:module'
const read=f=>fs.readFileSync(f)
const sha=f=>createHash('sha256').update(read(f)).digest('hex')
const json=f=>JSON.parse(read(f))
const pin=json(new URL('pin-plan.json',import.meta.url))
assert.equal(pin.status,'HOSTED_STABLE')
assert.equal(pin.channel,'chrome')
assert.equal(process.platform+'-'+process.arch,pin.platform)
assert.equal(sha(new URL('pnpm-lock.yaml',import.meta.url)),pin.pnpmLockSha256)
const subject=json('subject.json')
assert.equal(subject.head,'0f7e339823480796003dea8969c90e1edf5815da')
assert.equal(subject.base,'0f99996ed52eac8017dabedb8b5d7e00677a8284')
assert.equal(subject.mergeBase,'2d7792d8149d8cdbde4b4585c608678157057e10')
assert.equal(process.getuid()>0,true)
assert.deepEqual(fs.readdirSync('/sys/class/net'),['lo'])
assert.equal(process.version,'v26.15.0')
const pkg=createRequire(import.meta.url).resolve('playwright-core/package.json')
assert.equal(json(pkg).version,pin.playwrightCore)
const host=json('host.json')
assert.match(host.version,/^\d+\.\d+\.\d+\.\d+$/)
assert.equal(sha('/opt/google/chrome/chrome'),host.sha256)
pin.browserVersion=host.version
pin.chromiumSha256=host.sha256
const {chromium}=await import('playwright-core')
export {chromium,pin,subject}
assert.equal(subject.tree,'cc381b6cad8cd3055927efd2e2a9a3baf430cc3e')
assert.equal(sha(new URL('slugs',import.meta.url)),'0701f74c7b5aa1d875e2d579e4148127487f2630619b147f69b445e4ea66bc15')
assert.equal(process.env.HOME,process.cwd()+'/empty-home')
