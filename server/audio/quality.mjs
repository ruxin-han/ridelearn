import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { statSync } from 'node:fs'
import { ffmpeg } from './speech.mjs'

// This check always decodes the final file, independent of the assembly plan.
export function verifyTrack(file, course, session) {
  assert(statSync(file).size <= 6*1024*1024, 'Oversized recording')
  const duration = Number(execFileSync(process.env.FFPROBE || 'ffprobe',
    ['-v','error','-show_entries','format=duration','-of','csv=p=0',file],{encoding:'utf8'}))
  assert(Math.abs(duration-1800)<0.2, 'Bad track length: '+file)
  const out = execFileSync(ffmpeg,['-nostdin','-nostats','-v','error','-xerror','-i',file,
    '-map','0:a:0','-ar','8000','-ac','1','-f','s16le','pipe:1'],{maxBuffer:30*1024*1024})
  const decoded = out.length/16000
  assert(Math.abs(decoded-1800)<0.2, 'Short decode: '+file)
  const pcm = new Int16Array(out.buffer,out.byteOffset,out.length/2)
  let last = 0
  const silent = []
  // -45 dB for >=2 s. Count only above-threshold samples for stage starts.
  const threshold = 32768 * 10 ** (-45/20)
  for(let i=0;i<=pcm.length;i++) {
    if (i!==pcm.length && Math.abs(pcm[i])<threshold) continue
    if (i-last>=16000) silent.push([last/8000,i/8000])
    last=i+1
  }
  const morning = session === 'morning'
  const starts = morning ? (course.remote ? [0,180,1080,1560] : [0,120,1200,1620]) : [0,300,1020,1500]
  const lead = starts.map(t => pcm.subarray(t*8000,(t+2)*8000).findIndex(x=>Math.abs(x)>300)/8000)
  const signal = (a,b) => b-a-silent.reduce((s,[x,y])=>s+Math.max(0,Math.min(y,b)-Math.max(x,a)),0)
  const parts = starts.map((s,i)=>signal(s,starts[i+1]??1800))
  const result = {duration,signal:signal(0,1800),parts,lead,longest:Math.max(0,...silent.map(([a,b])=>b-a))}
  checkReport(result,course,session,file)
  return result
}
export function checkReport(r,course,session,file=course.id) {
  const min = session==='morning' ? [50,course.remote ? 600 : course.track==='english'?600:700,195,80] : [125,390,222,135]
  assert(r.lead.length===4 && r.lead.every(t=>t>=0 && t<1.5), 'Missing stage cue: '+file+' '+r.lead)
  assert(r.longest<=32, 'Excessive silence: '+file+' '+r.longest)
  assert(r.signal >= (session==='morning'?1050:960), 'Too little speech: '+file+' '+r.signal)
  assert(min.every((n,i)=>r.parts[i]>=n), 'Insufficient stage material: '+file+' '+r.parts)
}
