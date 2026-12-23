import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { copyFile, cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { createApiServer } from '../api.mjs'
import { config } from '../config.mjs'
import { uploadWechat, version } from '../wechat/upload.mjs'

const exec = promisify(execFile)
const request = { version, desc: '修复英语盲听和后台播放' }
const manifest = JSON.parse(await readFile(new URL('../../src/manifest.json', import.meta.url)))
const appid = manifest['mp-weixin'].appid
const cli = resolve('server/wechat/cli.mjs')

async function fixture(t, program = 'if (process.argv[2] !== "islogin") process.exit(1)') {
  const dir = await mkdtemp(join(tmpdir(), 'ridelearn-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const project = join(dir, 'wx app')
  const stub = join(dir, 'test cli')
  await mkdir(join(project, 'pages/index'), { recursive: true })
  const files = {
    'project.config.json': JSON.stringify({ appid, compileType: 'miniprogram' }),
    'app.json': JSON.stringify({ pages: ['pages/index/index'], requiredBackgroundModes: ['audio'] }),
    'app.js': 'App({})', 'pages/index/index.js': 'Page({})', 'pages/index/index.wxml': '<view/>'
  }
  for (const [file, data] of Object.entries(files)) await writeFile(join(project, file), data)
  await writeFile(stub, '#!/usr/bin/env node\n' + program, { mode: 0o700 })
  return { PATH: process.env.PATH, WECHAT_PROJECT_DIR: project, WECHAT_UPLOAD_STATE_DIR: join(dir, 'state'),
    WECHAT_UPLOAD_PROVIDER: 'devtools', WECHAT_CLI_PATH: stub, WECHAT_UPLOAD_TOKEN: 'secret'.repeat(8) }
}

test('checks the compiled app, version and file safety before launching anything', async t => {
  const env = await fixture(t)
  const dry = await uploadWechat({ ...request, dryRun: true }, env)
  assert.equal(dry.files, 5)
  assert.equal(dry.uploaded, false)
  assert.equal(dry.blocker, undefined)
  assert.match(dry.sha256, /^[a-f0-9]{64}$/)
  await assert.rejects(readdir(env.WECHAT_UPLOAD_STATE_DIR), { code: 'ENOENT' })
  for (const details of [{ desc: ' ' }, { desc: 'a\nb' }, { desc: 'a'.repeat(201) }, { dryRun: 'true' }, { version: '-1' }]) {
    await assert.rejects(uploadWechat({ ...request, ...details }, env), { code: 'invalid_upload_request' })
  }
  await assert.rejects(uploadWechat({ ...request, version: '999.0.0' }, env), { code: 'version_mismatch' })
  const bad = join(env.WECHAT_PROJECT_DIR, 'secret.key')
  await writeFile(bad, 'not a real key')
  await assert.rejects(uploadWechat(request, env), { code: 'unsafe_build' })
  await rm(bad)
  await symlink(env.WECHAT_CLI_PATH, bad)
  await assert.rejects(uploadWechat(request, env), { code: 'unsafe_build' })
  await writeFile(join(env.WECHAT_PROJECT_DIR, 'project.config.json'), '{}')
  await assert.rejects(uploadWechat(request, env), { code: 'project_mismatch' })
})

test('CLI passes literal arguments and shares verified receipts with the API', async t => {
  const desc = '盲听 $(echo injected) "课程" & --port 123'
  const env = await fixture(t, `
    const args = process.argv.slice(2)
    const assert = require('node:assert/strict')
    assert.equal(args[0], 'upload')
    assert(args.includes('--desc=' + ${JSON.stringify(desc)}))
    assert.equal(args[args.indexOf('--version') + 1], ${JSON.stringify(version)})
    assert.equal(process.env.WECHAT_UPLOAD_TOKEN, undefined)
    require('node:fs').writeFileSync(args[args.indexOf('--info-output') + 1],
      JSON.stringify({size: [{name: 'main', size: 123}], privateInfo: 'not for logs'}))
  `)
  const args = [cli, '--devtools', '--desc', desc]
  const { stdout } = await exec(process.execPath, args, { env })
  assert.equal(stdout.includes('not for logs'), false)
  const result = JSON.parse(stdout)
  assert.equal(result.uploaded, true)
  assert.equal(result.stage, 'development')
  assert.equal(result.packages, 1)
  const again = await uploadWechat(request, env)
  assert.deepEqual(again, { ...result, reused: true })
  assert.equal((await readdir(env.WECHAT_UPLOAD_STATE_DIR)).length, 1)
  await mkdir(join(env.WECHAT_UPLOAD_STATE_DIR, 'active'))
  await assert.rejects(uploadWechat(request, env), { code: 'upload_in_progress' })
})

test('requires a receipt, maps failures without leaking logs and releases the lock', async t => {
  for (const [program, code] of [
    ['process.exit(0)', 'upload_unconfirmed'],
    [`require('node:fs').writeFileSync(process.argv[process.argv.indexOf('--info-output')+1], '{"unexpected":"text"}')`, 'upload_unconfirmed'],
    ['console.error("secret Timeout"); process.exit(1)', 'upload_timeout'],
    ['console.error("secret IDE service port disabled"); process.exit(1)', 'cli_port_disabled'],
    ['console.error("secret"); process.exit(1)', 'upload_failed'],
    [`require('node:fs').writeFileSync(process.argv[process.argv.indexOf('--info-output')+1], '{"errcode":3}')`, 'upload_unconfirmed']
  ]) {
    const env = await fixture(t, program)
    await assert.rejects(uploadWechat(request, env), { code, message: code })
    assert.deepEqual(await readdir(env.WECHAT_UPLOAD_STATE_DIR), [])
  }
})

test('preflight reports disabled developer port without initiating an upload', async t => {
  const env = await fixture(t, `
    if (process.argv[2] !== 'islogin') process.exit(9)
    console.error('IDE service port disabled')
    process.exit(1)
  `)
  const result = await uploadWechat({ ...request, dryRun: true }, env)
  assert.equal(result.uploaded, false)
  assert.equal(result.blocker, 'cli_port_disabled')
})

test('does not save a misleading receipt if the build changes during upload', async t => {
  const env = await fixture(t, `
    const fs = require('node:fs')
    fs.writeFileSync(process.argv[process.argv.indexOf('--project') + 1] + '/app.js', 'changed')
    fs.writeFileSync(process.argv[process.argv.indexOf('--info-output') + 1], '{"success":true}')
  `)
  await assert.rejects(uploadWechat(request, env), {code: 'upload_build_changed'})
  assert.deepEqual(await readdir(env.WECHAT_UPLOAD_STATE_DIR), [])
})

async function ciFixture(t, { actions = false, scenario = 'success' } = {}) {
  const env = await fixture(t)
  const dir = resolve(env.WECHAT_PROJECT_DIR, '..')
  const mod = join(dir, 'app/server/wechat')
  await mkdir(join(mod, 'node_modules/miniprogram-ci'), { recursive: true })
  await mkdir(join(dir, 'app/src'))
  await writeFile(join(dir, 'app/src/manifest.json'), JSON.stringify(manifest))
  for (const file of ['upload.mjs', 'ci-worker.cjs', 'actions.mjs']) await copyFile(join('server/wechat', file), join(mod, file))
  await writeFile(join(mod, 'node_modules/miniprogram-ci/index.js'), `
    const assert = require('node:assert/strict')
    exports.Project = class { constructor(opts) {
      assert.equal(opts.type, 'miniProgram')
      assert.equal(opts.appid, ${JSON.stringify(appid)})
      assert.equal(opts.privateKeyPath, process.env.WECHAT_PRIVATE_KEY_PATH)
      assert.equal(process.env.WECHAT_PRIVATE_KEY, undefined)
    }}
    exports.upload = async options => {
      assert.equal(process.env.WECHAT_UPLOAD_TOKEN, undefined)
      assert.equal(options.robot, 3)
      assert.equal(options.version, ${JSON.stringify(version)})
      assert.equal(options.useCOS, ${actions ? 'false' : 'undefined'})
      if (${actions}) assert.equal(options.desc, '骑学开发版 · main · aaaaaaaaaa')
      switch (${JSON.stringify(scenario)}) {
        case 'timeout':
          options.onProgressUpdate({ message: 'private-progress-text', status: 'doing' })
          options.onProgressUpdate({ message: '上传', status: 'doing' })
          throw new Error('private-error-text Timeout')
        case 'empty': return {}
        case 'missing': return undefined
      }
      return { strUint64Version: '18446744073709551612', subPackageInfo: [{ name:'main', size:100 }] }
    }
  `)
  return { env, dir, mod }
}

test('isolated CI worker uses server-only key, validated robot and string receipt ID', async t => {
  const { env, dir, mod } = await ciFixture(t)
  const worker = await import(join(mod, 'upload.mjs'))
  env.WECHAT_UPLOAD_PROVIDER = 'ci'
  await assert.rejects(worker.uploadWechat(request, env), { code: 'ci_key_missing' })
  env.WECHAT_PRIVATE_KEY_PATH = join(dir, 'fake.key')
  await writeFile(env.WECHAT_PRIVATE_KEY_PATH, 'fictional')
  env.WECHAT_CI_ROBOT = '31'
  await assert.rejects(worker.uploadWechat(request, env), { code: 'invalid_robot' })
  env.WECHAT_CI_ROBOT = '3'
  const result = await worker.uploadWechat(request, env)
  assert.equal(result.wechatVersionId, '18446744073709551612')
  assert.equal(result.robot, 3)
  assert.equal(result.uploaded, true)
})

async function actionsFixture(t, scenario) {
  const { dir, env } = await ciFixture(t, { actions: true, scenario })
  const cwd = join(dir, 'app')
  const temp = join(dir, 'temp')
  await mkdir(temp)
  await cp(env.WECHAT_PROJECT_DIR, join(cwd, 'dist/build/mp-weixin'), { recursive: true })
  await writeFile(join(cwd, 'package.json'), JSON.stringify({ version }))
  const vars = { PATH: process.env.PATH, RUNNER_TEMP: temp, GITHUB_OUTPUT: join(dir, 'output'),
    GITHUB_SHA: 'a'.repeat(40), GITHUB_REF: 'refs/heads/main', GITHUB_EVENT_NAME: 'push',
    WECHAT_CI_ROBOT: '3', WECHAT_PRIVATE_KEY: 'test-only-key-content' }
  const run = (mode, overrides) => exec(process.execPath, ['server/wechat/actions.mjs', mode],
    { cwd, env: { ...vars, ...overrides } })
  await run('check', { WECHAT_PRIVATE_KEY: '' })
  vars.EXPECTED_BUILD_SHA = (await readFile(vars.GITHUB_OUTPUT, 'utf8')).trim().split('=')[1]
  assert.match(vars.EXPECTED_BUILD_SHA, /^[0-9a-f]{64}$/)
  return { cwd, temp, vars, run }
}

test('Actions verifies the artifact, accepts only main and removes the key on both exit paths', async t => {
  const { cwd, temp, vars, run } = await actionsFixture(t)
  for (const [overrides, code] of [
    [{ GITHUB_EVENT_NAME: 'pull_request' }, 'upload_not_allowed'],
    [{ GITHUB_REF: 'refs/heads/dev' }, 'upload_not_allowed'],
    [{ EXPECTED_BUILD_SHA: 'b'.repeat(64) }, 'artifact_mismatch'],
    [{ WECHAT_PRIVATE_KEY: '' }, 'ci_key_missing'],
    [{ WECHAT_CI_ROBOT: '0' }, 'invalid_robot']
  ]) {
    await assert.rejects(run('upload', overrides), { stderr: new RegExp(code) })
    assert.deepEqual(await readdir(temp), [])
    await assert.rejects(readFile(join(cwd, 'dist/wechat-receipt.json')), { code: 'ENOENT' })
  }
  const { stdout } = await run('upload')
  const data = await readFile(join(cwd, 'dist/wechat-receipt.json'), 'utf8')
  assert.equal((data + stdout).includes(vars.WECHAT_PRIVATE_KEY), false)
  const receipt = JSON.parse(data)
  assert.equal(receipt.commit, vars.GITHUB_SHA)
  assert.equal(receipt.desc, '骑学开发版 · main · ' + vars.GITHUB_SHA.slice(0, 10))
  assert.equal(receipt.sha256, vars.EXPECTED_BUILD_SHA)
  assert.equal(receipt.stage, 'development')
  assert.deepEqual(await readdir(temp), [])
})

test('Actions reports a safe upload stage and rejects missing SDK receipts', async t => {
  for (const scenario of ['timeout', 'empty', 'missing']) {
    const { cwd, temp, vars, run } = await actionsFixture(t, scenario)
    await assert.rejects(run('upload'), ({ stdout, stderr }) => {
      const logs = stdout + stderr
      if (scenario === 'timeout') {
        assert.match(logs, /upload_timeout/)
        assert.match(logs, /传输或等待微信回执/)
      } else {
        assert.match(logs, /upload_unconfirmed/)
      }
      assert.doesNotMatch(logs, /private-(progress|error)-text/)
      assert.equal(logs.includes(vars.WECHAT_PRIVATE_KEY), false)
      return true
    })
    assert.deepEqual(await readdir(temp), [])
    await assert.rejects(readFile(join(cwd, 'dist/wechat-receipt.json')), { code: 'ENOENT' })
  }
})

test('remote CLI sends a real authenticated HTTP dry run and refuses insecure remote addresses', async t => {
  const env = await fixture(t)
  const previous = config.wechatUploadToken
  config.wechatUploadToken = env.WECHAT_UPLOAD_TOKEN
  const server = createApiServer({ uploadWechat: input => uploadWechat(input, env) })
  t.after(async () => {
    config.wechatUploadToken = previous
    await new Promise(resolve => server.close(resolve))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  env.WECHAT_UPLOAD_API_BASE = 'http://127.0.0.1:' + server.address().port
  const args = [cli, '--remote', '--dry-run', '--desc', request.desc]
  const { stdout } = await exec(process.execPath, args, { env })
  assert.equal(JSON.parse(stdout).uploaded, false)
  assert.equal(JSON.parse(stdout).files, 5)
  env.WECHAT_UPLOAD_API_BASE = 'http://example.invalid'
  await assert.rejects(exec(process.execPath, args, { env }), { stderr: /invalid_api_base/ })
})
