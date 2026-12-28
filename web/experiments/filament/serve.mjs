import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile, copyFile } from 'node:fs/promises';
import { join } from 'node:path';
import { URL, fileURLToPath } from 'node:url';
import process from 'node:process';
import { createServer } from 'vite';

const root = fileURLToPath(new URL('.', import.meta.url));
const bay = join(root, '../../../scenes/marina-bay');
const cache = join(root, '../../node_modules/.filament-1.82.0');
const files = join(cache, 'public');
const url = 'https://github.com/google/filament/releases/download/v1.82.0/filament-v1.82.0-web.tgz';
const digest = '2464726b62cdd5093d91e41a663ca84a24d5b218be4a13d3cee1376a25fa8aae';

async function installFilament() {
  const archive = join(cache, 'web.tgz');
  const data = await readFile(archive).catch(() =>
    execFileSync('curl', ['-fsSL', '--max-time', '60', url], { maxBuffer: 8 << 20 }),
  );
  if (createHash('sha256').update(data).digest('hex') !== digest)
    throw new Error('Filament Web 下载包校验失败，请删除 ' + archive + ' 后重试');
  await writeFile(archive, data);
  execFileSync('tar', [
    '-xzf',
    archive,
    '-C',
    files,
    'filament.js',
    'filament.wasm',
    'filament.d.ts',
  ]);
}

async function prepare(withFilament) {
  await mkdir(files, { recursive: true });
  if (withFilament) await installFilament();
  const streets = JSON.parse(await readFile(join(bay, 'build/streetscape.json'), 'utf8'));
  const buildings = JSON.parse(await readFile(join(bay, 'build/onemap-entities.json'), 'utf8'));
  const models = [];
  const terrace = [
    'dining-terraces',
    'woven-pendants',
    'planting',
    'courtyard-trees',
    'middle-terraces',
  ].map((name) => streets.find((s) => s.entityId === 'bay.fullerton-' + name));
  const walls = buildings.filter((s) => s.label === 'ONE FULLERTON' && s.props['露台重建']);
  for (const {
    assetHash,
    bounds: { min, max },
  } of [...terrace, ...walls]) {
    const file = assetHash + '.glb';
    await copyFile(join(bay, 'assets', file), join(files, file));
    models.push({ file, anchor: [(min[0] + max[0]) / 2, min[1], (min[2] + max[2]) / 2] });
  }
  const sky = JSON.parse(
    await readFile(join(bay, 'references/qwantani-waterfront-sky.json'), 'utf8'),
  );
  await writeFile(join(files, 'scene.json'), JSON.stringify({ models, sky }));
}

export async function start(port, { withFilament = true } = {}) {
  await prepare(withFilament);
  const server = await createServer({
    configFile: false,
    root,
    publicDir: files,
    server: {
      host: '127.0.0.1',
      port,
      watch: null,
      hmr: false,
      fs: { allow: [join(root, '../..')] },
    },
  });
  await server.listen();
  server.printUrls();
  return server;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await start(4327);
