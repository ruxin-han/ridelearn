// Run the heavyweight SDK outside the knowledge API and its credential environment.
const { writeFileSync } = require('node:fs')
const ci = require('miniprogram-ci')
const { appid, project, version, desc, robot, receipt } = JSON.parse(process.argv[2])

async function main() {
  const target = new ci.Project({
    appid, type: 'miniProgram', projectPath: project,
    privateKeyPath: process.env.WECHAT_PRIVATE_KEY_PATH,
    ignores: ['node_modules/**/*', '.git/**/*', 'project.private.config.json']
  })
  const result = await ci.upload({
    project: target, version, desc, robot, setting: { es6: true }, onProgressUpdate() {}
  })
  writeFileSync(receipt, JSON.stringify({
    success: true,
    strUint64Version: result?.strUint64Version,
    subPackageInfo: result?.subPackageInfo
  }), { mode: 0o600 })
}

main().then(() => process.exit(0), error => {
  console.error(error?.message || 'ci upload failed')
  process.exit(1)
})
