// macOS only. Keep the original short introductions. Generate new clips as
// separate files so that the same assets can be used offline and in CI.
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, unlinkSync, rmdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { lessons } from '../src/data/curriculum.ts'
import { examples, intro, prompts } from './course-audio-text.mjs'

if (lessons.length !== examples.length) throw new Error('课程与示例数量不一致')
const work = mkdtempSync(join(tmpdir(), 'ridelearn-clips-'))
function render(target, text, english = false) {
  if (existsSync(target) && !process.argv.includes('--refresh')) return
  const source = join(work, 'voice.aiff')
  const output = join(work, 'voice.m4a')
  execFileSync('say', ['-v', english ? 'Samantha' : 'Tingting', '-r', english ? '125' : '172', '-o', source, text])
  execFileSync('afconvert', ['-f', 'm4af', '-d', 'aac', '-b', '24000', source, output])
  copyFileSync(output, target)
  unlinkSync(source)
  unlinkSync(output)
}
mkdirSync('src/static/audio', { recursive: true })
for (const [name, text] of Object.entries(prompts)) render(`src/static/audio/${name}.m4a`, text, name === 'english')
for (const lesson of lessons) {
  const { day, week } = lesson
  const dir = `src/week-${week}/static/audio`
  mkdirSync(dir, { recursive: true })
  for (const session of ['morning', 'evening']) {
    const path = `${dir}/day-${day}-${session}.m4a`
    if (!existsSync(path)) render(path, intro(lesson, session))
  }
  render(`${dir}/day-${day}-example.m4a`, examples[day - 1])
}
rmdirSync(work)
console.log('课程导读、示例和练习提示已就绪。')
