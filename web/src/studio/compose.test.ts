import { beforeEach, expect, it, vi } from 'vitest';
import { BoxGeometry, Int16BufferAttribute, Mesh } from 'three';
import { composeSpace, prepareGeometry } from './compose';

it('组合模型把量化法线还原为浮点，去除非标准顶点语义', () => {
  const geometry = new BoxGeometry();
  geometry.setAttribute('normal', new Int16BufferAttribute([0, -32767, 32767], 3, true));
  geometry.setAttribute('_FEATURE_ID_0', new Int16BufferAttribute([5], 1));
  prepareGeometry(new Mesh(geometry));
  expect(geometry.attributes.normal?.array).toEqual(new Float32Array([0, -1, 1]));
  expect(geometry.hasAttribute('_FEATURE_ID_0')).toBe(false);
});

const get = vi.hoisted(() => vi.fn());
vi.mock('./stagingFetch', () => ({ createStagingFetch: () => get }));

const scene = {
  name: '前厅',
  id: 'hall',
  seq: 5,
  members: [
    {
      spaceId: 'hall/table',
      sourceSpaceId: 'table',
      seq: 2,
      accessPath: 'hall',
      rotation: 90,
      offset: [20, 0, 40],
    },
  ],
};
const snapshot = {
  spaceId: 'table',
  seq: 2,
  anchors: [],
  plots: [],
  regions: [],
  chunks: [],
  entities: [
    {
      body: {
        entityId: 'box',
        shape: { type: 'box', size: [1, 1, 1] },
        kind: 'template',
        layer: 'ext',
      },
    },
    ...[1, 2].map((x) => ({
      body: {
        shape: { type: 'instance', template: 'box', transform: { position: [x, 0, 0] } },
        layer: 'ext',
        entityId: `cube${x}`,
        kind: 'object',
      },
    })),
  ],
};

beforeEach(() => {
  get.mockReset();
  get.mockResolvedValueOnce(Response.json(scene));
});

it('后台批量导出复用组合逻辑，使用传入的读取器访问固定修订', async () => {
  const reader = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(scene))
    .mockResolvedValueOnce(Response.json(snapshot));
  const result = await composeSpace('hall', vi.fn(), new AbortController().signal, reader);
  expect(result.seq).toBe(scene.seq);
  expect(reader.mock.calls.map(([path]) => path)).toEqual([
    '/api/public/spaces/hall/scene',
    '/api/public/spaces/table/snapshot?seq=2&universe=hall',
  ]);
  expect(get).not.toHaveBeenCalled();
});

it('固定组合授权路径和版本，保留实例摆放，并让同一模板共用网格', async () => {
  get.mockResolvedValueOnce(Response.json(snapshot));
  const result = await composeSpace('hall', vi.fn(), new AbortController().signal);
  expect(get.mock.calls.map((call) => call[0])).toEqual([
    '/api/public/spaces/hall/scene',
    '/api/public/spaces/table/snapshot?seq=2&universe=hall',
  ]);
  expect(result.seq).toBe(5);
  const doc = JSON.parse(
    new TextDecoder().decode(
      new Uint8Array(result.glb, 20, new DataView(result.glb).getUint32(12, true)),
    ),
  );
  expect(doc.meshes).toHaveLength(1);
  expect(doc.nodes).toHaveLength(3);
  const member = doc.nodes[doc.scenes[0].nodes[0]];
  expect(member.matrix[12]).toBe(1);
  expect(member.matrix[14]).toBe(2);
  expect(member.matrix[2]).toBeCloseTo(-1);
  expect(doc.nodes[member.children[0]].matrix[12]).toBe(1);
  expect(doc.nodes[member.children[1]].matrix[12]).toBe(2);
});

it.each([
  [{ ...snapshot, seq: 3 }, '版本已变化'],
  [{ ...snapshot, entities: [] }, '没有可导出的静态模型'],
])('不发布错误的快照', async (data, reason) => {
  get.mockResolvedValueOnce(Response.json(data));
  await expect(composeSpace('hall', vi.fn(), new AbortController().signal)).rejects.toThrow(reason);
});

it('中止后不继续加载成员', async () => {
  const cancel = new AbortController();
  const promise = composeSpace('hall', vi.fn(), cancel.signal);
  cancel.abort();
  await expect(promise).rejects.toMatchObject({ name: 'AbortError' });
  expect(get).toHaveBeenCalledTimes(1);
});
