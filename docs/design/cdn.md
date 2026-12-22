# staging 与 production 共享模型和贴图 CDN

[首次迁移 #680](https://github.com/ChronoAIProject/chrono-metaverse/issues/680) 来自 staging。两个环境各自盘点 MongoDB 中已发布的资源，共用 `chrono-metaverse` 应用的对象存储和索引。移除该插件会同时影响两站。页面、构建产物和原始素材目录不参与迁移。

## 一、数据边界和容量（#681）

2026-12-13 在 ChronoAI 的 metaverse 项目、chrono-metaverse 应用内读取 `assetRefs`，按 hash 去重后与 GridFS 的 `assets.files.filename` 和 `length` 对照。再从现有 `/api/public/assets/{hash}.bin` 逐项取出原始响应，核对长度、SHA-256、内容类型。这个接口只允许发布时登记过的资源，按内容寻址，允许永久缓存。数据库仍保留原件、引用和历史，所有写入、草稿预览、撤销与分段读取继续使用现有服务。

| 格式 | 文件数 | 字节 |
| --- | ---: | ---: |
| GLB | 1,063 | 1,219,745,664 |
| JPEG | 269 | 94,936,708 |
| PNG | 117 | 12,745,390 |
| WebP | 11 | 1,255,666 |
| 合计 | 1,460 | 1,328,683,428 |

应用限额 10,000 个对象和 10 GB，最大文件 13,416,684 字节，另需一个索引对象。对象存储公开可读，不能导出整个 GridFS。未发布上传、原始扫描、脚本、操作文件、区块和预览凭据不进入 CDN。发布过的文件和原有不可变缓存一样，知道哈希即可读取。不能依赖撤销分享来收回已分发的文件。

## 二、盘点与迁移（#682）

1. 在应用内临时运行 [盘点脚本](../../infra/chrono-cd/cdn-inventory.py)。使用项目历史 Python 镜像 `ghcr.io/chronoaiproject/chrono-metaverse-worker:c882bca@sha256:78b8897ca8b880254e3eb8fcc14b259a4dca29037cc23128a217546833521e99`，入口为 `/opt/venv/bin/python /etc/cdn/inventory.py`，脚本作为配置挂到该路径。仅由应用插件提供 MONGODB_URI 和 MONGODB_DATABASE，服务名为 metaverse-cdn-inventory，expose 为 none。只读引用及长度。批次输出仅含公开资源的哈希和长度，限有权读取应用日志的运维人员访问。先取日志，再移除临时服务，保留原有服务和插件。
2. 在仓库根目录运行下列命令。首条命令仅在临时服务存在时执行。清单及缓存只保存在 Git 忽略目录，不作为工件发布。若日志没有完整结束记录、次序或摘要不一致，工具拒绝执行。

```bash
mkdir -p infra/chrono-cd/dist
nyxid proxy request chrono-cd 'api/v1/projects/metaverse/apps/chrono-metaverse/logs?service=metaverse-cdn-inventory&tail=3000&org_id=52aa284c-b5b2-49bd-9d12-79f24772dbd7' --output json > infra/chrono-cd/dist/inventory.json
nyxid proxy request chrono-cd 'api/v1/projects/metaverse/apps/chrono-metaverse-prod/logs?service=metaverse-prod-cdn-inventory&tail=3000&org_id=52aa284c-b5b2-49bd-9d12-79f24772dbd7' --output json > infra/chrono-cd/dist/inventory.production.json
node infra/chrono-cd/cdn-upload.mjs both
node infra/chrono-cd/cdn-upload.mjs both --publish
```

3. 工具按 6 路并发取回和校验文件。通过 NyxID 核对应用、插件基址及配额。分页列出已有对象，逐个比较长度、MD5、类型、缓存。最多一次签发 100 份上传链接，平台限额每应用每分钟 600 份。写入使用创建前置条件，签名只在内存里使用。中断后复用同一清单重跑，已有同名冲突会停止发布。
4. 对所有资源做公网 GET，检查跨域、缓存、类型、SHA-256。最后才发布或替换 `scene/index.json`，缓存五分钟。稳定目录为 `https://cdn.unidrop.io/chronoai/chrono-metaverse/scene/`，文件名为 `asset.<sha256>.<ext>`，缓存一年。同名模型和贴图绝不覆盖。新增资源在下一次增量同步前走原接口。

## 三、读取和降级（#683）

正式环境盘点服务名为 `metaverse-prod-cdn-inventory`，绑定正式库。增量同步用 `both` 合并两份清单，按哈希去重，长度冲突则中止。也可以只准备一份清单，指定 `production` 或 `staging`（默认）。发布时核对现有索引摘要，只追加新条目，保留另一环境的独有文件。两次同步应串行执行。

两个环境的默认接口均对已发布资源启用 CDN。页面首次使用时载入索引，键为 `SHA256("cdn:" + hash)`，值为允许的扩展名。地址的构造不接受来自索引的域名、路径或参数。不携带分享令牌、组合编号、会话、来源页或预览凭据。索引失败或哈希未收录时走当前环境原接口。内容下载有 30 秒超时，校验通过才交给解码器。下载失败或校验不通过时用原有权限回源。

## 四、验收和回滚（#684、#686）

发布前执行 `node --test infra/chrono-cd/*.test.mjs`、前端类型检查、测试和构建。合入 dev 经完整 CI 发布后，在浏览器验证 staging 的 CDN 请求，并验证故障回源。需要回滚时恢复前一个网站镜像摘要，保留数据库和对象存储。只回滚查看器无需改动数据。正式环境已将网站和 API 副本都设为零并保留数据库，恢复时需单独确认并恢复原来的 2 和 1 个副本。
