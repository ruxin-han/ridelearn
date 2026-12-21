import {sourceExcerpt} from './source.mjs'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { lessonForDay } from './builtin-lessons.mjs'
import { notes } from './paper-notes.mjs'
import * as workshops from './workshops.mjs'
import * as listening from './listening.mjs'
import { cache, frames, keyFor, record } from './speech.mjs'

const dir = join(import.meta.dirname, 'recordings')
const index = join(dir, 'index.json')
const bank = existsSync(index) ? JSON.parse(readFileSync(index)) : {}
const loaded = new Map()
export function clip(text, voice) {
  const key = keyFor(text,voice)
  if (!bank[key]) {
    record(text, voice)
    return readFileSync(join(cache,key + '.aac'))
  }
  const [path,from,bytes] = bank[key]
  if (!loaded.has(path)) loaded.set(path,readFileSync(join(dir,path)))
  const data = loaded.get(path).subarray(from, from + bytes)
  if (data.length !== bytes) throw Error('Incomplete narration bank: ' + path)
  return data
}

// Store the shared takes once. Course order and timing are rebuilt at publication.
export function buildBank() {
  mkdirSync(dir,{recursive:true})
  const groups = {
    lessons: Array.from({length:28}, (_,i)=>Object.values(lessonForDay(i+1))).flat(),
    research: Object.values(notes).flat(), listening: Object.values(listening).flat(),
    coach: Object.values(workshops).flat()
  }
  const next = {}
  for (const voice of ['original','deep']) for (const [name, texts] of Object.entries(groups)) {
    let part = 1, bytes = 0, data = []
    const filename = () => name + '-' + voice + '-' + String(part).padStart(2,'0') + '.aac'
    function flush() {
      writeFileSync(join(dir,filename()),Buffer.concat(data))
      part++
      bytes = 0
      data = []
    }
    for (const text of texts) {
      const key = keyFor(text,voice)
      if (next[key]) continue
      const file = join(cache,key+'.aac')
      if (!existsSync(file)) record(text,voice)
      const content = readFileSync(file)
      frames(content)
      if (bytes + content.length > 820000) flush()
      next[key] = [filename(),bytes,content.length]
      data.push(content)
      bytes += content.length
    }
    if (bytes) flush()
  }
  writeFileSync(index,JSON.stringify(next,null,2)+'\n')
  console.log('Prepared',Object.keys(next).length,'narration clips')
}

// Keep the source reading identical for both narrators. New weekly entries
// are synthesized on demand and do not invalidate existing masters.
export function packSources() {
  const {courses} = JSON.parse(readFileSync(join(import.meta.dirname,'../data/knowledge-snapshot.json')))
  const next = JSON.parse(readFileSync(index))
  let part = 0, bytes = 0, data = []
  const file = () => 'source-' + String(part).padStart(2,'0') + '.aac'
  for (const row of courses.slice(-28)) {
    const c = JSON.parse(row[4])
    if (c.id === 'remote-cbd22365b2951f1d') continue // Indonesian seminar is narrated in translation.
    const text = sourceExcerpt(c)
    if (!text) throw Error('No excerpt: ' + c.id)
    const content = clip(text,'original')
    if (bytes + content.length > 820000) {
      writeFileSync(join(dir,file()),Buffer.concat(data))
      part++
      bytes = 0
      data = []
    }
    next[keyFor(text,'original')] = [file(),bytes,content.length]
    data.push(content)
    bytes += content.length
  }
  if (bytes) writeFileSync(join(dir,file()),Buffer.concat(data))
  writeFileSync(index,JSON.stringify(next,null,2)+'\n')
}
