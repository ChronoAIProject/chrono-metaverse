import {
  lazy,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { RefreshCw } from 'lucide-react';
import { AppConfigContext } from '../appConfig';
import { CatalogAccessError, readCatalog, viewerLink, type Catalog, type Session } from './client';
import { createPublicClient } from '../core/api/client';
import './WorkspacePage.css';
import { ViewerToolsContext, ViewerToolBinding } from './viewerTools';
import { ShareSpace } from './ShareSpace';
import { setPendingViewerCommand, type ViewerCommand } from './viewerActions';

const SpacePage = lazy(async () => ({ default: (await import('../space/SpacePage')).SpacePage }));
const NyxAgentPanel = lazy(async () => ({
  default: (await import('./NyxAgentPanel')).NyxAgentPanel,
}));

export function WorkspacePage({ request = fetch }: { readonly request?: typeof fetch }) {
  const [sdkViewer] = useState(() => new ViewerToolBinding());
  return (
    <ViewerToolsContext.Provider value={sdkViewer}>
      <Workspace request={request} />
    </ViewerToolsContext.Provider>
  );
}

type CatalogState = {
  status: 'loading' | 'ready' | 'unavailable' | 'reconnect' | 'forbidden';
  catalog: Catalog | null;
};

const catalogNotices = {
  loading: { title: '正在读取空间…', detail: '正在获取个人和组织空间。' },
  unavailable: { title: '暂时无法加载空间列表', detail: '请检查网络或稍后重试，无需退出登录。' },
  reconnect: { title: '需要重新连接 NyxID', detail: '重新授权后即可返回工作台查看空间。' },
  forbidden: { title: '无法访问空间列表', detail: '请核对当前账号和组织权限。' },
  empty: { title: '还没有可访问的空间', detail: '获得空间访问权限后，请刷新空间列表。' },
};

function Workspace({ request }: { readonly request: typeof fetch }) {
  const { name, assistant } = useContext(AppConfigContext);
  const [connection, setConnection] = useState<{ session: Session; request: typeof fetch }>();
  const session = connection?.request === request ? connection.session : null;
  const [spaceId, setSpaceId] = useState('');
  const [{ catalog, status }, setCatalog] = useState<CatalogState>({
    status: 'loading',
    catalog: null,
  });
  const pendingCatalog = useRef<AbortController | null>(null);
  const selected = catalog?.items.find((space) => space.id === spaceId);
  const [disabled, setBusy] = useState(false);
  const [preview, setPreview] = useState('');
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [menu, setMenu] = useState<'spaces' | 'view' | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const spaceButton = useRef<HTMLButtonElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const [targetId, setTargetId] = useState('');
  const [search, setSearch] = useState('');
  const [ownerFilter, setOwnerFilter] = useState('all');
  const [viewerInput, setViewerInput] = useState('');
  const [viewerCommand, setViewerCommand] = useState<ViewerCommand>();
  const [viewerFeedback, setViewerFeedback] = useState<{ error?: string; notice?: string }>({});
  const appliedViewerCommands = useRef(new Set<string>());
  const browserCsrf = session?.connected ? session.csrfToken : undefined;
  const inlinePreviewToken = preview.startsWith('/preview#t=')
    ? new URL(preview, window.location.origin).hash.slice(3)
    : undefined;
  const loadCatalog = useCallback(
    (current: Session, previous: Catalog | null = null) => {
      pendingCatalog.current?.abort();
      const controller = new AbortController();
      pendingCatalog.current = controller;
      const { signal } = controller;
      setCatalog({ status: 'loading', catalog: previous });
      // 跨副本刷新最多等待 26 秒，身份和组织核验各 12 秒，另留网络余量。
      const timeout = setTimeout(() => {
        controller.abort();
        setCatalog({ status: 'unavailable', catalog: previous });
      }, 55_000);
      signal.addEventListener('abort', () => clearTimeout(timeout), { once: true });
      void readCatalog(current, previous?.next ?? undefined, signal, request)
        .then((page) => {
          if (signal.aborted) return;
          const items = previous
            ? [
                ...previous.items,
                ...page.items.filter((s) => !previous.items.some((o) => o.id === s.id)),
              ]
            : page.items;
          setCatalog({ status: 'ready', catalog: { ...page, items } });
          setOwnerFilter((owner) =>
            owner === 'person' || page.organizations.some((org) => org.id === owner)
              ? owner
              : 'all',
          );
        })
        .catch((error: unknown) => {
          if (signal.aborted) return;
          if (error instanceof CatalogAccessError) {
            setCatalog({ status: error.reason, catalog: null });
            setSearch('');
            setOwnerFilter('all');
          } else {
            setCatalog({ status: 'unavailable', catalog: previous });
          }
        })
        .finally(() => clearTimeout(timeout));
    },
    [request],
  );
  useEffect(() => {
    const c = new AbortController();
    const timeout = setTimeout(() => {
      c.abort();
      setError('无法读取连接状态，请重试。');
    }, 15_000);
    void request('/api/auth/nyxid/session', {
      credentials: 'same-origin',
      cache: 'no-store',
      signal: c.signal,
    })
      .then(async (r) => {
        if (!r.ok) throw new Error();
        return (await r.json()) as Session;
      })
      .then((s) => {
        if (c.signal.aborted) return;
        if (
          typeof s.enabled !== 'boolean' ||
          typeof s.connected !== 'boolean' ||
          (s.connected &&
            (typeof s.subject !== 'string' ||
              !s.subject ||
              typeof s.csrfToken !== 'string' ||
              !s.csrfToken))
        )
          throw new Error();
        setConnection({ session: s, request });
        setOwnerFilter('all');
        setSearch('');
        if (s.connected) loadCatalog(s);
        const space = new URLSearchParams(location.search).get('space') ?? '';
        setSpaceId(/^[a-z0-9][a-z0-9-]{0,79}$/.test(space) ? space : '');
        setMenu(null);
        setError('');
      })
      .catch(() => {
        if (!c.signal.aborted) setError('无法读取连接状态，请重试。');
      })
      .finally(() => clearTimeout(timeout));
    return () => {
      c.abort();
      pendingCatalog.current?.abort();
      clearTimeout(timeout);
    };
  }, [request, reload, loadCatalog]);
  function openSpace(id: string) {
    if (!session?.subject || !/^[a-z0-9][a-z0-9-]{0,79}$/.test(id)) return;
    setSpaceId(id);
    setMenu(null);
    setPreview('');
    setViewerCommand(undefined);
    setViewerFeedback({});
    setError('');
    const url = new URL(location.href);
    url.searchParams.set('space', id);
    window.history.replaceState(null, '', url.pathname + url.search);
  }
  function applyViewerCommand(command: ViewerCommand) {
    const key = `${spaceId}:${command.id}`;
    if (appliedViewerCommands.current.has(key)) return false;
    const space = command.actions.find((a) => a.type === 'space');
    if (space?.type === 'space') {
      const target = catalog?.items.find((s) => s.id === space.spaceId);
      if (!target) {
        setViewerFeedback({ error: '无法打开该空间，请先在空间列表中核对访问权限。' });
        return false;
      }
      openSpace(target.id);
    }
    const universe = command.actions.find((a) => a.type === 'universe');
    if (universe?.type === 'universe') {
      if (!/^[a-z0-9][a-z0-9-]{0,79}$/.test(universe.universeId)) {
        setViewerFeedback({ error: '组合编号格式不正确。' });
        return false;
      }
      setPendingViewerCommand({ id: command.id, actions: command.actions.slice(1) });
      appliedViewerCommands.current.add(key);
      window.history.pushState(null, '', `/s/${encodeURIComponent(universe.universeId)}`);
      window.dispatchEvent(new PopStateEvent('popstate'));
      return true;
    }
    appliedViewerCommands.current.add(key);
    if (appliedViewerCommands.current.size > 50)
      appliedViewerCommands.current.delete(appliedViewerCommands.current.values().next().value!);
    for (const action of command.actions) {
      if (action.type === 'current') {
        setPreview('');
      }
      if (action.type === 'preview') {
        setPreview(viewerLink(action.url)!);
      }
    }
    setViewerCommand(command);
    setViewerFeedback({ notice: '已更新页面查看设置。' });
    return true;
  }
  const visibleSpaces =
    catalog?.items.filter(
      (s) =>
        (ownerFilter === 'all' ||
          (ownerFilter === 'person' ? s.owner.kind === 'person' : s.owner.id === ownerFilter)) &&
        `${s.name} ${s.id}`.toLowerCase().includes(search.toLowerCase()),
    ) ?? [];
  const notice = catalog?.items.length
    ? null
    : catalogNotices[status === 'ready' ? 'empty' : status];
  const restricted = status === 'reconnect' || status === 'forbidden';
  const loading = status === 'loading' && !catalog;
  const retry = status === 'unavailable' && !catalog;
  const viewing = Boolean(spaceId || preview);
  const catalogAction = restricted ? (
    <a
      className="workspace__button workspace__catalog-action"
      href={status === 'reconnect' ? '/api/auth/nyxid/login?workspace=1' : '/connect'}
    >
      {status === 'reconnect' ? '重新连接 NyxID' : '核对账号与组织'}
    </a>
  ) : (
    <button
      className={
        retry ? 'workspace__catalog-action' : 'workspace__catalog-action workspace__secondary'
      }
      aria-disabled={loading}
      onClick={() => {
        if (session && !loading) loadCatalog(session);
      }}
    >
      <RefreshCw size={14} aria-hidden="true" />
      {loading ? '正在加载…' : retry ? '重试加载空间' : '刷新空间'}
    </button>
  );
  const browserClient = useMemo(
    () =>
      browserCsrf
        ? createPublicClient({ browser: { csrfToken: browserCsrf }, fetch: request })
        : null,
    [browserCsrf, request],
  );
  useEffect(() => {
    function outside(event: PointerEvent) {
      if (menu && event.target instanceof Node && !menuRef.current?.contains(event.target))
        setMenu(null);
    }
    function keyboard(event: KeyboardEvent) {
      if (event.key === 'Escape' && menu) {
        setMenu(null);
        spaceButton.current?.focus();
      }
    }
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', keyboard);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', keyboard);
    };
  }, [menu]);
  return (
    <main className="workspace">
      <header className="workspace__header workspace__ui">
        <a href="/" className="workspace__brand" aria-label={`${name} 首页`} title={name}>
          {name}
        </a>
        {session?.connected && (
          <div className="workspace__menus" ref={menuRef}>
            <button
              ref={spaceButton}
              className="workspace__space-trigger workspace__secondary"
              aria-label="选择空间"
              aria-expanded={menu !== null}
              aria-controls={menu ? 'workspace-spaces' : undefined}
              aria-describedby={viewing ? 'workspace-space-label' : undefined}
              onClick={() => setMenu(menu === null ? 'spaces' : null)}
            >
              <span aria-hidden="true">▦</span>
              <span
                id="workspace-space-label"
                aria-live={viewing && menu !== 'spaces' ? 'polite' : 'off'}
              >
                {(viewing && notice?.title) || selected?.name || spaceId || '选择空间'}
              </span>
              <span aria-hidden="true">⌄</span>
            </button>
            {menu !== null && (
              <section id="workspace-spaces" className="workspace__library" aria-label="空间菜单">
                <div className="workspace__heading">
                  <h2>空间</h2>
                  <button
                    className="workspace__icon-button workspace__secondary"
                    aria-label="关闭空间菜单"
                    onClick={() => {
                      setMenu(null);
                      spaceButton.current?.focus();
                    }}
                  >
                    ×
                  </button>
                </div>
                <div className="workspace__menu-tabs" role="group" aria-label="空间菜单内容">
                  <button
                    className="workspace__secondary"
                    aria-pressed={menu === 'spaces'}
                    onClick={() => setMenu('spaces')}
                  >
                    我的空间
                  </button>
                  <button
                    className="workspace__secondary"
                    aria-pressed={menu === 'view'}
                    onClick={() => setMenu('view')}
                  >
                    查看与预览
                  </button>
                </div>
                {error && <p role="alert">{error}</p>}
                {menu === 'spaces' && (
                  <div className="workspace__menu-content" aria-label="已有空间">
                    <p
                      className={notice ? undefined : 'workspace__sr-only'}
                      role={restricted || retry ? 'alert' : 'status'}
                    >
                      {notice ? (
                        <>
                          <strong>{notice.title}</strong>
                          <br />
                          <span className="workspace__muted">{notice.detail}</span>
                        </>
                      ) : status === 'loading' ? (
                        '正在加载更多空间…'
                      ) : (
                        `显示 ${visibleSpaces.length} 个空间`
                      )}
                    </p>
                    {catalogAction}
                    {catalog && !notice && (
                      <>
                        <label>
                          搜索空间
                          <input
                            ref={searchInput}
                            type="search"
                            value={search}
                            onChange={(e) => setSearch(e.target.value)}
                            placeholder="名称或编号"
                          />
                        </label>
                        <label>
                          空间归属
                          <select
                            value={ownerFilter}
                            onChange={(e) => setOwnerFilter(e.target.value)}
                          >
                            <option value="all">全部空间</option>
                            <option value="person">我的个人空间</option>
                            {catalog.organizations.map((o) => (
                              <option key={o.id} value={o.id}>
                                {o.name}
                              </option>
                            ))}
                          </select>
                        </label>
                        <ul className="workspace__spaces">
                          {visibleSpaces.map((space) => (
                            <li key={space.id}>
                              <button
                                className="workspace__space-card"
                                aria-pressed={spaceId === space.id}
                                disabled={disabled}
                                onClick={() => openSpace(space.id)}
                              >
                                <strong>{space.name}</strong>
                                <span>
                                  {space.owner.kind === 'person'
                                    ? '个人空间'
                                    : (catalog.organizations.find((o) => o.id === space.owner.id)
                                        ?.name ?? '组织空间')}{' '}
                                  · {space.access === 'read' ? '只读' : '可调整'}
                                </span>
                                <small>{space.id}</small>
                              </button>
                            </li>
                          ))}
                        </ul>
                        {visibleSpaces.length === 0 && (
                          <>
                            <p className="workspace__muted">当前筛选下没有空间。</p>
                            <button
                              className="workspace__secondary"
                              onClick={() => {
                                setSearch('');
                                setOwnerFilter('all');
                                searchInput.current?.focus();
                              }}
                            >
                              清除筛选
                            </button>
                          </>
                        )}
                        {status === 'unavailable' && (
                          <p role="alert">暂时无法加载更多空间，请重试。</p>
                        )}
                        {catalog.next && (
                          <button
                            className="workspace__secondary"
                            disabled={status === 'loading'}
                            onClick={() => loadCatalog(session, catalog)}
                          >
                            {status === 'loading'
                              ? '正在加载更多空间…'
                              : status === 'unavailable'
                                ? '重试加载更多空间'
                                : '加载更多空间'}
                          </button>
                        )}
                      </>
                    )}

                    {!restricted && (
                      <details className="workspace__open-space">
                        <summary>按编号打开已有空间</summary>
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            openSpace(targetId);
                          }}
                        >
                          <label>
                            目标空间编号
                            <input
                              value={targetId}
                              onChange={(e) => setTargetId(e.target.value)}
                              required
                              maxLength={80}
                              pattern="[a-z0-9][a-z0-9-]*"
                              placeholder="例如 sample-space"
                            />
                          </label>
                          <button disabled={disabled || !targetId}>打开空间</button>
                        </form>
                      </details>
                    )}
                  </div>
                )}
                {menu === 'view' && (
                  <div className="workspace__menu-content" aria-label="查看选项">
                    <div className="workspace__heading">
                      <h2>{preview ? '草稿预览 · 尚未发布' : '当前已发布空间'}</h2>
                    </div>
                    {preview && (
                      <button
                        onClick={() => {
                          setPreview('');
                          setMenu(null);
                        }}
                      >
                        当前空间
                      </button>
                    )}
                    {preview && (
                      <a href={preview} target="_blank" rel="noopener noreferrer">
                        在新窗口打开 ↗
                      </a>
                    )}
                    <details className="workspace__open-link">
                      <summary>打开分享或预览链接</summary>
                      <form
                        className="workspace__viewer-form"
                        onSubmit={(e) => {
                          e.preventDefault();
                          const url = viewerLink(viewerInput);
                          if (url) {
                            setPreview(url);
                            setError('');
                            setMenu(null);
                          } else {
                            setError('请输入本站的空间、组合或草稿预览链接。');
                          }
                        }}
                      >
                        <label>
                          打开已有查看链接
                          <input
                            value={viewerInput}
                            onChange={(e) => setViewerInput(e.target.value)}
                            placeholder="/s/空间编号#share=…"
                          />
                        </label>
                        <button className="workspace__secondary">打开</button>
                      </form>
                    </details>
                  </div>
                )}
              </section>
            )}
          </div>
        )}
        {browserCsrf &&
          selected &&
          (selected.visibility === 'public' || selected.access === 'manage') && (
            <ShareSpace
              key={`${browserCsrf}:${selected.id}`}
              space={selected}
              csrfToken={browserCsrf}
              request={request}
            />
          )}
        {assistant && session?.connected && selected && (
          <Suspense fallback={null}>
            <NyxAgentPanel
              key={JSON.stringify([session.subject, selected.id, selected.owner.id])}
              session={session}
              space={selected}
              onBusy={setBusy}
              viewerContext={{
                spaces: (catalog?.items ?? []).map(({ id, name }) => ({ id, name })),
                ...(inlinePreviewToken ? { preview } : {}),
              }}
              onViewerCommand={applyViewerCommand}
              viewerFeedback={viewerFeedback}
              onPreview={setPreview}
            />
          </Suspense>
        )}
        <nav className="workspace__account-nav">
          <a href="/connect">账号与组织</a>
        </nav>
      </header>
      {!session && (
        <section className="workspace__panel workspace__ui">
          {error ? (
            <>
              <p role="alert">{error}</p>
              <button
                onClick={() => {
                  setError('');
                  setReload((v) => v + 1);
                }}
              >
                重新读取
              </button>
            </>
          ) : (
            <p role="status">正在读取连接状态…</p>
          )}
        </section>
      )}
      {session && !session.connected && (
        <section className="workspace__welcome workspace__ui">
          <h1>我的空间</h1>
          <p>连接后可访问个人和组织空间。{assistant && '选择物件后，可通过 Nyx 助手调整空间。'}</p>
          <a className="workspace__button" href="/connect">
            连接 NyxID，查看我的空间
          </a>
        </section>
      )}
      {session?.connected && (
        <div className="workspace__stage">
          <section className="workspace__preview" aria-label="空间视图">
            <div className="workspace__scene">
              {preview && (!inlinePreviewToken || !spaceId || !browserClient) ? (
                <iframe
                  className="workspace__frame"
                  title="三维空间预览"
                  src={preview}
                  referrerPolicy="no-referrer"
                  sandbox="allow-scripts allow-same-origin allow-pointer-lock"
                />
              ) : spaceId && browserClient ? (
                <Suspense fallback={<p role="status">正在打开空间…</p>}>
                  <SpacePage
                    key={session.subject}
                    spaceId={spaceId}
                    client={browserClient}
                    hasShareToken
                    embedded
                    previewToken={inlinePreviewToken}
                    viewerCommand={viewerCommand}
                    onCameraResult={(success) =>
                      setViewerFeedback(
                        success
                          ? { notice: '已调整镜头。' }
                          : { error: '当前视图中没有找到可聚焦的物件，请先切换视图或核对物件。' },
                      )
                    }
                  />
                </Suspense>
              ) : (
                <div className="workspace__empty" inert={menu !== null}>
                  <span aria-hidden="true">◇</span>
                  <h1>{notice?.title ?? '让你的空间占满眼前'}</h1>
                  <p role={restricted || retry ? 'alert' : 'status'}>
                    {notice && <span className="workspace__sr-only">{notice.title}。</span>}
                    {notice?.detail ?? '选择一个可访问的空间。'}
                  </p>
                  <div className="workspace__ui workspace__actions">
                    {notice ? (
                      catalogAction
                    ) : (
                      <button
                        onClick={() => {
                          setMenu('spaces');
                          spaceButton.current?.focus();
                        }}
                      >
                        选择已有空间
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          </section>
        </div>
      )}
    </main>
  );
}
