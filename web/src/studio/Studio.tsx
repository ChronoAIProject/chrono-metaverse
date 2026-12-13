import { useEffect, useRef, useState } from 'react';
import {
  Aperture,
  Box,
  Boxes,
  Camera,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CloudDownload,
  Download,
  FolderOpen,
  Frame,
  Grid3X3,
  Hand,
  History,
  Image,
  Import,
  LoaderCircle,
  Orbit,
  RefreshCw,
  RotateCcw,
  SquareArrowOutUpRight,
  X,
} from 'lucide-react';
import { studio, type Project, type Quality, type Engine, type Output } from './bridge';
import { Online } from './Online';
import { createView, type View } from './view';

const qualities = {
  draft: ['预览', '640 × 360'],
  hd: ['高清', '1920 × 1080'],
  uhd: ['4K', '3840 × 2160'],
} as const;
const formatDate = new Intl.DateTimeFormat('zh-CN', {
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function Picture({ id, output }: { id: string; output: Output }) {
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    let src = '';
    studio
      .image(id, output.id)
      .then((bytes) => {
        if (!active) return;
        src = URL.createObjectURL(new Blob([bytes], { type: 'image/png' }));
        setUrl(src);
      })
      .catch((err) => {
        if (active) setError(message(err));
      });
    return () => {
      active = false;
      if (src) URL.revokeObjectURL(src);
    };
  }, [id, output.id]);
  return (
    <div className="picture">
      {error ? (
        <span role="alert">{error}</span>
      ) : url ? (
        <img
          alt="渲染结果"
          src={url}
          onError={() => setError('无法显示图片，请打开输出目录检查文件。')}
        />
      ) : (
        <LoaderCircle className="spin" />
      )}
    </div>
  );
}

type Actions = {
  locked: boolean;
  run: (job: () => Promise<void>, label?: string) => void;
  engine: Engine | null | undefined;
  check: () => Promise<void>;
};

function Workspace({
  project,
  save,
  locked,
  run,
  engine,
  check,
}: Actions & { project: Project; save: (output: Output) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [view, setView] = useState<View>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [grid, setGrid] = useState(false);
  const [pan, setPan] = useState(false);
  const [fov, setFov] = useState(33);
  const [quality, setQuality] = useState<Quality>('draft');
  const [photo, setPhoto] = useState<Output>();
  const [confirm, setConfirm] = useState(false);
  const id = project.id;

  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    const surface = canvas.current!;
    studio
      .model(id, project.bytes)
      .then((data) => {
        if (!signal.aborted) return createView(surface, data, id === 'demo', signal);
      })
      .then((next) => {
        if (next && !signal.aborted) {
          setView(next);
          setFov(next.snapshot().fov);
        }
      })
      .catch((err) => {
        if (!signal.aborted) setError(message(err));
      });
    return () => controller.abort();
  }, [id, attempt, project.bytes]);

  function render() {
    if (!view || !engine) return;
    const camera = view.snapshot();
    run(async () => {
      const output = await studio.render(id, camera, quality);
      save(output);
      setPhoto(output);
    }, '正在启动 Blender');
  }
  return (
    <>
      <main>
        <div className="view-tools">
          <button aria-pressed={!photo} onClick={() => setPhoto(undefined)}>
            <Box />
            三维视图
          </button>
          {project.outputs.length > 0 && (
            <button aria-pressed={!!photo} onClick={() => setPhoto(photo ?? project.outputs[0])}>
              <Image />
              渲染图
            </button>
          )}
          <div className="grow" />
          {photo ? (
            <>
              <button disabled={locked} onClick={() => run(() => studio.reveal(id, photo.id))}>
                <FolderOpen />
                输出目录
              </button>
              <button
                disabled={locked || !engine}
                onClick={() => run(() => studio.openBlend(id, photo.id))}
              >
                <SquareArrowOutUpRight />在 Blender 中打开
              </button>
            </>
          ) : (
            <>
              <button
                title="旋转"
                aria-label="旋转"
                aria-pressed={!pan}
                disabled={!view}
                onClick={() => {
                  view?.pan(false);
                  setPan(false);
                }}
              >
                <Orbit />
              </button>
              <button
                title="平移"
                aria-label="平移"
                aria-pressed={pan}
                disabled={!view}
                onClick={() => {
                  view?.pan(true);
                  setPan(true);
                }}
              >
                <Hand />
              </button>
              <button
                title="构图参考线"
                aria-label="构图参考线"
                aria-pressed={grid}
                disabled={!view}
                onClick={() => setGrid(!grid)}
              >
                <Grid3X3 />
              </button>
              <button
                title="重置镜头"
                aria-label="重置镜头"
                disabled={!view}
                onClick={() => {
                  view?.reset();
                  setFov(view?.snapshot().fov ?? 33);
                }}
              >
                <RotateCcw />
              </button>
            </>
          )}
        </div>
        <div className="stage">
          <div className="frame">
            <canvas
              ref={canvas}
              aria-label="项目三维预览"
              style={{
                visibility: photo || !view ? 'hidden' : 'visible',
                cursor: pan ? 'move' : 'grab',
              }}
            />
            {photo ? (
              <Picture key={photo.id} id={id} output={photo} />
            ) : view ? (
              grid && <div className="thirds" />
            ) : (
              <div className="picture">
                {error ? (
                  <>
                    <span role="alert">{error}</span>
                    <button
                      onClick={() => {
                        setError('');
                        setAttempt(attempt + 1);
                      }}
                    >
                      <RefreshCw />
                      重试
                    </button>
                  </>
                ) : (
                  <LoaderCircle className="spin" />
                )}
              </div>
            )}
          </div>
        </div>
        <footer>
          {photo ? (
            <>
              <Image />
              PNG <span>{qualities[photo.quality][1]}</span>
              {formatDate.format(photo.created)}
            </>
          ) : (
            <>
              <Box /> GLB <span>{(project.bytes / 1048576).toFixed(2)} MB</span>
              {view && <span>{view.triangles.toLocaleString('zh-CN')} 三角面</span>}
              <div className="grow" />
              <Frame />
              16:9
            </>
          )}
        </footer>
      </main>
      <aside>
        <section>
          <h2>
            <Camera />
            取景
          </h2>
          <label htmlFor="lens">
            垂直视角 <output>{fov}°</output>
          </label>
          <input
            type="range"
            min={15}
            max={90}
            value={fov}
            id="lens"
            disabled={!view || !!photo}
            onChange={(e) => {
              const n = e.currentTarget.valueAsNumber;
              view?.setFov(n);
              setFov(n);
            }}
          />
        </section>
        <section>
          <h2>
            <Aperture />
            渲染设置
          </h2>
          <div className="line">
            分辨率 <output>{qualities[quality][1]}</output>
          </div>
          <div className="quality">
            {(Object.keys(qualities) as Quality[]).map((k) => (
              <button
                key={k}
                aria-pressed={quality === k}
                disabled={locked}
                onClick={() => setQuality(k)}
              >
                {qualities[k][0]}
              </button>
            ))}
          </div>
          <div className="line">
            引擎<span className="engine">{engine ? 'Cycles / CPU' : 'Blender'}</span>
          </div>
          <div className="line">
            本机版本
            <span className="engine">
              {engine === undefined ? '检测中' : engine?.version || '未找到'}
              <button
                disabled={locked || engine === undefined}
                title="重新检测 Blender"
                aria-label="重新检测 Blender"
                onClick={() => {
                  setConfirm(false);
                  run(check);
                }}
              >
                <RefreshCw />
              </button>
            </span>
          </div>
          {engine === null ? (
            confirm ? (
              <>
                <p>从 Blender 官方站点下载并安装到本机工作室目录。</p>
                <div className="confirm">
                  <button onClick={() => setConfirm(false)}>取消</button>
                  <button
                    className="primary"
                    onClick={() => {
                      setConfirm(false);
                      run(async () => {
                        await studio.install();
                        await check();
                      }, '正在安装 Blender');
                    }}
                  >
                    <Download />
                    确认下载
                  </button>
                </div>
              </>
            ) : (
              <button className="primary" disabled={locked} onClick={() => setConfirm(true)}>
                <Download />
                安装 Blender
              </button>
            )
          ) : photo ? (
            <button className="primary" onClick={() => setPhoto(undefined)}>
              <Box />
              返回三维视图
            </button>
          ) : (
            <button className="primary" disabled={locked || !view || !engine} onClick={render}>
              <Aperture />
              渲染当前镜头
            </button>
          )}
        </section>
        <section className="history">
          <h2>
            <History />
            渲染记录 <output>{project.outputs.length}</output>
          </h2>
          {!project.outputs.length && <p>还没有渲染记录</p>}
          {project.outputs.map((o) => (
            <button key={o.id} aria-pressed={o.id === photo?.id} onClick={() => setPhoto(o)}>
              <Image />
              {formatDate.format(o.created)}
              <span>{qualities[o.quality][0]}</span>
              <ChevronRight />
            </button>
          ))}
        </section>
      </aside>
    </>
  );
}

export function Studio() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [selected, select] = useState('');
  const [error, setError] = useState('');
  const [locked, setLocked] = useState(false);
  const [busy, setBusy] = useState('');
  const [online, setOnline] = useState(false);
  const [engine, setEngine] = useState<Engine | null>();
  const project = projects.find((p) => p.id === selected);

  function load() {
    return studio.projects().then((list) => {
      setProjects(list);
      const previous = localStorage.getItem('studio.lastProject');
      select(
        list.find((item) => item.id === previous)?.id ??
          list.find((item) => item.id !== 'demo')?.id ??
          list[0]?.id ??
          '',
      );
    });
  }
  function check() {
    return studio
      .detect()
      .then(setEngine)
      .catch((err) => {
        setEngine(null);
        throw err;
      });
  }
  useEffect(() => {
    if (selected) localStorage.setItem('studio.lastProject', selected);
  }, [selected]);
  useEffect(() => {
    load().catch((err) => setError(message(err)));
    check().catch((err) => setError(message(err)));
    const listener = studio.onProgress(setBusy);
    listener.catch((err) => setError(message(err)));
    return () => {
      void listener.then((remove) => remove()).catch(() => {});
    };
  }, []);
  function run(task: () => Promise<void>, label = '') {
    if (locked) return;
    setLocked(true);
    setError('');
    setBusy(label);
    task()
      .catch((err) => setError(message(err)))
      .finally(() => {
        setBusy('');
        setLocked(false);
      });
  }
  function save(output: Output) {
    setProjects((list) =>
      list.map((p) => (p.id === selected ? { ...p, outputs: [output, ...p.outputs] } : p)),
    );
  }
  function activate(next: Project) {
    setProjects((list) => [next, ...list.filter((p) => p.id !== next.id)]);
    select(next.id);
    setError('');
    setOnline(false);
  }
  async function open() {
    const next = await studio.importModel();
    if (next) activate(next);
  }
  return (
    <div className="studio">
      <header>
        <h1>
          <Boxes />
          Chrono Studio
        </h1>
        <label className="project">
          <Box />
          <select
            aria-label="本地项目"
            title={project?.name}
            value={selected}
            disabled={locked || !projects.length}
            onChange={(e) => {
              select(e.currentTarget.value);
              setError('');
            }}
          >
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
                {p.id === 'demo' ? '（示例）' : ''}
              </option>
            ))}
          </select>
          <ChevronDown />
        </label>
        {project && (
          <button
            title="打开项目目录"
            aria-label="打开项目目录"
            disabled={locked}
            onClick={() => run(() => studio.reveal(selected, null))}
          >
            <FolderOpen />
          </button>
        )}
        <div className="grow" />
        <button
          className="import online-open"
          disabled={locked}
          aria-haspopup="dialog"
          onClick={() => setOnline(true)}
        >
          <CloudDownload />
          在线空间
        </button>
        <button className="import" disabled={locked} onClick={() => run(open)}>
          <Import />
          导入 GLB
        </button>
      </header>
      {online && <Online activate={activate} close={() => setOnline(false)} />}
      {project ? (
        <Workspace
          key={selected}
          project={project}
          save={save}
          locked={locked}
          engine={engine}
          check={check}
          run={run}
        />
      ) : (
        <main className="empty">
          {error ? (
            <button onClick={() => run(load)}>
              <RefreshCw />
              重新读取项目
            </button>
          ) : (
            <LoaderCircle className="spin" />
          )}
        </main>
      )}
      {error ? (
        <div role="alert" className="notice">
          <CircleAlert />
          {error}
          <button aria-label="关闭错误" onClick={() => setError('')}>
            <X />
          </button>
        </div>
      ) : locked && busy ? (
        <div role="status" className="notice">
          <LoaderCircle className="spin" />
          {busy}
        </div>
      ) : null}
    </div>
  );
}
