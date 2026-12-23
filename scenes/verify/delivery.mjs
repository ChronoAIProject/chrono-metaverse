import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  readFileSync,
  readdirSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  writeFileSync,
  rmSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { compileScene, runtimeFromSnapshot } from '../recipes/scene.mjs';
import { contentHash } from '../../sdk/typescript/dist/index.js';
import { collectReferences, verifyBaseline } from './baseline.mjs';
import { transfer, manifestHash } from './portable.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const dir = join(root, '.scene-audit');
const read = (path) => readFileSync(join(dir, path));
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');

const shots = ['room', 'drag', 'walk', 'walkEnd', 'water', 'waves', 'city', 'ground'];
const distantShots = ['southern-container-terminals', 'eastern-anchorage'];

export function checkCache(index, readTile) {
  const entries = new Map();
  for (const [url, entry] of Object.entries(index)) {
    assert(/^[a-f0-9]{64}$/.test(entry.hash), '非法瓦片摘要');
    const bytes = readTile(entry.hash);
    assert.equal(bytes.length, entry.bytes, '冻结瓦片长度不符');
    assert.equal(digest(bytes), entry.hash, '冻结瓦片摘要不符');
    entries.set(digest(url), { hash: entry.hash, status: entry.status, provider: entry.provider });
  }
  return entries;
}

export function verifyReport(
  report,
  expected,
  { selfTest = false, distant = false, pngDigest } = {},
) {
  assert.equal(report.passed, true, '画面对照未通过');
  assert.equal(report.runs.length, 4, '设备或候选批次数不符');
  assert.equal(report.verified, expected.assets.size, '资源验证数量不符');
  assert.equal(report.manifestSha256, expected.manifest, '资产清单已变更');
  assert.equal(report.inputs.base, expected.base, '基线已变更');
  assert.equal(report.tilesSha256, expected.tiles, '瓦片清单已变更');
  if (selfTest) {
    assert(
      report.fault?.rejected === true &&
        report.fault.status === 503 &&
        expected.assets.has(report.fault.hash),
      '缺少资源故障验证',
    );
  } else assert.equal(report.inputs['full-candidate'], expected.candidate, '候选已变更');
  const samples = [];
  for (const device of ['desktop', 'mobile']) {
    const reference = report.runs.find((r) => r.device === device && r.name === 'base');
    const after = report.runs.find(
      (r) => r.device === device && r.name === (selfTest ? 'repeat' : 'candidate'),
    );
    assert(reference && after, '缺少设备或候选');
    assert.deepEqual(reference.assets, after.assets);
    assert.deepEqual(reference.requests, after.requests);
    assert(Object.keys(after.requests).length > 0, '缺少地图请求');
    for (const [key, entry] of Object.entries(after.requests)) {
      assert.deepEqual(expected.cache.get(key), entry, '地图请求与冻结缓存不符');
      assert(
        entry.status === 200 || (entry.provider === 'OneMap' && entry.status === 404),
        '未知地图故障',
      );
    }
    assert(
      reference.assets.length > 0 && reference.assets.every((hash) => expected.assets.has(hash)),
      '未加载或加载了未知资产',
    );
    if (!distant)
      assert.deepEqual(
        reference.motion.samples.map((s) => [s.eye, s.time]),
        after.motion.samples.map((s) => [s.eye, s.time]),
      );
    for (const run of [reference, after]) {
      assert.deepEqual(
        run.frames.map((x) => x.name),
        distant ? distantShots : shots,
        '机位不完整',
      );
      assert.equal(run.scene.records, expected.entities, '未加载完整场景');
      assert.deepEqual(run.errors, []);
      assert.deepEqual(run.resources.errors, []);
      if (!distant) {
        assert.equal(run.motion.samples.length, 60, '性能样本数量不符');
        assert(run.motion.fps > 0 && Number.isFinite(run.motion.fps), '帧率无效');
        assert(
          run.resources.pointerTypes.includes(device === 'mobile' ? 'touch' : 'mouse'),
          '缺少真实操作',
        );
        assert(run.frames[5].movingWater > 100, '水面时钟未生效');
      }
      for (const frame of run.frames) {
        if (distant) {
          const layer = frame.layers.credits.find((x) => x.entityId === 'bay.' + frame.name);
          assert(
            layer?.state === 'ready' && +layer.visibleTiles > 0 && +layer.loaded > 0,
            '目标远景未入镜',
          );
          assert(frame.removed === 1 && frame.negative.strong > 100, '远景负对照无效');
        }
        assert(frame.calls > 0 && frame.triangles > 0, '没有绘制');
        assert.equal(frame.layers.map.mapReady, 'true', '地图未就绪');
        assert(frame.matrix.length === 16 && frame.projection.length === 16, '缺少机位矩阵');
        assert(frame.negative.changed > 100, '负对照未生效');
        assert.equal(frame.restored.changed, 0, '恢复后有差异');
        if (pngDigest)
          assert.equal(
            frame.sha256,
            pngDigest([device, run.name, frame.name].join('-') + '.png'),
            '图片摘要不符',
          );
      }
    }
    for (const [i, frame] of after.frames.entries()) {
      assert.equal(frame.diff.changed, 0, '候选画面有差异');
      for (const field of ['calls', 'triangles', 'time'])
        assert.equal(frame[field], reference.frames[i][field], field);
      assert.deepEqual(frame.matrix, reference.frames[i].matrix);
      assert.deepEqual(frame.projection, reference.frames[i].projection);
    }
    samples.push({
      device,
      frames: after.frames.length,
      loaded: after.assets.length,
      ...(!distant && { fps: [reference.motion.fps, after.motion.fps] }),
    });
  }
  return samples;
}

async function rehearse(candidate) {
  const stage = mkdtempSync(join(dir, 'rehearsal-'));
  try {
    const archive = join(stage, 'archive');
    const restored = join(stage, 'restored');
    const packed = await transfer({ source: root, target: archive, exporting: true, candidate });
    await transfer({ source: archive, target: restored });
    const checked = await transfer({ source: restored, candidate });
    assert.deepEqual(checked, packed, '离线恢复不一致');
    return checked;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

async function main(args) {
  if (args.length > 1 || args.some((arg) => !['--prepare', '--render'].includes(arg)))
    throw Error('仅支持 --prepare、--render 或不传参数核验证据');
  const prepare = args.length > 0;
  rmSync(join(dir, 'delivery.json'), { force: true });
  const baseline = await verifyBaseline();
  const runtime = runtimeFromSnapshot(baseline);
  const start = performance.now();
  const compiled = compileScene(join(root, 'scenes/authoring/index.json'), {
    runtime,
  });
  const compileMs = performance.now() - start;
  assert.deepEqual(compiled, baseline, '独立构建与已发布记录有差异');
  assert.equal(
    contentHash(compiled),
    '7aeac432fdd4d0b04eabf07a4127bce26754dc18609dfc8861be78b4e4b0dae7',
    '完整场景摘要不符',
  );
  const manifest = JSON.parse(read('manifest.json'));
  assert.deepEqual(
    collectReferences(compiled)
      .wanted.map((x) => x.hash)
      .sort(),
    manifest.assets.map((x) => x.hash).sort(),
  );
  const bytes = Buffer.from(JSON.stringify(compiled));
  const expected = {
    candidate: digest(bytes),
    base: digest(read('base.json')),
    manifest: digest(read('manifest.json')),
  };
  assert.equal(expected.manifest, manifestHash, '清单与第 349 版不符');
  const node = (...argv) => execFileSync(process.execPath, argv, { cwd: root, stdio: 'inherit' });
  node('scenes/verify/inventory.mjs', '--check');
  const restored = await rehearse(compiled);
  console.log('离线恢复校验通过', restored);
  if (prepare) {
    execFileSync('npm', ['run', 'typecheck', '--prefix', 'scenes/marina-bay'], {
      cwd: root,
      stdio: 'inherit',
    });
    const files = ['scenes/recipes', 'scenes/marina-bay/build', 'scenes/verify'].flatMap((d) =>
      readdirSync(join(root, d))
        .filter((f) => f.endsWith('.test.mjs'))
        .sort()
        .map((f) => join(d, f)),
    );
    node('--test', ...files);
    node('scenes/verify/migration.mjs');
    const stage = mkdtempSync(join(dir, 'candidate-'));
    try {
      const candidate = join(stage, 'full-candidate.json');
      writeFileSync(candidate, bytes, { flag: 'wx' });
      execFileSync('uv', ['run', '--script', 'scenes/tide-arena/test_build.py', '-v'], {
        cwd: root,
        env: {
          ...process.env,
          PYTHONDONTWRITEBYTECODE: '1',
          ARENA_BASE: join(dir, 'base.json'),
          ARENA_CANDIDATE: candidate,
        },
        stdio: 'inherit',
      });
      renameSync(candidate, join(dir, 'full-candidate.json'));
    } finally {
      rmSync(stage, { recursive: true, force: true });
    }
    if (args[0] === '--prepare') {
      console.log('已准备候选，仍需独立画面对照', expected.candidate);
      return;
    }
    node('scenes/verify/full-visual.mjs', '--self-test');
    node('scenes/verify/full-visual.mjs');
    node('scenes/verify/full-visual.mjs', '--distant');
  }
  assert.equal(
    digest(read('full-candidate.json')),
    expected.candidate,
    '磁盘上的候选不是当前编译结果',
  );
  const evidence = {
    ...expected,
    assets: new Set(manifest.assets.map((a) => a.hash)),
    entities: compiled.entities.length,
  };
  const reports = ['full-visual-self-test', 'full-visual', 'full-visual-distant'].map((folder) => {
    const distant = folder.endsWith('-distant');
    const tileDir = distant ? 'full-visual-distant-tiles' : 'full-visual-tiles';
    const index = read(join(tileDir, 'index.json'));
    const tiles = digest(index);
    const cache = checkCache(JSON.parse(index), (hash) => read(join(tileDir, hash)));
    const data = read(join(folder, 'report.json'));
    const report = JSON.parse(data);
    const samples = verifyReport(
      report,
      { ...evidence, tiles, cache },
      {
        distant,
        selfTest: folder.endsWith('-self-test'),
        pngDigest: (file) => digest(read(join(folder, file))),
      },
    );
    return {
      folder,
      tiles,
      hash: digest(data),
      samples,
      entry: report.entryHash,
      chrome: report.chrome,
    };
  });
  assert(
    reports[0].entry &&
      reports[0].entry === reports[1].entry &&
      reports[0].chrome === reports[1].chrome,
    '两轮渲染环境不同',
  );
  const result = {
    ...expected,
    reports,
    restored,
    compileMs,
    entities: compiled.entities.length,
    anchors: compiled.anchors.length,
    assets: manifest.assets.length,
    resourcesBytes: manifest.assets.reduce((n, x) => n + x.bytes, 0),
    samples: reports[1].samples,
  };
  atomic('delivery.json', JSON.stringify(result, null, 2) + '\n');
  console.log(result);
}
function atomic(file, data) {
  mkdirSync(dir, { recursive: true });
  const destination = join(dir, file);
  const temp = destination + '.' + process.pid + '.tmp';
  writeFileSync(temp, data, { flag: 'wx' });
  try {
    renameSync(temp, destination);
  } finally {
    rmSync(temp, { force: true });
  }
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url)
  await main(process.argv.slice(2));
