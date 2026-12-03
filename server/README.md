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
