// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { sameOriginUrl } from './assetBase';

describe('静态文件放到 CDN 时仍留在页面域名的文件', () => {
  it.each([
    ['assets/meshWorker-McMfzwAX.js', 'asset', '/assets/meshWorker-McMfzwAX.js'],
    ['assets/vectorTileWorker-BvDc9zW3.js', 'asset', '/assets/vectorTileWorker-BvDc9zW3.js'],
    ['favicon.svg', 'public', '/favicon.svg'],
    ['assets/index-7Rqh-BzE.js', 'asset', undefined],
    ['assets/three-DomJlKxb.js', 'asset', undefined],
    ['assets/draco_wasm_wrapper-fZCQGLGb.js', 'asset', undefined],
    ['assets/draco_decoder-Z1_iN-Ht.wasm', 'asset', undefined],
    ['assets/rocket-BMUc6xXP.glb', 'asset', undefined],
  ] as const)('%s（%s）→ %s', (filename, type, expected) => {
    expect(sameOriginUrl(filename, { type })).toBe(expected);
  });

  // Worker 只能按文件名认出来；源码里新加的 Worker 不按 `*Worker.ts` 命名，就会被放到 CDN 上而无法创建。
  it('源码里创建的 Worker 都以 Worker.ts 结尾', () => {
    const src = fileURLToPath(new URL('../src', import.meta.url));
    const workers: string[] = [];
    for (const entry of readdirSync(src, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !/\.tsx?$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name))
        continue;
      const text = readFileSync(join(entry.parentPath, entry.name), 'utf8');
      for (const m of text.matchAll(
        /new\s+(?:Shared)?Worker\(\s*new\s+URL\(\s*['"]([^'"]+)['"]/g,
      )) {
        workers.push(m[1]!);
      }
    }
    expect(workers.length).toBeGreaterThan(0);
    for (const path of workers) expect(path).toMatch(/Worker\.ts$/);
  });
});
