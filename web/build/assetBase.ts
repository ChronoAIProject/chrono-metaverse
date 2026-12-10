/**
 * 静态文件放到 CDN（VITE_ASSET_BASE，见 docs/ASSET_CDN.md）时，哪些文件仍然从页面自己的域名取。
 *
 * - Worker 脚本：浏览器只允许用和页面同源的地址创建 Worker，`new Worker('https://cdn…')` 直接报错。
 *   镜像里仍然带着全部 dist/assets（nginx 的 /assets/ 保留作后备），所以 Worker 从 nginx 取。
 * - public/ 下的文件（favicon.svg）：不带哈希，也不上传 CDN，一直由 nginx 提供。
 *
 * 其余带哈希的文件（脚本、样式、贴图、模型、字体、draco 解码器）交给 Vite 按 base 拼成 CDN 地址。
 * Vite 不告诉我们一个文件是不是 Worker，只能按文件名认：Worker 源文件一律命名为 `*Worker.ts`，
 * 打包后是 `assets/<名字>Worker-<哈希>.js`；assetBase.test.ts 检查源码里的 Worker 都遵守这个命名。
 */

/** Worker 打包后的文件名。 */
const WORKER_FILE = /^assets\/[^/]*Worker-[^/]+\.js$/;

/** Vite `experimental.renderBuiltUrl`：要留在页面域名的文件返回以 / 开头的路径，其余交给 base。 */
export function sameOriginUrl(
  filename: string,
  { type }: { type: 'asset' | 'public' },
): string | undefined {
  if (type === 'public' || WORKER_FILE.test(filename)) return `/${filename}`;
  return undefined;
}
