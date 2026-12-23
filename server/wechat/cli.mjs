import { parseArgs } from 'node:util'
import { appid, uploadWechat, UploadError, version } from './upload.mjs'

const help = `用法：npm run wechat:upload -- --desc "版本说明" [--version ${version}] [--dry-run] [--devtools | --remote]
  默认在服务端用 miniprogram-ci 上传。--devtools 使用本机微信开发者工具。
  --remote 请求 WECHAT_UPLOAD_API_BASE 上的上传接口，令牌由 WECHAT_UPLOAD_TOKEN 提供。
  --dry-run 检查已构建的小程序，不上传。uploaded 为 true 才表示有上传回执。`

async function remote(input) {
  const token = process.env.WECHAT_UPLOAD_TOKEN?.trim()
  if (!token || token.length < 32) throw new UploadError(503, 'upload_token_missing')
  let url
  try { url = new URL(process.env.WECHAT_UPLOAD_API_BASE) } catch { throw new UploadError(400, 'invalid_api_base') }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (url.username || url.password || url.search || url.hash ||
      !(url.protocol === 'https:' || (local && url.protocol === 'http:'))) throw new UploadError(400, 'invalid_api_base')
  url.pathname = url.pathname.replace(/\/$/, '') + '/v1/admin/wechat/upload'
  const response = await fetch(url, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(195_000),
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify(input)
  }).catch(() => { throw new UploadError(502, 'api_unreachable_or_timeout') })
  const result = await response.json().catch(() => null)
  if (!response.ok || result?.ok !== true || result.appid !== appid || result.version !== input.version ||
      !['ci', 'devtools'].includes(result.provider) || !/^[a-f0-9]{64}$/.test(result.sha256) ||
      (!input.dryRun && result.stage !== 'development') ||
      result.dryRun !== input.dryRun || result.uploaded !== !input.dryRun) {
    throw new UploadError(response.status, /^[a-z_]{1,64}$/.test(result?.error) ? result.error : 'api_unconfirmed')
  }
  const allowed = ['ok', 'appid', 'version', 'provider', 'sha256', 'files', 'dryRun', 'uploaded', 'stage',
    'uploadedAt', 'robot', 'wechatVersionId', 'packages', 'blocker', 'reused', 'warning']
  return Object.fromEntries(allowed.filter(key => ['boolean','string','number'].includes(typeof result[key]))
    .map(key => [key, result[key]]))
}

async function main() {
  const { values } = parseArgs({
    options: {
      version: { type: 'string', short: 'v', default: version },
      desc: { type: 'string', short: 'd' },
      'dry-run': { type: 'boolean', default: false },
      devtools: { type: 'boolean' },
      remote: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' }
    }
  })
  if (values.help) return console.log(help)
  if (!values.desc || (values.devtools && values.remote)) throw new UploadError(400, 'invalid_arguments')
  const input = { version: values.version, desc: values.desc, dryRun: values['dry-run'] }
  const env = values.devtools ? { ...process.env, WECHAT_UPLOAD_PROVIDER: 'devtools' } : process.env
  const result = values.remote ? await remote(input) : await uploadWechat(input, env)
  console.log(JSON.stringify(result, null, 2))
  if (result.blocker) process.exitCode = 2
}

main().catch(error => {
  const code = error instanceof UploadError ? error.code :
    error.code?.startsWith('ERR_PARSE_ARGS') ? 'invalid_arguments' : 'upload_failed'
  if (code === 'invalid_arguments') console.error(help)
  console.error(JSON.stringify({ ok: false, error: code }))
  process.exitCode = 1
})
