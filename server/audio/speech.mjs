// Build-only audio bank. Cache by text and voice, never by course ID alone.
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createNarrator, narrationFilter } from './deep.mjs'

export const ffmpeg = process.env.FFMPEG || 'ffmpeg'
export const rate = 22050
export const frameTime = 1024 / rate
export const keyFor = (text, voice) => createHash('sha256').update(JSON.stringify(['v3', voice, text])).digest('hex').slice(0, 24)
export const cache = process.env.AUDIO_CACHE || 'dist/voice-cache'
export function frames(data) {
  const packets = []
  for (let i = 0; i < data.length;) {
    if (data[i] !== 255 || (data[i+1] & 246) !== 240 || ((data[i+2] >> 2) & 15) !== 7) throw Error('Invalid AAC header')
    const n = ((data[i+3] & 3) << 11) + (data[i+4] << 3) + (data[i+5] >> 5)
    if (n < 8 || n + i > data.length) throw Error('Incomplete AAC frame')
    packets.push(data.subarray(i, i + n))
    i += n
  }
  if (!packets.length) throw Error('No AAC packets')
  return packets
}

export function encode(args, bitrate = '24k') {
  return execFileSync(ffmpeg, ['-nostdin','-v','error','-xerror', ...args, '-ac','1','-ar', String(rate),
    '-c:a','aac','-b:a',bitrate,'-f','adts','pipe:1'], { maxBuffer: 4 * 1024 * 1024 })
}

let male
export function record(text, voice) {
  if (!text?.trim() || !['deep','original'].includes(voice)) throw Error('Missing voice or speech text')
  const key = keyFor(text,voice)
  mkdirSync(cache,{recursive:true})
  const target = join(cache,key + '.aac')
  if (existsSync(target)) return
  const dir = mkdtempSync(join(tmpdir(),'ride-speech-'))
  try {
    const file = join(dir,'clip.wav')
    const spoken = text.replace(/\bAI\b/g,'人工智能').replace(/\b(PREP|SCQA)\b/g, t => t.split('').join(' '))
    const en = !/\p{Script=Han}/u.test(text)
    if (voice === 'deep') {
      male ??= createNarrator(process.env.KOKORO_MODEL_DIR)
      male(spoken,file,240)
    } else if (process.platform === 'darwin') {
      execFileSync('say',['-v',en ? 'Samantha' : 'Tingting','-r', en ? '145':'170','-o',file,'--data-format=LEI16@22050',spoken])
    } else {
      execFileSync('espeak-ng',['-v',en ? 'en-us':'cmn','-s','155','-w',file,'--',spoken])
    }
    const length = Number(execFileSync(process.env.FFPROBE || 'ffprobe',['-v','error','-show_entries','format=duration','-of','csv=p=0',file]))
    const aim = (text.replace(/[a-zA-Z]+/g, '词语').length * 0.246)
    const speed = en ? 1 : Math.max(0.84,Math.min(1.16,length / aim))
    const filters = [voice === 'deep' ? narrationFilter : 'alimiter=limit=0.9:level=0', 'atempo=' + speed.toFixed(4)]
    const data = encode(['-i',file,'-af',filters.join(',')])
    const seconds = frames(data).length * frameTime
    if (seconds < 0.3 || !en && seconds < aim * 0.65) throw new Error('Short narration: ' + text)
    const temp = target + '.' + process.pid + '.tmp'
    writeFileSync(temp,data)
    renameSync(temp,target)
  } finally {
    rmSync(dir,{recursive:true,force:true})
  }
}
