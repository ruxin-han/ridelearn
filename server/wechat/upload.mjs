import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { access, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, rmdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { createRequire } from 'node:module'

const exec = promisify(execFile)
const root = fileURLToPath(new URL('../../', import.meta.url))
const worker = fileURLToPath(new URL('./ci-worker.cjs', import.meta.url))
const readJson = async path => JSON.parse(await readFile(path, 'utf8'))
const app = await readJson(join(root, 'src/manifest.json'))
export const version = app.versionName
export const appid = app['mp-weixin'].appid

export class UploadError extends Error {
  constructor(status, code) {
    super(code)
    this.status = status
    this.code = code
  }
}

function validate({ version: requested, desc, dryRun = false }) {
  if (typeof requested !== 'string' || !/^\d+\.\d+\.\d+$/.test(requested) ||
      typeof desc !== 'string' || !desc.trim() || desc.length > 200 || /[\p{Cc}\p{Cs}]/u.test(desc) ||
      typeof dryRun !== 'boolean') throw new UploadError(400, 'invalid_upload_request')
  if (requested !== version) throw new UploadError(409, 'version_mismatch')
}

// Only a trusted, prebuilt mini program is eligible. The HTTP caller cannot
// choose an executable, appid, build directory, key, robot or upload provider.
export async function inspectWechatBuild(project) {
  const cfg = await readJson(join(project, 'project.config.json'))
  if (cfg.appid !== appid || cfg.compileType !== 'miniprogram') throw new UploadError(409, 'project_mismatch')
  const dir = resolve(project, cfg.miniprogramRoot || '.')
  if (dir !== project && dir !== join(project, 'miniprogram')) throw new UploadError(409, 'invalid_build')
  if (!(await lstat(dir)).isDirectory()) throw new UploadError(409, 'invalid_build')
  const files = new Set()
  const hash = createHash('sha256')
  // Do not include cloud functions or the developer's private IDE settings.
  if (dir !== project) hash.update(JSON.stringify(cfg))
  for (const file of (await readdir(dir, { recursive: true })).sort()) {
    const path = join(dir, file)
    const stat = await lstat(path)
    if (stat.isDirectory()) continue
    if (!stat.isFile() || /(^|[\\/])(\.env.*|\.git|node_modules)([\\/]|$)|\.(key|pem|p12)$/i.test(file)) {
      throw new UploadError(409, 'unsafe_build')
    }
    if (file === 'project.private.config.json') continue
    hash.update(JSON.stringify([file, stat.size])).update(await readFile(path))
    files.add(file)
  }
  const config = await readJson(join(dir, 'app.json'))
  const pages = [...config.pages, ...(config.subPackages || []).flatMap(
    pkg => pkg.pages.map(page => pkg.root + '/' + page)
  )]
  if (config.pages?.[0] !== 'pages/index/index' || !config.requiredBackgroundModes?.includes('audio') ||
      !files.has('app.js') || pages.some(page => !files.has(page + '.js') || !files.has(page + '.wxml'))) {
    throw new UploadError(409, 'invalid_build')
  }
  return { sha256: hash.digest('hex'), files: files.size }
}

async function providerOptions(project, env) {
  const provider = env.WECHAT_UPLOAD_PROVIDER || 'ci'
  if (provider === 'devtools') {
    const cli = env.WECHAT_CLI_PATH || '/Applications/wechatwebdevtools.app/Contents/MacOS/cli'
    if (!isAbsolute(cli)) throw new UploadError(503, 'invalid_cli_path')
    await access(cli, constants.X_OK).catch(() => { throw new UploadError(503, 'cli_unavailable') })
    return { provider, cli }
  }
  if (provider !== 'ci') throw new UploadError(503, 'invalid_provider')
  const robot = Number(env.WECHAT_CI_ROBOT || 1)
  if (!Number.isInteger(robot) || robot < 1 || robot > 30) throw new UploadError(503, 'invalid_robot')
  try { createRequire(import.meta.url).resolve('miniprogram-ci') }
  catch { throw new UploadError(503, 'ci_not_installed') }
  const key = env.WECHAT_PRIVATE_KEY_PATH
  if (!key || !isAbsolute(key)) throw new UploadError(503, 'ci_key_missing')
  const keyPath = await realpath(key).catch(() => { throw new UploadError(503, 'ci_key_unavailable') })
  for (const base of [root, project]) {
    const path = relative(await realpath(base), keyPath)
    if (!path.startsWith('..' + sep) && !isAbsolute(path)) throw new UploadError(503, 'unsafe_key_location')
  }
  const stat = await lstat(keyPath)
  if (!stat.isFile() || !stat.size) throw new UploadError(503, 'ci_key_unavailable')
  await access(keyPath, constants.R_OK).catch(() => { throw new UploadError(503, 'ci_key_unavailable') })
  return { provider, robot, keyPath }
}

function childEnv(env, provider) {
  const names = ['HOME', 'PATH', 'TMPDIR', 'LANG', 'SystemRoot', 'TEMP', 'TMP', 'USERPROFILE']
  if (provider === 'devtools') names.push('WECHAT_DEVTOOLS_CLI_TOKEN')
  return Object.fromEntries(names.filter(name => env[name]).map(name => [name, env[name]]))
}

function uploadFailure(error) {
  const text = [error.stdout, error.stderr].join(' ')
  if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return new UploadError(502, 'upload_log_limit')
  if (error.killed) return new UploadError(504, 'upload_timeout')
  if (/service port disabled|端口已关闭/i.test(text)) return new UploadError(503, 'cli_port_disabled')
  if (/not logged in|not login|未登录|重新登录/i.test(text)) return new UploadError(503, 'cli_login_required')
  if (/whitelist|白名单|invalid ip/i.test(text)) return new UploadError(502, 'ci_ip_denied')
  if (/private key|密钥错误|签名错误/i.test(text)) return new UploadError(502, 'ci_key_rejected')
  if (/timed?\s*out|超时/i.test(text)) return new UploadError(504, 'upload_timeout')
  return new UploadError(502, 'upload_failed')
}

async function checkDevtools(options, env) {
  const { stdout, stderr } = await exec(options.cli, ['islogin', '--lang', 'zh'], {
    env: childEnv(env, options.provider), timeout: 15_000, killSignal: 'SIGKILL'
  }).catch(error => { throw uploadFailure(error) })
  if (/["']?(?:islogin|login)["']?\s*:\s*false|未登录|not logged in/i.test(stdout + stderr)) {
    throw new UploadError(503, 'cli_login_required')
  }
}

async function send(options, project, desc, env, { timeoutMs = 180_000, useCOS, onProgress }) {
  const { cli, provider, robot, keyPath } = options
  const temp = await mkdtemp(join(tmpdir(), 'ridelearn-upload-'))
  const receipt = join(temp, 'result.json')
  const command = cli || process.execPath
  const args = cli
    ? ['upload', '--project', project, '--version', version, '--desc=' + desc, '--info-output', receipt, '--lang', 'zh']
    : [worker, JSON.stringify({ appid, project, version, desc, robot, receipt, useCOS })]
  const child = childEnv(env, provider)
  if (keyPath) child.WECHAT_PRIVATE_KEY_PATH = keyPath
  try {
    // No shell and no inherited admin token. Never pass raw SDK logs to callers.
    const task = exec(command, args, {
      env: child, timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 2 * 1024 * 1024
    })
    if (!cli && onProgress) {
      createInterface({ input: task.child.stderr }).on('line', line => {
        if (line === 'ridelearn:compile') onProgress('compile')
        if (line === 'ridelearn:transfer') onProgress('transfer')
      })
    }
    await task.catch(error => { throw uploadFailure(error) })
    const result = await readJson(receipt).catch(() => null)
    if (!result || typeof result !== 'object' || Array.isArray(result) ||
        result.error || result.success === false || Number(result.errCode ?? result.errcode ?? 0) !== 0 ||
        !(result.success === true || result.size || result.subPackageInfo || result.packageSize || result.strUint64Version)) {
      throw new UploadError(502, 'upload_unconfirmed')
    }
    const meta = {}
    if (robot) meta.robot = robot
    if (typeof result.strUint64Version === 'string' && /^\d+$/.test(result.strUint64Version)) {
      meta.wechatVersionId = result.strUint64Version
    }
    const packages = result.subPackageInfo || result.size
    if (Array.isArray(packages)) meta.packages = packages.length
    return meta
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}

// Execution options belong to the runner and are never read from the API payload.
export async function uploadWechat(input, env = process.env, execution = {}) {
  validate(input)
  const project = resolve(env.WECHAT_PROJECT_DIR || join(root, 'dist/build/mp-weixin'))
  const state = resolve(env.WECHAT_UPLOAD_STATE_DIR || join(root, '.wechat-upload'))
  const dryRun = input.dryRun ?? false
  const build = await inspectWechatBuild(project).catch(error => {
    if (error instanceof UploadError) throw error
    throw new UploadError(409, 'invalid_build')
  })
  const summary = { appid, version, provider: env.WECHAT_UPLOAD_PROVIDER || 'ci', ...build }
  let options
  try {
    options = await providerOptions(project, env)
    if (dryRun && options.cli) await checkDevtools(options, env)
  } catch (error) {
    if (!dryRun || !(error instanceof UploadError)) throw error
    return { ...summary, ok: true, dryRun, uploaded: false, blocker: error.code }
  }
  if (dryRun) return { ...summary, ok: true, dryRun, uploaded: false }

  // Shared by CLI and API processes on the same volume. A crash leaves the
  // lock for manual reconciliation rather than blindly retrying a real upload.
  await mkdir(state, { recursive: true, mode: 0o700 })
  const lock = join(state, 'active')
  await mkdir(lock).catch(error => {
    if (error.code === 'EEXIST') throw new UploadError(409, 'upload_in_progress')
    throw new UploadError(503, 'upload_state_unavailable')
  })
  try {
    const path = join(state, version + '-' + build.sha256 + '.json')
    const previous = await readJson(path).catch(error => {
      if (error.code !== 'ENOENT') throw new UploadError(503, 'upload_state_unavailable')
    })
    if (previous?.uploaded) return { ...previous, reused: true }
    const meta = await send(options, project, input.desc.trim(), env, execution)
    const after = await inspectWechatBuild(project).catch(() => null)
    if (after?.sha256 !== build.sha256) throw new UploadError(502, 'upload_build_changed')
    const result = { ...summary, ...meta, ok: true, dryRun, uploaded: true, stage: 'development', uploadedAt: new Date().toISOString() }
    const pending = path + '.tmp'
    try {
      await writeFile(pending, JSON.stringify(result, null, 2) + '\n', { mode: 0o600 })
      await rename(pending, path)
    } catch {
      return { ...result, warning: 'receipt_not_saved' }
    }
    return result
  } finally {
    await rmdir(lock)
  }
}
