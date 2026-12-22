import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
const [hash, flag] = process.argv.slice(2);
assert.match(hash ?? '', /^[0-9a-f]{64}$/, '需提供最终快照 SHA-256');
assert(!flag || flag === '--record');
function execute(file, ...args) {
  const job = spawnSync(process.execPath, [join(import.meta.dirname, file), ...args], {
    stdio: 'inherit',
  });
  if (job.error) throw job.error;
  assert.equal(job.status, 0, [file, ...args].join(' '));
}
for (const mode of ['visual', 'fault', 'perf', 'replay']) {
  execute(
    'full-street-review.mjs',
    mode,
    hash,
    ...(flag && ['visual', 'fault'].includes(mode) ? [flag] : []),
  );
}
execute('verify.mjs', 'all');
