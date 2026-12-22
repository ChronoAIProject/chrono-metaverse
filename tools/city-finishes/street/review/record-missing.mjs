// 仅对已报告的缺失瓦片补录。外部来源由项目的 externalCache 统一限定。
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { externalCache } from '../../../../scenes/verify/full-visual-sources.mjs';
import { read, here } from './pixels.mjs';
const mode = process.argv[2];
assert(['visual', 'perf', 'fault'].includes(mode));
const failed = read(join(here, mode + '-report.json'));
assert.equal(failed.passed, false);
const urls = [
  ...new Set(
    failed.runs
      .flatMap((r) => r.errors)
      .filter((e) => e.startsWith('未冻结 '))
      .map((e) => e.slice(4)),
  ),
];
assert(urls.length > 0);
const cache = await externalCache(true, false, join(here, 'tiles'));
const counts = {};
const unexpected = [];
for (let j = 0; j < urls.length; j += 4)
  await Promise.all(
    urls.slice(j, j + 4).map(async (url) => {
      const m = await cache.load(url);
      const status = m.provider + ' ' + m.status;
      counts[status] = (counts[status] ?? 0) + 1;
      if (m.status !== 200 && !(m.provider === 'OneMap' && m.status === 404))
        unexpected.push({ url, status });
    }),
  );
console.log(counts, await cache.finish());
assert.deepEqual(unexpected, []);
