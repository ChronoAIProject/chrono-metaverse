# Web 构建资源与独立公开资产

| 资源 | 交付路径 |
| --- | --- |
| Vite 生成的 JS、CSS、Worker、chunk 和随镜像发布的贴图、模型 | 应用域名下的 `/assets/`，由 Web 镜像和 Nginx 回源 |
| 独立发布且对外公开的贴图、GLB、SDK 和下载包 | 应用启用对象存储后返回的 `cdn.unidrop.io` 地址 |
| 登录后可访问的资源、现有用户上传 | 现有鉴权接口和 GridFS |

## Web 构建资源走应用同源

Vite 构建的 JS、CSS、按需加载的 chunk、两个 Web Worker 入口，以及随构建变化的贴图、模型和解码器都保留在 Web 镜像中。页面使用相对路径或应用域名下的 `/assets/`。静态文件由现有 Nginx 提供，已配置的边缘 CDN 可以按源站响应头缓存带哈希的公开文件。入口 HTML 保持 `no-store`，缺失的静态文件返回 `404` 和 `no-store`。

Web 构建不读取 `ASSET_CDN_BASE` 或 `VITE_ASSET_BASE`。独立媒体上传也不参与镜像发布。若要求 staging 和 prod 使用同一个镜像，应复用已在 staging 验证的最终 OCI digest。当前 CI 在各环境对应的发布流程内构建镜像，本 PR 只移除了由 CDN 地址引入的环境差异。

边缘缓存作为可选配置单独启用。仅缓存应用域名下 `/assets/` 中有内容哈希的公开 `GET` 和 `HEAD` 请求的 `200` 响应，并遵循源站的 `Cache-Control` 和 `Vary`。带 `Cookie` 或 `Authorization` 的请求直接回源。收到 `Set-Cookie`、`private`、`no-store`、`no-cache`、`404` 或 `5xx` 时不得写入边缘缓存。HTML、`/api/` 和健康检查保持旁路。使用不同环境的主机名隔离缓存。

启用前先在 staging 验证公开哈希资源首次回源、随后命中，以及上述旁路规则。发布 B 或回滚到 A 时，验证两个版本已打开的页面都能从冷缓存加载各自的 chunk 和 Worker。把两个版本仍可引用的资产留在接流量的源站，覆盖回滚和旧页面的兼容窗口。验证通过后再考虑生产边缘配置。

## 独立发布的公开资产走 cdn.unidrop.io

可以把公开的贴图、GLB 模型、SDK 和下载包按接口支持的文件类型作为独立制品发布。staging 和 prod 的应用规格各自声明 `object_storage`。应用管理员按 [部署说明](../infra/chrono-cd/README.md) 申请或启用插件，并从应用状态读取 `addons.object_storage.base_url`，等待状态为 `ready`。只替换镜像的自动部署不会代替管理员启用插件。

通过现有 [Chrono-CD 对象存储 API](https://github.com/ChronoAIProject/chrono-cd/blob/075d2547668aa6175387124a5e72687b4ade52aa/docs/protocol/api.md#object-storage-files) 发布公开资产，使用有目标应用写权限的凭据。此流程无需等待 skill 发布。

1. 为内容选定带哈希的对象路径，向目标应用的 `POST /api/v1/projects/metaverse/apps/{app}/addons/object_storage/uploads?org_id={org_id}` 提交路径、字节数、MIME 和 Base64 编码的 MD5。`{app}` 取目标环境的应用名，`{org_id}` 取该应用的组织 ID。不可变对象可使用 `public, max-age=31536000, immutable`。
2. 在链接过期前，按返回的签名请求头将原始文件 `PUT` 到签名 URL。签名 URL 仅用于本次上传，避免写入日志、清单或运行时配置。
3. 成功上传后调用同一应用的 `POST /api/v1/projects/metaverse/apps/{app}/addons/object_storage/uploads/complete?org_id={org_id}`。使用应用状态中的 `base_url` 加编码后的对象路径取得公开 URL，验证返回的 MIME 和内容。浏览器需要跨源读取的贴图和模型还要从实际应用来源验证加载。
4. 将验证过的公开 URL 写入媒体清单、内容数据或运行时配置。回滚时切回旧引用并保留旧对象。

当前对象存储接口拒绝 MP4 和 HLS 上传类型。视频使用支持目标格式与访问权限的视频服务。上传接口单文件上限默认为 100 MB。需要登录或空间权限的媒体继续使用鉴权路径。现有用户上传及 GridFS 资源保持原有访问方式。
