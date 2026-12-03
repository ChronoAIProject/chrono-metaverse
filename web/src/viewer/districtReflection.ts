import * as THREE from 'three';

/** Mean radiance below the horizon across the district's authored window probes. */
export function sampleDistrictReflection(
  image: HTMLImageElement,
  buildings: number,
  radianceScale: number,
  result: THREE.Vector4,
) {
  // Each building has three full panoramas side by side. A texture row starts at the nadir.
  const rowHeight = image.height / buildings;
  const stride = image.width / 3;
  const sites = Math.min(buildings, 32);
  const bands = Math.min(8, Math.floor(rowHeight / 2));
  const bearings = Math.min(16, stride - 2);
  const canvas = document.createElement('canvas');
  canvas.width = 3 * bearings;
  canvas.height = sites * bands;
  const context = canvas.getContext('2d');
  if (!context) return;
  // Average in linear light. Nearest sampling also keeps the adjacent buildings out of the patch.
  context.imageSmoothingEnabled = false;
  for (let site = 0; site < sites; site++) {
    const row = Math.floor(((site + 0.5) * buildings) / sites);
    for (let level = 0; level < 3; level++) {
      context.drawImage(
        image,
        level * stride + 1,
        row * rowHeight,
        stride - 2,
        rowHeight / 2,
        level * bearings,
        site * bands,
        bearings,
        bands,
      );
    }
  }
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  const sample = new THREE.Color();
  const sum = new THREE.Color(0, 0, 0);
  let total = 0;
  for (let y = 0; y < canvas.height; y++) {
    const weight = Math.sin((Math.PI * ((y % bands) + 0.5)) / (2 * bands));
    for (let x = 0; x < canvas.width; x++) {
      const i = (y * canvas.width + x) * 4;
      sample.setRGB(data[i]! / 255, data[i + 1]! / 255, data[i + 2]! / 255, THREE.SRGBColorSpace);
      sum.add(sample.multiplyScalar(weight));
      total += weight;
    }
  }
  sum.multiplyScalar(radianceScale / total);
  // Join the horizon over one angular texel of the supplied panoramas.
  result.set(sum.r, sum.g, sum.b, 1 / Math.sin(Math.PI / rowHeight));
}
