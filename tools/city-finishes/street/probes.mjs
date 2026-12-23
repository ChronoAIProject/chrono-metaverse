// 只从前版场景采集临街反射，不读取外部文件或改写前版。
export function probeViews(base, config) {
  const e = base.entities.find((r) => r.id === config.entity).body;
  const { min, max } = e.bounds,
    yaw = (e.transform.yaw * Math.PI) / 180;
  const c = Math.cos(yaw),
    s = Math.sin(yaw);
  const views = {};
  for (const [i, [x, z]] of config.probes.stations.entries()) {
    const eye = [
      (min[0] + max[0]) / 2 + c * (x + 1.05) + s * z,
      min[1] + config.probes.eyeHeight,
      (min[2] + max[2]) / 2 - s * (x + 1.05) + c * z,
    ];
    for (const angle of [-60, 0, 60]) {
      const radians = (angle * Math.PI) / 180;
      views['probe' + i + '_' + angle] = [
        eye,
        [eye[0] + 15 * Math.cos(radians), eye[1], eye[2] - 15 * Math.sin(radians)],
      ];
    }
  }
  return views;
}
