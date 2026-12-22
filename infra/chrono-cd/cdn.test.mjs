import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { asset, describe, digest, immutable, inventory, parallel, scenes } from './cdn-files.mjs';
import { publish, verify } from './cdn-upload.mjs';
import { ORG } from './deploy.mjs';

const base = 'https://cdn.unidrop.io/chronoai/chrono-metaverse/';
const indexPath = 'scene/index.json';
const bytes = Buffer.from('glTF');
const hash = digest(bytes);
const glb = 'model/gltf-binary';

function temp(t) {
  const dir = mkdtempSync(join(import.meta.dirname, '.cdn-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function log(rows) {
  const data = rows.map((row) => JSON.stringify([row]));
  return [
    ...data.map((json, i) => 'CDN_BATCH ' + i + ' ' + json),
    'CDN_DONE ' + rows.length + ' ' + rows.reduce((n, [, size]) => n + size, 0) + ' ' + digest(data.join('')),
  ].join('\n');
}

test('日志必须完整，批次连续且数量、总大小和摘要都一致', () => {
  const rows = [['a'.repeat(64), 4], ['b'.repeat(64), 9]];
  const logs = log(rows);
  assert.deepEqual(inventory(logs), rows);
  for (const bad of [
    logs.slice(0, -1), logs.slice(logs.indexOf('\n')), logs.replace('BATCH 1', 'BATCH 0'),
    logs.replace('2 13', '1 13'), logs.replace('2 13', '2 12'), logs.replace('aaa', '0aa'),
    log([]), log(rows.reverse()), log([rows[0], rows[0]]),
  ]) assert.throws(() => inventory(bad));
});

test('摘要匹配也不能放行非法路径、非字符串哈希、额外字段和超限长度', () => {
  for (const row of [
    ['../secret', 2], [hash.toUpperCase(), 1], [[hash], 1], [hash, 1, 'extra'],
    [hash, 0], [hash, 100_000_001], [hash, 1.5], [hash, '1'],
  ]) assert.throws(() => inventory(log([row])), JSON.stringify(row));
});

test('两环境按哈希去重，独有资源回对应原站，冲突时拒绝发布', async (t) => {
  const root = temp(t);
  const save = (file, rows) => writeFileSync(join(root, file), JSON.stringify({ pods: [{ logs: log(rows) }] }));
  const row = [hash, bytes.length];
  const extra = Buffer.from('production');
  save('inventory.json', [row]);
  save('inventory.production.json', [row, [digest(extra), extra.length]].sort());
  const urls = [];
  const entries = await scenes('both', root, async url => {
    urls.push(url);
    return new Response(url.includes(hash) ? bytes : extra, { headers: { 'Content-Type': glb } });
  });
  assert.equal(entries.length, 2);
  assert.deepEqual(urls.sort(), [
    'https://chrono-metaverse-chronoai.apps.nyxid.ai/api/public/assets/' + hash + '.bin',
    'https://chrono-metaverse-prod-chronoai.apps.nyxid.ai/api/public/assets/' + digest(extra) + '.bin',
  ]);
  save('inventory.production.json', [[hash, bytes.length + 1]]);
  await assert.rejects(scenes('both', root, assert.fail), /长度冲突/);
  await assert.rejects(scenes('unknown', root, assert.fail), /未知环境/);
});

test('匿名回源并校验缓存，按 MIME 选择扩展名', async (t) => {
  for (const [type, ext] of [[glb, 'glb'], ['image/jpeg', 'jpg'], ['image/png', 'png'], ['image/webp', 'webp']]) {
    const dir = temp(t);
    const row = [hash, bytes.length];
    const entry = await asset(row, dir, async (url, options) => {
      assert.equal(url, 'https://chrono-metaverse-chronoai.apps.nyxid.ai/api/public/assets/' + hash + '.bin');
      assert.equal(options.credentials, 'omit');
      assert.equal(options.redirect, 'error');
      assert.equal(options.headers, undefined);
      return new Response(bytes, { headers: { 'Content-Type': type + '; charset=utf-8' } });
    });
    assert.equal(entry.file.path, 'scene/asset.' + hash + '.' + ext);
    assert.equal(entry.file.cache_control, immutable);
    assert.equal(entry.file.md5, digest(bytes, 'md5'));
    assert.deepEqual(await asset(row, dir, assert.fail), entry);
    writeFileSync(entry.local, 'bad!');
    await assert.rejects(asset(row, dir, assert.fail), /内容/);
  }
});

test('回源拒绝未授权、错误类型、错长及同长不同内容，失败不写缓存', async (t) => {
  const dir = temp(t);
  for (const [status, type, data] of [[403, glb, bytes], [200, 'text/html', bytes], [200, glb, 'glT'], [200, glb, 'glTX']]) {
    await assert.rejects(asset([hash, bytes.length], dir, async () =>
      new Response(data, { status, headers: { 'content-type': type } })));
    assert.equal(existsSync(join(dir, hash)), false);
  }
});

test('最多并发六个任务，失败后等其余在途任务收尾', async () => {
  let active = 0, peak = 0;
  await assert.rejects(parallel(Array.from({ length: 15 }, (_, i) => i), async (i) => {
    peak = Math.max(peak, ++active);
    await new Promise((resolve) => setImmediate(resolve));
    active--;
    if (i === 1) throw new Error('局部失败');
  }), /局部失败/);
  assert.equal(peak, 6);
  assert.equal(active, 0);
});

function response(file, data, headers, status = 200) {
  return new Response(data, { status, headers: {
    'content-type': file.content_type + '; charset=utf-8',
    'access-control-allow-origin': '*', 'cache-control': file.cache_control, ...headers,
  } });
}

test('公网读回必须成功，检查跨域、缓存、内容类型及字节摘要', async () => {
  const entry = describe('', 'a.glb', bytes, glb);
  for (const [headers, data, status] of [
    [{}, bytes, 206], [{ 'content-type': 'text/html' }, bytes], [{ 'access-control-allow-origin': 'null' }, bytes],
    [{ 'cache-control': 'no-store' }, bytes], [{}, 'glT0'],
  ]) {
    await assert.rejects(verify(base, entry, async () => response(entry.file, data, headers, status)), /校验失败/);
  }
});

// 模拟控制面、签名 PUT 和公网 GET，三者共用一份内存对象表。
function fixture() {
  const storage = { base_url: base, state: 'ready', max_objects: 1_000, max_bytes: 1_000_000 };
  const view = { name: 'chrono-metaverse', owner: ORG, project: 'metaverse', addons: { object_storage: storage } };
  const entry = { ...describe(null, 'scene/asset.' + hash + '.glb', bytes, glb), bytes };
  const objects = new Map(), signed = new Map();
  const batches = [], completed = [], reads = [];
  const api = async (op, data) => {
    if (!op) return view;
    if (op === 'objects') return { objects: [...objects.values()].map(({ file }) => file) };
    if (op === 'uploads/complete') return completed.push(data);
    assert.equal(op, 'uploads');
    batches.push(data.files);
    return { uploads: data.files.map(({ replace, ...file }) => {
      const url = 'https://storage.googleapis.com/test/' + file.path + '?signature=private';
      const headers = { 'x-goog-if-generation-match': replace ? '42' : '0', 'Content-MD5': file.md5 };
      signed.set(url, { file, headers });
      return { path: file.path, method: 'PUT', url, headers };
    }).reverse() };
  };
  const request = async (url, options) => {
    assert.equal(options.redirect, 'error');
    if (options.method === 'PUT') {
      const { file, headers } = signed.get(url);
      assert.deepEqual(options.headers, headers);
      assert.equal(digest(options.body, 'md5'), file.md5);
      objects.set(file.path, { file, bytes: options.body });
      return new Response(null);
    }
    assert.ok(url.startsWith(base));
    const path = url.slice(base.length);
    reads.push(path);
    const stored = objects.get(path);
    return response(stored.file, stored.bytes);
  };
  return { api, request, view, storage, entry, objects, batches, completed, reads };
}

test('按分页令牌找到后续页已有对象，幂等重跑仍校验公网内容，拒绝循环分页', async () => {
  const f = fixture();
  f.objects.set(f.entry.file.path, f.entry);
  const page = async (op, data, query) => {
    if (op !== 'objects') return f.api(op, data);
    assert.equal(query.limit, '1000');
    if (!query.page_token) return { objects: [], next_page_token: 'second' };
    assert.equal(query.page_token, 'second');
    return f.api(op);
  };
  assert.deepEqual(await publish([f.entry], page, f.request, false), { uploaded: 0, skipped: 1, verified: 1 });
  assert.deepEqual(f.batches, []);
  assert.deepEqual(f.reads, [f.entry.file.path]);
  const loop = async (op) => op === 'objects' ? { objects: [], next_page_token: 'x' } : f.api(op);
  await assert.rejects(publish([f.entry], loop, assert.fail, false), /分页令牌重复/);
});

test('应用、授权范围、可用性、同名冲突和配额异常在签名前拒绝，预留索引容量', async () => {
  for (const change of [
    (f) => { f.view.owner = 'other'; }, (f) => { f.view.name = 'other'; },
    (f) => { f.storage.base_url = base + 'other/'; }, (f) => { f.storage.suspended = true; },
    (f) => { f.storage.max_objects = 1; }, (f) => { f.storage.max_bytes = bytes.length; },
    (f) => f.objects.set(f.entry.file.path, { file: { ...f.entry.file, md5: 'other' } }),
  ]) {
    const f = fixture();
    change(f);
    await assert.rejects(publish([f.entry], f.api, assert.fail), /不匹配|拒绝覆盖|超限/);
    assert.deepEqual(f.batches, []);
  }
});

test('签名每批最多 100 个，按路径匹配乱序签名，逐批报告完成', async () => {
  const f = fixture();
  const entries = Array.from({ length: 101 }, (_, i) => {
    const data = Buffer.from('glTF' + i);
    return { ...describe(null, 'scene/asset.' + digest(data) + '.glb', data, glb), bytes: data };
  });
  assert.deepEqual(await publish(entries, f.api, f.request, false), { uploaded: 101, skipped: 0, verified: 101 });
  assert.deepEqual(f.batches.map((batch) => batch.length), [100, 1]);
  assert.deepEqual(f.completed, [{}, {}]);
  assert.equal(f.objects.has(indexPath), false);
});

test('错误签名禁止 PUT，上传失败不泄露签名，仍报告完成且不签发索引', async () => {
  for (const invalid of [
    [], { method: 'GET' }, { url: 'https://storage.googleapis.com.invalid/test' },
    { path: 'unknown' }, { headers: { 'x-goog-if-generation-match': '7' } }, 'network', 'http',
  ]) {
    const f = fixture();
    const api = async (...args) => {
      const result = await f.api(...args);
      if (args[0] === 'uploads') {
        if (Array.isArray(invalid)) result.uploads = [];
        else if (typeof invalid === 'object') Object.assign(result.uploads[0], invalid);
      }
      return result;
    };
    let attempts = 0;
    const request = async (url) => {
      attempts++;
      if (invalid === 'network') throw new Error('网络故障 ' + url);
      return new Response(null, { status: 412 });
    };
    await assert.rejects(publish([f.entry], api, request), (error) => {
      assert.match(error.message, /上传失败|签名数量/);
      assert.doesNotMatch(error.message, /private|https:/);
      return true;
    });
    assert.equal(attempts, typeof invalid === 'string' ? 1 : 0);
    assert.deepEqual(f.batches, [[f.entry.file]]);
    assert.deepEqual(f.completed, [{}]);
  }
});

test('资源未通过公网校验时保留旧索引，恢复后只替换并清除索引缓存', async () => {
  const f = fixture();
  const old = Buffer.from('{}');
  f.objects.set(indexPath, { file: describe(null, indexPath, old, 'application/json', 'public, max-age=300').file, bytes: old });
  const corrupt = (url, options) => options.method === 'PUT' ? f.request(url, options) : response(f.entry.file, 'bad!');
  await assert.rejects(publish([f.entry], f.api, corrupt), /校验失败/);
  assert.deepEqual(f.batches, [[f.entry.file]]);
  assert.equal(f.objects.get(indexPath).bytes, old);
  f.storage.max_objects = 2;
  await publish([f.entry], f.api, f.request);
  const index = f.objects.get(indexPath);
  assert.deepEqual(JSON.parse(index.bytes), { version: 1, files: { [digest('cdn:' + hash)]: 'glb' } });
  assert.equal(index.file.cache_control, 'public, max-age=300');
  assert.deepEqual(f.reads, [f.entry.file.path, indexPath]);
  assert.deepEqual(f.completed, [{}, { replaced: [indexPath] }]);
  assert.deepEqual(f.batches[1], [{ ...index.file, replace: true }]);
  await publish([f.entry], f.api, f.request);
  assert.equal(f.batches.length, 2);
});

test('只追加新文件，保留原索引的所有条目，拒绝过期的公网索引', async () => {
  const f = fixture();
  await publish([f.entry], f.api, f.request);
  const path = 'scene/index.json';
  const old = f.objects.get(path);
  const data = Buffer.from('next');
  const next = { ...describe(null, 'scene/asset.' + digest(data) + '.glb', data, glb), bytes: data };
  await publish([next], f.api, f.request, 'append');
  const files = JSON.parse(f.objects.get(path).bytes).files;
  assert.equal(Object.keys(files).length, 2);
  assert.equal(files[digest('cdn:' + f.entry.sha256)], 'glb');
  assert.equal(files[digest('cdn:' + next.sha256)], 'glb');
  await assert.rejects(publish([next], f.api, async () => new Response(old.bytes), 'append'), /摘要不符/);
});

test('索引版本冲突时保留旧内容，不通知刷新缓存', async () => {
  const f = fixture();
  f.objects.set(f.entry.file.path, f.entry);
  const old = Buffer.from('{}');
  f.objects.set(indexPath, { file: describe(null, indexPath, old, 'application/json', 'public, max-age=300').file, bytes: old });
  const conflict = (url, options) => options.method === 'PUT' ? new Response(null, { status: 412 }) : f.request(url, options);
  await assert.rejects(publish([f.entry], f.api, conflict), /上传失败.*scene\/index\.json/);
  assert.deepEqual(f.completed, [{}]);
  assert.equal(f.objects.get(indexPath).bytes, old);
  assert.deepEqual(f.reads, [f.entry.file.path]);
});
