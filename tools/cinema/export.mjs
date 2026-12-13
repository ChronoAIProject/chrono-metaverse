// 在无界面 Chrome 中复用 Studio 的 Three.js 导出器。网络只读取 staging 公开接口。
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(new URL('../../web/package.json', import.meta.url));
const { chromium } = require('@playwright/test');
const { build } = require('esbuild');
const catalog = require('./build/studio-spaces.json');
const [dest, ...only] = process.argv.slice(2);
if (!dest || only.some((id) => !catalog.some((s) => s.id === id)))
  throw Error('指定输出目录和可选的空间编号');
const out = resolve(dest);
await mkdir(out, { recursive: true });
const api = 'https://chrono-metaverse-chronoai.apps.nyxid.ai/api/public/';
const backup = join(root, 'desktop/dist/cinema/backup/api/public');
const sum = (b) => createHash('sha256').update(b).digest('hex');

async function read(path) {
  const resource = /^(assets|chunks)\/([a-f0-9]{64})\.bin(?:\?|$)/.exec(path);
  if (resource) {
    const local = await readFile(join(backup, resource[1], resource[2] + '.bin')).catch(() => null);
    // 区块在 Studio 里解压并做规范字节校验。
    if (local && (resource[1] === 'chunks' || sum(local) === resource[2])) return local;
  }
  const r = await fetch(api + path, {
    redirect: 'error',
    signal: AbortSignal.timeout(60000),
  });
  if (!r.ok) throw Error(path + ' HTTP ' + r.status);
  const bytes = Buffer.from(await r.arrayBuffer());
  if (resource?.[1] === 'assets' && sum(bytes) !== resource[2]) throw Error('资源摘要不符');
  return bytes;
}

const script = await build({
  entryPoints: [join(root, 'web/src/studio/compose.ts')],
  bundle: true,
  write: false,
  format: 'iife',
  globalName: 'studio',
  define: { 'import.meta.env.DEV': 'false' },
});
const browser = await chromium.launch({ channel: 'chrome' });
try {
  const pinned = new Map();
  for (const { id } of catalog) {
    if (only.length && !only.includes(id)) continue;
    const path = 'spaces/' + id + '/scene';
    const scene = JSON.parse(await read(path));
    for (const m of scene.members) {
      const name = m.sourceSpaceId ?? m.spaceId;
      if (pinned.has(name) && pinned.get(name) !== m.seq) throw Error(name + ' 的版本发生变化');
      pinned.set(name, m.seq);
    }
    const page = await browser.newPage({ serviceWorkers: 'block' });
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== 'https://local.invalid') return route.abort();
      if (url.pathname === '/')
        return route.fulfill({
          contentType: 'text/html',
          body: '<!DOCTYPE html>',
        });
      const p = url.pathname.replace(/^\/api\/public\//, '') + url.search;
      if (p === path) return route.fulfill({ json: scene });
      if (!/^(spaces\/[a-z0-9-]+\/snapshot\?|(?:assets|chunks)\/[a-f0-9]{64}\.bin)/.test(p))
        return route.abort();
      try {
        const body = await read(p);
        const contentType =
          body[0] === 255
            ? 'image/jpeg'
            : body[0] === 137
              ? 'image/png'
              : body.toString('ascii', 8, 12) === 'WEBP'
                ? 'image/webp'
                : 'application/octet-stream';
        await route.fulfill({ body, contentType });
      } catch (e) {
        console.error(e.message);
        await route.abort();
      }
    });
    await page.goto('https://local.invalid/');
    await page.addScriptTag({ content: script.outputFiles[0].text });
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 240000 }),
      page.evaluate(async (id) => {
        const result = await studio.composeSpace(
          id,
          () => {},
          new AbortController().signal,
          window.fetch.bind(window),
        );
        const a = document.createElement('a');
        a.download = id + '.glb';
        a.href = URL.createObjectURL(new Blob([result.glb]));
        a.click();
      }, id),
    ]);
    const file = join(out, id + '.glb');
    await download.saveAs(file);
    const glb = await readFile(file);
    if (glb.toString('ascii', 0, 4) !== 'glTF' || glb.readUInt32LE(8) !== glb.length)
      throw Error('模型写入不完整');
    const info = {
      id,
      seq: scene.seq,
      members: scene.members.map(({ spaceId, seq, styleId, offset, rotation }) => ({
        spaceId,
        seq,
        styleId,
        offset,
        rotation,
      })),
      sha256: sum(glb),
    };
    await writeFile(join(out, id + '.json'), JSON.stringify(info, null, 2) + '\n');
    console.log(id, scene.seq, glb.length);
    await page.close();
  }
} finally {
  await browser.close();
}
