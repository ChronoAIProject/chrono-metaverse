import { TextureLoader } from 'three';
import { loadScene, selectViewForStyle, IDENTITY_PLACEMENT } from '../../../web/src/core/scene';
import { SceneView } from '../../../web/src/viewer/sceneView';
import poses from './views.json';
import labels from './labels.json';

const status = document.querySelector('output'),
  host = document.querySelector('main'),
  menu = document.querySelector('select');
const local = window.fetch.bind(window);
async function start() {
  const [input, tiles, response] = await Promise.all([
    local('./inputs.json').then((r) => r.json()),
    local('./tiles.json').then((r) => r.json()),
    local('../candidate.json').then((r) => r.arrayBuffer()),
  ]);
  const hex = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', response)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');
  if (hex !== input.source) throw Error('场景已更新，请重新生成预览');
  const snap = JSON.parse(new TextDecoder().decode(response));
  // 仅在本地预览页面回放白名单中录制的外部响应。没有命中时沿用项目的图源回退逻辑。
  async function tile(url, signal) {
    const item = tiles[url];
    if (!item || item.status !== 200) return new Response(null, { status: item?.status || 404 });
    const r = await local(item.path, { signal });
    if (!r.ok) return r;
    return new Response(r.body, {
      headers: { 'Content-Type': item.type || 'application/octet-stream' },
    });
  }
  window.fetch = (req, opts) => {
    const url = new URL(req instanceof Request ? req.url : req, location.href);
    if (url.protocol === 'https:') return tile(url.href, opts?.signal);
    return local(req, opts);
  };
  const scene = await loadScene(
    {
      external: (spaceId, seq, resource, signal) =>
        spaceId === snap.spaceId
          ? tile(input.proxy + '?' + new URLSearchParams({ seq, ...resource }), signal)
          : Promise.resolve(new Response(null, { status: 404 })),
    },
    snap,
  );
  const style = scene.styles.find((s) => s.id === scene.defaultStyleId);
  const view = selectViewForStyle(scene, style, 'extended');
  // 离线查看不请求第三方直播和图标。只裁剪展示副本，保留原始快照及文字署名。
  for (const e of view.entities) {
    const sources = e.props?.environment?.map?.sources;
    if (sources) for (const source of sources) delete source.logo;
    if (e.props?.liveScreen) delete e.props.liveScreen;
  }
  const content = {
    mode: view.mode,
    members: [
      { spaceId: scene.spaceId, view, placement: IDENTITY_PLACEMENT, external: scene.external },
    ],
    links: [],
  };
  const total = view.entities.filter((e) => e.assetHash).length;
  const viewer = new SceneView(host, {
    providerCreditsHost: document.querySelector('#sources'),
    loadTexture: (hash) => new TextureLoader().loadAsync(input.files[hash]),
    async loadModel(hash) {
      const file = await local(input.files[hash]);
      if (!file.ok) throw Error('读取模型失败 ' + hash);
      return file.arrayBuffer();
    },
  });
  for (const [key, name] of Object.entries(labels)) menu.add(new Option(name, key));
  const selected = location.hash.slice(1);
  if (Object.hasOwn(poses, selected)) menu.value = selected;
  await viewer.setContent(content);
  const canvas = host.querySelector('canvas');
  const move = () => {
    const key = menu.value,
      [eye, target] = poses[key];
    // 短观察距离让拖动围绕行人附近转向，远景保留原轨道距离。
    const near = ['arcade', 'shop', 'avenue', 'reverse', 'quay', 'terrace'].includes(key);
    const delta = target.map((n, i) => n - eye[i]);
    const point = near ? eye.map((n, i) => n + (delta[i] * 1.8) / Math.hypot(...delta)) : target;
    viewer.applyCamera({ kind: 'pose', eye, target: point }, content);
    viewer.fit();
    history.replaceState(null, '', '#' + key);
    canvas.focus({ preventScroll: true });
  };
  move();
  menu.onchange = move;
  document.querySelector('#reset').onclick = move;
  for (const button of document.querySelectorAll('[data-step]')) {
    button.onclick = () => {
      viewer.stepCamera(button.dataset.step);
      canvas.focus({ preventScroll: true });
    };
  }
  const load = document.createElement('progress');
  load.max = total;
  const label = document.createTextNode('');
  status.replaceChildren(label, load);
  const ready = () => {
    const d = host.dataset;
    load.value = Number(d.modelsLoaded || 0);
    label.data = '载入浮尔顿路　' + load.value + ' / ' + total;
    if (+d.modelsFailed > 0) {
      status.textContent = '有模型未能加载，请重新打开页面。';
      observer.disconnect();
    } else if (load.value === total && d.texturesPending === '0' && d.sky === 'ready') {
      status.hidden = true;
      observer.disconnect();
    }
  };
  const observer = new MutationObserver(ready);
  observer.observe(host, { attributes: true });
  ready();
  window.addEventListener('resize', () => viewer.fit());
}
start().catch((e) => {
  status.textContent = '无法打开场景。' + e.message;
  console.error(e);
});
