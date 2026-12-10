# 网站静态文件放到对象存储 CDN

网站构建出来的带哈希文件（`dist/assets` 下的脚本、样式、webp 贴图、glb 模型、字体、draco 解码器，共约 21 MB）
可以由 chrono-cd 对象存储插件的 CDN（Cloudflare，`cdn.unidrop.io`）提供，网站的 nginx 只回答入口页面
`index.html`、`favicon.svg`、两个 Worker 脚本和 `/api/` 转发。默认不开：本环境没设变量时一切照旧。

用户上传的 3D 文件（GridFS 里的扫描、模型、贴图）不在这次范围内，之后单独设计。

## 流程

1. 构建时设 `VITE_ASSET_BASE`（`web/vite.config.ts` 的 `base`），`index.html`、样式和代码里引用的带哈希文件
   都写成 `<VITE_ASSET_BASE>assets/<文件名>`。不设时是 `/`，构建产物和以前逐字节相同。
2. 两类文件仍从页面自己的域名取（`web/build/assetBase.ts`）：
   - Worker 脚本：浏览器只允许用和页面同源的地址创建 Worker。按文件名认（源文件一律叫 `*Worker.ts`，
     `assetBase.test.ts` 检查）；
   - `public/` 下的文件（`favicon.svg`）：不带哈希，不上传。
3. 镜像里照旧带着全部 `dist/assets`，nginx 的 `/assets/` 规则保留作后备（Worker 也从这里取）。
4. 发布工作流（`.github/workflows/publish.yml`，网站镜像）：
   1. 构建并按摘要推送镜像（推送只移动标签，不会部署）；
   2. 从刚推送的镜像里取出 `assets/` 和 `index.html`，核对页面指向 `ASSET_CDN_BASE`；
   3. 用 `infra/web/upload.sh`（chrono-cd 技能 2.28 的 `scripts/upload.sh`，原样拷贝）以 `assets/` 为前缀上传；
   4. 逐个确认 `<ASSET_CDN_BASE>assets/<文件名>` 在 CDN 上取得到；
   5. 以上都成功才保存摘要，`deploy` 任务才会按摘要部署。

**先上传，后部署**：新页面引用的文件在部署前已经在 CDN 上；旧页面引用的文件也还在（不会删），
发布过程中新旧两版页面都能打开。

## 需要设置的内容（由 metaverse 团队设置）

都设在 GitHub 环境上（`staging`、`production` 各一份），因为两个环境是两个应用、两个 CDN 地址：

| 种类 | 名称 | `staging`（`dev`，应用 `chrono-metaverse`） | `production`（`main`，应用 `chrono-metaverse-prod`） |
| ---- | ---- | ---- | ---- |
| 变量 | `ASSET_CDN_BASE` | `https://cdn.unidrop.io/chronoai/chrono-metaverse/` | `https://cdn.unidrop.io/chronoai/chrono-metaverse-prod/` |
| 密钥 | `NYXID_API_KEY` | 组织 `chronoai` 拥有的 NyxID Key | 同左（或另建一把） |

- 地址必须以 `/` 结尾；就是应用的对象存储插件给出的 `base_url`，以 chrono-cd 返回的为准。
- `NYXID_API_KEY` 是组织拥有的 Key，只允许 `chrono-cd`，能读本应用、列出对象存储里的文件、申请上传链接
  （`.../addons/object_storage/objects`、`.../uploads`、`.../uploads/complete`）。不要复用部署用的
  `CHRONO_CD_API_KEY`：它的操作范围只有读取应用、读取状态和 PUT 应用。`nyxid` 命令行从
  `NYXID_ACCESS_TOKEN` 读令牌，没有时读 `NYXID_API_KEY`。
- 设了变量却没有密钥时，工作流直接失败，不会构建出指向 CDN 却没有文件的页面。

开启之前，先给两个应用加上对象存储插件：`app.json`、`app.production.json` 里已经写了
`"object_storage": {}`，但自动部署只替换镜像、保留线上配置，所以要由组织管理员按
`infra/chrono-cd/README.md` 第 4 步整份 `PUT` 一次（先 `GET` 同步线上值）。插件就绪后（应用的
`addons.object_storage.state` 为 `ready`）再设变量。线上配置变了，部署 Key 的操作范围也要按
"更新部署权限"一节更新，否则下一次自动部署会被拒绝。

## 存储规则

- 文件公开，任何人知道地址都能取；只放构建产物。
- 只能新建、不能覆盖：同一路径、同样大小和类型的文件重跑时跳过；同一路径内容不同会报错，而带哈希的文件名
  不会出现这种情况。
- 文件名带 8 位以上哈希的，按 `public, max-age=31536000, immutable` 提供；`upload.sh` 认不出哈希的名字
  （例如哈希里有 `-`，或者全是字母）按默认的 5 分钟缓存，内容一样正确，只是会多回源。
- 允许跨域（`*`），`.wasm` 按 `application/wasm` 提供；不接受 HTML；单个文件最多 100 MB。

## 回退

- 删掉本环境的 `ASSET_CDN_BASE` 变量，再发布一次（重跑 "发布与部署" 或推一个提交）：构建回到 `/`，
  页面从 nginx 取全部文件。CDN 上的文件不用删。
- 回到以前某个用过 CDN 的镜像也可以：它引用的文件还在 CDN 上，镜像里也带着这些文件。

## 本地核对

```bash
cd web
npm ci
VITE_ASSET_BASE=https://cdn.unidrop.io/chronoai/chrono-metaverse/ npm run build
grep -o 'https://cdn.unidrop.io/chronoai/chrono-metaverse/assets/[^"]*' dist/index.html
bash ../infra/web/upload.sh --project metaverse --app chrono-metaverse \
  --org 52aa284c-b5b2-49bd-9d12-79f24772dbd7 --prefix assets --dry-run dist/assets
```

`--dry-run` 只列出要上传的文件和缓存时间，不需要登录，也不发请求。
