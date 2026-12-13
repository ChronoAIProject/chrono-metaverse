type Point = [number, number, number];
export type CameraPose = { kind: 'pose'; eye: Point; target: Point };

function isPoint(value: unknown): value is Point {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((v) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 1e8)
  );
}

/** 校验场景作者或预览链接给出的米制机位。 */
export function readCameraPose(value: unknown): CameraPose | null {
  if (typeof value !== 'object' || value === null || !('eye' in value) || !('target' in value))
    return null;
  const { eye, target } = value;
  if (!isPoint(eye) || !isPoint(target)) return null;
  if (Math.hypot(eye[0] - target[0], eye[1] - target[1], eye[2] - target[2]) < 0.1) return null;
  return { kind: 'pose', eye, target };
}
