"""Grade the bay's cloud panorama for clear daylight and match its reflection maps."""
import argparse
import hashlib
import io
from importlib import import_module
import json
from pathlib import Path

import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter, gaussian_filter1d

sky_tools = import_module("bake-strait-low-clouds")
cloud_light = import_module("bake-cloud-light")
SCENE = Path(__file__).resolve().parents[1]


def sunny_panorama(image, morning, cloud_source, daylight):
    width, height = image.size
    altitude = 90 - (np.arange(height) + .5) * 180 / height
    lat = np.radians(altitude)
    lon = ((np.arange(width) + .5) / width - .5) * 2 * np.pi
    weights = np.cos(lat) * np.maximum(np.sin(lat), 0) * (2*np.pi**2 / height)
    sources = [(morning, "e403ba6805b2e6b7da51a13a4aaab898", daylight["azimuth"], daylight["elevation"], .54),
               (cloud_source, "816340c969d2e60d659051d13ac3c4dc", 34.2568, 47.8848, .46)]
    light = np.zeros((height, width, 3), dtype=np.float32)
    for path, digest, azimuth, elevation, fraction in sources:
        if hashlib.md5(path.read_bytes()).hexdigest() != digest:
            raise ValueError(f"Unexpected 4K sky capture: {path.name}")
        radiance, _, _ = sky_tools.clouds.read_sky(path, azimuth, elevation, lat, lon)
        offset = round((daylight["azimuth"]-azimuth)*width/360)
        irradiance = weights @ radiance.mean(axis=1, dtype=float) @ sky_tools.clouds.LUMA
        light += np.roll(radiance, offset, axis=1) * (fraction/irradiance)
    # Resolve cloud shape in high dynamic range before encoding the display panorama.
    chroma = (light[:, :, 2] - light[:, :, 0]) / np.maximum(light[:, :, 2], .0001)
    chroma = gaussian_filter(chroma, 1.5, mode=("nearest", "wrap"))
    neutral, blue = gaussian_filter1d(np.percentile(chroma, [8, 92], axis=1), 16, axis=1)
    cloud = np.clip((blue[:, None] - chroma) / np.maximum(.12, (blue-neutral)[:, None]), 0, 1)
    cloud = (cloud * cloud * (3-2*cloud))[:, :, None]
    # Low-angle scattered light softens cloud contrast toward the horizon.
    low_sky = np.clip((altitude + .6) / 8, 0, 1)
    low_sky = (low_sky * low_sky * (3 - 2*low_sky))[:, None, None]
    cloud *= .24 + .76*low_sky
    rgb = np.asarray(image, dtype=np.float32)
    angles = [0, 5, 15, 35, 65, 90]
    colours = np.array([[143, 184, 210], [110, 170, 216], [74, 150, 220],
                        [51, 131, 213], [45, 118, 202], [49, 113, 195]])
    clear = np.stack([np.interp(altitude, angles, channel) for channel in colours.T], axis=1)
    luminance = sky_tools.clouds.exposure.display_rgb(light * 2.7) @ sky_tools.clouds.LUMA
    typical = gaussian_filter1d(np.percentile(luminance, 34, axis=1), 16)
    clear = clear[:, None, :] + (.25 + .42*low_sky)*(luminance-typical[:, None])[:, :, None]
    # Preserve the dark undersides and the existing sun disk as the cloud tops brighten.
    # Keep sunlit cloud structure below display white.
    white = 1.18*luminance + 11
    shoulder = 220 + 35 * -np.expm1(-np.maximum(white-220, 0)/22)
    white = np.where(white > 220, shoulder, white)[:, :, None]
    cloud_colour = white * np.array([1.0, .998, .994])
    sunny = clear*(1-cloud) + cloud_colour*cloud
    sun = np.clip(((rgb @ sky_tools.clouds.LUMA)-220)/31, 0, 1)[:, :, None]
    sunny += sun*(np.maximum(rgb, sunny)-sunny)
    t = np.clip((altitude+4)/6, 0, 1)
    blend = (.94*t*t*(3-2*t))[:, None, None]
    return Image.fromarray(np.rint(np.clip(rgb + blend*(sunny-rgb), 0, 255)).astype('uint8'))


def read_asset(assets, digest, suffix):
    file = assets/(digest+suffix)
    if hashlib.sha256(file.read_bytes()).hexdigest() != digest:
        raise ValueError(f'Unexpected sky texture {digest}')
    return Image.open(file)


def bake(assets, output, morning, clouds):
    sky = json.loads((SCENE/'references/waterfront-before-sunny.json').read_text())
    output.mkdir(parents=True, exist_ok=True)

    original = read_asset(assets, sky["texture"], ".jpeg")
    display = sunny_panorama(original, morning, clouds, sky["daylight"])
    save_daylight(assets, output, original, display, sky)


def save_daylight(assets, output, original, display, sky, sunlit_ground=None,
                  air_half_distance=36000, direct_fraction=.70, water_sky=None, diffuse_gain=1.0):
    def store(image, suffix, **options):
        stream = io.BytesIO()
        image.save(stream, format="JPEG" if suffix == ".jpeg" else "PNG", **options)
        data = stream.getvalue()
        digest = hashlib.sha256(data).hexdigest()
        (output/(digest+suffix)).write_bytes(data)
        return digest

    sky["texture"] = store(display, ".jpeg", quality=93, subsampling=0, optimize=True)
    sky["airHalfDistance"] = air_half_distance
    sky["daylight"]["directFraction"] = direct_fraction
    for key in ("texture", "waterTexture"):
        image = read_asset(assets, sky["radiance"][key], ".png")
        old_display = sky_tools.linear(original.resize(image.size, Image.Resampling.BOX))
        new_display = sky_tools.linear(display.resize(image.size, Image.Resampling.BOX))
        gain = np.clip(new_display / np.maximum(old_display, .01), .32, 1.65)
        before = sky_tools.linear(image)
        reflection = sky_tools.encoded(before * gain)
        if key == "waterTexture" and water_sky is not None:
            with Image.open(output/(sky["texture"]+".jpeg")) as encoded_display:
                reflection = water_sky(encoded_display, reflection)
        sky["radiance"][key] = store(reflection, ".png", optimize=key == "waterTexture" and water_sky is not None)
        if key == "texture":
            after = sky_tools.linear(reflection)
            lat = (.5-(np.arange(image.height)+.5)/image.height)*np.pi
            weights = np.maximum(np.sin(lat), 0)*np.cos(lat)
            mean = (before @ sky_tools.clouds.LUMA).mean(axis=1)
            irradiance = 2*np.pi**2/image.height*np.sum(mean*weights)
            probe = sky_tools.clouds.diffuse_probe
            delta = np.asarray(probe(after/irradiance))-probe(before/irradiance)
            day = sky["daylight"]
            coefficients = (np.asarray(day["diffuseProbe"]) + delta).reshape(9, 3)
            if sunlit_ground is not None:
                # The lower hemisphere already reflects diffuse skylight. Add the
                # sunlight returned by the ground in the probe's diffuse-light units.
                fraction = day["directFraction"]
                sun = np.array(day["sunColor"])
                sun /= sun @ sky_tools.clouds.LUMA
                scale = (np.array(day["skyColor"]) @ sky_tools.clouds.LUMA) * fraction / (1 - fraction)
                incoming = np.array(sunlit_ground) * sun * scale / np.pi
                # A uniform lower hemisphere contributes only these two SH coefficients.
                coefficients[0] += (2 * np.pi * .282095) * incoming
                coefficients[1] -= (np.pi * .488603) * incoming
            day["diffuseProbe"] = (coefficients * diffuse_gain).round(7).ravel().tolist()
    layer = json.loads((SCENE/'build/regional-cloud-light.json').read_text())["props"]["cloudLayer"]
    env = json.loads((SCENE/'build/environment.json').read_text())["props"]["environment"]
    height = layer["center"][1] - env["cameraArea"]["floor"]
    sheet = cloud_light.bake(cloud_light.cloud_coverage(display), sky, height, layer["width"])
    # Keep cloud shadows on the land and water while admitting more diffuse daylight.
    transmittance = 128 + .64*(np.asarray(sheet, dtype=float)-128)
    cloud_hash = store(Image.fromarray(np.rint(transmittance).astype("uint8")), ".png", optimize=True)
    (output/'sky.json').write_text(json.dumps(sky, indent=2)+'\n')
    (output/'cloud.json').write_text(json.dumps({"texture": cloud_hash})+'\n')


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--assets", type=Path, default=SCENE/"assets")
    parser.add_argument("morning", type=Path, help="Poly Haven Qwantani Mid Morning (Pure Sky), 4K HDR")
    parser.add_argument("clouds", type=Path, help="Poly Haven Kloofendal 48d Partly Cloudy (Pure Sky), 4K HDR")
    args = parser.parse_args()
    bake(args.assets, args.output, args.morning, args.clouds)
