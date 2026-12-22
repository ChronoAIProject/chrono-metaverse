import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyReport, checkCache } from './delivery.mjs';
import { createHash } from 'node:crypto';

const tile = { hash: 'tile', status: 200, provider: 'map' };
const expected = {
  manifest: 'manifest',
  candidate: 'compiled',
  base: 'baseline',
  tiles: 'tiles',
  assets: new Set(['asset']),
  entities: 765,
  cache: new Map([['url', tile]]),
};
function sample(selfTest = false) {
  const runs = ['desktop', 'mobile'].flatMap((device) =>
    ['base', selfTest ? 'repeat' : 'candidate'].map((name) => ({
      device,
      name,
      errors: [],
      assets: ['asset'],
      requests: { url: { ...tile } },
      resources: { pointerTypes: [device === 'mobile' ? 'touch' : 'mouse'], errors: [] },
      scene: { records: 765 },
      motion: {
        fps: 60,
        samples: Array.from({ length: 60 }, (_, time) => ({ time, eye: [time, 0, 0] })),
      },
      frames: ['room', 'drag', 'walk', 'walkEnd', 'water', 'waves', 'city', 'ground'].map(
        (shot, time) => ({
          name: shot,
          time,
          calls: 1,
          triangles: 100,
          layers: { map: { mapReady: 'true' } },
          matrix: Array(16).fill(0),
          projection: Array(16).fill(0),
          negative: { changed: 101 },
          diff: { changed: 0 },
          restored: { changed: 0 },
          movingWater: 300,
          sha256: [device, name, shot].join('-') + '.png',
        }),
      ),
    })),
  );
  return {
    passed: true,
    verified: 1,
    manifestSha256: 'manifest',
    tilesSha256: 'tiles',
    fault: selfTest ? { rejected: true, status: 503, hash: 'asset' } : undefined,
    inputs: selfTest ? { base: 'baseline' } : { base: 'baseline', 'full-candidate': 'compiled' },
    runs,
  };
}
test('交付要求自测有服务故障注入，正式验证有绑定的编译候选和全部图片', () => {
  for (const selfTest of [true, false]) {
    const report = sample(selfTest);
    const images = new Set();
    const rows = verifyReport(report, expected, {
      selfTest,
      pngDigest: (file) => {
        images.add(file);
        return file;
      },
    });
    assert.equal(images.size, 32);
    assert.equal(rows.length, 2);
    assert.throws(() => verifyReport(report, expected, { selfTest: !selfTest }));
    assert.throws(() => verifyReport(report, expected, { selfTest, pngDigest: () => '' }), /图片/);
    if (selfTest) {
      report.fault.rejected = false;
      assert.throws(() => verifyReport(report, expected, { selfTest }), /故障/);
    }
  }
});

test('远景必须实载、入镜且单独隐藏的目标可被检出', () => {
  const report = sample();
  for (const run of report.runs) {
    delete run.motion;
    run.frames = ['southern-container-terminals', 'eastern-anchorage'].map((name, i) => ({
      ...run.frames[i],
      name,
      removed: 1,
      negative: { changed: 240, strong: 180 },
      layers: {
        map: { mapReady: 'true' },
        credits: [{ entityId: 'bay.' + name, state: 'ready', loaded: '1', visibleTiles: '1' }],
      },
    }));
  }
  const check = () => verifyReport(report, expected, { distant: true });
  assert.equal(check().length, 2);
  const frame = report.runs.at(-1).frames[1];
  frame.layers.credits[0].visibleTiles = '0';
  assert.throws(check, /未入镜/);
  frame.layers.credits[0].visibleTiles = '1';
  frame.negative.strong = 0;
  assert.throws(check, /负对照/);
});
test('过期证据、少一个批次或缺失资源均无法复用', () => {
  assert.throws(() => verifyReport(sample(), { ...expected, cache: new Map() }), /缓存/);
  for (const key of ['manifest', 'base', 'candidate', 'tiles', 'assets', 'entities'])
    assert.throws(
      () =>
        verifyReport(sample(), {
          ...expected,
          [key]: key === 'assets' ? new Set(['wrong']) : 'stale',
        }),
      key,
    );
  const report = sample();
  report.runs.pop();
  assert.throws(() => verifyReport(report, expected), /批次/);
});
test('瓦片目录禁止路径跳转、缺失和等长篡改', () => {
  const hash = createHash('sha256').update('data').digest('hex');
  const index = { url: { ...tile, hash, bytes: 4 } };
  assert.equal(checkCache(index, () => Buffer.from('data')).size, 1);
  assert.throws(() => checkCache(index, () => Buffer.from('')), /长度/);
  assert.throws(() => checkCache(index, () => Buffer.from('dAta')), /摘要/);
  index.url.hash = '../bad';
  assert.throws(
    () =>
      checkCache(index, () => {
        throw Error('不应读取');
      }),
    /非法/,
  );
});
test('拒绝遗漏、空画面、操作未生效、单像素回归和恢复失败', () => {
  for (const change of [
    (run) => run.frames.pop(),
    (run) => run.errors.push('error'),
    (run) => run.resources.errors.push('asset'),
    (run) => (run.resources.pointerTypes = []),
    (run) => run.motion.samples.pop(),
    (run) => run.scene.records--,
    (run) => run.motion.samples[0].eye[0]++,
    (run) => (run.frames[5].movingWater = 0),
    (_, f) => (f.negative.changed = 0),
    (_, f) => f.diff.changed++,
    (_, f) => f.restored.changed++,
    (_, f) => (f.triangles = 0),
    (_, f) => (f.layers.map.mapReady = 'false'),
    (_, f) => f.matrix[0]++,
  ]) {
    const report = sample();
    const run = report.runs.at(-1);
    change(run, run.frames.at(-1));
    assert.throws(() => verifyReport(report, expected), String(change));
  }
});
