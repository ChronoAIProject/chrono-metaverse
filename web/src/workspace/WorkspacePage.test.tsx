import { act, render, screen, cleanup, within, waitFor } from '@testing-library/react';
import { AppConfigContext, defaultConfig } from '../appConfig';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
vi.mock('../space/SpacePage', () => ({
  SpacePage: ({ spaceId, previewToken }: { spaceId: string; previewToken?: string }) => (
    <div data-testid="private-viewer" data-preview={previewToken}>
      {spaceId}
    </div>
  ),
}));
import { WorkspacePage } from './WorkspacePage';
import { viewerLink, resultLinks } from './client';
const request: typeof fetch = async (input) => {
  if (String(input).endsWith('/session'))
    return Response.json({ enabled: true, connected: true, subject: 'owner-a', csrfToken: 'csrf' });
  if (String(input).endsWith('/spaces'))
    return Response.json({
      items: [
        {
          id: 'my-lobby',
          name: '我的前厅',
          description: '',
          owner: { kind: 'org', id: 'org-one' },
          visibility: 'unlisted',
          access: 'manage',
          updatedAt: '2026-11-11T00:00:00Z',
        },
        {
          id: 'my-garden',
          name: '我的花园',
          description: '',
          owner: { kind: 'person', id: 'owner-a' },
          visibility: 'unlisted',
          access: 'manage',
          updatedAt: '2026-11-11T00:00:00Z',
        },
      ],
      organizations: [{ id: 'org-one', name: 'ChronoAI', role: 'admin' }],
      next: null,
    });
  throw new Error(String(input));
};
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  window.history.replaceState(null, '', '/workspace');
});

const empty = { items: [], organizations: [], next: null };
const session = { enabled: true, connected: true, subject: 'owner-a', csrfToken: 'csrf' };
const first = {
  ...empty,
  items: [
    { id: 'private', name: '内部空间', owner: { kind: 'person', id: 'owner-a' }, access: 'read' },
  ],
  next: 'private',
};

function catalogRequest() {
  return vi.fn<typeof fetch>(request).mockResolvedValueOnce(Response.json(session));
}

it.each([
  [
    '服务不可用',
    () => Response.json({ code: 'nyxid_oauth_unavailable', detail: 'secret' }, { status: 503 }),
  ],
  ['非 JSON', () => new Response('<html>secret</html>')],
  ['错误结构', () => Response.json({ ...empty, items: [{ name: 'secret' }] })],
  [
    '断网',
    () => {
      throw new TypeError('secret');
    },
  ],
] as const)('%s 时展示安全提示，原页重试无需重新登录', async (_, fail) => {
  const fetcher = catalogRequest().mockImplementationOnce(async () => fail());
  render(<WorkspacePage request={fetcher} />);
  expect(await screen.findByRole('alert')).toHaveTextContent('稍后重试');
  expect(screen.queryByText(/secret|还没有可访问的空间/)).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: '重试加载空间' }));
  await userEvent.click(await screen.findByRole('button', { name: '选择已有空间' }));
  expect(screen.getByRole('button', { name: /我的前厅/ })).toBeVisible();
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
    '/api/auth/nyxid/session',
    '/api/auth/nyxid/spaces',
    '/api/auth/nyxid/spaces',
  ]);
});

it('空目录可以刷新，筛选无结果可以清除条件', async () => {
  const fetcher = catalogRequest().mockResolvedValueOnce(Response.json(empty));
  render(<WorkspacePage request={fetcher} />);
  expect(await screen.findByRole('heading', { name: '还没有可访问的空间' })).toBeVisible();
  expect(screen.queryByRole('alert')).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: '刷新空间' }));
  await userEvent.click(await screen.findByRole('button', { name: '选择已有空间' }));
  await userEvent.type(screen.getByRole('searchbox'), '没有匹配');
  expect(screen.getByText('当前筛选下没有空间。')).toBeVisible();
  await userEvent.click(screen.getByRole('button', { name: '清除筛选' }));
  expect(screen.getByRole('searchbox')).toHaveFocus();
  expect(screen.getByRole('button', { name: /我的花园/ })).toBeVisible();
});

it('加载更多失败时保留已读页，使用相同游标重试并合并去重', async () => {
  const fetcher = catalogRequest()
    .mockResolvedValueOnce(Response.json(first))
    .mockRejectedValueOnce(new TypeError())
    .mockResolvedValueOnce(
      Response.json({
        ...empty,
        items: [...first.items, { ...first.items[0], id: 'next', name: '另一个空间' }],
      }),
    );
  render(<WorkspacePage request={fetcher} />);
  await userEvent.click(await screen.findByRole('button', { name: '选择已有空间' }));
  await userEvent.click(screen.getByRole('button', { name: '加载更多空间' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('暂时无法加载更多空间');
  expect(screen.getByText('内部空间')).toBeVisible();
  await userEvent.click(screen.getByRole('button', { name: '重试加载更多空间' }));
  expect(fetcher.mock.calls[3]?.[1]?.body).toBe(JSON.stringify({ after: 'private' }));
  expect(screen.getByText('内部空间')).toBeVisible();
  expect(screen.getByText('另一个空间')).toBeVisible();
  expect(screen.queryByRole('alert')).toBeNull();
});

it.each([
  [401, '重新连接 NyxID', '/api/auth/nyxid/login?workspace=1'],
  [403, '核对账号与组织', '/connect'],
] as const)(
  '分页返回 %i 时清除目录并保留当前查看器和公开链接入口',
  async (status, action, href) => {
    const fetcher = catalogRequest()
      .mockResolvedValueOnce(Response.json(first))
      .mockResolvedValueOnce(new Response('', { status }));
    render(<WorkspacePage request={fetcher} />);
    const trigger = await screen.findByRole('button', { name: '选择空间' });
    await userEvent.click(trigger);
    await userEvent.click(await screen.findByRole('button', { name: /内部空间/ }));
    const viewer = await screen.findByTestId('private-viewer');
    await userEvent.click(trigger);
    await userEvent.click(screen.getByRole('button', { name: '加载更多空间' }));
    expect(await screen.findByRole('link', { name: action })).toHaveAttribute('href', href);
    expect(screen.queryByText('内部空间')).toBeNull();
    expect(screen.queryByRole('searchbox')).toBeNull();
    expect(screen.getByTestId('private-viewer')).toBe(viewer);
    await userEvent.click(screen.getByRole('button', { name: '查看与预览' }));
    expect(screen.getByText('打开分享或预览链接')).toBeVisible();
  },
);

it('刷新取消分页，迟到的响应不会覆盖新目录', async () => {
  let resolvePage!: (response: Response) => void;
  const fetcher = catalogRequest()
    .mockResolvedValueOnce(Response.json(first))
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePage = resolve;
        }),
    );
  render(<WorkspacePage request={fetcher} />);
  await userEvent.click(await screen.findByRole('button', { name: '选择空间' }));
  const menu = within(screen.getByRole('region', { name: '空间菜单' }));
  await userEvent.click(await menu.findByRole('button', { name: '加载更多空间' }));
  const page = fetcher.mock.calls[2]?.[1];
  expect(page?.body).toBe(JSON.stringify({ after: 'private' }));
  await userEvent.click(menu.getByRole('button', { name: '刷新空间' }));
  expect(page?.signal?.aborted).toBe(true);
  await act(async () => resolvePage(Response.json(first)));
  expect(menu.queryByText('内部空间')).toBeNull();
  expect(menu.getByRole('button', { name: /我的前厅/ })).toBeVisible();
});

it('超时后停止等待且不轮询，忽略迟到响应，卸载时取消重试', async () => {
  vi.useFakeTimers();
  let finish!: (r: Response) => void;
  const fetcher = catalogRequest()
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    )
    .mockImplementationOnce(() => new Promise(() => {}));
  const { unmount } = render(<WorkspacePage request={fetcher} />);
  await act(async () => vi.advanceTimersByTimeAsync(0));
  expect(screen.getByRole('status')).toHaveTextContent('正在获取');
  await act(async () => vi.advanceTimersByTimeAsync(26_000));
  expect(fetcher.mock.calls[1]?.[1]?.signal?.aborted).toBe(false);
  await act(async () => vi.advanceTimersByTimeAsync(30_000));
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(fetcher.mock.calls[1]?.[1]?.signal?.aborted).toBe(true);
  await act(async () => finish(Response.json(empty)));
  act(() => screen.getByRole('button', { name: '重试加载空间' }).click());
  expect(fetcher).toHaveBeenCalledTimes(3);
  unmount();
  expect(fetcher.mock.calls[2]?.[1]?.signal?.aborted).toBe(true);
});
it('从目录打开空间，使用 SDK 挂件并按归属筛选空间', async () => {
  const { container } = render(
    <AppConfigContext.Provider value={{ ...defaultConfig, assistant: true }}>
      <WorkspacePage request={request} />
    </AppConfigContext.Provider>,
  );
  await userEvent.click(await screen.findByRole('button', { name: '选择空间' }));
  await userEvent.click(await screen.findByRole('button', { name: /我的前厅/ }));
  expect(await screen.findByTestId('private-viewer')).toHaveTextContent('my-lobby');
  await waitFor(() =>
    expect(container.querySelector('nyx-assistant')?.getAttribute('data-session')).toBe('my-lobby'),
  );
  await userEvent.click(screen.getByRole('button', { name: '选择空间' }));
  await userEvent.selectOptions(screen.getByLabelText('空间归属'), 'person');
  expect(screen.queryByRole('button', { name: /我的前厅/ })).toBeNull();
  expect(screen.getByRole('button', { name: /我的花园/ })).toBeVisible();
});
it('默认配置关闭助手，允许登录用户查看和分享空间', async () => {
  window.history.replaceState(null, '', '/workspace?space=my-lobby');
  const { container } = render(<WorkspacePage request={request} />);
  expect(await screen.findByTestId('private-viewer')).toHaveTextContent('my-lobby');
  await screen.findByText('我的前厅', { selector: '.workspace__space-trigger span' });
  expect(container.querySelector('nyx-assistant')).toBeNull();
  expect(screen.getByRole('button', { name: /分享/ })).toBeVisible();
});
it('只允许本站的查看器链接并从回复中提取草稿', () => {
  for (const url of [
    'javascript:alert(1)',
    'https://evil.test/preview#t=x',
    '/api/auth/nyxid/session',
    '//evil.test/s/lobby',
    '/workspace',
    '/s/a%2fb',
    '/preview?target=other#t=x',
  ])
    expect(viewerLink(url)).toBeNull();
  expect(viewerLink('/s/my-lobby#share=token-safe')).toBe('/s/my-lobby#share=token-safe');
  expect(
    resultLinks('草稿 /preview#t=preview-safe-token 与 https://other.example/s/lobby'),
  ).toEqual(['/preview#t=preview-safe-token']);
});
