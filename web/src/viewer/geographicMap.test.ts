import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { GeographicMap } from './geographicMap';
import { tileBounds } from './geography';

vi.mock('./mapTileCache', () => ({ mapTileImage: () => new Promise(() => undefined) }));

const config = {
  latitude: 35,
  longitude: 139,
  origin: [0, -60, 0] as const,
  heading: 28,
  sources: [
    {
      urlTemplate: 'https://tiles.example.org/{z}/{x}/{y}',
      page: 'https://tiles.example.org/',
      attribution: '测试影像',
      minZoom: 0,
      maxZoom: 18,
    },
  ],
};

describe('地图按镜头选择精度', () => {
  it('室内距离能细分到建筑尺度，其他半球被裁掉不会提前停止细分', () => {
    const host = document.createElement('div');
    Object.defineProperty(host, 'clientHeight', { value: 900 });
    const map = new GeographicMap(config, host);
    const camera = new THREE.PerspectiveCamera(50, 1.6, 0.02, 20000000);
    camera.position.set(15, 10, 25);
    camera.lookAt(0, -60, 0);
    map.update(camera, true);
    expect(map.getStats().zoom).toBeGreaterThanOrEqual(17);
    expect(map.getStats().pending).toBeLessThan(300);
    expect(map.group.children.length).toBeLessThanOrEqual(98);
    map.dispose();
    expect(host.querySelector('.viewer__map-credit')).toBeNull();
  });

  it('斜视海岸时将精度留给镜头中的地面', () => {
    const host = document.createElement('div');
    Object.defineProperty(host, 'clientHeight', { value: 697 });
    const map = new GeographicMap(
      {
        ...config,
        latitude: 1.28017,
        longitude: 103.8542,
        heading: 18.45,
        origin: [12.7, -60.257, -12.786],
        sources: [
          { ...config.sources[0]!, minZoom: 12, maxZoom: 20, bounds: [103.78, 1.22, 103.93, 1.38] },
          { ...config.sources[0]!, maxZoom: 13 },
        ],
      },
      host,
    );
    const camera = new THREE.PerspectiveCamera(50, 1140 / 697, 0.02, 20000000);
    camera.position.set(68, -9, 196);
    camera.lookAt(22, -60, 115);
    map.update(camera, true);
    map.group.updateMatrixWorld(true);
    const ray = new THREE.Raycaster();
    for (const y of [-0.6, -0.2, 0.1]) {
      ray.setFromCamera(new THREE.Vector2(0.22, y), camera);
      expect(ray.intersectObjects(map.group.children)[0]?.object.name).toMatch(/^map:20\//);
    }
    expect(map.group.children.length).toBeLessThanOrEqual(98);
    map.dispose();
  });

  it.each([
    { density: 1, supersampled: true, probe: [0.51, -0.67], level: 19, budget: 128 },
    { density: 1, supersampled: false, probe: [0.789, -0.23], level: 18, budget: 96 },
    { density: 2, supersampled: false, probe: [0.789, -0.23], level: 18, budget: 96 },
  ])(
    'resolves the visible garden paths at density $density within the $budget-tile budget',
    ({ density, supersampled, probe, level, budget }) => {
      const host = document.createElement('div');
      Object.defineProperty(host, 'clientHeight', { value: 1017 });
      const map = new GeographicMap(
        {
          ...config,
          latitude: 1.28017,
          longitude: 103.8542,
          heading: 18.45,
          origin: [12.7, -60.257, -12.786],
          sources: [
            {
              ...config.sources[0]!,
              minZoom: 12,
              maxZoom: 20,
              bounds: [103.78, 1.22, 103.93, 1.38],
            },
            { ...config.sources[0]!, maxZoom: 13 },
          ],
        },
        host,
        undefined,
        host,
        { pixelRatio: density, anisotropy: 4 },
      );
      try {
        const camera = new THREE.PerspectiveCamera(50, 1920 / 1017, 0.02, 20000000);
        camera.position.set(-567, 137.53, 631.59);
        camera.lookAt(-662.52, 115.88, 676.66);
        map.update(camera, true, supersampled);
        map.group.updateMatrixWorld(true);
        const ray = new THREE.Raycaster();
        ray.setFromCamera(new THREE.Vector2(...probe), camera);
        expect(ray.intersectObjects(map.group.children)[0]?.object.name).toMatch(
          new RegExp(`^map:${level}/`),
        );
        expect(map.getStats().tiles).toBeLessThanOrEqual(budget);
      } finally {
        map.dispose();
      }
    },
  );

  it.each([
    { width: 1920, height: 1017, minimumTiles: 97 },
    { width: 3840, height: 2097, minimumTiles: 116 },
  ])(
    'uses available terrain detail in a $width px oblique view',
    ({ width, height, minimumTiles }) => {
      const host = document.createElement('div');
      Object.defineProperty(host, 'clientHeight', { value: height });
      const map = new GeographicMap(
        { ...config, sources: [{ ...config.sources[0]!, maxZoom: 20 }] },
        host,
      );
      try {
        const camera = new THREE.PerspectiveCamera(50, width / height, 0.02, 20000000);
        camera.position.copy(map.reference.point(config.longitude, config.latitude, 210));
        camera.lookAt(map.reference.point(config.longitude + 0.009, config.latitude, 0));
        const tileCount = () =>
          map.group.children.filter((mesh) => mesh.name.startsWith('map:')).length;
        map.update(camera, true);
        const native = tileCount();
        expect(native).toBeLessThanOrEqual(96);
        map.update(camera, true, true);
        expect(tileCount()).toBeGreaterThanOrEqual(minimumTiles);
        expect(tileCount()).toBeLessThanOrEqual(128);
        map.update(camera, true);
        expect(tileCount()).toBe(native);
        camera.position.copy(map.reference.point(config.longitude, config.latitude, 2));
        map.update(camera, true, true);
        expect(tileCount()).toBeLessThanOrEqual(96);
      } finally {
        map.dispose();
      }
    },
  );

  it.each([1.3, 60])('在纬度 %d 的低空保留地平线内地面，剔除远处被地球遮挡的瓦片', (latitude) => {
    const host = document.createElement('div');
    Object.defineProperty(host, 'clientHeight', { value: 800 });
    const longitude = 103.85;
    const map = new GeographicMap({ ...config, longitude, latitude, heading: 0 }, host);
    try {
      const camera = new THREE.PerspectiveCamera(50, 1.8, 0.02, 20_000_000);
      camera.position.copy(map.reference.point(longitude, latitude, 12));
      camera.lookAt(map.reference.point(longitude, latitude + 0.03));
      map.update(camera, true);
      const bounds = map.group.children.flatMap((mesh) => {
        const parts = /^map:(\d+)\/(\d+)\/(\d+)$/.exec(mesh.name);
        return parts
          ? [tileBounds({ z: Number(parts[1]), x: Number(parts[2]), y: Number(parts[3]) })]
          : [];
      });
      const covers = (lat: number) =>
        bounds.some(
          ([west, south, east, north]) =>
            west <= longitude && longitude <= east && south <= lat && lat <= north,
        );
      expect(covers(latitude + 0.03)).toBe(true);
      expect(covers(latitude + 1.5)).toBe(false);
    } finally {
      map.dispose();
    }
  });

  it('在两次定时更新之间转向时，新露出的地面仍有瓦片', () => {
    const time = vi.spyOn(performance, 'now').mockReturnValue(1000);
    const host = document.createElement('div');
    Object.defineProperty(host, 'clientHeight', { value: 747 });
    const map = new GeographicMap(config, host);
    try {
      const camera = new THREE.PerspectiveCamera(50, 1.86, 0.02, 20000000);
      camera.position.set(0, 300, 0);
      camera.lookAt(0, -60, -900);
      map.update(camera, true);

      time.mockReturnValue(1040);
      camera.lookAt(900, -60, 0);
      map.update(camera);
      map.group.updateMatrixWorld(true);
      const ray = new THREE.Raycaster();
      const visibleSurface = () =>
        [-0.95, 0, 0.95].map((x) => {
          ray.setFromCamera(new THREE.Vector2(x, -0.2), camera);
          return ray.intersectObjects(map.group.children)[0]?.object.name;
        });
      const duringTurn = visibleSurface();
      map.update(camera, true);
      map.group.updateMatrixWorld(true);
      const settled = visibleSurface();
      expect(settled.every((name) => name?.startsWith('map:'))).toBe(true);
      expect(duringTurn).toEqual(settled);
    } finally {
      time.mockRestore();
      map.dispose();
    }
  });

  it('地球尺度会降低精度，地图来源署名是安全的链接和纯文本', () => {
    const host = document.createElement('div');
    Object.defineProperty(host, 'clientHeight', { value: 900 });
    const map = new GeographicMap(config, host);
    const camera = new THREE.PerspectiveCamera(50, 1.6, 0.02, 100000000);
    camera.position.set(0, 20000000, 10000000);
    camera.lookAt(map.reference.center);
    map.update(camera, true);
    expect(map.getStats().zoom).toBeLessThan(7);
    expect(host.querySelector('a')?.textContent).toBe('测试影像');
    expect(host.querySelector('a')?.rel).toBe('noopener noreferrer');
    map.dispose();
  });

  it('局部高清源不让其他半球请求超出全球来源上限的瓦片', () => {
    const host = document.createElement('div');
    Object.defineProperty(host, 'clientHeight', { value: 900 });
    const map = new GeographicMap(
      {
        ...config,
        sources: [
          { ...config.sources[0]!, minZoom: 12, bounds: [-123, 36, -121, 38] },
          { ...config.sources[0]!, maxZoom: 5 },
        ],
      },
      host,
    );
    const camera = new THREE.PerspectiveCamera(50, 1.6, 0.02, 20000000);
    camera.position.set(15, 10, 25);
    camera.lookAt(0, -60, 0);
    map.update(camera, true);
    expect(map.getStats().zoom).toBeLessThanOrEqual(5);
    map.dispose();
  });
});
