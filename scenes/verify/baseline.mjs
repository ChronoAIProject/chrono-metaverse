import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { contentHash, decompressChunk, entityRecordHash, verifyEntityRecordHash } from '../../sdk/typescript/dist/index.js';

const root = resolve(import.meta.dirname, '../..');
const repo = 'scenes/marina-bay/assets';
const cache = '.scene-audit/assets';
const basePath = '.scene-audit/base.json';
const manifestPath = '.scene-audit/manifest.json';
const origin = 'https://chrono-metaverse-prod-chronoai.apps.nyxid.ai';
export const pin = Object.freeze({
  spaceId: 'chronoai-lobby',
  seq: 349,
  sha256: '93cc9e8e9074b8a8f21da508030c63faf972d0b4d885b176c902fb62ce299caf',
});
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const validHash = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);

function externalSources({ id, body }, out) {
  const props = body.props ?? {};
  for (const [kind, sources] of [
    ['map', props.environment?.map?.sources],
    ['content', props.externalContent?.sources],
  ]) {
    for (const [index, source] of (sources ?? []).entries()) {
      out.push({ id, kind, index, url: source.urlTemplate ?? source.url, logo: source.logo });
    }
  }
  if (props.liveScreen?.url)
    out.push({ id, kind: 'liveScreen', url: props.liveScreen.url });
  else if (props.liveScreen?.sourceRef)
    out.push({ id, kind: 'liveScreen', sourceRef: props.liveScreen.sourceRef });
  if (typeof props.link === 'string') out.push({ id, kind: 'link', url: props.link });
  else if (props.linkRef) out.push({ id, kind: 'link', sourceRef: props.linkRef });
}

export function collectReferences(snapshot) {
  const assets = new Map();
  const metadata = [];
  const externalContent = [];
  function add(hash, kind, ref) {
    if (!validHash(hash)) throw new Error(`资源哈希非法 ${ref}`);
    const item = assets.get(hash) ?? { hash, kind, references: new Set() };
    if (item.kind !== kind) throw new Error(`同一哈希出现不同资源类型 ${hash}`);
    item.references.add(ref);
    assets.set(hash, item);
  }
  function shapeRefs(shape, id) {
    for (const field of ['texture', 'normalMap', 'roughnessMap']) {
      const hash = shape.material?.[field];
      if (hash !== undefined) add(hash, 'texture', `${id}:shape.material.${field}`);
    }
    for (const child of shape.children ?? []) shapeRefs(child, id);
  }
  // props 中可能出现原模型或材质校准的哈希。只保留出处，不把它们作为下载地址。
  function propsRefs(value, path) {
    if (validHash(value)) metadata.push({ hash: value, path });
    if (value && typeof value === 'object') {
      for (const [key, child] of Object.entries(value)) propsRefs(child, path + '.' + key);
    }
  }
  for (const [index, hash] of (snapshot.scan?.webModelHashes ?? []).entries()) {
    add(hash, 'model', `scan.webModelHashes[${index}]`);
  }
  for (const block of snapshot.palette.blocks) {
    for (const [face, hash] of Object.entries(block.texture ?? {})) {
      add(hash, 'texture', `palette.${block.id}.${face}`);
    }
  }
  for (const { hash, layer, cx, cy, cz } of snapshot.chunks) {
    add(hash, 'chunk', `${layer}/${cx}/${cy}/${cz}`);
  }
  for (const entity of snapshot.entities) {
    const { id, body } = entity;
    if (body.assetHash !== undefined) add(body.assetHash, 'model', id + ':assetHash');
    for (const hash of body.textures ?? []) add(hash, 'texture', id + ':textures');
    if (body.shape) shapeRefs(body.shape, id);
    propsRefs(body.props, id + ':props');
    externalSources(entity, externalContent);
  }
  return {
    wanted: [...assets.keys()].sort().map(hash => {
      const { kind, references } = assets.get(hash);
      return { hash, kind, references: [...references].sort() };
    }),
    sourceOnly: metadata.filter(item => !assets.has(item.hash)),
    externalContent,
  };
}

function inspect(raw, expected) {
  const s = JSON.parse(raw);
  if (s.spaceId !== expected.spaceId || s.seq !== expected.seq) throw new Error('根空间或版本冲突');
  if (sha256(raw) !== expected.sha256) throw new Error('快照原文 SHA-256 不符');
  if (s.composition?.members?.length || s.composition?.links?.length) {
    throw new Error('有成员或通道，须先固定所有成员版本');
  }
  if (s.scan?.assetHash || s.scan?.alignment) throw new Error('只接受公开快照');
  const palette = contentHash({ blocks: s.palette.blocks, spaceId: s.spaceId });
  if (s.paletteHash !== palette || s.palette.hash !== palette) throw new Error('调色板哈希不符');
  const ids = new Set();
  const hashMismatches = [];
  for (const { id, hash, body } of s.entities) {
    if (!id || ids.has(id) || body.entityId !== id || !validHash(hash)) {
      throw new Error(`实体编号或哈希非法 ${id}`);
    }
    ids.add(id);
    if (!verifyEntityRecordHash(s.spaceId, body, hash)) throw new Error(`实体内容哈希不符 ${id}`);
    // 保留历史 API 与 JS 数值序列化造成的差异，不用写入端摘要替换原记录。
    const actual = entityRecordHash(s.spaceId, body);
    if (actual !== hash) hashMismatches.push({ id, expected: hash, actual });
  }
  const recordCheck = {
    entities: { count: ids.size, hashMismatches },
    anchors: { count: s.anchors.length, sha256: contentHash(s.anchors) },
    palette: { hash: palette, verified: true },
    chunks: s.chunks.length,
    scanWebModels: s.scan?.webModelHashes?.length ?? 0,
    composition: s.composition,
  };
  return { snapshot: s, recordCheck };
}

async function atomicWrite(path, data) {
  const temp = path + '.' + randomUUID() + '.part';
  try {
    await writeFile(temp, data, { flag: 'wx' });
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
}

async function readLocal(path) {
  try {
    if (!(await lstat(path)).isFile()) throw new Error(`要求普通文件 ${path}`);
    return await readFile(path);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  }
}

async function checkDirectory(path) {
  if (await realpath(path) !== path) throw new Error(`拒绝符号链接目录 ${path}`);
}

async function materialize(resource, local, { dir, offline, fetcher }) {
  const { hash, kind } = resource;
  const path = local.get(hash) ?? `${cache}/${hash}.bin`;
  const target = join(dir, path);
  let bytes = await readLocal(target);
  const download = !bytes;
  if (download) {
    if (offline || local.has(hash)) throw new Error(`缺少资源 ${path}`);
    const url = `${origin}/api/public/${kind === 'chunk' ? 'chunks' : 'assets'}/${hash}.bin`;
    const response = await fetcher(url, {
      method: 'GET', redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(60_000),
    });
    if (response.status !== 200) {
      await response.body?.cancel();
      throw new Error(`公开资源 HTTP ${response.status} ${hash}`);
    }
    bytes = Buffer.from(await response.arrayBuffer());
  }
  const digest = sha256(bytes);
  if (kind === 'chunk') decompressChunk(bytes, hash);
  else if (digest !== hash) throw new Error(`资源 SHA-256 不符 ${path} 实际 ${digest}`);
  if (download) await atomicWrite(target, bytes);
  const source = local.has(hash) ? 'repository' : 'official-api';
  return { ...resource, path, source, bytes: bytes.length, sha256: digest, verified: true };
}

function summary(assets) {
  const result = {};
  for (const kind of ['model', 'texture', 'chunk']) {
    const items = assets.filter(item => item.kind === kind);
    result[kind] = { count: items.length, bytes: items.reduce((n, item) => n + item.bytes, 0) };
  }
  return result;
}

export async function buildBaseline({
  dir = root, expected = pin, fetcher = fetch, offline = false, check = false,
} = {}) {
  const input = join(dir, basePath);
  const output = join(dir, manifestPath);
  await checkDirectory(join(dir, '.scene-audit'));
  const raw = await readLocal(input);
  if (!raw) throw new Error('缺少 .scene-audit/base.json');
  const { snapshot, recordCheck } = inspect(raw, expected);
  const { wanted, sourceOnly, externalContent } = collectReferences(snapshot);
  const local = new Map();
  await checkDirectory(join(dir, repo));
  for (const name of (await readdir(join(dir, repo))).sort()) {
    const match = /^([a-f0-9]{64})\.(?:glb|png|jpe?g|webp|bin)$/.exec(name);
    if (match && !local.has(match[1])) local.set(match[1], repo + '/' + name);
  }
  if (!check && !offline) await mkdir(join(dir, cache), { recursive: true });
  await checkDirectory(join(dir, cache));
  const assets = new Array(wanted.length);
  let next = 0;
  let failure;
  async function worker() {
    while (!failure && next < wanted.length) {
      const index = next++;
      try {
        assets[index] = await materialize(wanted[index], local, { dir, offline: check || offline, fetcher });
      } catch (error) {
        failure ??= error;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, wanted.length) }, worker));
  if (failure) throw failure;

  const { spaceId, seq, at } = snapshot;
  const manifest = {
    schemaVersion: 1,
    root: { spaceId, seq, at },
    snapshot: {
      source: `${origin}/api/public/spaces/${encodeURIComponent(spaceId)}/snapshot?seq=${seq}`,
      localPath: basePath, sha256: expected.sha256, bytes: raw.length, recordCheck,
    },
    summary: summary(assets),
    assets, sourceOnly, externalContent,
    authorization: {
      read: '正式站公开 API GET only',
      writes: false,
      credentials: 'none',
      endpoints: ['/api/public/spaces/{space}/snapshot?seq=', '/api/public/assets/{hash}.bin', '/api/public/chunks/{hash}.bin'],
    },
    input: { snapshot: basePath, expectedSpace: spaceId, expectedSeq: seq, repositoryRoots: [repo] },
    output: { manifest: manifestPath, downloadedAssets: cache + '/<hash>.bin', atomicCommit: '先写 .part，再 rename' },
    conflictDesign: { rule: '增量前重新读取同一空间 seq 与实体内容哈希', onMismatch: '停止增量，对比最新快照和原始意图，不覆盖基线' },
    rollbackDesign: { rule: '基线只追加，不覆盖原始快照', rollback: '删除本次 official-api 资源并恢复 manifest 备份', onlineWrites: 'none' },
    acceptance: [
      '固定 snapshot?seq=349，核对 93cc9e8e9074b8a8f21da508030c63faf972d0b4d885b176c902fb62ce299caf',
      'node scenes/verify/baseline.mjs --check',
      'node --test scenes/verify/baseline.test.mjs',
      '逐项核对 assets 的 bytes、sha256、verified 与来源',
      '确认 sourceOnly、externalContent、recordCheck 已标注，再执行同 seq 字段级增量对照',
    ],
  };
  const encoded = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
  if (!raw.equals(await readFile(input))) throw new Error('运行期间基线被替换');
  if (check) {
    if (!encoded.equals(await readFile(output))) throw new Error('清单与快照或资源不一致');
  } else {
    await atomicWrite(output, encoded);
  }
  return { snapshot, manifest, manifestSha256: sha256(encoded) };
}

export async function verifyBaseline() {
  return (await buildBaseline({ check: true })).snapshot;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { offline: { type: 'boolean' }, check: { type: 'boolean' } } });
  const { manifest, manifestSha256 } = await buildBaseline(values);
  const { root, summary, snapshot, assets, externalContent, sourceOnly } = manifest;
  console.log(JSON.stringify({
    root, summary, snapshotSha256: snapshot.sha256, manifestSha256,
    repository: assets.filter(item => item.source === 'repository').length,
    assets: assets.length, sourceOnly: sourceOnly.length, externalContent: externalContent.length,
    verifiedEntities: snapshot.recordCheck.entities.count,
    legacyNumberFormat: snapshot.recordCheck.entities.hashMismatches.map(x => x.id),
  }, null, 2));
}
