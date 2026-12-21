import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { lessons } from '../../src/data/curriculum.ts'
import { guide } from './guided.mjs'
import { checkReport } from './quality.mjs'
import { sourceExcerpt } from './source.mjs'
import { lessonForDay } from './builtin-lessons.mjs'
import { frames } from './speech.mjs'

const snapshot = JSON.parse(readFileSync(new URL('../data/knowledge-snapshot.json', import.meta.url)))
const courses = snapshot.courses.slice(-28).map(row=>JSON.parse(row[4]))
test('every published lesson has a complete script, practice and feedback',()=>{
  const words = lessons.flatMap(l=>Object.values(lessonForDay(l.day)))
  assert.equal(new Set(words).size,168)
  for (const course of [...lessons,...courses]) for (const session of ['morning','evening']) {
    const plan = guide(course,session,'deep')
    assert.equal(plan[0].start,0)
    assert.equal(plan.at(-1).end,1800)
    assert(plan.every((p,i)=>p.start===(plan[i-1]?.end??0)&&p.items.every(Boolean)))
    const all = plan.flatMap(s=>s.items)
    assert(all.length>=35)
    assert(all.filter(i=>i.response).length>=5)
    if(course.remote) assert(all.some(i=>i.text===sourceExcerpt(course) || typeof i==='string' && i.includes('研讨课')))
    if(course.track==='english' && session==='morning' && !course.remote) {
      assert.deepEqual(all.filter(i=>typeof i.at==='number').map(i=>i.at),[6,126,246])
      assert.equal(new Set(all.map(i=>i.sentence).filter(i=>i!=null)).size,13)
    }
  }
})
test('old silent lectures, late starts, long gaps and truncated AAC cannot pass a release',()=>{
  const good={signal:1150,lead:[0.1,0.1,0.1,0.1],longest:30,parts:[70,740,220,120]}
  checkReport(good,lessons[1],'morning')
  for (const change of [{signal:140},{lead:[0,0,0,2]},{longest:33},{parts:[90,65,230,140]}]) {
    assert.throws(()=>checkReport({...good,...change},lessons[1],'morning'))
  }
  assert.throws(()=>frames(Buffer.from([255,241,92,0])))
})
test('incomplete source endings are never read as words or findings',()=>{
  assert.equal(sourceExcerpt({summary:'The score is 3.5 today. We did not fin'}),'The score is 3.5 today.')
  assert.equal(sourceExcerpt({summary:'第一句。第二句断'}),'第一句。')
})
