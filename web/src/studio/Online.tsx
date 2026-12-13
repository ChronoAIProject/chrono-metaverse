import { useEffect, useRef, useState } from 'react';
import { CloudDownload, Download, LoaderCircle, RefreshCw, Search, X } from 'lucide-react';
import { catalog } from './catalog';
import { studio, type Project } from './bridge';

type Space = { id: string; name: string };
type Job = { space: Space; status: string; saving: boolean };

export function Online({
  activate,
  close,
}: {
  activate: (project: Project) => void;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const request = useRef<AbortController | null>(null);
  const [search, setSearch] = useState('');
  const [job, setJob] = useState<Job>();
  const [failure, setFailure] = useState<{ space: Space; message: string }>();
  const query = search.trim().toLowerCase();
  const matches = catalog.filter(
    ({ id, name }) => id.includes(query) || name.toLowerCase().includes(query),
  );
  const direct =
    /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/.test(query) && !matches.some(({ id }) => id === query);

  useEffect(() => {
    const current = dialog.current!;
    current.showModal();
    current.querySelector('input')?.focus();
    return () => {
      request.current?.abort();
      current.close();
    };
  }, []);

  function cancel() {
    if (job?.saving) return;
    request.current?.abort();
    request.current = null;
    if (job) setJob(undefined);
    else close();
  }

  async function load(space: Space) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setFailure(undefined);
    const report = (status: string) => {
      if (!signal.aborted) setJob({ space, status, saving: false });
    };
    report('正在读取公开版本');
    try {
      const { composeSpace } = await import('./compose');
      signal.throwIfAborted();
      const { glb, name, seq } = await composeSpace(space.id, report, signal);
      signal.throwIfAborted();
      setJob({ space, status: '正在保存本地副本', saving: true });
      const project = await studio.saveOnline(space.id, name, seq, glb);
      if (!signal.aborted) activate(project);
    } catch (err) {
      if (!signal.aborted) {
        setFailure({ space, message: err instanceof Error ? err.message : String(err) });
      }
    } finally {
      if (request.current === controller) {
        request.current = null;
        setJob(undefined);
      }
    }
  }

  return (
    <dialog
      className="online"
      aria-labelledby="online-title"
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault();
        cancel();
      }}
    >
      <h2 id="online-title">
        <CloudDownload />
        在线空间
        <span>Staging</span>
        {!job && (
          <button title="关闭在线空间" aria-label="关闭在线空间" onClick={close}>
            <X />
          </button>
        )}
      </h2>
      {job ? (
        <div className="transfer" role="status">
          <LoaderCircle className="spin" />
          <strong>{job.space.name}</strong>
          <p>{job.status}</p>
          <button className="import" disabled={job.saving} onClick={cancel}>
            取消加载
          </button>
        </div>
      ) : (
        <>
          <label className="lookup">
            <Search />
            <input
              type="search"
              aria-label="搜索空间"
              placeholder="搜索名称或输入空间编号"
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
                setFailure(undefined);
              }}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
                const exact = matches.find(({ id }) => id === query);
                const choice = exact ?? matches[0] ?? (direct ? { id: query, name: query } : null);
                if (choice) void load(choice);
              }}
            />
          </label>
          {failure && (
            <div className="online-error" role="alert">
              <span>
                {failure.space.name} · {failure.message}
              </span>
              <button onClick={() => void load(failure.space)}>
                <RefreshCw />
                重试
              </button>
            </div>
          )}
          <div className="space-list">
            {matches.map((space) => (
              <button key={space.id} onClick={() => void load(space)}>
                <span>
                  {space.name}
                  <small>{space.id}</small>
                </span>
                <Download />
              </button>
            ))}
            {direct && (
              <button onClick={() => void load({ id: query, name: query })}>
                <span>
                  按编号打开<small>{query}</small>
                </span>
                <Download />
              </button>
            )}
            {!direct && !matches.length && <p>没有匹配的空间</p>}
          </div>
          <p className="online-summary">
            {matches.length} 个空间
            <span>本地副本 · GLB</span>
          </p>
        </>
      )}
    </dialog>
  );
}
