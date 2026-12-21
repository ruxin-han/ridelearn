import { execFileSync } from 'node:child_process'
import { mkdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { builtinAudioPlan, builtinTrackPath } from '../../src/data/builtinAudioPlan.ts'
import { frames, encode, ffmpeg, frameTime, rate, keyFor } from './speech.mjs'
import { clip } from './bank.mjs'
import { guide } from './guided.mjs'
import { deepPath } from './deep.mjs'

// Align to absolute AAC frame indices, never to accumulated rounded durations.
// Source speech is encoded only once, including across the morning/evening pair.
const toFrame = seconds => Math.round(seconds / frameTime)
const cached = new Map()
const sentences = builtinAudioPlan(1,'morning').filter(c => c.excerpt && c.at < 1200 && c.at % 60 === 0)
const packet = () => frames(encode(['-f','lavfi','-i','anullsrc=r=22050:cl=mono','-t','0.3']))[2]
let silence
function audio(item, voice) {
  if (typeof item === 'string') item = {text:item}
  const {path,at,sentence,text} = item
  const key = path ? JSON.stringify([path, at, sentence]) : keyFor(text,item.voice ?? voice)
  if (!cached.has(key)) {
    let data
    if (path) {
      const args = ['-i',join('src',path)]
      if (sentence != null) {
        const cut = sentences[sentence].excerpt
        args.push('-af','aresample=22050,atrim=start='+cut.start+':end='+cut.end+',asetpts=PTS-STARTPTS')
      }
      if (at != null) {
        // Preserve sub-frame alignment of all three original English passages.
        const samples = Math.round(at * rate) % 1024
        args.push('-af','aresample=22050,adelay='+samples+'S:all=1')
      }
      data = encode(args, path.endsWith('/english.m4a') ? '40k' : '24k')
    } else data = clip(text,item.voice ?? voice)
    cached.set(key, frames(data))
  }
  return cached.get(key)
}

export function compose(course, session, voice) {
  const plan = guide(course,session,voice)
  const packets = []
  const cues = []
  silence ??= packet()
  const pad = target => {
    if (packets.length > target) throw Error('Overlapping cues at '+target*frameTime)
    while (packets.length < target) packets.push(silence)
  }
  for (const {start,end,items} of plan) {
    const pieces = items.map(item => audio(item,voice))
    const first = typeof items[0].at !== 'number' ? toFrame(start) : Math.floor(start / frameTime) - 1
    const last = end === 6 || end === 126 || end === 246 ? Math.floor(end / frameTime) - 1 : toFrame(end)
    pad(first)
    const spare = last-first-pieces.reduce((sum,p)=>sum+p.length,0)
    if (spare < 0) throw Error('Content overflow '+course.id+' '+session+' '+voice+' '+start+' by '+(-spare*frameTime))
    // Reserve thinking time after prompts, shorter breaths between explanations.
    const weights = items.map((item,i) => item.response ? 2.2 : (i===items.length-1 ? 0.65 : 1))
    let remaining = spare
    let sum = weights.reduce((a,b)=>a+b)
    for (const [i,part] of pieces.entries()) {
      const room = last - packets.length
      const gap = i === pieces.length-1 ? room-part.length
        : Math.min(toFrame(28), Math.round(remaining*weights[i]/sum))
      cues.push({start:packets.length*frameTime,seconds:part.length*frameTime,gap:gap*frameTime})
      packets.push(...part)
      pad(packets.length + gap)
      remaining -= gap
      sum -= weights[i]
    }
    pad(last)
  }
  pad(toFrame(1800))
  return {packets,cues}
}

export function trackPath(course,session,voice) {
  if (!course.remote) return builtinTrackPath(course.day,session,voice).slice(1)
  const deep = deepPath(course,session)
  if (!deep) throw Error('Invalid course audio path')
  return voice === 'deep' ? deep : course.audioPath[session]
}

export function renderTrack(course,session,voice,root) {
  const path = trackPath(course,session,voice)
  const output = join(root,path)
  mkdirSync(dirname(output),{recursive:true})
  const temp = output+'.'+process.pid+'.m4a'
  const {packets,cues} = compose(course,session,voice)
  try {
    execFileSync(ffmpeg,['-nostdin','-v','error','-y','-xerror','-f','aac','-i','pipe:0','-c:a','copy',
      '-bsf:a','aac_adtstoasc','-movflags','+faststart',temp],{input:Buffer.concat(packets)})
    const bytes = statSync(temp).size
    if (bytes > 6*1024*1024) throw Error('Cloud audio size limit: '+path)
    renameSync(temp,output)
    return {path,bytes,cues:cues.length}
  } finally {
    rmSync(temp,{force:true})
  }
}
