// GitHub Actions runs the build without secrets. Only the main upload job
// receives the raw WeChat key. Reuse the same validation and SDK as the CLI.
import { appendFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { appid, inspectWechatBuild, uploadWechat, UploadError, version } from './upload.mjs'

const messages = {
  ci_key_missing: '请在仓库的 Actions Secrets 中配置 WECHAT_PRIVATE_KEY，再从 main 重新运行。请勿在日志或代码中粘贴密钥。',
  ci_ip_denied: '请核对微信代码上传 IP 白名单与执行器的出口 IP。',
  ci_key_rejected: '请核对代码上传密钥与小程序 AppID。',
  upload_timeout: '上传超时，请先到微信公众平台核对开发版本，避免重复提交。',
  upload_log_limit: '微信工具日志超出限制，请先核对开发版本。',
  upload_unconfirmed: '没有收到有效的微信回执，请先核对开发版本。'
}

async function summary(text) {
  console.log(text)
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, text + '\n')
}

async function run(mode) {
  const key = process.env.WECHAT_PRIVATE_KEY?.trim()
  delete process.env.WECHAT_PRIVATE_KEY
  const project = resolve('dist/build/mp-weixin')
  const pkg = JSON.parse(await readFile('package.json', 'utf8'))
  if (version !== pkg.version || appid !== 'wx8cb2bf5947ae4ec6') throw new UploadError(409, 'project_mismatch')
  const build = await inspectWechatBuild(project)
  if (mode === 'check') {
    if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, 'build_sha=' + build.sha256 + '\n')
    return summary(`微信构建通过 · ${version} · ${build.files} 个文件 · SHA-256 \`${build.sha256}\``)
  }

  const { GITHUB_REF, GITHUB_SHA, GITHUB_EVENT_NAME, EXPECTED_BUILD_SHA } = process.env
  if (mode !== 'upload' || GITHUB_REF !== 'refs/heads/main' ||
      !['push', 'workflow_dispatch'].includes(GITHUB_EVENT_NAME) || !/^[a-f0-9]{40}$/.test(GITHUB_SHA)) {
    throw new UploadError(403, 'upload_not_allowed')
  }
  if (EXPECTED_BUILD_SHA !== build.sha256) throw new UploadError(409, 'artifact_mismatch')
  if (!key) throw new UploadError(503, 'ci_key_missing')

  const dir = await mkdtemp(join(process.env.RUNNER_TEMP || tmpdir(), 'ridelearn-ci-'))
  const keyPath = join(dir, 'upload.key')
  const desc = '骑学开发版 · main · ' + GITHUB_SHA.slice(0, 10)
  const started = Date.now()
  const elapsed = () => Math.round((Date.now() - started) / 1000)
  let phase = '启动微信上传工具'
  let result
  try {
    await writeFile(keyPath, key + '\n', { mode: 0o600, flag: 'wx' })
    console.log(`${desc} · ${version} · ${phase}`)
    result = await uploadWechat({ version, desc }, {
      ...process.env, WECHAT_UPLOAD_PROVIDER: 'ci', WECHAT_PROJECT_DIR: project,
      WECHAT_PRIVATE_KEY_PATH: keyPath, WECHAT_UPLOAD_STATE_DIR: join(dir, 'state')
    }, {
      // Use the SDK's direct upload on Actions, without asynchronous COS polling.
      useCOS: false, timeoutMs: 360_000,
      onProgress(stage) {
        phase = stage === 'transfer' ? '传输或等待微信回执' : '编译微信小程序'
        console.log(`微信上传 · ${phase} · 已用 ${elapsed()} 秒`)
      }
    })
  } catch (error) {
    await summary(`${desc} · ${version} · 最后阶段为${phase} · 已用 ${elapsed()} 秒`)
    throw error
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
  if (!result.uploaded || result.stage !== 'development' || result.sha256 !== EXPECTED_BUILD_SHA) {
    throw new UploadError(502, 'upload_unconfirmed')
  }
  const receipt = { ...result, desc, commit: GITHUB_SHA, runId: process.env.GITHUB_RUN_ID }
  await writeFile('dist/wechat-receipt.json', JSON.stringify(receipt, null, 2) + '\n')
  await summary(`已上传微信开发版 ${version} · 机器人 ${result.robot} · 提交 \`${GITHUB_SHA}\` · ${result.uploadedAt}。未提审或发布正式版。`)
}

run(process.argv[2]).catch(async error => {
  // Do not forward SDK errors, file paths or secret values into Actions logs.
  const code = error instanceof UploadError ? error.code : 'action_failed'
  const hint = messages[code] || '请检查构建包和上传配置。'
  console.error(`::error::${code} · ${hint}`)
  process.exitCode = 1
  await summary(`微信步骤未完成 · ${code} · ${hint}`)
})
