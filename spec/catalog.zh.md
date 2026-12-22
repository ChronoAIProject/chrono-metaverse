# Metaverse 模板迁移验收标准

[#707 路线图](https://github.com/ChronoAIProject/chrono-metaverse/issues/707) · [架构、存储与回退](../docs/design/chrono-app-template.md)

本次验收针对 `chrono-app-template-migration` 工作区相对 `1f610ff` 的变更。勾选表示下表所列的本机验证通过。权限和故障覆盖由不同层级的用例共同提供，并未在每种设备、每个接口上重复所有组合。上游示例仅作源码对照。

| 条件 | 本地证据及结果 |
| --- | --- |
| A1–A3 | [需求、数据、运行时、切换和回退决策](../docs/design/chrono-app-template.md)。模板 `85a5666`，宿主固定 Summer `833d868f` |
| B1–B3 | 用同一二进制分别启动默认端口、仅 PORT、BIND 与 PORT 并存的实例。冲突、缺受众及文件或值不合法的进程非零退出。不可达库下健康、身份和空间读均 503，静态配置 200。外部文件改为 gallery / holo 并关停助手成功。[配置校验](../api/crates/metaverse-api/src/catalog.rs) 和 [环境变量](../api/crates/metaverse-api/src/config.rs) 单测通过。Verus 对 valid_app、assistant 两个生产函数验证通过 |
| B4–B6 | 同一个模拟断言并发发给两个进程，200 和 401 各一次。重启后重放 401，新断言 200，取钥失败 503。Cookie 单独请求 401。[权限与目录集成测试](../api/crates/metaverse-api/tests/api.rs) 覆盖角色和身份拒绝，[对照记录](../docs/design/chrono-baseline-results.md) 核对新旧路径和授权 |
| C1–C3、D5、D7 | [网页测试和切换记录](../web/README.md) 覆盖按需加载、配置失败、原链接、新旧静态包切换、断线重连和桌面及触控模拟像素变化。采用 Chrome 和本机夹具 |
| C4 | [OAuth 集成测试](../api/crates/metaverse-api/tests/oauth_support/mod.rs) 覆盖跨副本刷新、来源、CSRF、撤销和重连。另用旧会话通过新服务并切回 |
| D1 | Rust 工作区 390 通过，3 项默认忽略（自备真实文件、峰值内存、1 GiB 扫描）。网页单测 855、端到端 52、SDK 506、Python 重建 641 通过。场景导入两例通过。开发设施 39 通过，硬编码 27018 的检查跳过，实际副本集在 27287。Rust 格式、Clippy、cargo-deny 四项、1.100.1 编译与网页及 SDK 的静态检查、类型、格式、构建通过 |
| D2–D5 | [重建接管用例](../api/crates/metaverse-api/tests/rebuild.rs) 在 A 领取后令租约过期，B 以第 2 次尝试接管。A 返回 LeaseLost，B 成功，草稿修订为 1。[执行器](../api/crates/metaverse-api/tests/runner.rs)、[时间线](../api/crates/metaverse-api/tests/timeline.rs)、[事件](../api/crates/metaverse-api/tests/events.rs) 和新旧程序对照分别覆盖停止、越界预览、断库、丢响应和重复投递 |
| D6–D7 | [API 对照](../docs/design/chrono-baseline-results.md) 和 [开发入口](../infra/dev/README.md) 记录范围。另在本机运行 `mise run app-dev check`，并发 8，每路预热 16 次再测 200 次。配置、匿名身份预期拒绝、原目录、模板目录 P95 各 1.92、1.64、6.45、7.18 毫秒，800 次结果符合预期 |

第一次全量回归中，独立 MongoDB 8.0.23 进程触及本机文件描述符上限，时间线 23 例失败。只提高该进程软上限至 65536，原目录恢复，按 6 个测试线程重跑通过。未改变系统全局上限。数据库断连后 `/api/healthz` 仍可返回 200，业务操作返回 503，运维应同时检查业务错误。

**验证边界**　镜像构建输入、部署规格、分支与摘要固定规则按源码和本地脚本核对。Docker 服务不可用，未构建镜像。未执行远端 CI、线上发布、真实 NyxID 写入、真机或硬件 GPU 验证。

## A　架构与存储　#708

- [x] A1　对照宿主 `1f610ff` 和模板 `85a5666`，访客、浏览器、代理与运维各有原入口、替换风险、负责方和可观察结果。
- [x] A2　核对两边 Rust、网页锁文件。从 `3aff548` 的 `order`、`order_cluster` 分派追至写入、查询与故障断言。每类操作能查到权威源、隔离键、回执、陈旧窗口、竞争和恢复策略，成本估算注明假设。
- [x] A3　B、C 按同一配置、身份与目录契约实现。D 能据此准备旧数据，复验生产入口、故障与回退。接入不依赖改动生产数据、NyxID 注册或新增 Redis。

## B　服务启动与代理　#709

- [x] B1　用实际二进制启动，分别给出 `BIND`、`PORT`、两者同时配置及均缺省，验证前者优先、默认 8080。端口占用、身份配置不全时非零退出。检查 Summer 注册同一 `AppState` 并实际提供路由。索引完成前健康、业务与身份接口返回 503，完成后 `/api/healthz` 返回 200。检查请求编号、公开限流、超时和请求体上限仍生效。
- [x] B2　匿名 GET `/api/app` 返回 200、`no-store` 和且仅有 `name`、`permissionNamespace`、`layout`、`theme`、`assistant`。默认依次为 `Chrono Metaverse`、`metaverse`、`workspace`、`cma`、`true`。替换 `APP_CONFIG_PATH` 后重启，验证名称、布局与主题生效。环境开关 `NYX_ASSISTANT_ENABLED=false` 返回布尔假。
- [x] B3　逐一注入文件缺失、坏 JSON、未知字段、空白或超长名称、控制字符、错误命名空间、非法布局、主题或开关，启动失败。用 Verus 核对生产函数 `config_policy::valid_app` 的长度边界 0、1、80、81 及另外两个必要条件，核对 `assistant` 仅显式假时关闭。另测文件解析、环境值与 HTTP 输出。公开响应、目录和日志无密钥或令牌。
- [x] B4　模拟 NyxID 发行合规断言，GET `/api/v1/me` 仅返回当前 `subject` 和 `serviceId`，禁止缓存。无断言、仅 Cookie、重复头、错误签发方、受众、服务、过期或重放均 401。新实例无可用公钥且取钥失败或登记失败时 503，不进入业务写入。两个实例并发使用同一断言只有一次 200，重启后在有效期内重放仍 401。
- [x] B5　以旧 `/api/openapi.json` 的方法、路径、操作名、鉴权和参数为基准。新旧程序的旧目录一致。`/api/nyxid/openapi.json` 只新增 `getAppConfig` 和 `getMyIdentity`，无管理及会话操作。两个目录分别加 `?spaceId=front-hall`，只剩指南与该空间字面路径，参数无 `space_id`，引用可解析。非法编号返回 4xx。
- [x] B6　用不同主体操作同一组织空间。管理员可发布，成员和观察者写入 403，不可见资源 404，写入时角色服务失联 503。显式受限凭证不得改用已保存授权。开启能力检查后按原操作核对缺权拒绝，重建仍按空间管理权校验。拒绝请求不生成业务记录。

## C　网页与查看器　#710

- [x] C1　首次打开 `/`，核对名称、配色和布局随有效配置改变，原 `metaverse:appearance` 选择保留。用生产构建的网络记录确认首页未提前下载工作台与三维查看器，访问对应路由后按需加载。助手关闭时不加载助手，不发起授权。
- [x] C2　单独让配置请求超时、返回 404、500 或错误结构。外壳回落到默认样式，助手保持关闭。直接打开可用的分享链接仍能查看。恢复合法配置后重新打开页面，配置重新生效。
- [x] C3　桌面和手机分别验证 `/s/{id}?view=raw&style=blocks#share=…`、`/u/{id}#share=…`、`/preview#t=…`、`/connect`、`/workspace`，覆盖刷新、后退、三种视图、切换样式、回放及夹具模式。画布有场景、交互可用，片段令牌保留且不出现在请求 URL。预览无时间轴，响应不缓存。
- [x] C4　用旧会话访问 `/api/auth/nyxid/session` 和授权工作台，验证原 Cookie 路径、查看与分享。来源或 CSRF 校验失败不能修改资源。并发刷新不覆盖较新凭据，断开后旧会话失效。使用模拟提供方验证重新连接，浏览器会话与代理断言不能互换。

## D　集成、故障与回退　#711

按 [本地入口](../infra/dev/README.md) 使用模拟 NyxID 与专用 MongoDB 副本集。用旧版本准备公开和未列出空间、组合、草稿、有效凭证、历史提交和事件，记录空间头、资源哈希及可见字段。切换候选时沿用该测试库和同一签发方、密钥配置。生产入口指本机运行发布用的服务程序及构建产物。等待完成通知或一次阻塞等待，未得完成信号则标为待验。

- [x] D1　按 [API 检查](../api/README.md) 设置 `METAVERSE_TEST_MONGODB_URI`，不跳过数据库测试。执行 Rust 格式、Clippy 和 `cargo test --workspace --locked`。在 `web/` 执行 `npm ci`、`npm run typecheck`、`npm run format:check`、`npm run lint`、`npm test`、`npm run build`、`npm run e2e`。在 `sdk/typescript/` 安装锁定依赖并构建、测试。另从生产入口复验 B、C，列出未覆盖项。
- [x] D2　原公开链接可匿名读，未列出空间须持有效分享令牌。先预热缓存再撤销令牌，新的受限请求不得读出旧数据。组合只能读授权成员期，预览不能跨空间取资源或读取超出基础版本的已发布资源。旧快照、时间线及事件公开字段与基线一致。
- [x] D3　走 `/api/v1/spaces/{id}/rebuild/` 上传本地产物并交包。202 和任务号只表示受理。中断执行器，由另一实例接管，核对任务尝试次数、终态和草稿修订，失去租约的旧执行器写不进去。重传同一分片无重复，缺失或越权资源不能发布。参考 [重建](../api/crates/metaverse-api/tests/rebuild.rs) 与 [租约测试](../api/crates/metaverse-api/tests/runner.rs)。
- [x] D4　并发发布同一有变化的草稿，分别用新断言，核对只新增一个提交，旧修订或冲突写不能覆盖。再模拟提交后丢失响应，用新断言核对草稿状态和历史再决定重试。同包重建无变化时 `unchanged` 且序号不增。重启后最新头、历史版本、预览权限与资源引用一致。参考 [时间线测试](../api/crates/metaverse-api/tests/timeline.rs)。
- [x] D5　断开查看器后新增提交、重复投递同一来源事件，再送晚到或更正记录。重连补齐缺口，同键事件只计一次，更正后重算状态，内部字段不泄露。中断数据库连接不得返回虚假写入成功，恢复后对账确认已提交结果。启动就绪标志不能替代数据库故障测试。
- [x] D6　同机、同输入、同并发度分别记录基线和候选的冷读、热读、首次写、重复写及恢复。新增接口单列。附样本量、P95 毫秒、吞吐、错误数、预期拒绝数、取钥和角色调用数、最终头与事件数。记录桌面和手机首屏请求及资源大小，区分夹具与实际 API，不外推线上容量。
- [x] D7　核对双环境配置、构建输入、镜像摘要来源、探活和数据库隔离。在本地切回旧程序及网页，原注册与密钥不变，旧版可读切换前后提交和资源，原分享、会话与受限工具仍可用。出现不一致即停止切换，按架构文档保全数据和回退。另列未执行的镜像、远端 CI、平台发布及生产验证。
