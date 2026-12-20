// 仅创建对象。发布失败可重新运行；签名 URL 只存在于内存里。
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { setTimeout as pause } from 'node:timers/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ORG } from './deploy.mjs';
import { describe, digest, indexFor, parallel, scenes } from './cdn-files.mjs';

const app = 'chrono-metaverse';
export async function control(op = '', data, params = {}) {
  const query = new URLSearchParams({ org_id: ORG, ...params });
  const suffix = op ? '/addons/object_storage/' + op : '';
  const path = 'api/v1/projects/metaverse/apps/' + app + suffix + '?' + query;
  const result = spawnSync('nyxid', ['proxy', 'request', 'chrono-cd', path,
    '--output', 'json', ...(data ? ['--method', 'POST', '--data', '-'] : [])],
  { encoding: 'utf8', input: JSON.stringify(data), timeout: 240_000, maxBuffer: 4_000_000 });
  if (result.status !== 0) {
    let status;
    try { status = JSON.parse(result.stderr).status; } catch { /* 不打印签名 */ }
    throw new Error('NyxID 请求失败：' + op + ' ' + (status ?? result.status));
  }
  try { return JSON.parse(result.stdout); } catch { throw new Error('NyxID 返回格式错误'); }
}

async function existingObjects(api) {
  const objects = new Map();
  const tokens = new Set();
  let token;
  do {
    const page = await api('objects', undefined, { limit: '1000', ...(token ? { page_token: token } : {}) });
    for (const item of page.objects) objects.set(item.path, item);
    token = page.next_page_token;
    if (tokens.has(token)) throw new Error('对象清单分页令牌重复');
    tokens.add(token);
  } while (token);
  return objects;
}

export async function verify(base, entry, request = fetch) {
  const { file, sha256 } = entry;
  const download = async () => request(base + file.path, { redirect: 'error', signal: AbortSignal.timeout(90_000) });
  let response = await download().catch(() => null);
  if (!response || response.status === 429 || response.status >= 500) {
    await response?.body?.cancel();
    const retryAfter = Number(response?.headers.get('retry-after'));
    await pause(response?.status === 429 ? Math.max(5, retryAfter || 60) * 1000 : 2000);
    response = await download();
  }
  const get = (name) => response.headers.get(name);
  if (response.status !== 200 || get('content-type')?.split(';')[0] !== file.content_type ||
      get('access-control-allow-origin') !== '*' || get('cache-control') !== file.cache_control ||
      digest(Buffer.from(await response.arrayBuffer())) !== sha256) {
    throw new Error('CDN 响应或字节校验失败：' + file.path + ' HTTP ' + response.status);
  }
}

async function uploadBatch(api, entries, request, replace = false) {
  const { uploads } = await api('uploads', { files: entries.map(({ file }) => replace ? { ...file, replace } : file) });
  const replaced = [];
  try {
    if (uploads?.length !== entries.length) throw new Error('上传签名数量不符');
    const links = new Map(uploads.map((link) => [link.path, link]));
    await parallel(entries, async ({ file, local, bytes }) => {
      const link = links.get(file.path);
      try {
        if (link?.method !== 'PUT' || new URL(link.url).origin !== 'https://storage.googleapis.com' ||
            (replace ? !/^[1-9]\d*$/.test(new Headers(link.headers).get('x-goog-if-generation-match')) : new Headers(link.headers).get('x-goog-if-generation-match') !== '0')) throw new Error();
        const response = await request(link.url, {
          method: 'PUT', headers: link.headers, body: bytes ?? readFileSync(local),
          redirect: 'error', signal: AbortSignal.timeout(120_000),
        });
        if (response.ok) {
          if (replace) replaced.push(file.path);
          return;
        }
      } catch { /* 不暴露含签名的错误对象。 */ }
      throw new Error('上传失败：' + file.path);
    });
  } finally {
    await api('uploads/complete', replaced.length ? { replaced } : {});
  }
}

// 增量更新时以存储清单校验旧索引，拒绝用过期的边缘缓存覆盖其他发布。
async function appendIndex(base, old, entries, request) {
  if (!old) throw new Error('增量发布缺少原索引');
  const response = await request(base + old.path, { redirect: 'error', signal: AbortSignal.timeout(30000) });
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!response.ok || digest(bytes, 'md5') !== old.md5) throw new Error('旧索引摘要不符');
  const doc = JSON.parse(bytes);
  if (doc.version !== 1 || !doc.files || typeof doc.files !== 'object' || Array.isArray(doc.files)) {
    throw new Error('旧索引格式不符');
  }
  for (const [key, ext] of Object.entries(JSON.parse(indexFor(entries).bytes).files)) {
    if (Object.hasOwn(doc.files, key) && doc.files[key] !== ext) throw new Error('索引扩展名冲突');
    doc.files[key] = ext;
  }
  const merged = Buffer.from(JSON.stringify(doc));
  return { ...describe(null, old.path, merged, 'application/json', 'public, max-age=300'), bytes: merged };
}

export async function publish(entries, api = control, request = fetch, publishIndex = true) {
  const view = await api();
  const storage = view.addons?.object_storage;
  const base = 'https://cdn.unidrop.io/chronoai/' + app + '/';
  if (view.owner !== ORG || view.name !== app || view.project !== 'metaverse' ||
      storage?.state !== 'ready' || storage.suspended || storage.base_url !== base) {
    throw new Error('应用、组织或存储配置不匹配');
  }
  const objects = await existingObjects(api);
  const pending = entries.filter(({ file }) => {
    const old = objects.get(file.path);
    if (!old) return true;
    if (Object.keys(file).some((key) => file[key] !== old[key])) {
      throw new Error('拒绝覆盖已有对象：' + file.path);
    }
    return false;
  });
  const total = [...objects.values(), ...pending.map(({ file }) => file)].reduce((sum, item) => sum + item.size, 0);
  const old = objects.get('scene/index.json');
  const index = publishIndex === 'append' ? await appendIndex(base, old, entries, request)
    : publishIndex ? indexFor(entries) : null;
  const count = objects.size + pending.length + (index && !old ? 1 : 0);
  const size = total + (index ? index.file.size - (old?.size ?? 0) : 0);
  if (count > storage.max_objects || size > storage.max_bytes) {
    throw new Error('对象数量或容量超限');
  }
  // 每个应用每分钟最多签发 600 个文件，留出索引与时钟偏差的余量。
  let windowStart = Date.now();
  for (let i = 0; i < pending.length; i += 100) {
    if (i > 0 && i % 500 === 0) {
      await pause(Math.max(0, 61_000 - (Date.now() - windowStart)));
      windowStart = Date.now();
    }
    await uploadBatch(api, pending.slice(i, i + 100), request);
  }
  // 公网下载还有独立的速率限制。平滑分配请求，避免短时集中回源。
  let nextRead = Date.now();
  await parallel(entries, async (entry) => {
    if (request === fetch) {
      const start = Math.max(Date.now(), nextRead);
      nextRead = start + 165;
      await pause(start - Date.now());
    }
    await verify(base, entry, request);
  });
  if (index) {
    if (old?.md5 !== index.file.md5) await uploadBatch(api, [index], request, Boolean(old));
    await verify(base, index, request);
  }
  return { uploaded: pending.length, skipped: entries.length - pending.length, verified: entries.length };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const environment = args.find(arg => arg !== '--publish') ?? 'staging';
  const entries = await scenes(environment);
  console.log('%s 已校验 %d 个文件，%d 字节', environment, entries.length, entries.reduce((n, e) => n + e.file.size, 0));
  if (args.includes('--publish')) console.log(await publish(entries, control, fetch, 'append'));
}
