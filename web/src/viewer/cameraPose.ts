import type { CameraAction } from '../workspace/viewerActions';

import { readCameraPose, type CameraPose } from '../core/cameraPose';
export { readCameraPose, type CameraPose } from '../core/cameraPose';
export type ViewCameraAction = CameraAction | CameraPose;

/** 预览链接中的六个米制场景坐标，依次为相机位置与观察点。 */
export function previewPose(search: string): CameraPose | null {
  const raw = new URLSearchParams(search).get('camera');
  if (!raw || raw.length > 192) return null;
  const values = raw.split(',');
  if (values.length !== 6 || values.some((part) => !part.trim())) return null;
  const coords = values.map(Number);
  return readCameraPose({ eye: coords.slice(0, 3), target: coords.slice(3) });
}
