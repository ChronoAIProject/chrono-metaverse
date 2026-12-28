import { useEffect, useMemo, useRef, useState } from 'react';
import { useSpaceTitle } from '../appConfig';
import type { ViewerCommand } from '../workspace/viewerActions';
import type { PublicClient } from '../core/api/client';
import { toMillis } from '../core/events';
import {
  IDENTITY_PLACEMENT,
  hasStyleChoice,
  ceilingCutHeight,
  defaultCutHeight,
  effectiveCutHeight,
  sceneHeightRange,
  selectView,
  selectViewForStyle,
  type SceneContent,
  type ViewMode,
} from '../core/scene';
import { resolveSpaceStyles, type SpaceStyle } from '../core/styles';
import { buildVisuals } from '../core/visuals';
import { useAssetLoaders, useDensity, useRuntimeState } from '../data/hooks';
import { SpaceRuntime } from '../data/spaceRuntime';
import { usePreviewScene } from '../data/usePreviewScene';
import { useViewOverrides, lookFromSearch, searchWithLook } from '../routing/routes';
import { TimelineBar, formatTime } from '../timeline/TimelineBar';
import { Viewer, type SceneViewFactory } from '../viewer/Viewer';
import {
  CutawayControl,
  RoomCeilingControl,
  ErrorCard,
  LoadingCard,
  StyleSwitch,
  StyleGallerySwitch,
  AnchorQuickBar,
  ViewModeSwitch,
} from './controls';
import { usePlayback } from './usePlayback';
import { UniversePage } from './UniversePage';
import { timelineRange } from '../timeline/range';
export { timelineRange } from '../timeline/range';
import { DisplaySettings, useRenderEffects, ViewerPanel, SettingSection } from './DisplaySettings';
import './SpacePage.css';

export interface SpacePageProps {
  readonly spaceId: string;
  readonly client: PublicClient;
  /** 有分享令牌时为 true；没有时提示链接可能不完整。 */
  readonly hasShareToken: boolean;
  readonly embedded?: boolean;
  /** Switch to an authorized draft without replacing the viewer or its model caches. */
  readonly previewToken?: string;
  readonly viewerCommand?: ViewerCommand;
  readonly onCameraResult?: (success: boolean) => void;
  readonly createView?: SceneViewFactory;
  readonly now?: () => number;
  /** 默认视图：地址里没有（或不认识）`?view=` 时用它；切回它时地址里不写 view。 */
  readonly initialMode?: ViewMode;
}

/** 查看一个空间：三维视图、三种视图切换、剖切、时间轴、事件可视化（设计第 7 节）。 */
export function SpacePage({
  spaceId,
  client,
  hasShareToken,
  embedded = false,
  previewToken,
  viewerCommand,
  onCameraResult,
  createView,
  now = Date.now,
  initialMode = 'optimized',
}: SpacePageProps) {
  const {
    mode: fallbackMode,
    style: fallbackStyle,
    explicitMode,
    explicitStyle,
    setMode,
    setStyle,
    resetOverrides,
  } = useViewOverrides(initialMode);
  const [lookId, setLookId] = useState<string | null>(() => lookFromSearch(window.location.search));
  const [focusedAnchor, setFocusedAnchor] = useState<{ spaceId: string; anchorId: string } | null>(
    null,
  );
  const [overviewRequest, setOverviewRequest] = useState(0);
  const [showRoomCeilings, setShowRoomCeilings] = useState(false);
  const effects = useRenderEffects();
  const [cutEnabled, setCutEnabled] = useState(true);
  // 剖切高度：null 表示用户还没拖过滑块，按天花板算默认值（只切掉天花板）。
  const [cutChoice, setCutHeight] = useState<number | null>(null);
  // 原始视图里扫描天花板的高度（查看器生成完场景后报告）。
  const [scanCeiling, setScanCeiling] = useState<number | null>(null);
  const [attempt, setAttempt] = useState(0);
  const appliedControls = useRef('');
  const [appliedCommandId, setAppliedCommandId] = useState('');
  useEffect(() => {
    if (!viewerCommand || appliedControls.current === viewerCommand.id) return;
    let active = true;
    void Promise.resolve().then(() => {
      if (!active) return;
      appliedControls.current = viewerCommand.id;
      setAppliedCommandId(viewerCommand.id);
      for (const action of viewerCommand.actions) {
        if (action.type === 'camera') setFocusedAnchor(null);
        if (action.type === 'mode') setMode(action.value);
        if (action.type === 'style') setStyle(action.value);
        if (action.type === 'look' && (!action.spaceId || action.spaceId === spaceId)) {
          resetOverrides();
          setLookId(action.styleId);
          const search = searchWithLook(window.location.search, action.styleId);
          window.history.replaceState(
            window.history.state,
            '',
            `${window.location.pathname}${search}${window.location.hash}`,
          );
        }
        if (action.type === 'cutaway') {
          setCutEnabled(action.height !== null);
          if (action.height !== null) setCutHeight(action.height);
        }
      }
    });
    return () => {
      active = false;
    };
  }, [viewerCommand, setMode, setStyle, resetOverrides, spaceId]);
  // 下载好的扫描模型，连同它的哈希：换了扫描时旧的自动失效。
  const [loadedScan, setLoadedScan] = useState<{ hash: string; bytes: ArrayBuffer } | null>(null);
  const playback = usePlayback(now);
  const { time, live, windowMs } = playback;

  // 每个空间（和每次"重试"）一个运行时；挂载时开始，卸载时停下。
  const runtime = useMemo(
    () => new SpaceRuntime(client, spaceId, client, { now }),
    // now 只用来取当前时间；attempt 变了表示重试，换一个新的运行时。
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [client, spaceId, attempt],
  );
  const state = useRuntimeState(runtime);
  const composition = !previewToken && state.info?.compositionEnabled;
  useEffect(() => {
    if (previewToken || composition) return;
    runtime.start();
    return () => runtime.stop();
  }, [runtime, previewToken, composition]);

  useEffect(() => {
    if (!previewToken && !composition) runtime.setTime(time, live, windowMs);
  }, [runtime, time, live, windowMs, previewToken, composition]);

  const { info } = state;
  // 首次读取后保留普通查看器，切换空间时复用画布和模型缓存。
  const [openedSpace, setOpenedSpace] = useState(false);
  if (!openedSpace && info && !info.compositionEnabled) setOpenedSpace(true);
  const draft = usePreviewScene(client, spaceId, previewToken, attempt);
  const scene = previewToken ? draft.scene : state.scene;
  const loaders = useAssetLoaders(draft.source);
  const name = previewToken ? draft.view?.spaceName : info?.name;
  const styles = useMemo(() => resolveSpaceStyles(scene, info), [scene, info]);
  const activeSpaceStyle = useMemo<SpaceStyle | undefined>(() => {
    const requested = lookId ?? scene?.defaultStyleId ?? info?.defaultStyleId;
    return styles.find((candidate) => candidate.id === requested);
  }, [styles, lookId, scene?.defaultStyleId, info?.defaultStyleId]);

  const mode = explicitMode ?? activeSpaceStyle?.mode ?? fallbackMode;
  const style =
    explicitStyle ??
    (activeSpaceStyle ? (activeSpaceStyle.rebuiltStyle ?? 'shapes') : fallbackStyle);

  useSpaceTitle(name && previewToken ? `草稿预览 · ${name}` : name);

  const camera = useMemo(() => {
    if (viewerCommand?.id !== appliedCommandId) return undefined;
    const actionsAfterLook = viewerCommand?.actions.slice(
      viewerCommand.actions
        .map((action) => action.type === 'look' && (!action.spaceId || action.spaceId === spaceId))
        .lastIndexOf(true) + 1,
    );
    const requestedMode = actionsAfterLook?.filter((action) => action.type === 'mode').at(-1);
    const requestedStyle = actionsAfterLook?.filter((action) => action.type === 'style').at(-1);
    const requestedCutaway = viewerCommand?.actions
      .filter((action) => action.type === 'cutaway')
      .at(-1);
    if (
      (requestedMode?.type === 'mode' && requestedMode.value !== mode) ||
      (requestedStyle?.type === 'style' && requestedStyle.value !== style) ||
      (requestedCutaway?.type === 'cutaway' &&
        (requestedCutaway.height === null
          ? cutEnabled
          : !cutEnabled || cutChoice !== requestedCutaway.height))
    )
      return undefined;
    const actions = viewerCommand?.actions.filter((a) => a.type === 'camera');
    return actions?.length ? { id: viewerCommand!.id, actions } : undefined;
  }, [viewerCommand, appliedCommandId, mode, style, spaceId, cutEnabled, cutChoice]);
  const showScan = explicitMode
    ? explicitMode === 'raw'
    : (activeSpaceStyle?.visibleLayers?.includes('scan') ?? mode === 'raw');
  const scanHash = showScan ? scene?.scan?.webModelHashes[0] : undefined;
  useEffect(() => {
    if (scanHash === undefined || loadedScan?.hash === scanHash) return;
    let cancelled = false;
    const scan = previewToken ? draft.source.asset(scanHash) : runtime.scan(scanHash);
    scan
      .then((bytes) => {
        if (!cancelled) setLoadedScan({ hash: scanHash, bytes });
      })
      .catch(() => {
        // 扫描下载失败时原始视图保持空白。
      });
    return () => {
      cancelled = true;
    };
  }, [scanHash, runtime, previewToken, draft.source, loadedScan?.hash]);
  const scan = loadedScan !== null && loadedScan.hash === scanHash ? loadedScan.bytes : null;

  const content = useMemo<SceneContent | null>(() => {
    if (!previewToken && state.status !== 'ready') return null;
    if (!previewToken && state.seq === null) return { mode, members: [], links: [] };
    if (scene === null) return null;
    const view = activeSpaceStyle
      ? selectViewForStyle(
          scene,
          { ...activeSpaceStyle, rebuiltStyle: style },
          explicitMode ?? undefined,
        )
      : selectView(scene, mode, style);
    // 原始视图要等扫描下载完再交给查看器，避免先画一个空场景。
    if (view.showScan && scan === null) return null;
    return {
      mode,
      members: [
        {
          spaceId,
          name,
          view,
          scan,
          scanTransform: scene.scan?.transform,
          entryCamera: scene.entryCamera,
          external: scene.external,
          placement: IDENTITY_PLACEMENT,
        },
      ],
      links: [],
    };
  }, [
    state.status,
    state.seq,
    scene,
    mode,
    style,
    activeSpaceStyle,
    explicitMode,
    scan,
    spaceId,
    name,
    previewToken,
  ]);

  const visuals = useMemo(
    () =>
      previewToken
        ? []
        : buildVisuals(
            [
              {
                spaceId,
                types: info?.eventTypes ?? [],
                events: state.events,
                states: state.states,
              },
            ],
            { at: time, windowMs },
          ),
    [spaceId, info?.eventTypes, state.events, state.states, time, windowMs, previewToken],
  );

  const heights = useMemo(() => (scene ? sceneHeightRange(scene) : { min: 0, max: 3 }), [scene]);
  const ceiling = useMemo(() => (scene ? ceilingCutHeight(scene, mode) : null), [scene, mode]);
  const cutHeight = effectiveCutHeight(cutChoice, defaultCutHeight(mode, ceiling, scanCeiling));
  const nowMs = now();
  const range = useMemo(
    () =>
      timelineRange(
        state.commits.map((c) => toMillis(c.at)),
        nowMs,
        time,
      ),
    [state.commits, nowMs, time],
  );
  const density = useDensity(
    client,
    [spaceId],
    range.from,
    range.to,
    state.changes,
    state.status === 'ready' && !previewToken,
  );

  const error = previewToken ? draft.error : state.error;
  if (error) {
    return (
      <ErrorCard
        title={previewToken ? '打不开这个预览' : '打不开这个空间'}
        message={
          previewToken && error.notFound
            ? '预览链接无效或已过期，草稿可能已发布、更新或取消。'
            : error.message
        }
        notFound={error.notFound}
        hint={
          !previewToken && !hasShareToken && error.notFound
            ? '链接里没有分享令牌（# 后面的 share=…）。'
            : undefined
        }
        onRetry={() => setAttempt((n) => n + 1)}
      />
    );
  }

  if (!previewToken && info === null && !openedSpace) return <LoadingCard label="读取空间" />;

  if (!previewToken && info?.compositionEnabled) {
    return (
      <UniversePage
        native
        universeId={spaceId}
        client={client}
        hasShareToken={hasShareToken}
        createView={createView}
        now={now}
        initialMode={initialMode}
        viewerCommand={viewerCommand}
        onCameraResult={onCameraResult}
      />
    );
  }

  const commit = previewToken
    ? null
    : (state.commits.filter((c) => c.seq === state.seq)[0] ?? null);
  const loading = previewToken
    ? scene === null
    : state.status === 'loading' || (state.seq !== null && scene === null);
  const progress = previewToken ? draft.progress : state.progress;
  return (
    <main
      className="space"
      data-space-id={spaceId}
      data-live={!previewToken && live}
      data-preview={previewToken ? 'true' : undefined}
      data-preview-rev={draft.view?.preview.rev}
    >
      <header className="space__bar">
        <div className="space__title">
          <h1>
            {previewToken && <span className="space__badge">草稿预览</span>}
            {name ?? info?.name ?? '正在加载…'}
          </h1>
          <p className="space__version">
            {previewToken
              ? draft.view
                ? `基于版本 #${draft.view.preview.baseSeq} · 草稿修订 ${draft.view.preview.rev} · 尚未发布`
                : '正在读取草稿'
              : commit
                ? `版本 #${commit.seq} · ${commit.message}`
                : state.status === 'loading'
                  ? '正在读取时间线'
                  : '这个时刻还没有任何提交'}
          </p>
        </div>
        <div className="space__primary-actions">
          <ViewModeSwitch mode={mode} onChange={setMode} />
          <DisplaySettings settings={effects}>
            <SettingSection label="空间样式">
              <StyleGallerySwitch
                styles={styles}
                activeId={activeSpaceStyle?.id}
                onChange={(next) => {
                  setLookId(next.id);
                  const search = searchWithLook(window.location.search, next.id);
                  window.history.replaceState(
                    window.history.state,
                    '',
                    `${window.location.pathname}${search}${window.location.hash}`,
                  );
                  resetOverrides();
                }}
              />
              {scene !== null && hasStyleChoice(scene) && (
                <StyleSwitch style={style} disabled={mode === 'raw'} onChange={setStyle} />
              )}
            </SettingSection>
            <SettingSection label="室内剖切">
              <RoomCeilingControl
                content={content}
                checked={showRoomCeilings}
                onChange={setShowRoomCeilings}
              />
              <CutawayControl
                enabled={cutEnabled}
                height={Math.min(cutHeight, heights.max)}
                max={heights.max}
                onToggle={setCutEnabled}
                onHeight={setCutHeight}
              />
            </SettingSection>
          </DisplaySettings>
          {!embedded && !previewToken && window.self === window.top && (
            <a
              className="space__workspace-link"
              href={`/workspace?space=${encodeURIComponent(spaceId)}`}
            >
              打开空间工作台
            </a>
          )}
        </div>
      </header>

      <section
        className="space__stage"
        aria-label="三维视图"
        aria-busy={previewToken ? loading : state.sceneLoading}
      >
        <Viewer
          content={content}
          visuals={visuals}
          showRoomCeilings={showRoomCeilings}
          renderEffects={effects.renderEffects}
          onEffectsFallback={effects.onEffectsFallback}
          cutaway={cutEnabled ? cutHeight : null}
          onScanCeiling={setScanCeiling}
          loadTexture={loaders.loadTexture}
          loadModel={loaders.loadModel}
          createView={createView}
          overviewRequest={overviewRequest}
          camera={camera}
          focusedAnchor={focusedAnchor}
          onCameraResult={onCameraResult}
        />
        <ViewerPanel label="空间导览" className="viewer-panel--navigation">
          <AnchorQuickBar
            anchors={scene?.anchors ?? []}
            onFocus={(anchor) => {
              if (!anchor) setOverviewRequest((value) => value + 1);
              setFocusedAnchor(anchor ? { spaceId, anchorId: anchor.anchorId } : null);
            }}
          />
        </ViewerPanel>
        {activeSpaceStyle && (
          <div className="space__style-badge" title={activeSpaceStyle.description}>
            {activeSpaceStyle.name} · {activeSpaceStyle.description}
          </div>
        )}
        {(loading || progress !== null) && (
          <LoadingCard
            label={
              progress?.label ??
              (previewToken ? '读取草稿' : state.status === 'loading' ? '读取空间' : '读取版本')
            }
            done={progress?.done}
            total={progress?.total}
          />
        )}
        {!previewToken && state.status === 'ready' && state.seq === null && (
          <div className="space__empty" role="status">
            这个时刻还没有任何提交。
          </div>
        )}
        {mode === 'extended' && (
          <div className="space__legend" aria-hidden="true">
            <span className="space__legend-swatch" /> 虚拟区
          </div>
        )}
        {commit && (
          <aside className="space__info" aria-label="当前版本">
            <dl>
              <dt>版本</dt>
              <dd>#{commit.seq}</dd>
              <dt>发布时间</dt>
              <dd>
                <time dateTime={commit.at}>{formatTime(Date.parse(commit.at))}</time>
              </dd>
              {commit.observedAt && (
                <>
                  <dt>拍摄时间</dt>
                  <dd>
                    <time dateTime={commit.observedAt}>
                      {formatTime(Date.parse(commit.observedAt))}
                    </time>
                  </dd>
                </>
              )}
            </dl>
          </aside>
        )}
      </section>

      {!previewToken && (
        <TimelineBar
          from={range.from}
          to={range.to}
          time={time}
          commits={state.commits}
          density={density}
          playing={playback.playing}
          speed={playback.speed}
          live={live}
          onSeek={playback.seek}
          onTogglePlay={() => playback.togglePlay(range.from)}
          onSpeedChange={playback.setSpeed}
          onNow={playback.goNow}
        />
      )}
    </main>
  );
}
