import { REVISION, TextureLoader, Sphere } from 'three';
import { loadScene, selectViewForStyle, IDENTITY_PLACEMENT } from '../../web/src/core/scene';
import { SceneView } from '../../web/src/viewer/sceneView';

const host = document.querySelector('main');
const nextFrame = () => new Promise(requestAnimationFrame);
const shots = {
  room: [
    [2.4, 1.62, 3.6],
    [2.05, 0.1, 6.4],
  ],
  walk: [
    [207.65, -58.12, 500],
    [207.55, -59.58, 508],
  ],
  water: [
    [207.1, -58.12, 525],
    [199, -59.1, 529],
  ],
  city: [
    [95, 35, 320],
    [10, -8, 760],
  ],
  ground: [
    [217, 11, 525],
    [276, -60, 543],
  ],
};
let viewer, renderer, gl;
let time = 1000;
const textures = [];
const errors = [];
const pointerTypes = [];
host.addEventListener(
  'pointerdown',
  (event) => {
    if (event.isTrusted) pointerTypes.push(event.pointerType);
  },
  true,
);
let water;
const canvas = document.createElement('canvas');
const context = canvas.getContext('2d', { willReadFrequently: true });
context.globalCompositeOperation = 'copy';
const credits = () =>
  [...host.querySelectorAll('[data-entity-id][data-state]')].map((node) => ({ ...node.dataset }));
const now = performance.now.bind(performance);
const measure = (values) => ({
  mean: values.reduce((sum, v) => sum + v, 0) / values.length,
  p95: [...values].sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1],
});

function settled(test) {
  return new Promise((resolve, reject) => {
    const observer = new MutationObserver(check);
    const timer = setTimeout(() => {
      observer.disconnect();
      reject(new Error('未就绪 ' + JSON.stringify([host.dataset, credits()])));
    }, 120000);
    function check() {
      if (!test()) return;
      observer.disconnect();
      clearTimeout(timer);
      resolve();
    }
    observer.observe(host, { subtree: true, attributes: true });
    check();
  });
}

async function init(snapshot) {
  const start = now();
  const scene = await loadScene(
    {
      external: (spaceId, seq, resource, signal) =>
        fetch(
          'https://chrono-metaverse-prod-chronoai.apps.nyxid.ai/api/public/spaces/' +
            spaceId +
            '/external?' +
            new URLSearchParams({ seq, ...resource }),
          { signal, credentials: 'omit', redirect: 'error' },
        ),
    },
    snapshot,
  );
  const style = scene.styles.find((s) => s.id === scene.defaultStyleId);
  const view = selectViewForStyle(scene, style, 'extended');
  const member = {
    spaceId: scene.spaceId,
    view,
    placement: IDENTITY_PLACEMENT,
    external: scene.external,
  };
  if (view.entities.length !== 764 || !view.templates['basket-slot-mat'])
    throw new Error('全量视图异常 ' + view.entities.length);
  // Retain parallel HTTP, release GLBs to Three in queue order. Otherwise material
  // ids on nearly coplanar surfaces depend on asynchronous image decoding.
  let previous;
  viewer = new SceneView(host, {
    loadTexture(hash) {
      const promise = new TextureLoader().loadAsync('/asset/' + hash);
      textures.push(promise);
      promise.catch(() => errors.push(hash));
      return promise;
    },
    async loadModel(hash) {
      const prior = viewer.modelCache.get(previous);
      previous = hash;
      const response = await fetch('/asset/' + hash);
      if (!response.ok) throw new Error(hash);
      const bytes = await response.arrayBuffer();
      await prior?.catch(() => {});
      return bytes;
    },
  });
  renderer = viewer.renderer;
  renderer.setAnimationLoop(null);
  renderer.info.autoReset = false;
  await viewer.setContent({ mode: view.mode, members: [member], links: [] });
  const built = now();
  viewer.adaptiveSupersampling = false;
  viewer.fit();
  viewer.controls.enableDamping = false;
  gl = renderer.getContext();
  const debug = gl.getExtension('WEBGL_debug_renderer_info');
  canvas.width = gl.drawingBufferWidth;
  canvas.height = gl.drawingBufferHeight;
  context.globalCompositeOperation = 'copy';
  if (canvas.width !== innerWidth || canvas.height !== innerHeight) throw new Error('画幅不符');
  await settled(
    () =>
      host.dataset.modelsPending === '0' &&
      host.dataset.texturesPending === '0' &&
      host.dataset.sky !== 'loading' &&
      credits().every((c) => c.format !== 'mvt' || c.state !== 'loading' || c.zoom),
  );
  await Promise.all(textures);
  const stats = viewer.getStats();
  const expected = view.entities.filter((e) => e.assetHash).length;
  if (
    expected !== +host.dataset.modelsLoaded ||
    host.dataset.modelsFailed !== '0' ||
    stats.warnings.length ||
    host.dataset.sky !== 'ready' ||
    errors.length
  )
    throw new Error('资源异常 ' + JSON.stringify([host.dataset, stats, errors]));
  return {
    records: scene.entities.length,
    style: style.id,
    models: expected,
    stats,
    buildMs: built - start,
    readyMs: now() - start,
    renderer: debug && gl.getParameter(debug.UNMASKED_RENDERER_WEBGL),
    three: REVISION,
    width: canvas.width,
    height: canvas.height,
  };
}

function draw() {
  renderer.info.reset();
  Object.defineProperty(performance, 'now', { configurable: true, value: () => time });
  try {
    viewer.frame(time);
  } finally {
    delete performance.now;
  }
}
function pose(name, step = 0) {
  const [eye, target] = shots[name];
  const shift = name === 'walk' ? [0, 0, step] : [0, 0, 0];
  viewer.moveToPose(
    { eye: eye.map((v, i) => v + shift[i]), target: target.map((v, i) => v + shift[i]) },
    false,
  );
}
let distantItem;
async function distantPose(name) {
  const item = viewer.externalContent.items.find(
    (i) => i.credit.dataset.entityId === 'bay.' + name,
  );
  const tiles = item.tiles;
  if (!tiles.root) {
    const ready = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('3D Tiles 索引超时 ' + name)), 15000);
      tiles.addEventListener(
        'load-root-tileset',
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
    });
    item.update(viewer.camera, innerWidth, innerHeight);
    await ready;
  }
  tiles.group.updateWorldMatrix(true, false);
  const bounds = new Sphere();
  if (!tiles.getBoundingSphere(bounds)) throw new Error('3D Tiles 无包围球 ' + name);
  bounds.applyMatrix4(tiles.group.matrixWorld);
  const [x, y, z] = bounds.center.toArray();
  const radius = bounds.radius;
  viewer.moveToPose({ eye: [x, y + radius * 0.45, z + radius * 0.9], target: [x, y, z] }, false);
  return item;
}
async function stage(name) {
  time += 1000;
  if (shots[name]) pose(name);
  else if (!['drag', 'walkEnd', 'waves'].includes(name)) distantItem = await distantPose(name);
  draw();
  await settled(
    () =>
      host.dataset.mapPending === '0' &&
      credits().every((c) => !+c.pending) &&
      (!distantItem || distantItem.credit.dataset.state !== 'loading'),
  );
  await Promise.all(textures);
  await nextFrame();
  draw();
  if (distantItem) draw();
  return { map: { ...host.dataset }, credits: credits(), eye: viewer.camera.position.toArray() };
}

function pixels(image) {
  context.drawImage(image, 0, 0);
  return context.getImageData(0, 0, canvas.width, canvas.height).data;
}
function compare(a, b) {
  let changed = 0,
    strong = 0,
    max = 0,
    sum = 0,
    worst;
  for (let i = 0; i < a.length; i += 4) {
    let d = 0;
    for (let j = i; j < i + 4; j++) {
      const v = Math.abs(a[j] - b[j]);
      sum += v;
      d = Math.max(d, v);
    }
    if (d) changed++;
    if (d > 4) strong++;
    if (d > max) {
      max = d;
      worst = [(i / 4) % canvas.width, Math.floor(i / 4 / canvas.width)];
    }
  }
  return { changed, strong, max, worst, mae: sum / a.length };
}
async function capture(name, reference) {
  draw();
  const { calls, triangles } = renderer.info.render;
  const actual = pixels(renderer.domElement);
  const png = canvas.toDataURL();
  const removed = [];
  viewer.scene.traverseVisible((node) => {
    if (
      distantItem
        ? node === distantItem.group
        : ['water', 'waves'].includes(name)
          ? node.name === 'map-water'
          : name === 'ground'
            ? node.name === 'geographic-map' || node.name.startsWith('ground:')
            : node === viewer.content
    )
      removed.push(node);
  });
  for (const node of removed) node.visible = false;
  draw();
  const hidden = pixels(renderer.domElement);
  const negative = compare(actual, hidden);
  let movingWater;
  if (name === 'water') water = { actual, hidden };
  if (name === 'waves') {
    const changed = (a, b, i) =>
      Math.max(
        Math.abs(a[i] - b[i]),
        Math.abs(a[i + 1] - b[i + 1]),
        Math.abs(a[i + 2] - b[i + 2]),
      ) > 4;
    movingWater = 0;
    for (let i = 0; i < actual.length; i += 4)
      if (
        changed(actual, hidden, i) &&
        changed(water.actual, water.hidden, i) &&
        changed(actual, water.actual, i)
      )
        movingWater++;
  }
  for (const node of removed) node.visible = true;
  draw();
  const restored = compare(actual, pixels(renderer.domElement));
  let diff;
  if (reference) {
    const image = new Image();
    image.src = reference;
    await image.decode();
    if (image.width !== canvas.width || image.height !== canvas.height)
      throw new Error('参考尺寸不符');
    diff = compare(actual, pixels(image));
  }
  if (!calls || !triangles || gl.getError() || gl.isContextLost()) throw new Error('WebGL异常');
  return {
    name,
    png,
    time,
    calls,
    triangles,
    removed: removed.length,
    negative,
    restored,
    diff,
    movingWater,
    eye: viewer.camera.position.toArray(),
    target: viewer.controls.target.toArray(),
    projection: viewer.camera.projectionMatrix.toArray(),
    matrix: viewer.camera.matrixWorld.toArray(),
  };
}
async function motion() {
  const samples = [];
  for (let i = 0; i < 68; i++) {
    const tick = await nextFrame();
    time += 1000 / 60;
    const start = now();
    pose('walk', Math.max(0, i - 8) * 0.025);
    draw();
    const cpu = now() - start;
    if (i >= 8)
      samples.push({
        tick,
        time,
        cpu,
        eye: viewer.camera.position.toArray(),
        calls: renderer.info.render.calls,
        triangles: renderer.info.render.triangles,
      });
  }
  const end = await nextFrame();
  const frameMs = measure(samples.map(({ tick }, i) => (samples[i + 1]?.tick ?? end) - tick));
  return { samples, frameMs, cpuMs: measure(samples.map((s) => s.cpu)), fps: 1000 / frameMs.mean };
}
window.audit = {
  init,
  stage,
  capture,
  motion,
  finish: () => {
    const stats = {
      memory: { ...renderer.info.memory },
      programs: renderer.info.programs.length,
      errors,
      pointerTypes,
    };
    viewer.dispose();
    return stats;
  },
};
