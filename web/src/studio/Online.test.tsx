import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { Online } from './Online';
import { studio } from './bridge';
import { composeSpace } from './compose';

vi.mock('./catalog', () => ({
  catalog: [
    { id: 'demo-hall', name: '前厅' },
    { id: 'demo-shop', name: '街角花店' },
  ],
}));
vi.mock('./compose', () => ({ composeSpace: vi.fn() }));
vi.mock('./bridge', () => ({ studio: { saveOnline: vi.fn() } }));

const model = { name: '街角花店', seq: 7, glb: new ArrayBuffer(16) };
const project = { name: model.name, id: 'saved', bytes: 16, outputs: [] };

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(composeSpace).mockResolvedValue(model);
  vi.mocked(studio.saveOnline).mockResolvedValue(project);
  HTMLDialogElement.prototype.showModal ??= function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function () {
    this.open = false;
  };
});

function start() {
  const activate = vi.fn();
  const close = vi.fn();
  render(<Online activate={activate} close={close} />);
  return { activate, close, search: screen.getByRole('searchbox') };
}

it('按名称筛选，保存最新快照后打开对应本地项目', async () => {
  const { search, activate } = start();
  fireEvent.change(search, { target: { value: '花店' } });
  expect(screen.queryByText('前厅')).toBeNull();
  fireEvent.keyDown(search, { key: 'Enter' });
  await waitFor(() => expect(activate).toHaveBeenCalledWith(project));
  expect(studio.saveOnline).toHaveBeenCalledWith('demo-shop', model.name, model.seq, model.glb);
});

it('目录外仅接收合法空间编号，失败后可按原编号重试', async () => {
  const { search, activate } = start();
  fireEvent.change(search, { target: { value: '../staging?share=token' } });
  fireEvent.keyDown(search, { key: 'Enter' });
  expect(composeSpace).not.toHaveBeenCalled();
  vi.mocked(composeSpace).mockRejectedValueOnce(new Error('网络中断'));
  fireEvent.change(search, { target: { value: 'space-123' } });
  fireEvent.click(screen.getByText('按编号打开'));
  expect(await screen.findByRole('alert')).toHaveTextContent('网络中断');
  expect(studio.saveOnline).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('重试'));
  await waitFor(() => expect(activate).toHaveBeenCalledWith(project));
  expect(vi.mocked(composeSpace).mock.calls.map(([id]) => id)).toEqual(['space-123', 'space-123']);
});

it('显示加载进度。取消后即使旧请求完成也不会写入本地', async () => {
  let resolve: (result: typeof model) => void;
  vi.mocked(composeSpace).mockImplementationOnce((_, report) => {
    report('模型 1 / 5');
    return new Promise((done) => {
      resolve = done;
    });
  });
  const { close, activate } = start();
  fireEvent.click(screen.getByText('街角花店'));
  expect(await screen.findByText('模型 1 / 5')).toBeVisible();
  fireEvent.click(screen.getByText('取消加载'));
  expect(vi.mocked(composeSpace).mock.calls[0]?.[2].aborted).toBe(true);
  await act(async () => resolve(model));
  expect(studio.saveOnline).not.toHaveBeenCalled();
  expect(activate).not.toHaveBeenCalled();
  fireEvent.click(screen.getByLabelText('关闭在线空间'));
  expect(close).toHaveBeenCalledOnce();
});
