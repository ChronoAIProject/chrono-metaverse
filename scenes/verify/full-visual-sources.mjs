import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';

export const root = resolve(import.meta.dirname, '../..');
export const audit = join(root, '.scene-audit');
export const sha = (data) => createHash('sha256').update(data).digest('hex');
export const json = (path, value) => writeFile(path, JSON.stringify(value, null, 2) + '\n');
const proxy =
  'https://chrono-metaverse-prod-chronoai.apps.nyxid.ai/api/public/spaces/chronoai-lobby/external?seq=349&';

export async function assetsOf(manifest) {
  const assets = new Map();
  for (const { path, hash, bytes } of manifest.assets) {
    const filename = await realpath(resolve(root, path));
    assert(
      ['scenes/marina-bay/assets', '.scene-audit/assets'].some((dir) =>
        filename.startsWith(join(root, dir) + sep),
      ),
    );
    const buffer = await readFile(filename);
    assert.equal(buffer.length, bytes, path);
    assert.equal(sha(buffer), hash, path);
    assets.set(hash, buffer);
  }
  assert.equal(assets.size, 638);
  return assets;
}

// Only the versioned public endpoint can deliver server-side sources. Never forward browser headers.
function source(url) {
  const u = new URL(url);
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return;
  if (url.startsWith(proxy)) {
    const target = u.searchParams.get('url');
    if (
      u.searchParams.get('entity') === 'bay.environment' &&
      target?.startsWith('https://www.onemap.gov.sg/maps/tiles/OrthoJPG/')
    )
      return 'OneMap';
    if (
      u.searchParams.get('entity') === 'bay.city-surroundings' &&
      target?.startsWith('https://tiles.openfreemap.org/planet')
    )
      return 'OpenFreeMap';
  }
  if (['clarity.maptiles.arcgis.com', 'wayback.maptiles.arcgis.com'].includes(u.hostname))
    return u.hostname;
  if (
    u.hostname === 'raw.githubusercontent.com' &&
    /^\/ChronoAIProject\/chrono-metaverse\/[\w-]+\/scenes\/marina-bay\/references\//.test(
      u.pathname,
    )
  )
    return 'references';
}

async function download(url, provider) {
  if (provider === 'references') {
    const file = new URL(url).pathname.split('/scenes/marina-bay/references/')[1];
    const dir = join(root, 'scenes/marina-bay/references');
    const path = await realpath(join(dir, file)).catch(() => null);
    if (path?.startsWith(dir + sep))
      return { body: await readFile(path), status: 200, local: true };
  }
  try {
    const options = { redirect: 'manual', credentials: 'omit', signal: AbortSignal.timeout(14000) };
    let response = await fetch(url, options);
    let redirected;
    if (provider.endsWith('.arcgis.com') && response.status === 301) {
      redirected = new URL(response.headers.get('location'), url).href;
      if (source(redirected) === provider) response = await fetch(redirected, options);
    }
    return {
      status: response.status,
      redirected,
      type: response.headers.get('content-type'),
      body: Buffer.from(await response.arrayBuffer()),
    };
  } catch (error) {
    return { status: 503, error: error.name, body: Buffer.alloc(0) };
  }
}

export async function externalCache(
  record,
  distant = false,
  cache = join(audit, distant ? 'full-visual-distant-tiles' : 'full-visual-tiles'),
) {
  await mkdir(cache, { recursive: true });
  const indexPath = join(cache, 'index.json');
  const entries = JSON.parse(
    await readFile(indexPath, 'utf8').catch((error) => {
      if (!record || error.code !== 'ENOENT') throw error;
      return '{}';
    }),
  );
  const requests = new Map();
  async function get(url) {
    const provider = source(url);
    assert(provider, '来源未登记 ' + new URL(url).hostname);
    const entry = entries[url];
    if (entry && !(record && entry.status === 301 && provider.endsWith('.arcgis.com'))) {
      assert(/^[a-f0-9]{64}$/.test(entry.hash));
      const body = await readFile(join(cache, entry.hash));
      assert.equal(sha(body), entry.hash);
      return { body, ...entry };
    }
    assert(record, '缺少已冻结瓦片 ' + url);
    const { body, ...details } = await download(url, provider);
    const hash = sha(body);
    await writeFile(join(cache, hash), body);
    entries[url] = { ...details, provider, hash, bytes: body.length };
    return { body, ...entries[url] };
  }
  return {
    async load(url) {
      if (!requests.has(url)) requests.set(url, get(url));
      return requests.get(url);
    },
    async finish() {
      await Promise.allSettled(requests.values());
      if (record) await json(indexPath, entries);
      return sha(await readFile(indexPath));
    },
  };
}
