// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { sha256HexOfText } from '../hash';
import { createPublicClient } from './client';

const staging = 'https://chrono-metaverse-chronoai.apps.nyxid.ai';
const production = 'https://chrono-metaverse-prod-chronoai.apps.nyxid.ai';
const base = 'https://cdn.unidrop.io/chronoai/chrono-metaverse/scene/';
const model = sha256HexOfText('model');
const texture = sha256HexOfText('texture');
const unknown = sha256HexOfText('unlisted');
const unsafe = sha256HexOfText('unsafe');
const files = {
  [sha256HexOfText('cdn:' + model)]: 'glb',
  [sha256HexOfText('cdn:' + texture)]: 'jpeg',
  [sha256HexOfText('cdn:' + unsafe)]: 'zip',
  [unknown]: 'png',
};
const index = () => Response.json({ version: 1, files });
beforeEach(() => {
  vi.stubGlobal('location', { origin: staging });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it.each([staging, production])('%s 共享模型和贴图，不向 CDN 发送凭据', async (origin) => {
  vi.stubGlobal('location', { origin });
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(index())
    .mockResolvedValueOnce(new Response('model', { headers: { 'Content-Length': '5' } }))
    .mockResolvedValueOnce(new Response('texture', { headers: { 'Content-Type': 'image/jpeg' } }));
  const client = createPublicClient({
    fetch,
    share: 'secret',
    browser: { csrfToken: 'csrf' },
  }).forComposition('private');
  const progress = vi.fn();
  expect(fetch).not.toHaveBeenCalled();
  const [buffer, blob] = await Promise.all([
    client.asset(model.toUpperCase(), progress),
    createPublicClient({ fetch }).assetBlob(texture),
  ]);
  expect(new TextDecoder().decode(buffer)).toBe('model');
  expect(progress.mock.calls).toEqual([
    [0, 5],
    [5, 5],
  ]);
  expect(blob.type).toBe('image/jpeg');
  expect(await blob.text()).toBe('texture');
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    `${base}index.json`,
    `${base}asset.${model}.glb`,
    `${base}asset.${texture}.jpeg`,
  ]);
  for (const [, init] of fetch.mock.calls) {
    expect(init?.headers).toBeUndefined();
    expect(init).toMatchObject({
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: 'error',
    });
  }
});

it.each([production + '.example', 'http://localhost:5173', staging + '.example'])(
  '%s 不启用共享 CDN',
  async (origin) => {
    vi.stubGlobal('location', { origin });
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response('origin'));
    await createPublicClient({ fetch }).asset(model);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([`/api/public/assets/${model}.bin`]);
  },
);

it('未知哈希和非法扩展名只读索引，不探测 CDN 上的文件', async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>(async () => new Response('origin'))
    .mockResolvedValueOnce(index());
  const client = createPublicClient({ fetch });
  await client.asset(unknown);
  await client.assetBlob(unsafe);
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    `${base}index.json`,
    `/api/public/assets/${unknown}.bin`,
    `/api/public/assets/${unsafe}.bin`,
  ]);
});

it('非法哈希、预览和其他接口不触发 CDN 请求', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response('origin'));
  const client = createPublicClient({ fetch });
  await expect(client.asset('../bad')).rejects.toMatchObject({ code: 'invalid_hash' });
  await client.previewAsset('secret', model);
  await client.previewAssetBlob('secret', texture);
  await createPublicClient({ fetch, baseUrl: 'https://other.example/' }).asset(model);
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    `/api/public/previews/assets/${model}`,
    `/api/public/previews/assets/${texture}`,
    `https://other.example/api/public/assets/${model}.bin`,
  ]);
  expect(fetch.mock.calls[0]?.[1]?.headers).toEqual({ Authorization: 'Preview secret' });
});

it.each([
  ['不可读', () => new Response(null, { status: 503 })],
  ['内容损坏', () => new Response('bad JSON')],
  ['版本不兼容', () => Response.json({ version: 2, files })],
  ['清单格式错误', () => Response.json({ version: 1, files: null })],
] as const)('索引%s时同一页后续资源直接回源', async (_, badIndex) => {
  const fetch = vi
    .fn<typeof globalThis.fetch>(async () => new Response('origin'))
    .mockResolvedValueOnce(badIndex());
  const client = createPublicClient({ fetch });
  await client.asset(model);
  await client.forComposition('other').assetBlob(texture);
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    `${base}index.json`,
    `/api/public/assets/${model}.bin`,
    `/api/public/assets/${texture}.bin?universe=other`,
  ]);
});

it.each([
  ['内容哈希不匹配', async () => new Response('wrong')],
  ['对象丢失', async () => new Response(null, { status: 404 })],
  [
    '断网',
    async () => {
      throw new TypeError('network');
    },
  ],
] as const)('CDN %s时按原组合和分享授权回退一次', async (_, failure) => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(index())
    .mockImplementationOnce(failure)
    .mockResolvedValueOnce(new Response('model'));
  const client = createPublicClient({ fetch, share: 'secret', universe: 'private' });
  const progress = vi.fn();
  expect(await (await client.assetBlob(model, progress)).text()).toBe('model');
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(fetch.mock.calls[2]?.[0]).toBe(`/api/public/assets/${model}.bin?universe=private`);
  expect(fetch.mock.calls[2]?.[1]?.headers).toEqual({ Authorization: 'Share secret' });
  expect(progress.mock.calls.filter(([done, total]) => done === total)).toEqual([[5, 5]]);
});

it.each([
  ['索引', 5_000],
  ['模型', 30_000],
] as const)('CDN %s超时中止请求，保留源站的错误信息', async (target, timeout) => {
  vi.useFakeTimers();
  const fetch = vi.fn<typeof globalThis.fetch>();
  if (target === '模型') fetch.mockResolvedValueOnce(index());
  fetch
    .mockImplementationOnce(
      (_, init) =>
        new Promise((_, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('timeout')));
        }),
    )
    .mockResolvedValueOnce(new Response(null, { status: 404 }));
  const result = expect(createPublicClient({ fetch }).asset(model)).rejects.toMatchObject({
    status: 404,
  });
  await vi.advanceTimersByTimeAsync(timeout);
  await result;
  expect(fetch).toHaveBeenCalledTimes(target === '模型' ? 3 : 2);
});
