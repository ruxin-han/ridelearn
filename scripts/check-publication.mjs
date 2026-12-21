import { readFileSync, statSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { lessons } from '../src/data/curriculum.ts'
import { trackPath } from '../server/audio/render.mjs'
import { checkReport } from '../server/audio/quality.mjs'
import { config } from '../server/config.mjs'

const root = config.publicDir
const json = path => JSON.parse(readFileSync(join(root,path)))
const {courses,activeIds} = json('v1/sync.json')
assert.equal(courses.length,activeIds.length)
assert.equal(new Set(activeIds).size,courses.length)
const reports = readdirSync(join(root,'quality')).filter(f=>f.endsWith('.json'))
  .flatMap(f=>json('quality/'+f))
const paths = new Map(reports.map(r=>[r.path,r]))
const seen = new Set()
for (const course of [...lessons,...courses]) {
  if (course.remote) assert(activeIds.includes(course.id))
  for (const voice of ['deep','original']) for (const session of ['morning','evening']) {
    const path = trackPath(course,session,voice)
    const entry = paths.get(path)
    assert(entry && entry.id===course.id && entry.voice===voice && entry.session===session,path)
    if (course.remote) assert(course[voice==='deep'?'deepAudio':'audio']?.[session]?.endsWith('/'+path),path)
    checkReport(entry,course,session,path)
    const bytes = readFileSync(join(root,path))
    assert.equal(entry.bytes,bytes.length)
    assert.equal(entry.sha256,createHash('sha256').update(bytes).digest('hex'),path)
    assert(!seen.has(path))
    seen.add(path)
  }
}
const files = readdirSync(root,{recursive:true,withFileTypes:true}).filter(e=>e.isFile())
const total = files.reduce((sum,e)=>sum+statSync(join(e.parentPath,e.name)).size,0)
assert(total < 1024**3,'Published site exceeds size limit')
assert.equal(files.filter(e=>e.name.endsWith('.m4a')).length,seen.size,'Unexpected or stale audio')
console.log('Verified',seen.size,'recordings,',total,'bytes')
