"""Bake low cloud contrast into the display panorama and its two reflection maps."""
import argparse
import hashlib
from importlib import import_module
import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter1d

clouds = import_module("bake-cloudy-morning")
SCENE = Path(__file__).resolve().parents[1]
PRIOR = SCENE / "references/waterfront-before-low-clouds.json"
WIDTH, HEIGHT = 4096, 2048
SOURCE_AZIMUTH = 34.2568


def cloud_gain(hdr, target_azimuth):
    # Low-sky luminance detail from the CC0 Kloofendal 48d Partly Cloudy (Pure Sky) capture.
    if hashlib.md5(hdr.read_bytes()).hexdigest() != "816340c969d2e60d659051d13ac3c4dc":
        raise ValueError("Expected Poly Haven's 4K Kloofendal 48d HDR")
    start, stop = 800, 1040
    raw = subprocess.check_output([
        "ffmpeg", "-v", "error", "-i", str(hdr), "-vf", f"crop={WIDTH}:{stop-start}:0:{start}",
        "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "gbrpf32le", "pipe:1",
    ])
    rgb = np.frombuffer(raw, "<f4").reshape(3, stop - start, WIDTH)[[2, 0, 1]]
    luminance = np.einsum("chw,c->hw", rgb, clouds.LUMA.astype("f4"))
    log_luminance = np.log2(np.maximum(luminance, .0001))
    log_luminance = np.roll(log_luminance, round((target_azimuth - SOURCE_AZIMUTH) * WIDTH / 360), axis=1)
    def blur(degrees):
        return gaussian_filter1d(log_luminance, degrees * WIDTH / 360, axis=1, mode="wrap")

    altitude = 90 - (np.arange(start, stop) + .5) * 180 / HEIGHT
    weight = clouds.smooth_step((altitude - .45) / 1.8) * (1 - clouds.smooth_step((altitude - 6.5) / 5))
    detail = np.clip(blur(.22) - blur(4), -1.2, 1.2) * weight[:, None]
    # The 0.30 gain fits the median horizontal contrast error of registered daylight views.
    field = np.zeros((HEIGHT, WIDTH), dtype="f4")
    field[start:stop] = np.exp2(.30 * detail.astype("f4")) - 1
    return field


def linear(image):
    srgb = np.asarray(image, dtype="f4") / 255
    return np.where(srgb <= .04045, srgb / 12.92, ((srgb + .055) / 1.055) ** 2.4)


def encoded(image):
    srgb = np.where(image <= .0031308, 12.92 * image, 1.055 * np.maximum(image, 0) ** (1 / 2.4) - .055)
    return Image.fromarray(np.rint(255 * np.clip(srgb, 0, 1)).astype("u1"))


def bake(hdr, assets, output):
    sky = json.loads(PRIOR.read_text())
    gain = cloud_gain(hdr, sky["daylight"]["azimuth"])
    output.mkdir(parents=True, exist_ok=True)

    def source(digest, suffix):
        p = assets / (digest + suffix)
        if not p.is_file():
            p = assets / digest
        if hashlib.sha256(p.read_bytes()).hexdigest() != digest:
            raise ValueError(f"Input texture does not match {digest}")
        return p

    with TemporaryDirectory(dir=output) as temp:
        stage = Path(temp)
        original = source(sky["texture"], ".jpeg")
        visible = Image.open(original)
        rows = np.flatnonzero(np.abs(gain).max(axis=1) > 0)
        top, bottom = int(rows[0]) // 8 * 8, (int(rows[-1]) // 8 + 1) * 8
        band = visible.crop((0, top, WIDTH, bottom))
        patch = stage / "band.jpg"
        encoded(linear(band) * (1 + gain[top:bottom, :, None])).save(patch, qtables=visible.quantization, subsampling=0)
        display = stage / "sky.jpeg"
        # Copy DCT blocks outside the changed band exactly.
        subprocess.run(["jpegtran", "-copy", "all", "-optimize", "-drop", f"+0+{top}", str(patch),
                        "-outfile", str(display), str(original)], check=True)
        def store(file):
            digest = hashlib.sha256(file.read_bytes()).hexdigest()
            file.replace(output / (digest + file.suffix))
            return digest

        sky["texture"] = store(display)
        for key in ("texture", "waterTexture"):
            image = Image.open(source(sky["radiance"][key], ".png"))
            width, height = image.size
            averaged = gain.reshape(height, HEIGHT // height, width, WIDTH // width).mean((1, 3))
            original = linear(image)
            adjusted = encoded(original * (1 + averaged[:, :, None]))
            file = stage / "reflection.png"
            adjusted.save(file)
            sky["radiance"][key] = store(file)
            if key == "texture":
                scale = sky["radiance"]["scale"]
                before, after = original * scale, linear(adjusted) * scale
                lat = (.5 - (np.arange(height) + .5) / height) * np.pi
                weights = np.maximum(np.sin(lat), 0) * np.cos(lat)
                irradiance = (2 * np.pi**2 / height) * np.sum((before @ clouds.LUMA).mean(axis=1) * weights)
                delta = np.array(clouds.diffuse_probe(after / irradiance)) - clouds.diffuse_probe(before / irradiance)
                probe = np.array(sky["daylight"]["diffuseProbe"]) + delta
                sky["daylight"]["diffuseProbe"] = probe.round(7).tolist()
        (stage / "sky.json").write_text(json.dumps(sky, indent=2) + "\n")
        (stage / "sky.json").replace(output / "sky.json")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("hdr", type=Path)
    parser.add_argument("assets", type=Path, help="Directory containing the three preceding sky textures")
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    bake(args.hdr, args.assets, args.output)
