# RideLearn 自增长知识服务

这部分实现完整链路：公开学术元数据采集、稳定标识去重、第二来源交叉核验、知识拆分、课程生成、SQLite 累积存储、30 分钟课程音频和客户端增量下发。

## 本地运行

```bash
cp .env.example .env
node --env-file=.env server/pipeline/run.mjs
node --env-file=.env server/api.mjs
```

接口：

- `GET /health`：服务与知识版本。
- `GET /v1/sync?after=<version>`：只返回指定版本之后的新课程。
- `POST /v1/admin/refresh`：携带 `Authorization: Bearer <KNOWLEDGE_ADMIN_TOKEN>` 手动刷新。

设置 `KNOWLEDGE_AUTO_REFRESH=true` 后，服务启动时刷新一次，之后按 `KNOWLEDGE_REFRESH_HOURS` 周期刷新。生产环境必须使用持久化磁盘保存 SQLite、HTTPS 域名以及随机管理令牌；微信公众平台还需把 HTTPS API 域名加入 request 合法域名。

`npm run knowledge:update` 会一次完成采集、核验、快照、语音和静态接口导出。语音生成依赖 `espeak-ng`、`ffmpeg` 和 `ffprobe`；Docker 镜像已经内置这些工具。每门活动课程生成早晚各30分钟音频，阶段之间使用安静练习时间，确保锁屏后仍由同一个背景音频会话推进。

知识永久保存在 `server/data/knowledge-snapshot.json`，客户端与音频发布只保留最新28门活动课程，避免资源无限增长。`.github/workflows/publish-knowledge.yml` 每周刷新并发布到 GitHub Pages；私有仓库需要 GitHub Pro、Team 或 Enterprise 才能使用 Pages。首次发布可先在仓库 Settings → Pages 中把 Source 设为 GitHub Actions；也可配置仓库 Secret `PAGES_ADMIN_TOKEN`（细粒度令牌需 Administration 与 Pages 写权限），让工作流自动启用 Pages。无论 Pages 是否已启用，工作流都会先上传完整课程与音频制品，避免生成结果丢失。

## 核验边界

OpenAlex 条目通过 DOI 到 Crossref 交叉核对；Hugging Face 论文通过 arXiv 原始记录交叉核对。这里核验的是文献身份和摘要来源，不等同于独立复现实验，所以生成课程会保留来源和限制说明。未通过核验的候选只记录在流水线错误中，不会下发。

## 微信开发版上传

上传服务与课程同步共用 Node 24 服务。客户端、微信云函数、课程音频和 GitHub Pages 各自独立。本接口只上传小程序开发版，不会更新云函数、提交审核或发布正式版。GitHub Pages 只提供静态文件，不能承接此 POST 请求。

### 选择上传方式

先在仓库根目录构建 `npm run build:weapp`，确认构建使用生产环境课程和云开发配置。服务端只接受与 `src/manifest.json` 相同的 AppID 和版本号。默认读取 `dist/build/mp-weixin`。可将 `WECHAT_PROJECT_DIR` 指向已有的微信工程根目录，支持项目内的 `miniprogram/` 子目录。部署时将同一次构建的代码和产物作为一组只读文件，上传期间不要覆盖。换版本后重启服务。

**独立服务器**默认使用 [miniprogram-ci](https://developers.weixin.qq.com/miniprogram/dev/devtools/ci.html)。运行一次 `npm run wechat:install`，依赖与小程序隔离。在微信公众平台的「管理 → 开发管理 → 开发设置 → 小程序代码上传」生成代码上传密钥，将它保存到仓库和上传目录以外，只授权服务账号读取。建议将服务器出口 IP 加入白名单。不要把密钥发到聊天、客户端、请求正文或 Git。

在服务端环境或本地未跟踪的 `.env` 中设置以下选项。路径换成实际密钥路径。默认机器人编号 1，可选 1–30。

```dotenv
WECHAT_UPLOAD_PROVIDER=ci
WECHAT_PRIVATE_KEY_PATH=/run/secrets/ridelearn-upload.key
WECHAT_CI_ROBOT=1
```

**已登录的开发电脑**可以选择[微信开发者工具 CLI](https://developers.weixin.qq.com/miniprogram/dev/devtools/cli.html)。打开「设置 → 安全 → 服务端口」，本机命令加 `--devtools`，通过 HTTP 调用时在运行服务的电脑上设置 `WECHAT_UPLOAD_PROVIDER=devtools`。macOS 默认使用 `/Applications/wechatwebdevtools.app/Contents/MacOS/cli`，其他安装位置由 `WECHAT_CLI_PATH` 指定可执行文件绝对路径。若工具配置了访问令牌，在服务进程环境中提供 `WECHAT_DEVTOOLS_CLI_TOKEN`。无需开启获取登录票据或自动信任项目。不要对外暴露微信工具端口。

### 本机命令

版本号默认取自工程，传入 `--version` 可显式核对。每次必须提供 1–200 字符的单行说明。以下两条均只做检查，选好一种方式后去掉 `--dry-run` 才会上传。

```bash
npm run wechat:upload -- --dry-run --desc "更新课程音频和英文盲听"
npm run wechat:upload -- --devtools --dry-run --desc "更新课程音频和英文盲听"
```

### 通过服务端上传

`POST /v1/admin/wechat/upload` 默认关闭。用 `openssl rand -hex 32` 生成独立随机令牌，通过安全环境变量交给服务端和受信任的发布端。设置 `WECHAT_UPLOAD_TOKEN`，长度至少 32 个字符且不能复用课程刷新令牌。令牌持有人可发起真实上传。不要用 `VITE_` 前缀或把此接口开放给小程序。对远端仅使用 HTTPS，限制访问来源，代理超时建议高于 195 秒。

服务端运行 `npm run knowledge:serve`。发布端无需安装微信工具、上传密钥或构建文件，只需当前版本的仓库代码、上传令牌和服务地址。

```bash
export WECHAT_UPLOAD_API_BASE=http://127.0.0.1:8787
npm run wechat:upload -- --remote --dry-run --desc "更新课程音频和英文盲听"
```

也可直接请求 API。内容为 UTF-8 JSON，最多 4096 字节，拒绝查询串和额外字段。只允许传 `version`、`desc`、布尔值 `dryRun`。省略 `dryRun` 或传 `false` 会执行上传。示例使用 1.6.0。

```bash
curl --fail-with-body "$WECHAT_UPLOAD_API_BASE/v1/admin/wechat/upload" \
  -H "Authorization: Bearer $WECHAT_UPLOAD_TOKEN" \
  -H 'Content-Type: application/json' \
  --data '{"version":"1.6.0","desc":"更新课程音频和英文盲听","dryRun":true}'
```

### 回执和重试

- 试运行只验证构建、配置和本机工具状态，不会验证密钥签名、微信权限或出口 IP。返回 `uploaded:false`。有 `blocker` 时 CLI 退出码为 2，例如 `ci_key_missing`、`ci_not_installed`、`cli_port_disabled`。其他失败退出码为 1。
- 上传成功返回 `uploaded:true`、`stage:"development"`、构建摘要和时间。SDK 提供版本标识时保留为字符串。去「微信公众平台 → 版本管理 → 开发版本」核对，再按需设置体验版或提审。
- 默认将回执保存在 `.wechat-upload/`。同一版本和构建摘要再次请求时返回 `reused:true`，沿用上次上传时间，不再上传，修改备注也不会触发重传。若已在微信后台移除旧包并确需重传，先在服务端归档对应回执。多进程需共享同一可写的 `WECHAT_UPLOAD_STATE_DIR`，该目录应在构建目录和公开目录之外。
- 401 表示令牌有误，503 表示功能未配置或工具不可用，409 表示构建、版本或并发冲突。上传进程最长运行 180 秒。出现超时、回执无法确认、上传途中构建变化、回执写入失败时，先查微信后台，避免重复提交。服务异常中断可能留下 `active` 锁目录，核实无任务运行且确认后台结果后再移除空锁目录。

### Docker

默认镜像仍只包含知识服务。需要上传的主机可以用 `docker build -f Dockerfile.knowledge --target wechat -t ridelearn-upload .`。运行时只读挂载构建目录到 `/app/dist/build/mp-weixin`、密钥到 `/run/secrets/ridelearn-upload.key`，将回执目录持久化到 `/app/.wechat-upload`，用部署平台注入上面的环境变量。镜像不包含上传密钥、令牌或开发电脑上的构建产物。
