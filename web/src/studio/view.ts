import * as T from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { Camera } from './bridge';
import { frameScene } from './camera';

function release(root: T.Object3D) {
  root.traverse((node) => {
    if (!(node instanceof T.Mesh || node instanceof T.Line || node instanceof T.Points)) return;
    node.geometry.dispose();
    const materials: T.Material[] = Array.isArray(node.material) ? node.material : [node.material];
    for (const mat of materials) {
      for (const value of Object.values(mat)) {
        if (value instanceof T.Texture) {
          value.dispose();
          value.source.data?.close?.();
        }
      }
      mat.dispose();
    }
  });
}

export async function createView(
  canvas: HTMLCanvasElement,
  data: ArrayBuffer,
  demo: boolean,
  signal: AbortSignal,
) {
  const manager = new T.LoadingManager();
  manager.setURLModifier((url) => {
    if (!url.startsWith('blob:') && !url.startsWith('data:'))
      throw Error('模型含外部资源，请先把资源嵌入 GLB。');
    return url;
  });
  const { scene } = await new GLTFLoader(manager).parseAsync(data, '');
  const { bounds, full, initial } = frameScene(scene, demo);
  const length = bounds.getSize(new T.Vector3()).length();
  const extent = full.getSize(new T.Vector3()).length();
  if (signal.aborted || !Number.isFinite(length) || !Number.isFinite(extent) || !length) {
    release(scene);
    throw Error('找不到有效的三维模型。');
  }
  const center = bounds.getCenter(new T.Vector3());
  const distance = new T.Vector3(...initial.position).distanceTo(new T.Vector3(...initial.target));
  const camera = new T.PerspectiveCamera(
    initial.fov,
    16 / 9,
    Math.min(length / 500, distance / 100),
    Math.max(length * 40, extent * 2 + distance),
  );
  let renderer: T.WebGLRenderer;
  try {
    renderer = new T.WebGLRenderer({ canvas, antialias: true, alpha: true });
  } catch {
    release(scene);
    throw Error('无法初始化 WebGL 2，请检查图形加速后重试。');
  }
  renderer.toneMapping = T.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.07;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.autoUpdate = false;
  renderer.shadowMap.needsUpdate = true;
  renderer.shadowMap.type = T.PCFShadowMap;
  let triangles = 0;
  scene.traverse((obj) => {
    if (obj instanceof T.Mesh) {
      obj.castShadow = true;
      obj.receiveShadow = true;
      triangles +=
        Math.floor(
          (obj.geometry.index?.count ?? obj.geometry.attributes.position?.count ?? 0) / 3,
        ) * (obj instanceof T.InstancedMesh ? obj.count : 1);
    }
  });
  const sun = new T.DirectionalLight(0xffebd6, 2.4);
  sun.position.copy(center).add(new T.Vector3(-0.92, 1, 0.63).multiplyScalar(length));
  sun.target.position.copy(center);
  sun.castShadow = true;
  const side = length * 0.53;
  Object.assign(sun.shadow.camera, {
    near: length * 0.05,
    far: length * 3,
    left: -side,
    right: side,
    top: side,
    bottom: -side,
  });
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.mapSize.setScalar(2048);
  sun.shadow.normalBias = length * 0.0005;
  sun.shadow.radius = 3;
  scene.add(sun, sun.target, new T.HemisphereLight(0xf7fbff, 0xf3dcc2, 1.54));
  const fill = new T.DirectionalLight(0xcdeaff, 0.5);
  fill.position.set(2, 2, 3);
  scene.add(fill);
  const controls = new OrbitControls(camera, canvas);
  controls.minDistance = Math.min(length / 250, distance / 10);
  controls.maxDistance = Math.max(length * 18, distance * 2);
  controls.minPolarAngle = 0.012;
  controls.maxPolarAngle = Math.PI - 0.012;
  // 静态取景仅在相机或尺寸变化时重画。
  const draw = () => renderer.render(scene, camera);
  const resize = () => {
    const { clientWidth: w, clientHeight: h } = canvas;
    if (!w || !h) return;
    const scale = Math.min(window.devicePixelRatio, 2);
    renderer.setSize(w * scale, h * scale, false);
    draw();
  };
  const observer = new ResizeObserver(resize);
  function reset() {
    camera.position.fromArray(initial.position);
    camera.fov = initial.fov;
    camera.updateProjectionMatrix();
    controls.target.fromArray(initial.target);
    controls.update();
  }
  function dispose() {
    observer.disconnect();
    controls.removeEventListener('change', draw);
    controls.dispose();
    sun.shadow.dispose();
    release(scene);
    renderer.dispose();
  }
  try {
    reset();
    resize();
    controls.addEventListener('change', draw);
    observer.observe(canvas);
    signal.addEventListener('abort', dispose, { once: true });
  } catch (err) {
    dispose();
    throw err;
  }
  return {
    triangles,
    reset: () => {
      reset();
      draw();
    },
    pan(active: boolean) {
      controls.mouseButtons.LEFT = active ? T.MOUSE.PAN : T.MOUSE.ROTATE;
      controls.touches.ONE = active ? T.TOUCH.PAN : T.TOUCH.ROTATE;
    },
    setFov(fov: number) {
      camera.fov = fov;
      camera.updateProjectionMatrix();
      draw();
    },
    snapshot(): Camera {
      return {
        position: camera.position.toArray(),
        target: controls.target.toArray(),
        fov: camera.fov,
      };
    },
  };
}

export type View = Awaited<ReturnType<typeof createView>>;
