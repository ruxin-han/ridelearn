import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { runPipeline } from './pipeline/run.mjs'

const exec = promisify(execFile)

export async function refreshAll() {
  const pipeline = await runPipeline()
  await exec(process.execPath, ['server/audio/generate.mjs', '--both'], { env: process.env, maxBuffer: 1024 * 1024 })
  await exec(process.execPath, ['server/static-export.mjs'], { env: process.env, maxBuffer: 1024 * 1024 })
  return pipeline
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  refreshAll().then(result => console.log(JSON.stringify(result, null, 2))).catch(error => { console.error(error); process.exitCode = 1 })
}
