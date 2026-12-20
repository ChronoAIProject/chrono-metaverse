// 两个环境只共享已发布资源。每份清单使用对应环境的匿名读接口。
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const cache = join(import.meta.dirname, 'dist');
export const immutable = 'public, max-age=31536000, immutable';
export const digest = (bytes, algorithm = 'sha256') =>
  createHash(algorithm).update(bytes).digest(algorithm === 'md5' ? 'base64' : 'hex');

export function inventory(logs) {
  const end = /CDN_DONE (\d+) (\d+) ([a-f0-9]{64})/.exec(logs);
  if (!end) throw new Error('盘点未完成');
  const rows = [];
  const checksum = createHash('sha256');
  for (const [, offset, data] of logs.matchAll(/CDN_BATCH (\d+) (\[.*\])/g)) {
    if (Number(offset) !== rows.length) throw new Error('盘点批次缺失');
    checksum.update(data);
    rows.push(...JSON.parse(data));
  }
  if (!rows.every(row => Array.isArray(row) && row.length === 2 && typeof row[0] === 'string')) throw new Error('清单格式错误');
  if (checksum.digest('hex') !== end[3] || rows.length !== Number(end[1]) || !rows.length ||
      rows.reduce((n, [, size]) => n + size, 0) !== Number(end[2])) throw new Error('清单校验失败');
  for (const [i, [hash, size]] of rows.entries()) {
    if (!/^[0-9a-f]{64}$/.test(hash) || (i && rows[i - 1][0] >= hash) ||
        !Number.isSafeInteger(size) || size <= 0 || size > 100_000_000) throw new Error('清单记录非法或超过存储限制');
  }
  return rows;
}

export async function parallel(items, run) {
  const queue = items.values();
  const results = await Promise.allSettled(Array.from({ length: 6 }, async () => {
    for (const item of queue) await run(item);
  }));
  const failure = results.find((result) => result.status === 'rejected');
  if (failure) throw failure.reason;
}

export function describe(local, path, bytes, content_type, cache_control = immutable) {
  const file = { path, size: bytes.length, content_type, md5: digest(bytes, 'md5'), cache_control };
  return { local, file, sha256: digest(bytes) };
}

const origins = {
  staging: 'https://chrono-metaverse-chronoai.apps.nyxid.ai',
  production: 'https://chrono-metaverse-prod-chronoai.apps.nyxid.ai',
};

export async function asset([hash, size], dir, request = fetch, environment = 'staging') {
  if (!Object.hasOwn(origins, environment)) throw new Error('未知环境');
  const local = join(dir, hash);
  const types = { 'model/gltf-binary': 'glb', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
  let data, type;
  if (existsSync(local) && existsSync(local + '.mime')) {
    data = readFileSync(local);
    type = readFileSync(local + '.mime', 'utf8');
  } else {
    const response = await request(origins[environment] + '/api/public/assets/' + hash + '.bin', {
      signal: AbortSignal.timeout(90_000), redirect: 'error', credentials: 'omit',
    });
    if (response.status !== 200) throw new Error('原站资源读取失败 HTTP ' + response.status);
    type = response.headers.get('content-type')?.split(';')[0];
    data = Buffer.from(await response.arrayBuffer());
  }
  if (!Object.hasOwn(types, type)) throw new Error('非模型或贴图：' + type);
  const entry = describe(local, 'scene/asset.' + hash + '.' + types[type], data, type);
  if (entry.sha256 !== hash || data.length !== size) throw new Error('原站资源内容与 GridFS 清单不符');
  if (!existsSync(local)) writeFileSync(local, data, { mode: 0o600, flag: 'wx' });
  if (!existsSync(local + '.mime')) writeFileSync(local + '.mime', type, { flag: 'wx' });
  return entry;
}

export async function scenes(environment = 'staging', root = cache, request = fetch) {
  const sources = environment === 'both' ? Object.keys(origins) : [environment];
  const rows = new Map();
  for (const source of sources) {
    if (!Object.hasOwn(origins, source)) throw new Error('未知环境');
    const name = source === 'staging' ? 'inventory.json' : 'inventory.production.json';
    const logs = JSON.parse(readFileSync(join(root, name), 'utf8')).pods[0].logs;
    for (const [hash, size] of inventory(logs)) {
      const previous = rows.get(hash);
      if (previous && previous.size !== size) throw new Error('同一哈希的资源长度冲突');
      if (!previous) rows.set(hash, { size, source });
    }
    mkdirSync(join(root, source), { recursive: true, mode: 0o700 });
  }
  const files = [];
  await parallel([...rows], async ([hash, { size, source }]) => {
    files.push(await asset([hash, size], join(root, source), request, source));
  });
  files.sort((a, b) => a.sha256 < b.sha256 ? -1 : 1);
  return files;
}

export function indexFor(entries) {
  const files = Object.fromEntries(entries.map(({ file, sha256 }) =>
    [digest('cdn:' + sha256), file.path.split('.').at(-1)]));
  const bytes = Buffer.from(JSON.stringify({ version: 1, files }));
  return { ...describe(null, 'scene/index.json', bytes, 'application/json', 'public, max-age=300'), bytes };
}
