// 基于本次固定的四份快照生成增量。纯数据变换，不访问线上服务。
const warm = [1, 0.625, 0.36];
const cool = [0.53, 0.78, 1];
const rectangle = (position, target, width, height, intensity, color) => ({
  kind: "rectangle",
  position,
  target,
  width,
  height,
  intensity,
  color,
});
const camera = (eye, target) => ({ eye, target });

function interior(shop, sky, texture) {
  const lamps = shop
    ? [
        rectangle([3, 1.72, 4.95], [3.8, 1, 1.25], 3.8, 2.1, 1.23, cool),
        rectangle([2, 1.75, 3.6], [2, 0.7, 3.6], 0.36, 0.36, 19, warm),
        rectangle([4.2, 1.75, 2], [4.56, 1.1, 1.35], 0.38, 0.38, 16, warm),
        rectangle(
          [5, 3.04, 1.4],
          [5, 1.25, 0.48],
          0.18,
          0.18,
          38,
          [1, 0.76, 0.47],
        ),
      ]
    : [
        rectangle([4.7, 1.8, 15.03], [4, 0.8, 7.2], 5.2, 2.45, 1.55, cool),
        rectangle([4.35, 2.86, 10.9], [4.2, 0.75, 11], 3.4, 0.35, 4, warm),
        rectangle([5.9, 2.75, 5.5], [6.2, 0.94, 5.6], 0.5, 2.8, 4.75, warm),
        rectangle([2.25, 2.64, 8], [4, 1, 6], 0.7, 2, 1.55, cool),
      ];
  // 用与原生环境相同的微小标记承载灯光数据，位于室内地面厚度内。
  const y = shop ? 0.051 : -0.04;
  return {
    entityId: shop ? "cinema-window" : "rb.cinema-window",
    layer: shop ? "ext" : "rebuilt",
    ...(shop ? { regionId: "shop" } : {}),
    kind: "structure",
    label: "室内暮光",
    shape: {
      type: "box",
      size: [0.01, 0.01, 0.01],
      transform: { position: [3.2, y, 3.2] },
    },
    bounds: { min: [3.195, y, 3.195], max: [3.205, y + 0.01, 3.205] },
    textures: [sky, texture],
    props: {
      background: true,
      entryCamera: shop
        ? camera([2.41, 1.48, 4.76], [4.17, 1.34, 1.83])
        : camera([3.18, 1.31, 8.36], [6.1, 0.97, 4.6]),
      environment: {
        version: 1,
        sky: { texture: sky, yaw: 0 },
        roomProbe: { texture, intensity: shop ? 0.69 : 0.48, lamps },
      },
    },
  };
}

export function grade(id, snapshot, uploads) {
  const entity = (key) =>
    structuredClone(snapshot.entities.find((e) => e.id === key).body);
  const sky = uploads?.sky.assetHash;
  if (id === "chronoai-office" || id === "flower-town") {
    const shop = id === "flower-town";
    const room = interior(shop, sky, uploads[id + "-probe"].assetHash);
    const floor = entity(shop ? "floor" : "rb.floor");
    if (!shop) {
      const original = floor.shape.material.texture;
      floor.shape.material.texture = uploads.floor.assetHash;
      floor.textures = floor.textures.map((hash) =>
        hash === original ? uploads.floor.assetHash : hash,
      );
    }
    floor.shape.material.roughness = shop ? 0.77 : 0.52;
    floor.shape.material.tint = shop ? [230, 214, 194] : [224, 224, 220];
    return [room, floor];
  }
  if (id === "chronoai-lobby") {
    const room = entity("rb.window-daylight");
    room.props.entryCamera = camera([7.67, 1.38, 7.91], [4.05, 1, 11.15]);
    const probe = room.props.environment.roomProbe;
    probe.intensity = 1.12;
    for (const lamp of probe.lamps) {
      const window = lamp.width > 2;
      lamp.color = window ? cool : [1, 0.725, 0.47];
      lamp.intensity = Math.min(
        96,
        lamp.intensity *
          (window ? 2.65 : lamp.kind === "rectangle" ? 1.23 : 0.81),
      );
    }
    return [room];
  }
  if (id === "marina-bay") {
    const bay = entity("bay.environment");
    bay.props.entryCamera = camera([-1075, 114, 1150], [46, 5, 315]);
    const env = bay.props.environment;
    env.map.surfaceDetail = "urban";
    env.daylightToneMapping = "agx";
    env.sky = {
      texture: sky,
      yaw: 0,
      airHalfDistance: 10200,
      daylight: {
        azimuth: 32,
        elevation: 12,
        directFraction: 0.35,
        skyColor: [0.74, 0.92, 1.26],
        sunColor: [1, 0.72, 0.46],
      },
    };
    bay.textures = [...new Set([...bay.textures, sky])];
    return [bay];
  }
  throw Error("未知基础空间");
}
