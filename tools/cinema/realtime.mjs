// 固定版本的空间增量。先在预览里核对，绝不以旧版本覆盖后续编辑。
const baselines = {
  'chronoai-lobby': 347,
  'chronoai-office': 4,
  'flower-town': 12,
  'marina-bay': 4,
};
const amber = [1, 0.47, 0.19];
const blue = [0.23, 0.57, 1];
const lamp = (position, intensity, color, range) => ({
  kind: 'point',
  position,
  intensity,
  color,
  range,
});
const area = (position, target, width, height, intensity, color) => ({
  kind: 'rectangle',
  position,
  target,
  width,
  height,
  intensity,
  color,
});

function lighting(id) {
  if (id === 'flower-town')
    return [
      area([3.7, 2.4, 4.85], [1.3, 1, 2.6], 2.4, 1.8, 9, blue),
      area([4.2, 2.03, 1.93], [4.31, 1.09, 1.47], 0.72, 0.72, 49, amber),
      lamp([3.88, 1.91, 1.59], 4, amber, 1.6),
      lamp([1.98, 2.08, 3.57], 6, amber, 2.35),
      lamp([4.46, 2.18, 3.81], 4, amber, 2.13),
      area([5.8, 2.3, 2.24], [3.4, 1.1, 2.73], 1.5, 1, 14, blue),
      lamp([4.85, 2.35, 1.03], 3.1, [1, 0.66, 0.35], 1.65),
      lamp([2, 2.12, 6.2], 4, amber, 2.54),
      lamp([4.28, 2.12, 6.2], 4, amber, 2.54),
    ];
  const table = [
    area([4.38, 2.72, 10.94], [4.21, 0.76, 11.24], 2.77, 0.85, 19, [1, 0.64, 0.32]),
    area([7.7, 2.41, 14.45], [4, 0.85, 10.7], 2.15, 1.5, 24, blue),
    area([2.22, 2.34, 11.58], [1.1, 1.53, 11.4], 1.8, 0.87, 7.1, amber),
    lamp([3.22, 2.11, 13.73], 5.1, [1, 0.65, 0.32], 2.85),
    area([6.3, 2.52, 8.4], [4.1, 0.64, 11.5], 1.6, 1.8, 7, blue),
  ];
  const lobby = [
    area([6.54, 2.64, 5.97], [6.23, 1, 4.51], 1.36, 1.42, 15, amber),
    area([4.32, 1.75, 1.64], [4.1, 1, 7.8], 2.32, 1.29, 12, blue),
    lamp([7.28, 2.41, 4.25], 6.7, [1, 0.72, 0.45], 2.25),
    lamp([2.31, 2.33, 6.8], 6.6, [1, 0.66, 0.31], 4.5),
    lamp([6.65, 2.41, 6.8], 4.4, [1, 0.66, 0.31], 3),
  ];
  return [...table, ...lobby];
}

function lit(shape) {
  const m = shape?.material;
  if (m?.texture && !m.unlit) m.shading = 'albedo';
  shape?.children?.forEach(lit);
}

export function realtime(snapshot, assets, reference) {
  const id = snapshot.spaceId;
  if (!Object.hasOwn(baselines, id) || snapshot.seq !== baselines[id])
    throw Error('需要重新核对修订 ' + id);
  const shop = id === 'flower-town',
    office = id === 'chronoai-office',
    bay = id === 'marina-bay';
  const changes = [];
  function texture(name) {
    const hash = assets[name];
    if (!/^[0-9a-f]{64}$/.test(hash)) throw Error('缺少资源 ' + name);
    return hash;
  }
  const envKey = bay
    ? 'bay.environment'
    : shop
      ? 'cinema-window'
      : office
        ? 'rb.cinema-window'
        : 'rb.window-daylight';
  for (const { body } of snapshot.entities) {
    const next = structuredClone(body);
    if (next.entityId === envKey) {
      const env = next.props.environment;
      if (bay) {
        const sky = texture('sunset');
        env.sky = {
          texture: sky,
          yaw: 76,
          airHalfDistance: 16300,
          daylight: {
            azimuth: 42,
            elevation: 4.7,
            directFraction: 0.12,
            skyColor: [0.66, 0.81, 1.17],
            sunColor: [1, 0.49, 0.22],
          },
        };
        next.textures = [...new Set([...next.textures, sky])];
      } else {
        env.roomProbe.lamps = lighting(id);
        env.roomProbe.intensity = shop ? 0.38 : office ? 0.35 : 0.4;
        if (!office) {
          const sky = texture('sunset');
          env.sky = { texture: sky, yaw: -32 };
          next.textures = [sky, env.roomProbe.texture];
        }
      }
    } else if (bay && next.entityId === 'bay.city-surroundings') {
      const city = next.props.externalContent;
      const source = reference.entities.find((e) => e.id === next.entityId).body.props
        .externalContent;
      for (const field of ['waterLayer', 'waterReflection', 'waterSample', 'rippleWindFrom'])
        city[field] = structuredClone(source[field]);
      city.extrusion.color = '#465364';
    } else if (next.entityId === (shop ? 'floor' : 'rb.floor')) {
      const m = next.shape.material;
      for (const field of shop ? ['texture', 'normalMap', 'roughnessMap'] : ['texture']) {
        const old = m[field];
        m[field] = texture(id + '-' + field);
        if (next.textures) next.textures = next.textures.map((h) => (h === old ? m[field] : h));
      }
      if (shop) delete m.tile;
      m.shading = 'albedo';
      m.tint = shop ? [216, 192, 167] : office ? [188, 186, 184] : [153, 145, 136];
      m.roughness = shop ? 0.7 : office ? 0.6 : 0.52;
    } else if (office && next.layer === 'rebuilt' && next.shape) lit(next.shape);
    if (JSON.stringify(next) !== JSON.stringify(body)) changes.push(next);
  }
  if (
    !changes.some((b) => b.entityId === envKey) ||
    (!bay && !changes.some((b) => b.entityId === (shop ? 'floor' : 'rb.floor')))
  )
    throw Error('缺少环境或地面');
  const styles = snapshot.styles?.map((style) =>
    style.id === 'cinema'
      ? {
          ...style,
          look: {
            ...style.look,
            tint: shop ? [111, 103, 99] : office ? [139, 140, 147] : [106, 108, 119],
          },
        }
      : style,
  );
  return { changes, styles };
}
