// @vitest-environment node
import { beforeEach, expect, it, vi } from 'vitest';
import { createPublicClient } from '../core/api/client';
import { STAGING } from '../core/api/sceneCdn';
import { sha256HexOfText } from '../core/hash';
import { createStagingFetch } from './stagingFetch';

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke }));

function frame(payload: string, type = 'application/json', status = 200) {
  const body = new TextEncoder().encode(type + payload);
  const data = new Uint8Array(body.length + 3);
  new DataView(data.buffer).setUint16(0, status);
  data[2] = type.length;
  data.set(body, 3);
  return data.buffer;
}

beforeEach(() => {
  invoke.mockReset();
});

it('原生接口只接收绝对地址，状态码、类型和二进制正文跨进程保留', async () => {
  const fetch = createStagingFetch();
  invoke.mockResolvedValueOnce(frame('找不到空间', 'text/plain', 404));
  const response = await fetch('/api/public/spaces/demo');
  expect(invoke).toHaveBeenCalledWith('staging_get', { url: STAGING + '/api/public/spaces/demo' });
  expect(response.status).toBe(404);
  expect(response.headers.get('content-type')).toBe('text/plain');
  expect(await response.text()).toBe('找不到空间');
});

it.each([false, true])('工作室在本地窗口读取 CDN，损坏时回源 %s', async (corrupt) => {
  const hash = sha256HexOfText('model');
  const files = { [sha256HexOfText('cdn:' + hash)]: 'glb' };
  const cdn = 'https://cdn.unidrop.io/chronoai/chrono-metaverse/scene/';
  invoke
    .mockResolvedValueOnce(frame(JSON.stringify({ version: 1, files })))
    .mockResolvedValueOnce(frame(corrupt ? 'corrupt' : 'model', 'model/gltf-binary'))
    .mockResolvedValueOnce(frame('model', 'model/gltf-binary'));
  const model = await createPublicClient({ fetch: createStagingFetch() }).assetBlob(hash);
  expect(await model.text()).toBe('model');
  expect(model.type).toBe('model/gltf-binary');
  expect(invoke.mock.calls.map(([, options]) => options.url)).toEqual([
    cdn + 'index.json',
    cdn + 'asset.' + hash + '.glb',
    ...(corrupt ? [STAGING + '/api/public/assets/' + hash + '.bin'] : []),
  ]);
});

it('拒绝凭据和写入，导入取消后不再发起下载', async () => {
  const controller = new AbortController();
  const fetch = createStagingFetch(controller.signal);
  const path = '/api/public/spaces/demo';
  await expect(fetch(path, { method: 'POST' })).rejects.toThrow('匿名');
  await expect(fetch(path, { headers: { Authorization: 'Share private' } })).rejects.toThrow(
    '匿名',
  );
  invoke.mockReturnValueOnce(new Promise(() => {}));
  const pending = fetch(path);
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  await expect(fetch(path)).rejects.toMatchObject({ name: 'AbortError' });
  expect(invoke).toHaveBeenCalledTimes(1);
});
