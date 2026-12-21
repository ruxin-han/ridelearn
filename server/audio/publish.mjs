import { join } from 'node:path'
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { renderTrack } from './render.mjs'
import { verifyTrack } from './quality.mjs'

export function publishTracks(courses,root,voices=['original','deep'],englishOnly=false) {
  const stats = []
  for (const course of courses) for (const voice of voices) for (const session of ['morning','evening']) {
    if (englishOnly && (course.track!=='english'||session!=='morning')) continue
    const entry = renderTrack(course,session,voice,root)
    const path = join(root,entry.path)
    const quality = verifyTrack(path,course,session)
    stats.push({id:course.id,title:course.title,session,voice,...entry,
      sha256:createHash('sha256').update(readFileSync(path)).digest('hex'), ...quality})
    console.log('Verified',entry.path,Math.round(quality.signal),'seconds with sound, longest pause',Math.ceil(quality.longest))
  }
  if (courses.length) {
    const name = courses[0].remote ? 'remote-' + voices.join('-') : englishOnly ? 'listening' : 'builtin'
    mkdirSync(join(root,'quality'),{recursive:true})
    writeFileSync(join(root,'quality',name+'.json'),JSON.stringify(stats,null,2)+'\n')
  }
  return stats
}
