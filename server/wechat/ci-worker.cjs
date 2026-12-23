// Run the heavyweight SDK outside the knowledge API and its credential environment.
const { writeFileSync } = require('node:fs')
const ci = require('miniprogram-ci')
const { appid, project, version, desc, robot, receipt, useCOS } = JSON.parse(process.argv[2])

async function main() {
  const target = new ci.Project({
    appid, type: 'miniProgram', projectPath: project,
    privateKeyPath: process.env.WECHAT_PRIVATE_KEY_PATH,
    ignores: ['node_modules/**/*', '.git/**/*', 'project.private.config.json']
  })
  // Send fixed markers only. SDK progress can contain source paths and URLs.
  console.error('ridelearn:compile')
  let transferring = false
  const result = await ci.upload({
    project: target, version, desc, robot, setting: { es6: true }, useCOS,
    onProgressUpdate(task) {
      if (!transferring && /^(上传|upload)$/i.test(task?.message)) {
        transferring = true
        console.error('ridelearn:transfer')
      }
    }
  })
  const hasVersion = typeof result?.strUint64Version === 'string' && /^\d+$/.test(result.strUint64Version)
  const hasPackages = Array.isArray(result?.subPackageInfo) && result.subPackageInfo.length > 0
  if ((!hasVersion && !hasPackages) || result.error || result.success === false ||
      Number(result.errCode ?? result.errcode ?? 0) !== 0) return
  writeFileSync(receipt, JSON.stringify({
    success: true,
    strUint64Version: result.strUint64Version,
    subPackageInfo: result.subPackageInfo
  }), { mode: 0o600 })
}

main().then(() => process.exit(0), error => {
  console.error(error?.message || 'ci upload failed')
  process.exit(1)
})
