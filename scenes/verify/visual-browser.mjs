import { REVISION, TextureLoader } from 'three';
import { IDENTITY_PLACEMENT, loadScene, selectViewForStyle } from '../../web/src/core/scene';
import { SceneView } from '../../web/src/viewer/sceneView';

const shots = [
  { name: 'walk', eye: [207.65, -58.12, 500], target: [207.55, -59.58, 508] },
  { name: 'return', eye: [206.6, -58.12, 551], target: [206.85, -59.5, 543] },
  { name: 'rail', eye: [208, -58.12, 525], target: [205.6, -59, 529] },
  { name: 'basket', eye: [2.4, 1.62, 3.6], target: [2.05, 0.1, 6.4] },
  { name: 'stand', eye: [12.15, 1.62, 7.75], target: [24, 1.5, 7.75] },
];

// setContent awaits mesh construction. Models and materials finish independently.
function ready(host) {
  return new Promise((resolve, reject) => {
    const observer = new MutationObserver(check);
    const timer = setTimeout(() => {
      observer.disconnect();
      reject(new Error('资源等待超时 ' + JSON.stringify(host.dataset)));
    }, 60000);
    function check() {
      const data = host.dataset;
      if (data.modelsPending !== '0' || data.texturesPending !== '0' || data.sky === 'loading')
        return;
      observer.disconnect();
      clearTimeout(timer);
      if (data.modelsFailed !== '0' || data.sky !== 'ready') {
        reject(new Error('资源加载异常 ' + JSON.stringify(data)));
      } else resolve();
    }
    observer.observe(host, { attributes: true });
    check();
  });
}

function compare(a, b) {
  if (a.length !== b.length) throw new Error('像素尺寸不一致');
  let changed = 0,
    maxDelta = 0,
    sum = 0;
  for (let i = 0; i < a.length; i += 4) {
    let delta = 0;
    for (let c = i; c < i + 4; c++) {
      const d = Math.abs(a[c] - b[c]);
      delta = Math.max(delta, d);
      sum += d;
    }
    if (delta) changed++;
    maxDelta = Math.max(maxDelta, delta);
  }
  return { changed, maxDelta, mae: sum / a.length };
}

const nextFrame = () => new Promise(requestAnimationFrame);

function timing(values) {
  const sorted = values.slice().sort((a, b) => a - b);
  return {
    mean: values.reduce((a, b) => a + b, 0) / values.length,
    p95: sorted[Math.ceil(values.length * 0.95) - 1],
  };
}

async function measure(draw) {
  for (let i = 0; i < 8; i++) {
    await nextFrame();
    draw();
  }
  const cpu = [],
    intervals = [];
  let tick = await nextFrame();
  for (let i = 0; i < 60; i++) {
    const start = performance.now();
    draw();
    cpu.push(performance.now() - start);
    const next = await nextFrame();
    intervals.push(next - tick);
    tick = next;
  }
  const frameMs = timing(intervals);
  return { samples: cpu.length, cpuMs: timing(cpu), frameMs, fps: 1000 / frameMs.mean };
}

window.verify = async ({ snapshot, references, benchmark }) => {
  const host = document.querySelector('main');
  const textures = [];
  const loadTexture = (hash) => {
    const pending = new TextureLoader().loadAsync('/asset/' + hash);
    textures.push(pending);
    return pending;
  };
  const start = performance.now();
  const scene = await loadScene({}, snapshot);
  const style = scene.styles.find((s) => s.id === scene.defaultStyleId);
  const view = selectViewForStyle(scene, style, 'extended');
  if (view.entities.length !== snapshot.entities.length - 1)
    throw new Error('非模板实体未全部入场');
  const member = { spaceId: scene.spaceId, placement: IDENTITY_PLACEMENT, view };
  const viewer = new SceneView(host, {
    loadTexture,
    async loadModel(hash) {
      const response = await fetch('/asset/' + hash);
      if (!response.ok) throw new Error(hash);
      return response.arrayBuffer();
    },
  });
  // Use the viewer's own frame path, manually driven, without its adaptive loop.
  const { renderer, camera, controls } = viewer;
  renderer.setAnimationLoop(null);
  renderer.info.autoReset = false;
  await viewer.setContent({ mode: view.mode, members: [member], links: [] });
  const built = performance.now();
  await ready(host);
  await Promise.all(textures);
  const loaded = performance.now();
  const stats = viewer.getStats();
  if (
    stats.warnings.length ||
    +host.dataset.modelsLoaded !== view.entities.filter((e) => e.assetHash).length
  )
    throw new Error('场景不完整 ' + JSON.stringify(stats));
  const gl = renderer.getContext();
  const debug = gl.getExtension('WEBGL_debug_renderer_info');
  const width = gl.drawingBufferWidth,
    height = gl.drawingBufferHeight;
  if (width !== innerWidth || height !== innerHeight) throw new Error('绘制尺寸不符');
  const canvas = Object.assign(document.createElement('canvas'), { width, height });
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.globalCompositeOperation = 'copy';
  function draw() {
    renderer.info.reset();
    viewer.frame(0);
  }
  // The polished floor checks performance.now() for its 100 ms reflection cache.
  // Freeze only synchronous still draws. Leave rAF and benchmark timing native.
  function still() {
    Object.defineProperty(performance, 'now', { configurable: true, value: () => 0 });
    try {
      draw();
    } finally {
      delete performance.now;
    }
  }
  function pixels(source) {
    ctx.drawImage(source, 0, 0);
    return ctx.getImageData(0, 0, width, height).data;
  }
  const frames = [];
  for (const shot of shots) {
    viewer.moveToPose(shot, false);
    await nextFrame();
    still();
    const runtime = benchmark && shot === shots[0] ? await measure(draw) : undefined;
    still();
    const { calls, triangles } = renderer.info.render;
    const actual = pixels(renderer.domElement);
    const png = canvas.toDataURL();
    viewer.content.visible = false;
    still();
    const coverage = compare(actual, pixels(renderer.domElement)).changed / (width * height);
    viewer.content.visible = true;
    still();
    const restored = compare(actual, pixels(renderer.domElement));
    if (
      coverage < 0.1 ||
      !calls ||
      !triangles ||
      restored.changed ||
      gl.isContextLost() ||
      gl.getError()
    ) {
      throw new Error('无效画面 ' + JSON.stringify({ shot, coverage, calls, triangles, restored }));
    }
    let diff;
    if (references) {
      const image = new Image();
      image.src = references[shot.name];
      await image.decode();
      if (image.width !== width || image.height !== height) throw new Error('参考图尺寸不符');
      diff = compare(actual, pixels(image));
    }
    frames.push({
      name: shot.name,
      png,
      coverage,
      restored,
      diff,
      calls,
      triangles,
      runtime,
      eye: camera.position.toArray(),
      target: controls.target.toArray(),
      fov: camera.fov,
      projection: camera.projectionMatrix.toArray(),
      matrix: camera.matrixWorld.toArray(),
    });
  }
  const result = {
    buildMs: built - start,
    readyMs: loaded - start,
    frames,
    stats,
    models: +host.dataset.modelsLoaded,
    textures: textures.length,
    gpu: debug && gl.getParameter(debug.UNMASKED_RENDERER_WEBGL),
    three: REVISION,
    width,
    height,
    dpr: renderer.getPixelRatio(),
    style: style.id,
    mode: view.mode,
    sceneTimeMs: 0,
    reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
    memory: { ...renderer.info.memory },
    programs: renderer.info.programs.length,
  };
  viewer.dispose();
  return result;
};
