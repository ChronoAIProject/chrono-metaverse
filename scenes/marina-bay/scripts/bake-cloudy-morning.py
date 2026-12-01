"""Bake the bay's scattered morning clouds, diffuse probe and water reflection."""
import argparse
import hashlib
from importlib import import_module
import json
from pathlib import Path
import subprocess

import numpy as np
from scipy.ndimage import gaussian_filter, gaussian_filter1d
from PIL import Image

exposure = import_module("bake-clear-sky")
LUMA = np.array([.2126, .7152, .0722])
PREVIOUS = Path(__file__).resolve().parents[1] / "references/qwantani-balanced-sky.json"
CLOUD_FRACTION = .30
CLOUD_CONTRAST = .50
# Display exposure from registered daylight views across the reservoir.
DISPLAY_EXPOSURE_STOPS = .45


def read_sky(path, azimuth, elevation, latitude, longitude):
    raw = subprocess.check_output(["ffmpeg", "-v", "error", "-i", str(path), "-frames:v", "1",
                                   "-f", "rawvideo", "-pix_fmt", "gbrpf32le", "pipe:1"])
    sky = np.frombuffer(raw, "<f4").reshape(3, 2048, 4096)[[2, 0, 1]].transpose(1, 2, 0).copy()
    azimuth, elevation = np.radians([azimuth, elevation])
    cosine = (np.sin(latitude)[:, None] * np.sin(elevation)
              + np.cos(latitude)[:, None] * np.cos(elevation) * np.cos(longitude - azimuth))
    disk = cosine > np.cos(np.radians(.75))
    ring = (cosine > np.cos(np.radians(2))) & ~disk
    fill = np.median(sky[ring], axis=0)
    sunlight = sky[disk] - fill
    sky[disk] = fill
    return sky, disk, sunlight


def diffuse_probe(radiance):
    height, width = radiance.shape[:2]
    lat = (.5 - (np.arange(height) + .5) / height) * np.pi
    lon = ((np.arange(width) + .5) / width - .5) * 2 * np.pi
    y, x, z = np.broadcast_arrays(np.sin(lat)[:, None], np.cos(lat)[:, None] * np.cos(lon),
                                  np.cos(lat)[:, None] * np.sin(lon))
    area = np.broadcast_to(np.cos(lat)[:, None] * np.pi / height * (2 * np.pi / width), x.shape)
    # Match the measured ground bounce used in the existing diffuse sky probe.
    radiance[y < 0] = ((np.array([179, 173, 162]) / 255 + .055) / 1.055)**2.4 / np.pi
    basis = np.stack([np.full_like(x, .282095), .488603*y, .488603*z, .488603*x,
                      1.092548*x*y, 1.092548*y*z, .315392*(3*z*z-1),
                      1.092548*x*z, .546274*(x*x-y*y)], axis=-1)
    return np.einsum("hwn,hwc,hw->nc", basis, radiance, area).round(7).flatten().tolist()


def angular_blur(field, sigma_cells, axis):
    radius = int(np.ceil(3 * sigma_cells))
    offsets = np.arange(-radius, radius + 1)
    weights = np.exp(-.5 * (offsets / sigma_cells)**2)
    weights /= weights.sum()
    if axis == 1:
        return sum(w * np.roll(field, shift, axis=1) for shift, w in zip(offsets, weights))
    padded = np.pad(field, ((radius, radius), (0, 0), (0, 0)), mode="edge")
    return sum(w * padded[start:start + len(field)] for start, w in enumerate(weights))


def resize_panorama(field, width, height):
    # Pad the longitude seam so both ends interpolate between the same cells.
    border = width // field.shape[1]
    wrapped = np.concatenate((field[:, -1:], field, field[:, :1]), axis=1)
    channels = []
    for channel in wrapped.transpose(2, 0, 1):
        image = Image.fromarray(channel.astype(np.float32))
        enlarged = image.resize((width + 2 * border, height), Image.Resampling.BILINEAR)
        channels.append(np.asarray(enlarged)[:, border:border + width])
    return np.stack(channels, axis=2)


def add_cloud_structure(mixed, cloud, latitude):
    height, width = mixed.shape[:2]
    # Exclude the source landscape from the horizon filter.
    upper = latitude > np.radians(1)
    cloud[~upper] = cloud[np.flatnonzero(upper)[-1]]
    log_cloud = np.log(np.maximum(.0002, cloud))
    small = log_cloud.reshape(128, height // 128, 256, width // 256, 3).mean((1, 3))
    latitude_blur = angular_blur(small, 8 * 128 / 180, axis=0)
    broad = angular_blur(latitude_blur, 8 * 256 / 360, axis=1)
    local_contrast = log_cloud - resize_panorama(broad, width, height)
    fade = np.clip((np.degrees(latitude) - .7) / 3, 0, 1)
    fade = (fade**2 * (3 - 2 * fade))[:, None, None]
    layered = mixed * np.exp(CLOUD_CONTRAST * fade * np.clip(local_contrast, -1.9, 1.9))

    # Match the original low-frequency diffuse illumination in each colour
    # channel while permitting clouds to change reflected radiance locally.
    rows, columns = 64, 128
    def upper_average(image):
        return image.reshape(rows, height // rows, columns, width // columns, 3).mean((1, 3))[:rows // 2]

    original = upper_average(mixed)
    candidate = upper_average(layered)
    el = (.5 - (np.arange(rows // 2) + .5) / rows) * np.pi
    az = ((np.arange(columns) + .5) / columns - .5) * 2 * np.pi
    y, x, z = np.broadcast_arrays(np.sin(el)[:, None], np.cos(el)[:, None] * np.cos(az),
                                  np.cos(el)[:, None] * np.sin(az))
    harmonics = np.stack([np.ones_like(x), x, y, z, x*y, x*z, y*z, x*x-y*y, 3*z*z-1], axis=-1)
    basis = harmonics.reshape(-1, 9)
    area = np.broadcast_to(np.cos(el)[:, None], x.shape).ravel()
    gain = np.empty_like(candidate)
    for channel in range(3):
        target = basis.T @ (original[:, :, channel].ravel() * area)
        values = candidate[:, :, channel].ravel() * area
        coeff = np.zeros(9)
        for _ in range(5):
            weighted = values * np.exp(basis @ coeff)
            coeff += np.linalg.solve(basis.T @ (weighted[:, None] * basis), target - basis.T @ weighted)
        gain[:, :, channel] = np.exp(harmonics @ coeff)
    gain = np.concatenate((gain, np.repeat(gain[-1:], rows // 2, axis=0)))
    return layered * resize_panorama(gain, width, height)


def smooth_step(value):
    t = np.clip(value, 0, 1)
    return t * t * (3 - 2 * t)


def smooth_hemisphere(cells, sigma_degrees):
    """Average a scalar hemisphere grid by angular distance and solid angle."""
    upper, columns = cells.shape
    rows = upper * 2
    lat = (.5 - (np.arange(upper) + .5) / rows) * np.pi
    lon = ((np.arange(columns) + .5) / columns - .5) * 2 * np.pi
    y, x, z = np.broadcast_arrays(np.sin(lat)[:, None], np.cos(lat)[:, None] * np.cos(lon),
                                  np.cos(lat)[:, None] * np.sin(lon))
    directions = np.stack([x, y, z], axis=-1).reshape(-1, 3)
    solid_angle = np.repeat(np.cos(lat), columns)
    weights = np.exp((directions @ directions.T - 1) / np.deg2rad(sigma_degrees)**2) * solid_angle
    return ((weights @ cells.ravel()) / weights.sum(axis=1)).reshape(upper, columns)


def balance_display_sky(pixels, latitude, solar_peak):
    """Balance broad areas of the visible hemisphere in display-linear light."""
    height, width = pixels.shape[:2]
    encoded = pixels.astype(np.float32) / 255
    linear = np.where(encoded <= .04045, encoded / 12.92, ((encoded + .055) / 1.055)**2.4)
    luminance = linear @ LUMA.astype(np.float32)

    # The coarse grid covers the full panorama. Only the upper half measures sky.
    rows, columns = 32, 64
    upper = rows // 2
    cells = luminance.reshape(rows, height // rows, columns, width // columns).mean((1, 3))[:upper]
    log_light = np.log2(np.maximum(cells, .001))
    broad_light = smooth_hemisphere(log_light, 18)
    gain = np.clip(.68 * (-.96 - broad_light), -.60, .36)
    gain = np.concatenate((gain, np.repeat(gain[-1:], upper, axis=0)))
    gain = resize_panorama(gain[:, :, None], width, height)[:, :, 0]

    sun_row, sun_column = solar_peak
    longitude = ((np.arange(width) + .5) / width - .5) * 2 * np.pi
    cos_distance = (np.sin(latitude)[:, None] * np.sin(latitude[sun_row])
                    + np.cos(latitude)[:, None] * np.cos(latitude[sun_row])
                    * np.cos(longitude - longitude[sun_column]))
    inner, outer = np.cos(np.deg2rad([.45, 2.2]))
    away_from_sun = smooth_step((inner - cos_distance) / (inner - outer))
    above_horizon = smooth_step((np.degrees(latitude) - .5) / 4)
    stops = gain * away_from_sun * above_horizon[:, None]
    adjusted = np.clip(linear * np.exp2(stops)[:, :, None], 0, 1)
    encoded = np.where(adjusted <= .0031308, 12.92 * adjusted, 1.055 * adjusted**(1 / 2.4) - .055)
    return np.rint(255 * encoded).astype(np.uint8)


def coastal_horizon(pixels, latitude):
    """Limit the low sky's excess luminance relative to the same azimuth slightly higher up."""
    encoded = pixels.astype(np.float32) / 255
    linear = np.where(encoded <= .04045, encoded / 12.92, ((encoded + .055) / 1.055)**2.4)
    luma = np.log2(np.maximum(linear @ LUMA.astype(np.float32), .0001))
    altitude = np.degrees(latitude)
    # In the registered coast photographs (Commons 121317196, 85567180 and 124097740),
    # the lowest sky is slightly darker than the sky five degrees above it.
    near = np.median(luma[(altitude >= -.5) & (altitude < 1.25)], axis=0)
    above = np.median(luma[(altitude >= 4.5) & (altitude < 7.5)], axis=0)
    excess = gaussian_filter1d(near - above, pixels.shape[1] * 5 / 360, mode="wrap")
    delta = np.clip(excess, 0, .75) * 1.3
    weight = (1 - smooth_step((altitude - .7) / 4)) * smooth_step((altitude + 7) / 4)
    linear *= np.exp2(-weight[:, None] * delta[None, :]).astype(np.float32)[:, :, None]
    encoded = np.where(linear <= .0031308, 12.92 * linear, 1.055 * linear**(1 / 2.4) - .055)
    return np.uint8(np.rint(np.clip(encoded, 0, 1) * 255))


def balance_sky_colour(pixels, latitude):
    """Reduce the excess variation in sky colour between the two waterfront directions."""
    height, width = pixels.shape[:2]
    encoded = pixels.astype(np.float32) / 255
    linear = np.where(encoded <= .04045, encoded / 12.92, ((encoded + .055) / 1.055)**2.4)
    luminance = linear @ LUMA.astype(np.float32)
    rows, columns = 32, 64
    cells = linear.reshape(rows, height // rows, columns, width // columns, 3).mean((1, 3))[:rows // 2]
    blue_red = np.log2(np.maximum(.0001, cells[:, :, 2]) / np.maximum(.0001, cells[:, :, 0]))
    # Approximate direction-balanced daylight colour measured above the bay.
    offset = np.clip(.60 - smooth_hemisphere(blue_red, 15), -.60, .60)
    offset = np.concatenate((offset, np.repeat(offset[-1:], rows // 2, axis=0)))
    broad = resize_panorama(offset[:, :, None], width, height)[:, :, 0]
    weight = smooth_step((np.degrees(latitude) - 2) / 9)[:, None] * (1 - smooth_step((luminance - .72) / .25))
    # Seven registered daylight views compare the low sky with the same bearing
    # at 6–11 degrees elevation. Apply the correction before encoding the display panorama.
    altitude = np.degrees(latitude)
    low_sky = (smooth_step((altitude + 7) / 5) * (1 - smooth_step((altitude - 2) / 5)))[:, None]
    stops = broad * weight + .12 * low_sky
    colour = linear.copy()
    colour[:, :, 0] *= np.exp2(-stops * .5)
    colour[:, :, 2] *= np.exp2(stops * .5)
    colour *= (luminance / np.maximum(colour @ LUMA.astype(np.float32), 1e-8))[:, :, None]
    # Stop at the first channel that reaches the sRGB boundary, preserving luminance.
    delta = colour - linear
    fraction = np.min(np.where(delta > 1e-6, (1 - linear) / np.maximum(delta, 1e-6), 1.), axis=2).clip(0, 1)
    adjusted = (linear + fraction[:, :, None] * delta) * np.exp2(-.06 * low_sky)[:, :, None]
    encoded = np.where(adjusted <= .0031308, 12.92 * adjusted, 1.055 * adjusted.clip(0)**(1/2.4) - .055)
    return np.uint8(np.rint(255 * encoded.clip(0, 1)))


def cloud_highlights(radiance, pixels, latitude):
    """Recover cloud-scale contrast compressed by the display transform in bright sky."""
    display = pixels.astype(np.float32) / 255
    linear = np.where(display <= .04045, display / 12.92, ((display + .055) / 1.055)**2.4)
    luminance = linear @ LUMA.astype(np.float32)
    log_display = np.log2(np.maximum(luminance, .00025))
    log_source = np.log2(np.maximum(radiance @ LUMA.astype(np.float32), .00025))
    loss = log_source - log_display
    h, w = loss.shape
    # The low-frequency exposure is retained. The longitudinal filter wraps at the panorama seam.
    cells = loss.reshape(h // 8, 8, w // 8, 8).mean((1, 3))[:, :, None]
    broad = angular_blur(angular_blur(cells, 4.4, 0), 4.4, 1)
    structure = loss - resize_panorama(broad, w, h)[:, :, 0]

    bright = smooth_step((luminance - .62) / .23)
    above_horizon = smooth_step((np.degrees(latitude) - 1) / 5)[:, None]
    stops = .75 * bright * above_horizon * np.clip(structure, -1.3, 1.3)
    gain = np.minimum(2**stops, 1 / np.maximum(.001, linear.max(axis=2)))
    adjusted = np.clip(linear * gain[:, :, None], 0, 1)
    encoded = np.where(adjusted <= .0031308, 12.92 * adjusted, 1.055 * adjusted**(1 / 2.4) - .055)
    return np.rint(255 * encoded).astype(np.uint8)


def balance_cloud_scales(pixels, latitude, longitude, daylight):
    """Match the contrast of small and medium cloud patches to waterfront photographs."""
    encoded = pixels.astype(np.float32) / 255
    linear = np.where(encoded <= .04045, encoded / 12.92, ((encoded + .055) / 1.055)**2.4)
    luminance = np.log2(np.maximum(.0001, linear @ LUMA.astype(np.float32)))
    height, width = luminance.shape
    altitude = np.degrees(latitude)
    elevation, azimuth = np.radians([daylight["elevation"], daylight["azimuth"]])
    cosine = (np.sin(latitude)[:, None] * np.sin(elevation)
              + np.cos(latitude)[:, None] * np.cos(elevation) * np.cos(longitude - azimuth))
    solar_distance = np.degrees(np.arccos(np.clip(cosine, -1, 1)))
    weight = (smooth_step((altitude - 1) / 4) * smooth_step((68 - altitude) / 12))[:, None]
    weight = weight * smooth_step((solar_distance - 2) / 4)
    rows = np.flatnonzero((altitude > 1) & (altitude < 68))

    def blur(degrees):
        band = gaussian_filter1d(luminance, degrees * height / 180, axis=0, mode="nearest")
        # A fixed angular patch spans more panorama columns at higher elevation.
        for row in rows:
            sigma = degrees * width / (360 * np.cos(latitude[row]))
            band[row] = gaussian_filter1d(band[row], sigma, mode="wrap")
        return band

    fine, medium, broad = (blur(degrees) for degrees in (.13, .55, 1.8))
    stops = weight * ((.36 - 1) * (fine - medium) + (.48 - 1) * (medium - broad))
    gain = np.minimum(np.exp2(np.clip(stops, -.65, .65)), 1 / np.maximum(.0001, linear.max(axis=2)))
    adjusted = linear * gain[:, :, None]
    encoded = np.where(adjusted <= .0031308, 12.92 * adjusted, 1.055 * adjusted**(1 / 2.4) - .055)
    return np.uint8(np.rint(255 * np.clip(encoded, 0, 1)))


def water_reflection_sky(panorama, reflection, scale, output):
    """Match broad near-horizon reflection luminance to the visible sky at the same bearing."""
    def linear_srgb(pixels):
        encoded = pixels / 255.0
        return np.where(encoded <= .04045, encoded / 12.92, ((encoded + .055) / 1.055)**2.4)

    visible = np.asarray(Image.open(panorama).convert("RGB"))
    radiance = scale * linear_srgb(np.asarray(Image.open(reflection).convert("RGB")))
    height, width = radiance.shape[:2]
    block_height, block_width = visible.shape[0] // height, visible.shape[1] // width
    target = np.empty((height, width))
    for row in range(height):
        band = visible[row * block_height:(row + 1) * block_height]
        blocks = linear_srgb(band).reshape(block_height, width, block_width, 3)
        target[row] = blocks.mean(axis=(0, 2)) @ LUMA

    # Invert the viewing tone curve along the original RGB ray. This preserves the
    # colour of the incident light while accounting for exposure of the visible sky.
    low = np.full(target.shape, -2.0)
    high = np.full(target.shape, 2.0)
    for _ in range(13):
        mid = (low + high) / 2
        trial = linear_srgb(exposure.display_rgb(radiance * np.exp2(mid[..., None]))) @ LUMA
        low = np.where(trial < target, mid, low)
        high = np.where(trial >= target, mid, high)
    gain = gaussian_filter((low + high) / 2, 2.2, mode=("nearest", "wrap")).clip(-1, 1)
    latitude = 90 - (np.arange(height) + .5) * 180 / height
    horizon = smooth_step((latitude + 3) / 3) * (1 - smooth_step((latitude - 13) / 9))
    # Partial correction retains the open-water contrast across the two opposing shore views.
    corrected = np.clip(radiance * np.exp2((.5 * gain * horizon[:, None])[..., None]) / scale, 0, 1)
    encoded = np.where(corrected <= .0031308, 12.92 * corrected, 1.055 * corrected**(1 / 2.4) - .055)
    Image.fromarray(np.uint8(np.rint(255 * encoded))).save(output)


def bake(morning_path, cloud_path, output, detail_path=None):
    sky = json.loads(PREVIOUS.read_text())
    # Keep the across-bay housing blocks distinct against the brighter horizon.
    sky["airHalfDistance"] = 28800
    day = sky["daylight"]
    morning_digest = hashlib.md5(morning_path.read_bytes()).hexdigest()
    if morning_digest == "e403ba6805b2e6b7da51a13a4aaab898":
        # Solar centroid and direct-light chromaticity from the 4K mid-morning HDR.
        day.update(azimuth=36.051, elevation=40.1473, directFraction=0.62, sunColor=[1.06352, 0.99158, 0.8964])
        sky["yaw"] = round(day["azimuth"] - 71.5454 - 88, 4)  # 88 degrees from geographic north
    elif morning_digest != "b065d32bfc96c2a87f0547bd06ba30f5":
        raise ValueError(f"Unexpected Qwantani 4K HDR source: {morning_path.name}")
    if hashlib.md5(cloud_path.read_bytes()).hexdigest() != "816340c969d2e60d659051d13ac3c4dc":
        raise ValueError(f"Unexpected Kloofendal 4K HDR source: {cloud_path.name}")
    h, w = 2048, 4096
    lat = (.5 - (np.arange(h) + .5) / h) * np.pi
    lon = ((np.arange(w) + .5) / w - .5) * 2 * np.pi
    weights = np.cos(lat) * np.maximum(np.sin(lat), 0) * (2 * np.pi**2 / h)

    def irradiance(image):
        return weights @ image.mean(axis=1, dtype=float)

    base, disk, direct = read_sky(morning_path, day["azimuth"], day["elevation"], lat, lon)
    cloud_azimuth = 34.2568
    cloud, _, _ = read_sky(cloud_path, cloud_azimuth, 47.8848, lat, lon)
    shift = (day["azimuth"] - cloud_azimuth) * w / 360
    offset = int(np.floor(shift))
    cloud = (np.roll(cloud, offset, axis=1) * (1 - shift + offset)
             + np.roll(cloud, offset + 1, axis=1) * (shift - offset))
    base /= irradiance(base) @ LUMA
    cloud /= irradiance(cloud) @ LUMA
    mixed = (1 - CLOUD_FRACTION) * base + CLOUD_FRACTION * cloud
    # Keep the original horizon and blend the extra diffuse light above it.
    fade = np.clip(np.degrees(lat) / 3, 0, 1)
    fade = (fade**2 * (3 - 2*fade))[:, None, None]
    mixed = base * (1 - fade) + mixed * fade
    mixed /= irradiance(mixed) @ LUMA

    if detail_path is not None:
        # The 4K Kloofendal 38d capture supplies cloud structure at about the
        # same solar elevation. Register its measured solar centroid in yaw.
        detail_azimuth = 35.9417
        detail, _, _ = read_sky(detail_path, detail_azimuth, 37.9541, lat, lon)
        shift = round((day["azimuth"] - detail_azimuth) * w / 360)
        mixed = add_cloud_structure(mixed, np.roll(detail, shift, axis=1), lat)
        mixed /= irradiance(mixed) @ LUMA

    total = exposure.HORIZONTAL_IRRADIANCE
    diffuse = mixed * (total * (1 - day["directFraction"]))
    display = diffuse.copy()
    direct_energy = (direct * weights[np.where(disk)[0], None] / w).sum(0) @ LUMA
    display[disk] += direct * (total * day["directFraction"] / direct_energy)
    pixels = np.empty((h, w, 3), np.uint8)
    for y in range(0, h, 64):
        pixels[y:y+64] = exposure.display_rgb(display[y:y+64] * 2**DISPLAY_EXPOSURE_STOPS)

    output.mkdir(parents=True, exist_ok=True)
    panorama, reflection = output / "sky.jpeg", output / "radiance.png"
    solar_peak = np.unravel_index(np.argmax(display[:h // 2] @ LUMA), (h // 2, w))
    textured_sky = cloud_highlights(display, pixels, lat)
    balanced_sky = balance_display_sky(textured_sky, lat, solar_peak)
    coloured_sky = balance_sky_colour(coastal_horizon(balanced_sky, lat), lat)
    panorama_pixels = balance_cloud_scales(coloured_sky, lat, lon, day)
    Image.fromarray(panorama_pixels).save(panorama, quality=93, subsampling=0)
    average = diffuse.reshape(256, 8, 512, 8, 3).mean((1, 3), dtype=float)
    linear = average / sky["radiance"]["scale"]
    srgb = np.where(linear <= .0031308, 12.92*linear, 1.055*linear.clip(0)**(1/2.4)-.055)
    Image.fromarray(np.uint8(np.rint(255 * srgb.clip(0, 1)))).save(reflection)

    color = irradiance(mixed)
    day["skyColor"] = (color / (color @ LUMA)).round(5).tolist()
    day["diffuseProbe"] = diffuse_probe(average / (total * (1-day["directFraction"])))
    sky["texture"] = hashlib.sha256(panorama.read_bytes()).hexdigest()
    sky["radiance"]["texture"] = hashlib.sha256(reflection.read_bytes()).hexdigest()
    water = output / "water-radiance.png"
    water_reflection_sky(panorama, reflection, sky["radiance"]["scale"], water)
    sky["radiance"]["waterTexture"] = hashlib.sha256(water.read_bytes()).hexdigest()
    (output / "sky.json").write_text(json.dumps(sky, indent=2) + "\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("morning", type=Path, help="Qwantani Mid Morning or Morning (Pure Sky), 4K HDR")
    parser.add_argument("clouds", type=Path, help="Kloofendal 48d Partly Cloudy (Pure Sky), 4K HDR")
    parser.add_argument("output", type=Path)
    parser.add_argument("--cloud-detail", type=Path, help="Kloofendal 38d Partly Cloudy (Pure Sky), 4K HDR")
    args = parser.parse_args()
    bake(args.morning, args.clouds, args.output, args.cloud_detail)
