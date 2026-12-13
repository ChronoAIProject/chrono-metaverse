// @vitest-environment node
import { beforeEach, expect, it, vi } from 'vitest';
import { studio } from './bridge';
const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
const block = 8 * 1024 * 1024;

beforeEach(() => {
  invoke.mockReset().mockResolvedValue(undefined);
});

it('小文件直接读取', async () => {
  await studio.model('demo', 1024);
  expect(invoke).toHaveBeenCalledWith('model', { id: 'demo' });
});

it('大文件切片按顺序提交，读取恢复尾块', async () => {
  const bytes = new Uint8Array(block + 2);
  bytes.set([1, 2], block);
  invoke
    .mockResolvedValueOnce('upload')
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ id: 'saved' });
  expect(await studio.saveOnline('room', '测试', 4, bytes.buffer)).toEqual({ id: 'saved' });
  expect(invoke.mock.calls.map(([name]) => name)).toEqual([
    'online_start',
    'online_part',
    'online_part',
    'online_finish',
  ]);
  expect(invoke.mock.calls[1]![1].byteLength).toBe(block);
  expect(invoke.mock.calls[2]![1].byteLength).toBe(2);
  expect(invoke.mock.calls[2]![2].headers['x-offset']).toBe(String(block));
  invoke
    .mockResolvedValueOnce('read')
    .mockResolvedValueOnce(bytes.buffer.slice(0, block))
    .mockResolvedValueOnce(bytes.buffer.slice(block));
  const data = new Uint8Array(await studio.model('saved', bytes.byteLength));
  expect(data.length).toBe(bytes.length);
  expect([...data.slice(-2)]).toEqual([1, 2]);
});

it('写入失败和截断读取均释放传输', async () => {
  invoke.mockResolvedValueOnce('upload').mockRejectedValueOnce(Error('写入失败'));
  await expect(studio.saveOnline('room', '测试', 4, new ArrayBuffer(block + 1))).rejects.toThrow(
    '写入失败',
  );
  expect(invoke).toHaveBeenLastCalledWith('abort_transfer', { token: 'upload' });
  invoke.mockResolvedValueOnce('read').mockResolvedValueOnce(new ArrayBuffer(1));
  await expect(studio.model('saved', block + 1)).rejects.toThrow('读取不完整');
  expect(invoke).toHaveBeenLastCalledWith('abort_transfer', { token: 'read' });
});
