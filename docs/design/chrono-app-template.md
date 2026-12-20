# Metaverse 接入 chrono-app-template

[#708](https://github.com/ChronoAIProject/chrono-metaverse/issues/708) 为 [#707](https://github.com/ChronoAIProject/chrono-metaverse/issues/707) 确定兼容边界。**替换启动装配和网页外壳，保留空间数据、身份与发布协议。** 交付到可复现的本地候选。下文是源码审阅和设计决定，实测结果由 [SPEC](../../spec/catalog.zh.md) 逐项收证。

## 入口与分工

| 触发方 | [宿主 1f610ff](https://github.com/ChronoAIProject/chrono-metaverse/tree/1f610ff2d3071fd6f046f74fefd75b8fa33acca1) 的路径与风险 | 接入后应看到的结果 |
| --- | --- | --- |
| 持链接的访客 | [网页入口](../../web/src/App.tsx) 静态引入工作台和查看器。首页承担三维代码成本，重定向可能丢失片段令牌 | 同源读取站点配置，按路由加载。配置失效仍能打开原空间、组合和预览，按旧版本回放 |
| 浏览器用户 | [会话路由](../../api/crates/metaverse-api/src/auth/oauth/routes.rs) 使用限定路径的 Cookie。更换路径或密钥会让已授权用户断线 | 原登录和工作台继续使用原会话。助手单独授权，关停助手不影响公开查看 |
| 代理、SDK 与本地重建工具 | [工具发现](../../api/crates/metaverse-api/src/openapi.rs) 已支持字面空间路径。[授权器](../../api/crates/metaverse-api/src/auth/authorizer.rs) 按资源授予访问权。直接换目录会改变现有工具集 | 原工具名和范围稳定。代理可发现配置、核验自身身份，仍经原路径上传、编辑和发布 |
| 运维 | [进程入口](../../api/crates/metaverse-api/src/main.rs) 直接启动 Axum，索引和执行器有启动顺序。[发布流程](../../.github/workflows/publish.yml) 绑定两个独立环境 | Summer 装配同一服务。旧探活、部署变量和数据库继续有效，可按环境退回两个镜像 |

上游 [模板 85a5666](https://github.com/ChronoAIProject/chrono-app-template/tree/85a566659443c2076556025304b43414bf92466a) 提供[装配](https://github.com/ChronoAIProject/chrono-app-template/blob/85a566659443c2076556025304b43414bf92466a/api/src/main.rs)、[配置及目录约定](https://github.com/ChronoAIProject/chrono-app-template/blob/85a566659443c2076556025304b43414bf92466a/api/src/catalog.rs)。通用框架缺陷归上游。本仓负责适配与兼容测试，保留现有登录、权限词表和时间线，不引入模板讨论区、权限管理页或在线人数服务。NyxID 负责签发与连接范围，本站负责验签、防重放及业务授权。确定契约后 [#709](https://github.com/ChronoAIProject/chrono-metaverse/issues/709) 实施 API，[#710](https://github.com/ChronoAIProject/chrono-metaverse/issues/710) 并行实施网页，[#711](https://github.com/ChronoAIProject/chrono-metaverse/issues/711) 用同一候选做端到端验证。

## 启动与接口契约

按模板外部技能 [app-frameworks](https://github.com/ChronoAIProject/chrono-app-template/blob/85a566659443c2076556025304b43414bf92466a/.agents/skills/app-frameworks/SKILL.md) 设计存储和恢复。Heca 固定的架构、网页和质量角色分别复核数据路径、首屏及端到端、故障和性能。网页采用 `frontend-design` 和 `threejs-performance`，镜像输入及回退按 `chrono-cd` 检查。[本地基线与故障实测](chrono-baseline-results.md) 和 [网页验证](../../web/README.md) 分别记录生产入口和浏览器的证据。

仓库及模板都使用 Rust 1.97.0，另用 1.100.1 做全目标编译检查。保留两个编译期约束。

- [Summer #259](https://github.com/summer-rs/summer-rs/pull/259) 把日志计时器改为 jiff，消除已停止维护的 chrono（RUSTSEC-2026-0543）。宿主固定官方仓库提交 `833d868f202d7647cda22e3e86b5fa5c14cc5596`。该补丁未正式发布，构建需要可读取该提交。cargo-deny 要求 Git 依赖按提交固定，未豁免公告。
- `serde-toml-merge` 0.3.12 引入 toml 1.x，与 Summer 的 toml 0.9 表类型不兼容。锁文件沿用模板的 0.3.11。无锁复现后已向上游提交 [Summer #260](https://github.com/summer-rs/summer-rs/pull/260)。等待两项修复进入正式版后，改回 crates.io 来源并重跑编译、许可和启动验收。

从 [Cargo.lock](../../api/Cargo.lock) 和 [package-lock.json](../../web/package-lock.json) 对照模板的 [Rust 锁](https://github.com/ChronoAIProject/chrono-app-template/blob/85a566659443c2076556025304b43414bf92466a/api/Cargo.lock#L518-L520) 与 [网页锁](https://github.com/ChronoAIProject/chrono-app-template/blob/85a566659443c2076556025304b43414bf92466a/web/package-lock.json)。两边均用 Axum 0.8.9、Tokio 1.54.1。宿主基线未引入 Summer，候选采用模板的 summer 0.7.2、summer-web 0.7.3。保留宿主 MongoDB 驱动 3.10.0、React 19.2.8、TypeScript 5.9.3、Vite 7.3.7、助手 SDK 0.1.0 和 Three.js 0.184.0。模板对应前五项为 3.10.2、19.3.1、7.0.2、8.4.0、0.3.0，升级须另验工作台和模型兼容性。

1. 启动时读取内嵌的 [app.config.json](../../app.config.json)，显式 `APP_CONFIG_PATH` 覆盖。名称去首尾空白后限 1 至 80 个字符，拒绝控制字符、错误命名空间、未知字段和非法枚举。助手开关只取 `NYX_ASSISTANT_ENABLED`，缺省开启，接受 `true` 和 `false`。配置无效、必需的身份参数缺失或绑定失败均以错误退出。监听优先级为 `BIND`、`PORT`、`0.0.0.0:8080`。
2. 只构造一份 `AppState`，在 Summer 登记并装配原 Axum 路由，经 `WebPlugin`、`build`、`finalize_router` 交给 `axum::serve`。共享数据库、校验器、就绪标志与限流器。保留连接地址、请求编号、超时、体积上限和日志脱敏。索引就绪前健康及受门控路由返回 503，静态配置和目录可读。就绪后才处理任务、清理、既有迁移和可选演示种子。停机停止领取并等待收尾，未完任务退队或租约到期接管。

| 同源 GET | 契约 |
| --- | --- |
| `/api/app` | 匿名，`no-store`。默认仅返回 `{"name":"Chrono Metaverse","permissionNamespace":"metaverse","layout":"workspace","theme":"cma","assistant":true}`。浏览器初始用本地外观并关闭助手。请求超过 5 秒或响应无效时保持该状态，不阻塞深链接 |
| `/api/v1/me` | 经原 `require_identity`，只返回 `subject`、`serviceId`，`no-store`。缺失、无效或重放返回 401，无法取到所需公钥或无法登记身份返回 503。Cookie 不能代替签名身份 |
| `/api/openapi.json` | 保留原非管理工具及操作名。无新增配置和身份工具 |
| `/api/nyxid/openapi.json` | 在旧通用工具集上仅增加 `getAppConfig`、`getMyIdentity`。两个目录各自缓存，HTTP 最长 300 秒，发现工具不授予权限 |
| 两目录的 `?spaceId=S` | 校验编号，只留 `/api/v1/agent-guide` 和字面量 `/api/v1/spaces/S` 下的操作，去掉空间占位参数及无引用结构。非法编号拒绝，禁止退到通用目录 |

## 数据、回执与恢复

| 操作与读者 | 写者、权威源与隔离键 | 应答、竞争与恢复 |
| --- | --- | --- |
| 访客读历史和预览 | [公开读](../../api/crates/metaverse-api/src/routes/public_timeline.rs) 先验可见性或 `Share`，组合还验成员期。预览用 `Preview` 绑定草稿、修订及期限。MongoDB 保存空间、提交、内容及引用 | 读最近关键帧再应用至目标序号。公开快照缓存键含空间、目标序号、当前头序号，哈希资源须先验访问范围，预览禁缓存。进程退出可重新加载。断线后按头版本补提交，按记录时间补事件并去重 |
| 浏览器连接、查看与管理 | 原 `/api/auth/nyxid/*` 保留会话、回调、查看与断开路径。沿用 [OAuth 存储](../../api/crates/metaverse-api/src/repo/oauth.rs)、加密密钥和 `mv_nyx_session`。按主体、凭证代次及版本核对，写操作核对来源和 CSRF | 会话最长 30 天。刷新凭证用数据库租约与版本条件提交。浏览器只读的主体或组织核验可复用成功结果，自查询开始最多 5 秒。管理操作重新授权，断开或重连后旧会话不能恢复权限 |
| 代理调用与资源操作 | [身份层](../../api/crates/metaverse-api/src/auth/mod.rs) 验唯一 `X-NyxID-Identity-Token` 的签名、签发方、受众、服务白名单和期限，再向 MongoDB `replay._id` 插入 `jti`。保留 `METAVERSE_REQUIRE_PERMISSIONS` 和 `metaverse:*` | 并发或重启重放只接受一次。业务重试须换断言。按已存主人和空间授予读写，组织 admin 可管理，member/viewer 只读。显式凭据失败不回退到保存凭据，角色查询失败不授写权。重建写仍要求空间管理权 |
| 本地重建、上传及发布 | `recon/` 生成模型，API 核对上传、应用草稿。内容按哈希预写，复用须验空间归属。[提交事务](../../api/crates/metaverse-api/src/repo/commits.rs) 校验主人、空间、旧头、草稿修订及资源，唯一键为 `(spaceId, seq)` | 快照读、过半写确认。提交、头、当前实体及相关引用、草稿发布标记同事务生效。预写成功不代表发布。竞争失败重读冲突，响应丢失先查草稿、提交或任务，再决定是否重试。保留完整历史和关键帧 |
| 上传核对、导入等后台任务 | [执行器](../../api/crates/metaverse-api/src/repo/runner.rs) 原子认领 MongoDB 中到期队列或过租期的运行项，用任务号、尝试次数、持有者及运行状态约束写入 | 收到任务号只保证已受理。重启后按重试上限接管，原持有者失去写入资格。任务发布时完成标记与提交同事务，`jobId` 唯一。按终态和结果读取，耗尽重试显示失败 |
| 事件上报与回放 | [事件写入](../../api/crates/metaverse-api/src/repo/events.rs) 按 `(spaceId, source, sourceEventId)` 去重，按空间及主人过滤。公开投影只含允许字段和锚点 | 批量逐项确认，重复不覆盖。更正另写事件，晚到、更正或抹除使相关状态快照失效。按事件重算，不依赖在线通知 |

实时查看时，[头部缓存](../../api/crates/metaverse-api/src/ingest/head_cache.rs) 最多复用 1.5 秒。公开头可能滞后，写后对账以认证接口的草稿、任务和提交为准。提交保留期内，回放以最近可用关键帧为起点，无关键帧则从头计算。

## 为什么沿用 MongoDB

按模板锁定的 Kameo 0.22.2 和 chrono-kameo-es 0.5.1（`3aff54898c949289df2624ac531b21a242eb3276`），从 [order 分派](https://github.com/ChronoAIProject/chrono-kameo-es/blob/3aff54898c949289df2624ac531b21a242eb3276/examples/order.rs#L171-L224) 与 [order_cluster 分派](https://github.com/ChronoAIProject/chrono-kameo-es/blob/3aff54898c949289df2624ac531b21a242eb3276/examples/order_cluster.rs#L335-L447) 追到以下写入、查询和故障断言。后续版本的观赛命令未计入。表内为上游源码预期，未在宿主运行这些示例。

| 入口及证据 | 回执、竞争和恢复 | 对空间业务的决定 |
| --- | --- | --- |
| [模板 Presence](https://github.com/ChronoAIProject/chrono-app-template/blob/85a566659443c2076556025304b43414bf92466a/api/src/presence.rs) 与 [order 默认三进程](https://github.com/ChronoAIProject/chrono-kameo-es/blob/3aff54898c949289df2624ac531b21a242eb3276/examples/order/instances.rs) | actor 通过 `watch` 给重连者本副本当前值。三个独立内存订单各接受版本 1，退出即丢 | 适合临时连接计数，无法保证跨副本身份唯一或历史回放 |
| [ship、project、reconcile](https://github.com/ChronoAIProject/chrono-kameo-es/blob/3aff54898c949289df2624ac531b21a242eb3276/examples/order.rs#L73-L170) 与 [中断恢复](https://github.com/ChronoAIProject/chrono-kameo-es/blob/3aff54898c949289df2624ac531b21a242eb3276/examples/order.rs#L239-L321) | 按订单号分派。持久模式等追加，写回模式先排队，示例等 `Flush` 后打印成功。单流按版本投影，批量依绑定对账，缺提供方时可修复再跑 | 已有提交和关键帧可回放。另加事件流将引入两次写入间的缺口和投影修复成本 |
| [默认三节点及交互节点](https://github.com/ChronoAIProject/chrono-kameo-es/blob/3aff54898c949289df2624ac531b21a242eb3276/examples/order_cluster/demo.rs#L71-L125) | 三次并发发货一次成功。宿主退出后旧成员表路由失败，应用更新幸存者成员表后接管仍为版本 1 | 保留数据库唯一索引和条件更新，避免自建成员管理 |
| [leaderboard](https://github.com/ChronoAIProject/chrono-kameo-es/blob/3aff54898c949289df2624ac531b21a242eb3276/examples/order_cluster/leaderboard.rs#L100-L317) | 按赛季与结果编号追加，同值重投不加分，异值冲突。投影中断可重投补齐或按赛季重建，再聚合排名 | 借鉴可重建投影。宿主事件按来源键去重，更正有独立记录，不能推定同键异值必报冲突 |
| [tournament](https://github.com/ChronoAIProject/chrono-kameo-es/blob/3aff54898c949289df2624ac531b21a242eb3276/examples/order_cluster/tournament.rs) 与 [跨节点断言](https://github.com/ChronoAIProject/chrono-kameo-es/blob/3aff54898c949289df2624ac531b21a242eb3276/examples/order_cluster/demo.rs#L197-L255) | 名额按 MongoDB 版本条件更新，旧版本冲突。选赛季留终端，正式积分走事件，排名查投影，浏览计数排队后须 `flush-views` 才验跨节点可读 | 外观选择可留浏览器，草稿和提交须持久确认，不能只回内存队列号 |
| [realtime](https://github.com/ChronoAIProject/chrono-kameo-es/blob/3aff54898c949289df2624ac531b21a242eb3276/examples/order_cluster/live_demo.rs) | Redis Pub/Sub 至多一次，离线不会补发。租约按赛季及会话去重、到期移除，正式结果仍从 MongoDB 查询 | 当前查看器可按持久游标补读，不引入 Redis 或新的在线协议 |
| [bench](https://github.com/ChronoAIProject/chrono-kameo-es/blob/3aff54898c949289df2624ac531b21a242eb3276/examples/order_cluster/benchmark.rs#L66-L146) | 新赛季预热后分别测首次写、重复写、Top N，核对各节点最终积分 | 沿用分阶段方法，另测本仓 HTTP 和最终状态，不能套用上游延迟 |

**成本假设，待测。** 两套规格均将进程公开缓存限制为 128 MiB。对同空间同版本连续 100 次顺序快照读，假定缓存可容纳且不淘汰，每次都校验访问范围和头。直接计算需重建 100 次，单副本本地缓存需 1 次，双副本各冷启共 2 次。改用共享 Redis 约需 100 次 GET、1 次带过期写，正常冷读重建 1 次，失联回源最坏 100 次。不能省略授权，热读多一趟网络。只有跨副本重复重建成为实测瓶颈才复议。Redis Streams 若作权威日志还需独立证明持久化、故障切换和单写者约束。

每次读取应用配置只访问进程内快照。100 次不同有效身份的 `me` 需 100 次防重放插入、零次组织查询，同一副本同一已缓存公钥下零次取钥。冷启动首次取钥，缓存 300 秒，刷新冷却 5 秒。令牌最长 60 秒，防重放记录保留到到期与登记时刻较晚者再加 90 秒，TTL 清除可能滞后。若每秒 10 个新断言、剩余寿命 60 秒，约 1500 条有效保留记录。需现场核验的组织写另有角色请求。基线和候选按相同输入比较 P95、外部请求数和重启恢复结果。

## 切换和回退

1. 本轮只在隔离副本集演练。保留旧库格式、索引、资源、OAuth 密钥及 NyxID 注册。新旧程序各自读回对方创建的历史，确认安全拒绝路径、恢复和构建结果后，才具备申请发布的条件。
2. 后续授权发布沿用 ChronoAI 组织的 `metaverse` 项目。[dev → staging](../../infra/chrono-cd/app.json) 的应用 `chrono-metaverse` 包含 `metaverse-web` 和 `metaverse-api`。[main → production](../../infra/chrono-cd/app.production.json) 的应用 `chrono-metaverse-prod` 包含 `metaverse-prod-web` 和 `metaverse-prod-api`。各自保留原数据库、插件、域名、密钥和代理目标。两服务均为 8080，网页 `/` 探活 `/healthz`，API `/api` 探活 `/api/healthz`。
3. 先记录该环境实际修订、generation、两镜像摘要及配置差异。正式规格两服务的副本数均为 0，须核实预期运行规模，不能据仓库文件推断在线状态。核对非 root 镜像、默认配置文件已进构建上下文、MongoDB 注入与密钥名称。沿用分支发布的摘要固定流程，先测试环境再正式环境。单换镜像用 PATCH，整份 PUT 必须保全原配置并用 `If-Match` 保护。等待完成通知，核对就绪和业务冒烟。
4. 若就绪失败、旧链接或会话失效、工具越权、重复发布或历史不一致，停止推进。涉及写入异常时先暂停相关写入并核对已提交结果。将该环境网页和 API 一并恢复到记录的旧摘要与原配置，保留现库和新增合法提交。核对双探活、原目录、旧凭证、分享及切换期间的提交。若旧程序无法读回，保持写入暂停并保全现场，禁止用旧备份覆盖新数据。
