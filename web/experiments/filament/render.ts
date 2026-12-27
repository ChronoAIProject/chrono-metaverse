import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { createLights } from '../../src/viewer/lighting';
import type { SkyDaylight } from '../../src/core/environment';

export type Point = [number, number, number];
export type Shot = { eye: Point; target: Point };
type Model = { file: string; anchor: Point };
const fov = 43,
  near = 0.05,
  far = 95;
export const width = 1280,
  height = 720;

export const shots: Shot[] = [
  { eye: [-4.6, 1.64, 11.8], target: [2.3, 1.34, 19] },
  { eye: [-4.9, 1.29, 11.7], target: [-3.38, 0.9, 13.46] },
  { eye: [-2.45, 1.68, 17], target: [4.1, 1.39, 20.65] },
];

// 从雨棚走到庭院，一边前进一边转向玻璃门。
export function walk(t: number): Shot {
  return {
    eye: [-4.45 + 2.5 * t, 1.68, 11.8 + 6.5 * t],
    target: [2.5 + 2 * t, 1.39, 19.45 + 1.5 * t],
  };
}

async function fetchFile(file: string) {
  const response = await fetch(file);
  if (!response.ok) throw new Error(file + ' 加载失败');
  return response;
}

export async function loadScene() {
  const { models, sky }: { models: Model[]; sky: { daylight: SkyDaylight; yaw: number } } = await (
    await fetchFile('scene.json')
  ).json();
  const lights = createLights('daylight', sky.daylight, sky.yaw);
  const origin = new THREE.Vector3(...models[0]!.anchor);
  const parts = await Promise.all(
    models.map(async ({ file, anchor }) => ({
      bytes: await (await fetchFile(file)).arrayBuffer(),
      offset: new THREE.Vector3(...anchor).sub(origin),
    })),
  );
  return {
    parts,
    sun: lights.find((l) => l instanceof THREE.DirectionalLight)!,
    sky: lights.find((l) => l instanceof THREE.LightProbe)!,
  };
}
type Assets = Awaited<ReturnType<typeof loadScene>>;

export async function threeView(canvas: HTMLCanvasElement, assets: Assets) {
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    logarithmicDepthBuffer: true,
  });
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.setClearColor(0xdeddda);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(fov, width / height, near, far);
  const sun = assets.sun.clone();
  sun.position.multiplyScalar(2);
  sun.target.position.set(0, 0, 10);
  sun.position.add(sun.target.position);
  scene.add(sun.target);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, {
    left: -30,
    right: 30,
    top: 30,
    bottom: -30,
    near: 1,
    far: 82,
  });
  sun.shadow.normalBias = 0.015;
  scene.add(sun, assets.sky);
  const loader = new GLTFLoader();
  for (const { bytes, offset } of assets.parts) {
    const model = (await loader.parseAsync(bytes, '')).scene;
    model.position.copy(offset);
    model.traverse((mesh) => {
      mesh.castShadow = mesh.receiveShadow = true;
    });
    scene.add(model);
  }
  return {
    renderer,
    scene,
    camera,
    draw({ eye, target }: Shot) {
      camera.position.set(...eye);
      camera.lookAt(...target);
      renderer.render(scene, camera);
      return true;
    },
  };
}

export async function filamentView(canvas: HTMLCanvasElement, assets: Assets) {
  const script = document.createElement('script');
  script.src = '/filament.js';
  await new Promise<void>((resolve, reject) => {
    script.onload = () => Filament.init([], resolve);
    script.onerror = () => reject(new Error('Filament 脚本加载失败'));
    document.head.append(script);
  });
  const F = Filament;
  const engine = F.Engine.create(canvas);
  const renderer = engine.createRenderer();
  const scene = engine.createScene();
  const view = engine.createView();
  const swap = engine.createSwapChain();
  const camera = engine.createCamera(engine.getEntityManager().create());
  camera.setProjectionFov(fov, width / height, near, far, F.Camera$Fov.VERTICAL);
  camera.setExposureDirect(1);
  renderer.setClearOptions({ clear: true, clearColor: [0.78, 0.85, 0.894, 1] });
  view.setViewport([0, 0, width, height]);
  view.setCamera(camera);
  view.setScene(scene);
  view.setAntiAliasing(F.View$AntiAliasing.NONE);
  view.setColorGrading(
    F.ColorGrading.Builder().toneMapping(F.ColorGrading$ToneMapping.ACES_LEGACY).build(engine),
  );
  const sun = engine.getEntityManager().create();
  F.LightManager.Builder(F.LightManager$Type.DIRECTIONAL)
    .color(assets.sun.color.toArray())
    .intensity(assets.sun.intensity)
    .direction(assets.sun.position.clone().normalize().negate().toArray())
    .castShadows(true)
    .shadowOptions({ mapSize: 2048, shadowFar: 38 })
    .build(engine, sun);
  scene.addEntity(sun);

  // Three 的实球谐是辐亮度。Filament 需要把余弦卷积、基函数系数和 1/π 预乘进去。
  const scale = [
    0.282095, 0.325735, 0.325735, 0.325735, 0.273137, 0.273137, 0.078848, 0.273137, 0.136569,
  ];
  const sh = assets.sky.sh.coefficients.flatMap((v, i) =>
    v.clone().multiplyScalar(scale[i]!).toArray(),
  );
  scene.setIndirectLight(
    F.IndirectLight.Builder().irradianceSh(3, sh).intensity(assets.sky.intensity).build(engine),
  );

  const loader = engine.createAssetLoader();
  const tm = engine.getTransformManager();
  const rm = engine.getRenderableManager();
  for (const { bytes, offset } of assets.parts) {
    const asset = loader.createAsset(new Uint8Array(bytes));
    await new Promise<void>((resolve) => asset.loadResources(resolve, () => null, null, 1));
    const node = tm.getInstance(asset.getRoot());
    tm.setTransform(node, new THREE.Matrix4().makeTranslation(offset).toArray());
    for (const entity of asset.getRenderableEntities()) {
      const instance = rm.getInstance(entity);
      rm.setCastShadows(instance, true);
      rm.setReceiveShadows(instance, true);
    }
    scene.addEntities(asset.getEntities());
    asset.releaseSourceData();
  }
  return {
    configure(ao: boolean, taa: boolean) {
      view.setAmbientOcclusionOptions({
        enabled: ao,
        radius: 0.35,
        quality: F.View$QualityLevel.HIGH,
      });
      view.setMultiSampleAntiAliasingOptions({ enabled: !taa, sampleCount: 4 });
      view.setTemporalAntiAliasingOptions({ enabled: taa });
    },
    draw({ eye, target }: Shot) {
      camera.lookAt(eye, target, [0, 1, 0]);
      const drawn = renderer.beginFrame(swap);
      if (drawn) {
        renderer.renderView(view);
        renderer.endFrame();
      }
      engine.execute();
      return drawn;
    },
  };
}
