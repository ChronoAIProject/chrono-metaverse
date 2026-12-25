# chrono-metaverse

实体空间的数字孪生 + 虚拟扩展，按一条时间线记录和回放。

- 导入 Scaniverse 扫描模型，AI 按扫描轮廓重建出干净的优化模型；虚拟区可以用方块建造
- 新建空间默认凭分享链接查看，管理员也可以设为公开。访客可查看三种视图并回放时间线
- 所有更新走接口，鉴权和权限完全使用 NyxID：每个 agent 一把 NyxID agent key，能做什么由人在 NyxID 里配置
- 多个空间可组合展示，跨空间事件同步回放
- 部署在 chrono-cd，数据存 MongoDB

## 目录

```
app.config.json  chrono-app-template 的站点名称、权限命名空间、布局和主题
api/          接口服务：Rust 工作区（Summer + Axum + MongoDB + utoipa）
  crates/metaverse-core   区块编码、内容哈希、回放、操作、形状词表（纯计算）
  crates/metaverse-api    公开读、写、管理接口；NyxID 身份令牌校验与组织角色查询
web/          查看器与 Nyx 助手工作台：React + Vite + three.js，nginx 托管
desktop/      Chrono Studio 本地工作室，离线打开 GLB，用本机 Blender 渲染并保存工程
recon/        本地重建工具：Python（扫描对齐、网页用模型、结构和物体、AI 物件集、重建工作台 metaverse-recon）
sdk/typescript  metaverse 命令行与建造脚本工具包
infra/
  api/ web/           两个镜像的 Dockerfile（构建上下文是仓库根目录）
  chrono-cd/          chrono-cd 应用规格（app.json）与部署说明
  dev/                本地全套：模拟 NyxID、一键启动脚本
docs/         整体设计、建设计划、形状词表、教程
spikes/       第 0 阶段验证代码与结果
.github/      持续集成（ci.yml）与镜像构建（publish.yml）
```

## 先在本地检查滨海湾

**写建造脚本**用[源码工具包](sdk/typescript/README.md) `@chrono-metaverse/sdk`。这是私有工作区包，从源码构建，无需全局安装。**接入网页助手**看[工作台](web/src/workspace/NyxAgentPanel.tsx)和[网页依赖](web/package.json)。网页从发行附件安装 [Nyx Assistant SDK v0.1.0](https://github.com/ChronoAIProject/nyx-assistant-sdk/blob/v0.1.0/README.md)，由用户授权服务，工作台决定开放哪些页面操作。

用支持直接运行 TypeScript 的 Node.js 22.18 及以上版本。在全新检出的仓库根目录运行以下命令，无需启动服务或登录。

```sh
npm ci --prefix sdk/typescript
npm run build --prefix sdk/typescript
cd scenes/marina-bay
npm run build -- --plot ''
npm run check -- --plot '' --json
```

第二步生成 `sdk/typescript/dist/cli.js`。[场景脚本](scenes/marina-bay/package.json)用这个入口构建外景，在当前目录写出 `out/ops.ndjson` 和变化清单 `out/result.json`。检查会重新运行建造脚本。对照清单和检查输出，两处的 `opCount` 都应为 671，检查返回 `ok: true`、`outside: []`。

保留两处空参数。省略时会选默认地块，全新检出会报「地块 marina-bay-exterior 不存在」。空参数选择实体区（`physical`），这里没有拉取过数据，`baseSeq` 为 0，没有地块边界可供验证。[受保护的楼体](scenes/marina-bay/README.md)也不在这 671 条操作里。这一步只验证本地生成和空基线下的范围，不能据此上传或判断远端是否已应用。

若看到「建造脚本出错：未知的编辑版本」，检查 [build/exterior.edit.json](scenes/marina-bay/build/exterior.edit.json) 的 `version`。可在独立副本里把它改成 2 复现（检查退出 1），还原为原始的 `{ "version": 1 }` 后重新构建并检查。失败后不要把旧的 `out/` 当成本次结果。

预览和截图另需在仓根的 `web/` 中运行 `npm ci && npm run build` 生成 `web/dist`。截图还需可用的 Chromium，场景的 `shot` 脚本指定了 macOS 路径，其他平台可在场景目录用 `node ../../sdk/typescript/dist/cli.js shot --browser <浏览器路径>`。

需要访问服务时，先核对[调用方式](sdk/typescript/README.md#两种调用方式)。`direct` 向本地开发令牌服务请求模拟身份，只用于开发测试。默认的 `nyxid` 通过 NyxID 代理按获批身份和权限访问，自动建造用独立获批的 Agent Key。远程写入另需目标空间授权和实际服务回执。

## 本地 Blender 渲染

用 Chrono Studio 打开自带的「松影会客厅」、导入 GLB，或从 staging 下载公开空间。取景后点「渲染当前镜头」，本机 Blender Cycles 会输出 PNG 和可继续编辑的 `scene.blend`。普通预览和桌面渲染都能在没有独立显卡的 Apple 芯片 Mac 上完成。

![松影会客厅，使用本机 Blender Cycles 渲染的 4K 成片缩略图](desktop/studio-render.jpg)

| 想做什么 | 从哪里开始 | 输出 |
| --- | --- | --- |
| 自己选机位，继续在 Blender 中编辑 | [安装和使用 Chrono Studio](desktop/README.md) | 16:9，最高 3840 × 2160，PNG 和 Blender 工程 |
| 不打开应用，批量拍摄在线空间 | [命令行试拍、离线复拍和批量出图](tools/cinema/README.md) | 21:9，默认 3360 × 1440，PNG 和机位记录，可选 Metal |

导入时记录空间版本。保存到本机后可以断网渲染，灯光和材质调整留在本地。两种流程都无需部署渲染服务器，也不会自动改写网页。

## 快速开始（本地全套）

首次体验可在仓库根目录运行 `mise run app-dev demo`，打开 [本地前厅](http://127.0.0.1:5173/s/chronoai-lobby)。此模式在本机 MongoDB 导入仓库的第 4 版演示包，首页直接显示“打开演示前厅”。首次需要联网下载约 40 MB。普通开发模式仍保留原有分享权限和空库行为。[真实数据验收](infra/dev/README.md#本地前厅)

应用沿用 [chrono-app-template 的宿主架构](docs/design/chrono-app-template.md)。[验收标准](spec/catalog.zh.md) 覆盖配置、代理身份、工作台、数据恢复和回退。使用 mise 时，首次检出先阅读并信任本仓的 `mise.toml`，运行 `mise run app-dev` 启动，`mise run app-dev check` 验收，`mise run app-dev down` 停止。也可直接使用下面的脚本。

需要 Node 22、Rust（`rustup`，版本由 `api/rust-toolchain.toml` 固定）、Python 3.13（推荐 [uv](https://docs.astral.sh/uv/)）和一个 MongoDB 副本集（没有的话脚本会提示怎么装）。

```bash
infra/dev/up.sh       # MongoDB（复用或新起）+ 模拟 NyxID + 接口服务 + 网站
# 网站      http://127.0.0.1:5173/
# 接口服务  http://127.0.0.1:8080/api/healthz
# 模拟 NyxID http://127.0.0.1:8090（组织角色见 infra/dev/org-roles.json）

# 以 chronoai 组织的 admin（alice）身份建一个空间，复制创建响应中的 shareToken.token
node infra/dev/call.mjs --as alice POST /api/v1/admin/spaces \
  '{"id":"front-hall","name":"公司前厅","owner":{"kind":"org","id":"chronoai"}}'
# 然后打开 http://127.0.0.1:5173/s/front-hall#share=<分享令牌>

infra/dev/down.sh     # 停止
```

不连后端只看网站：`cd web && npm ci && npm run dev:fixtures`，打开首页上的演示空间。各部分的单独命令见 [api/README.md](api/README.md)、[web/README.md](web/README.md)、[infra/dev/README.md](infra/dev/README.md)。

## 部署

- 镜像：合入 `dev` 后发布并部署测试版，合入 `main` 后发布并部署正式版，推到 `ghcr.io/chronoaiproject/chrono-metaverse-{api,web}`（标签：7 位提交哈希、分支名；`latest` 只给 `main`；部署一律按摘要固定）。
- 部署：chrono-cd 的 ChronoAI 组织下，项目 `metaverse`、应用 `chrono-metaverse`，服务 `metaverse-web` / `metaverse-api` 加 MongoDB 插件（处理服务已下线，重建在本地做，见 [docs/design/server-slim.md](docs/design/server-slim.md)）。规格和完整步骤（设为公开、提交、NyxID 注册、导入演示数据、回滚）见 [infra/chrono-cd/README.md](infra/chrono-cd/README.md)。

## 持续集成与分支保护

`dev` 是默认开发分支和测试版来源，沿用现有 `chrono-metaverse` 测试部署；`main`
负责独立的 `chrono-metaverse-prod` 正式部署。开发 PR 合入 `dev`，发布正式版时从
`dev` 提 PR 合入 `main`。合并后删除短期分支，保留这两个长期分支。

两条分支分别使用只允许 `dev` 的 `staging` 环境和只允许 `main` 的 `production`
环境，部署配置与数据库隔离。手动运行同样检查分支，不从其他分支发布。

`dev` 和 `main` 的必过检查只绑定 GitHub Actions 的 `CI Gate`（名称保持固定）。它等待
[ci.yml](.github/workflows/ci.yml) 中的全部 CI 任务，只有所有任务都成功才通过；失败、取消或跳过均不通过。
因此，调整各任务的显示名称无需再修改 GitHub 分支保护。新增、删除或修改 job ID 时，同步维护
`ci-gate.needs`，让它覆盖所有 CI 任务。可选组件的跳过在任务内部处理，使任务本身正常成功。

## 文档

- [整体设计](docs/ARCHITECTURE.md)、[建设计划](docs/BUILD_PLAN.md)、[进度报告](docs/PROGRESS.md)、[形状词表](docs/SHAPES.md)、[重建开源方案调研](docs/research/scan-to-model.md)
- [NyxAgent 接入](docs/NYXAGENT.md)：使用独立 Agent Key 流式聊天、预览空间及恢复中断请求
- [建造教程](docs/tutorials/build-space.md)：用 Claude Code / Codex 建造空间、给 AI 配 agent key、写事件、组合空间
- [开发教程](docs/tutorials/cloud-claude-code-nyxid.md)：在云端用 Claude Code 连接 NyxID 开发、部署、注册 NyxID 服务
- [重建教程](docs/tutorials/reconstruct-with-ai.md) 和[方法论](docs/methodology/README.md)：从扫描到逼真的数字孪生——采集、本地重建、逐件建模、多人评审、贴图、写回上线
