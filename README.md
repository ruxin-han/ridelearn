# 骑学 RideLearn

为每天骑行通勤 1 小时设计的语音优先学习助手。早晨 30 分钟输入，晚上 30 分钟主动回忆与输出，覆盖英语、表达、心理学和大模型四类课程。

晚间提供无感计时的对话教练：不展示倒计时，以自然语音提示控制节奏；通过“自己的话解释、真实例子、概念边界、压缩总结”四轮追问判断掌握程度，并在表达过短、缺少例子或逻辑关系不清时即时给出纠正和句式脚手架。H5 可调用浏览器语音识别，其他端当前支持文字输入，接入平台语音插件后可获得完整语音体验。

## 本地运行

```bash
pnpm install
pnpm dev:h5
```

浏览器打开终端显示的本地地址。H5 端默认播放整段课程录音。线上录音需要配置课程服务地址。

## 构建

```bash
# H5 / 可进一步用 HBuilderX 或 Capacitor 打包为 App
pnpm build:h5

# 微信小程序（首次发布前请在 src/manifest.json 填入自己的微信小程序 appid）
pnpm build:weapp

# 原生 App 资源（安装包需在 HBuilderX 中签名或云打包）
pnpm build:app
```

微信开发者工具导入 `dist/build/mp-weixin`。iOS / Android 使用 HBuilderX 导入项目后进行云打包。App 已配置包名 `com.ruxin.ridelearn`，iOS 已声明音频后台模式。

上传微信开发版前，可用 `npm run wechat:upload -- --devtools --dry-run --desc "检查骑学版本"` 核对本机工具和构建包。独立服务器可通过微信官方 SDK 上传，发布电脑也可用 `--remote` 调用受保护的接口。[配置上传方式、试运行和核对回执](server/README.md#微信开发版上传)。

### GitHub Actions 自动上传微信开发版

[WeChat development](https://github.com/ruxin-han/ridelearn/actions/workflows/wechat-development.yml) 在合入 `main` 的小程序源码、构建依赖、随包课程目录或上传流程有变化时自动构建并上传开发版。面向 `main` 的拉取请求只构建和测试。工作流不会提交审核、发布正式版或更新微信云函数。

1. 在微信公众平台找到 AppID `wx8cb2bf5947ae4ec6` 的「开发管理 → 开发设置 → 小程序代码上传」。将代码上传密钥文件的完整内容（含首尾行）保存为 [仓库 Actions Secret](https://github.com/ruxin-han/ridelearn/settings/secrets/actions/new) `WECHAT_PRIVATE_KEY`。密钥不能提交到仓库。已有密钥请直接使用，无需重置。
2. 默认用微信机器人 1。需要更换时，设置仓库变量 `WECHAT_CI_ROBOT` 为 1–30。若启用了微信 IP 白名单，可将 `WECHAT_UPLOAD_RUNNER` 设置为受控 Linux 执行器的唯一标签，并将其固定出口 IP 加入微信白名单。该执行器需要 Git、Node 24 运行环境及 GitHub CLI。
3. 在 Actions 选择 **WeChat development → Run workflow → main** 可手动补传。只验证时勾选「仅构建和验证」。新配好密钥后请发起新运行。若主分支已有更新，旧运行会停止上传，避免覆盖新包。

构建任务核对类型、播放逻辑、分包音频和版本，保留 `mp-weixin-<提交号>` 七天。上传任务单独下载并比对构建摘要，仅上传步骤使用密钥，完成后清除临时密钥。成功时保留 `wechat-receipt-<运行号>-<尝试次数>` 三十天，可用其中的版本、提交号、机器人和上传时间对照「微信公众平台 → 版本管理 → 开发版本」。未配置密钥会显示 `ci_key_missing`，此时可下载已构建的包，但微信没有收到新版本。

在微信后台按备注 `骑学开发版 · main · <提交号前 10 位>` 核对每次上传，同一版本号可以对应多次构建。Actions 使用微信 SDK 直接上传，最多等待 6 分钟。日志显示当前阶段和耗时。遇到 `upload_timeout` 或 `upload_unconfirmed` 时，先核对机器人、备注和时间，确认没有对应记录后再手动补传。服务端和本机命令仍使用原来的超时与传输设置。

课程音频的每周发布仍由独立工作流处理。GitHub 默认令牌写回的课程快照不会触发新的推送工作流，需同步更新随包内容时可从最新 `main` 手动运行。

## 试听和更换旁白

在「今日」的「今日双程」旁或「我的」顶部打开「音色设置」，点「原版旁白」或「沉稳男声」试听。只有点击「使用这个音色」才会保存到当前设备。直接关闭或离开页面会停止试听，保留原设置和学习进度。

- 微信小程序和 App 的 28 天内置课程均有两套中文音轨，英语盲听原文共用同一段录音。更新课只有在男声早晚两条音轨都已发布时才会提供男声。播放页会标明本次实际使用的旁白，遇到缺失时使用原版，保留用户偏好。
- H5 早晚课使用完整录音，试听使用预录样本。额外的对话教练使用浏览器语音。英语前三轮可以单独减速，减速会增加实际播放时间。预设和选择仅存于本机，不会同步独立网站中的自定义音色。

男声音频已包含在源码中，常规构建不需要语音服务或密钥。更新内置课文案后，用 Node 24、FFmpeg、FFprobe、`sherpa-onnx-node@1.13.8` 及对应平台的运行库，按发布工作流配置 `KOKORO_MODEL_DIR` 指向解压的 `kokoro-multi-lang-v1_1`。运行 `npm run audio:deep` 重新生成 106 个中文片段，再运行 `node scripts/build-builtin-audio.mjs` 检查两套音频。周更任务复用已录制的讲解和练习。更新课的原文节选由两种旁白共用，新增未录音的节选会在构建时本地合成。

部署时先发布课程和音频，确认 `voice-1`、`voice-2` 下的完整音轨可访问，再部署微信云函数并上传小程序。仅替换小程序包时，新音色可能只能使用前台分包播放。

## 后台播放

微信小程序与原生 App 优先使用平台背景音频管理器。每一程使用一条 30 分钟的在线音轨，包含导读、示例、分段语音提示和自主练习的留白。练习期间没有连续旁白。内置课程的固定地址由 GitHub Pages 发布任务生成，旧版小程序也使用这些地址。

网络播放失败或卡住时，微信会按片下载整条课程，校验版本、长度及顺序，再从最近位置继续前台播放。下载也失败时，内置课程可进入精简练习，结束不计整课完成。播放器只在收到音频进度后显示播放中，失败或提前退出不会自动记录完成。H5 端的播放结果无法用来验证微信锁屏播放。

微信预览保留合法域名检查。1.4.1 起，微信端通过云函数同步课程、获取更新课的备用音频，避免直接调用 `wx.request` 和 `wx.downloadFile` 访问未配置的域名。后台音频仍由微信原生播放器直接播放。首次加载分包和获取更新课音频需要联网。

### 发布微信课程服务

在小程序关联的云开发环境中部署 `ridelearnCourses`。生产构建的 `VITE_WECHAT_CLOUD_ENV` 应与部署的环境 ID 一致。使用已登录的微信开发者工具 CLI，在项目根目录执行以下命令。将 `WX_ENV` 和 `WX_APPID` 设为目标环境 ID 和小程序 AppID。

```bash
node scripts/stage-wechat-cloud.mjs --catalog-only
cli cloud functions deploy --env "$WX_ENV" --paths "$PWD/dist/cloudfunctions/ridelearnCourses" --appid "$WX_APPID"
```

新版部署目录只带课程目录及云函数代码。整条录音由云函数按需分片读取。云函数在收到同步请求时检查缓存，正常每 5 分钟重新获取一次课程清单，超时则返回上次可用版本，1 分钟后再试。更新随包目录时需重新打包部署。小程序启动时先展示本地缓存和随包目录中较新的版本，成功同步后再刷新。课程库和「我的」会标明来源。

### 播放回归检查

使用 Node.js 24 执行以下检查。第一条模拟播放器事件，最后一条核对微信构建包中的实际音频与课程时间表。

```bash
node --test scripts/test-*.mjs server/tests/*.test.mjs server/audio/*.test.mjs
pnpm build:weapp
node scripts/build-builtin-audio.mjs dist/build/mp-weixin
```

在有 FFmpeg 和 FFprobe 的环境中，运行 `KNOWLEDGE_PUBLIC_DIR=dist/english-check node scripts/build-builtin-audio.mjs --render --english-only` 可单独生成两种旁白共 14 条英语早课。渲染会逐秒比对三轮英文原声。重新录制原文时需同步校准 `src/data/builtinAudioPlan.ts` 中的句子边界及 `scripts/verify-english-tracks.mjs` 中的时长。发布时保留原路径，由客户端加上 `?v=3` 更新缓存。

登录微信开发者工具后，可按 `scripts/check-wechat-preview.mjs` 文件头的说明运行模拟器检查。另用鸿蒙微信扫码真机预览，分别播放内置和云端的早晚课程。确认能听到开场、暂停后能恢复、切至后台和锁屏后下一条提示仍然响起。第 1 天早课在 00:00、02:00、04:00 报轮，在 00:06、02:06、04:06 自动播放整篇英文。确认英文开头能听到 “Most people believe”，再锁屏检查下一轮报轮和英文。若显示「前台播放」，请保持页面打开，此时无法验证锁屏。提前退出应保持原进度，听完后只记一次。

## 课程方法

- 主动回忆：先答再看，避免“看懂了”的熟悉感。
- 首次学习：第一次接触某门课时先唤醒已有认知并做预测；允许回答“不知道”，不制造虚假的“上次内容”。
- 间隔复习：核心知识在 1、3、7、14 天后再次出现。
- 交错练习：英语、表达、心理、大模型轮换训练。
- 费曼输出：每天晚间把知识讲给一个假想的外行。
- 刻意练习：每次只纠正一个具体弱点。
- 双重编码：骑行中听，停车后看关键词卡。

### 英语专项：深度啃透一份语料

英语线参考尚雯婕公开分享中常被概括的“听写—查清—模仿—背诵到接近原速”训练，并针对骑行安全做了改造：同一段约 70 秒的原创录音分七课训练，骑行中只做盲听、听辨、跟读和复述，文字听写与原文校对必须停车后完成。最后加入个人观点迁移，避免只会背诵而不会真实表达。

微信小程序和原生 App 的内置英语早课会先播轮次提示，再播放英文原文。三个轮次分别关注主题、人物与关键词、语气与结论。三轮结束后进入 13 句精听和跟读。H5 使用同一份英文录音，语速设置只影响英文。各端均可自动进入下一阶段，跳过按钮仅供停车后使用。

## 安全说明

骑行前完成选课和播放操作。骑行中不要看屏幕或操作设备，音量应保持能够听见道路环境声。建议遵守当地交通法规，不佩戴会完全隔绝环境声的耳机。

## 数据

当前版本使用设备本地存储保存学习进度，不上传个人数据。后续可增加账号同步、真实课程音频、语音识别与 AI 反馈。

## AI 前沿简报

大模型课程由固定底层知识改为“最小基础 + 每周前沿”。运行 `pnpm refresh:ai` 会从 Hugging Face Daily Papers 和公开 Model Hub 获取近期论文与文本生成模型，更新 `src/data/ai-briefing.json`。仓库中的 GitHub Actions 工作流会在每周一 UTC 00:00（北京时间周一 08:00）自动刷新并提交变化，也支持手动触发。

自动榜单仅用于发现候选。课程要求继续核查论文正文、代码仓库、模型卡、许可证、评测口径和真实场景成本，不能把热度直接当成技术结论。

## 自增长知识服务

`server/` 提供可独立部署的知识服务：从 OpenAlex、Crossref、Hugging Face 与 arXiv 采集并交叉核验公开学术元数据，使用稳定 DOI/arXiv ID 去重，累积写入 SQLite，随后拆成带来源和核验边界的课程。客户端启动时通过 `VITE_KNOWLEDGE_API_BASE` 增量同步，网络失败时使用本地缓存，再失败则使用内置 28 天课程。

```bash
cp .env.example .env
npm run knowledge:refresh
npm run knowledge:serve
```

详细配置、接口和生产部署边界见 `server/README.md`。远端课程采用 1、3、7、14 天复习间隔；完成时间保存在设备本地，不上传个人学习记录。

远端活动课程会生成早晚各约 30 分钟的 M4A 后台音频，包含来源摘要、阶段提示和主动回忆时间。GitHub Actions 每周更新知识快照、重建整套录音并发布静态同步接口。微信云函数、H5 和 App 默认从 `https://ruxin-han.github.io/ridelearn` 获取新课程，失败时自动回退。

## 1.6.0 整课录音与发布检查

课程文本在 `server/audio/builtin-lessons.mjs`、`paper-notes.mjs`、`listening.mjs` 和 `workshops.mjs`。每课安排主讲、对照案例、独立作答和参考答案。目录 117 的 28 门更新课附中文导读。之后新增且尚无人工导读的课程使用来源完整句和学科练习。资料身份核验不代表复现实验。练习中的示范回答供学员自行对照。

使用 Node 24、FFmpeg、FFprobe。可通过 FFMPEG 和 FFPROBE 环境变量指定本地程序路径。首次录制双语素材需安装上文的男声模型，原版录制使用 macOS 的普通话和英语声音。仓库 `server/audio/recordings` 已保存分段母带。改稿后执行 `node --input-type=module -e "import {buildBank,packSources} from './server/audio/bank.mjs'; buildBank(); packSources()"` 更新母带。对于每周新增的来源节选，Linux 环境安装 espeak-ng 即可。

在干净的输出目录和独立数据库生成本次快照的录音。重新发布同一批课程不需要重新采集。

```bash
export KNOWLEDGE_PUBLIC_DIR="$PWD/dist/publication"
export KNOWLEDGE_DB_PATH="$PWD/dist/publication.sqlite"
export KNOWLEDGE_PUBLIC_BASE_URL=https://ruxin-han.github.io/ridelearn
node server/audio/generate.mjs --both
node server/static-export.mjs
node scripts/build-builtin-audio.mjs --render
node scripts/check-publication.mjs
```

检查成品的完整解码、四段开头、逐段有声时长、整条音频时长、英文三轮原声、双音色配对和文件校验值。连续至少 2 秒低于 −45 dB 计作静音。有声时长包含提问和反馈。早课至少 17 分 30 秒、晚课至少 16 分钟有声，连续静音不超过 32 秒。质量报告随静态目录的 quality 文件夹发布。
