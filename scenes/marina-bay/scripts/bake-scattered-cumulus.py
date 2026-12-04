"""Bake the waterfront sky from the Sunflowers scattered-cloud field."""
import argparse
import hashlib
from importlib import import_module
import json
from pathlib import Path

import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter, gaussian_filter1d

sky_tools = import_module("bake-strait-low-clouds")
sunny = import_module("bake-sunny-waterfront")
SCENE = Path(__file__).resolve().parents[1]


def sunny_panorama(image, cloud_source, daylight, reflection_size):
    width, height = image.size
    altitude = 90 - (np.arange(height) + .5) * 180 / height
    lat = np.radians(altitude)
    lon = ((np.arange(width) + .5) / width - .5) * 2 * np.pi
    weights = np.cos(lat) * np.maximum(np.sin(lat), 0) * (2*np.pi**2 / height)
    if hashlib.md5(cloud_source.read_bytes()).hexdigest() != "7ca3349587930ac40b2eb7720e093839":
        raise ValueError("Unexpected scattered-cloud panorama")
    light, _, _ = sky_tools.clouds.read_sky(cloud_source, 36.1576, 43.0068, lat, lon)
    light = np.roll(light, round((daylight["azimuth"]-36.1576)*width/360), axis=1)
    irradiance = weights @ light.mean(axis=1, dtype=float) @ sky_tools.clouds.LUMA
    map_width, map_height = reflection_size
    hdr = light.reshape(map_height, height//map_height, map_width, width//map_width, 3).mean(axis=(1, 3), dtype=float)
    light /= irradiance
    # Resolve cloud shape in high dynamic range before encoding the display panorama.
    chroma = (light[:, :, 2] - light[:, :, 0]) / np.maximum(light[:, :, 2], .0001)
    chroma = gaussian_filter(chroma, .65, mode=("nearest", "wrap"))
    neutral, blue = gaussian_filter1d(np.percentile(chroma, [8, 92], axis=1), 16, axis=1)
    cloud = np.clip((blue[:, None] - chroma) / np.maximum(.12, (blue-neutral)[:, None]), 0, 1)
    cloud = (cloud * cloud * (3-2*cloud))[:, :, None]
    ungraded = cloud[:, :, 0].copy()
    # Thin the veil below the low clouds. The densest parts stay opaque
    # while the gaps transmit the blue of the clear sky behind them.
    low_sky = sky_tools.clouds.smooth_step((altitude + 1) / 6)[:, None, None]
    # Thin lower-opacity cloud edges where distant clouds overlap on the horizon.
    # An opaque core retains its full weight as thinner edges reveal more sky.
    elevation_mix = sky_tools.clouds.smooth_step((altitude - 2) / 19)[:, None, None]
    cloud = cloud ** (2.7 - 1.1 * elevation_mix)
    cloud *= .30 + .70 * low_sky
    # Estimate the angular depth of cloud on the hemisphere. A broad cumulus core
    # remains opaque; a narrow veil between cores transmits more of the blue sky.
    mass = gaussian_filter(cloud[:, :, 0], (9.,17.), mode=("nearest","wrap"))
    depth = sky_tools.clouds.smooth_step((mass-.40)/.50)
    low_band = 1 - sky_tools.clouds.smooth_step((altitude-18)/26)
    threshold = (.09 + .34*(1-depth))*low_band[:,None]*sky_tools.clouds.smooth_step((altitude[:,None]-1)/5)
    # Subtract the optical depth of thin cloud at its perimeter. Keeping both endpoints
    # anchored retains opaque white lobes and leaves genuinely clear gaps between them.
    transmitted = np.maximum(cloud - threshold[:,:,None], 0) / (1-threshold[:,:,None])
    cloud = .16*cloud + .84*transmitted
    # Sunlit rims surround a cooler, denser core. Estimate the interior
    # across short gaps in the rolled panorama before grading its opacity.
    # Gaps outside a cloud group retain their original clear-sky contribution.
    rim = cloud[:, :, 0]
    # Soft dilation and erosion over the same Gaussian angular footprint avoid
    # axis-aligned ledges in a curved cloud silhouette. The logarithm controls
    # how strongly a bright rim contributes to its shaded surroundings.
    footprint = (13., 15.)
    peak = 9.
    blurred = gaussian_filter(np.exp(peak * rim), footprint, mode=("nearest", "wrap"))
    envelope = -np.log(gaussian_filter(1. / blurred, footprint, mode=("nearest", "wrap"))) / peak
    # A nearby lit rim is an optical-depth prior, bounded by the original HDR
    # chromaticity and neighbourhood coverage. Preserve the low marine air.
    body = sky_tools.clouds.smooth_step((envelope - .13) / .68)
    body *= sky_tools.clouds.smooth_step((mass - .045) / .23)
    body *= sky_tools.clouds.smooth_step((altitude - 2.2) / 7)[:, None]
    cloudy = np.clip((ungraded - .11) / .62, 0, 1)
    core = body * (.22 + .60 * cloudy)
    cloud = np.maximum(cloud, core[:, :, None])
    rgb = np.asarray(image, dtype=np.float32)
    angles = [0, 4, 12, 30, 65, 90]
    colours = np.array([[93, 165, 221], [62, 148, 225], [42, 132, 221],
                        [39, 118, 208], [35, 107, 198], [40, 101, 189]])
    clear = np.stack([np.interp(altitude, angles, channel) for channel in colours.T], axis=1)
    luminance = sky_tools.clouds.exposure.display_rgb(light * 2.7) @ sky_tools.clouds.LUMA
    typical = gaussian_filter1d(np.percentile(luminance, 34, axis=1), 16)
    # Broad skylight variations are gentle. Cloud relief is carried separately.
    clear = clear[:, None, :] + (.12 + .24*low_sky)*(luminance-typical[:, None])[:, :, None]
    azimuth, elevation = np.radians([daylight["azimuth"], daylight["elevation"]])
    cosine = (np.sin(lat)[:, None]*np.sin(elevation) +
              np.cos(lat)[:, None]*np.cos(elevation)*np.cos(lon-azimuth))
    # Perez clear-sky scattering in the horizontal direction (Preetham et al., 1999).
    # At a given altitude the zenith-dependent factor cancels in the luminance ratio.
    # Anchor each row to the existing clear sky, retaining the HDR cloud relief separately.
    turbidity = 2.4
    gamma = np.arccos(np.clip(cosine, -1, 1))
    c = 5.3251 - .0227 * turbidity
    d = .1206 * turbidity - 2.5771
    e = .3703 - .0670 * turbidity
    scattering = 1 + c * np.exp(d * gamma) + e * cosine**2
    ratio = scattering / np.median(scattering, axis=1, keepdims=True)
    # Compress the solar aureole for display and preserve the registered sun disc.
    stops = np.clip(np.log2(ratio), -.50, 1.2)
    clear *= np.exp2(.42 * np.minimum(stops, 0)[:, :, None])
    # The sunward sky gains nearly neutral scattered light. Blend toward daylight
    # white so no individual display channel clips into a saturated cyan band.
    halo = np.clip(stops / 1.2, 0, 1)
    above_horizon = sky_tools.clouds.smooth_step((altitude + 1) / 10)
    halo *= (.35 + .65 * above_horizon[:, None])
    clear += .16 * halo[:, :, None] * (np.array([250., 249., 244.]) - clear)
    # Set the white point from opaque cumulus above the marine horizon.
    # Recover the original luminance differences before the display shoulder.
    log_light = np.log2(np.maximum(light @ sky_tools.clouds.LUMA, .0001))
    cores = (cloud[:, :, 0] > .78) & (altitude[:, None] > 7)
    middle, bright = np.percentile(log_light[cores], [42, 95])
    # Account for the change in cloud illumination with view direction. Fit
    # a broad azimuthal white point only where the column contains cloud.
    azimuth_bins = 32
    samples = np.array_split(np.arange(width), azimuth_bins)
    peaks = np.array([np.percentile(log_light[:, cols][cores[:, cols]], 90)
                      if cores[:, cols].sum() > 32 else np.nan for cols in samples])
    centres = np.array([cols.mean() for cols in samples])
    measured = np.isfinite(peaks)
    if measured.any():
        local_peak = np.interp(np.arange(width), centres[measured], peaks[measured], period=width)
        local_peak = gaussian_filter1d(local_peak, width / 48, mode="wrap")
    else:
        local_peak = bright
    compensation = np.clip(bright - local_peak, 0, 1.4)
    relative = (log_light + compensation - middle) / max(.5, bright - middle)
    white = 236 + 18 * np.tanh(1.65 * relative)
    cloud_colour = white[:, :, None] * np.array([1., .998, .993])
    # Neutralize blue spill in the lit body. Thin wisps and shaded gaps
    # still transmit the underlying sky, especially near the horizon.
    sunlit = sky_tools.clouds.smooth_step((luminance - 140) / 78)[:, :, None]
    cloud += .65 * sunlit * cloud * (1 - cloud)
    # At grazing angles, the HDR chromaticity mask picks up low-contrast
    # marine air as cloud. Fade that veil below the distant cumulus bases.
    horizon_visibility = sky_tools.clouds.smooth_step((altitude - .4) / 5.5)
    cloud *= horizon_visibility[:, None, None]
    # Keep dense cumulus sunlit while opening the translucent, low cloud deck.
    # The neighbourhood weight protects relief within the large cloud heads.
    shallow = (1 - depth) * (1 - sky_tools.clouds.smooth_step((altitude - 10) / 30))[:, None]
    cloud = cloud ** (1 + 1.8 * shallow[:, :, None])
    cloud += .55 * sunlit * depth[:, :, None] * cloud * (1 - cloud)
    # Thick shaded cloud scatters neutral skylight through its base. The
    # HDR interior coverage distinguishes these bases from thin wisps.
    interior = depth * body * np.sqrt(ungraded)
    cloud = np.maximum(cloud, (interior * horizon_visibility[:, None])[:, :, None])
    sunny = clear*(1-cloud) + cloud_colour*cloud
    # Resolve the star and near-disc glare from their registered direction.
    # Bright cloud masses elsewhere carry the shape of this one cloud field.
    radius = np.rad2deg(np.arccos(np.clip(cosine, -1, 1)))
    sun = (1-sky_tools.clouds.smooth_step((radius-.7)/3.5))[:, :, None]
    sunny += sun*(np.maximum(rgb,sunny)-sunny)
    t = np.clip((altitude+5)/5, 0, 1)
    blend = (t*t*(3-2*t))[:, None, None]
    return Image.fromarray(np.rint(np.clip(rgb + blend*(sunny-rgb), 0, 255)).astype('uint8')), hdr


def match_water_horizon(display, previous, scale):
    """Match the low sky in the water probe to the displayed panorama at the scene exposure."""
    encoded = np.asarray(previous.convert("RGB"), dtype=float) / 255
    water = scale * np.where(encoded <= .04045, encoded / 12.92, ((encoded + .055) / 1.055)**2.4)
    height, width = water.shape[:2]
    image = sky_tools.linear(display)
    display_rgb = image.reshape(height, image.shape[0]//height, width, image.shape[1]//width, 3).mean(axis=(1, 3))

    # Undo three.js ACESFilmicToneMapping in linear RGB at the waterfront exposure.
    aces_input = np.array([[.59719, .35458, .04823], [.076, .90834, .01566], [.02840, .13383, .83777]])
    aces_output = np.array([[1.60475, -.53108, -.07367], [-.10208, 1.10813, -.00605], [-.00327, -.07276, 1.07602]])
    fitted = display_rgb @ np.linalg.inv(aces_output).T
    radiances = np.geomspace(1e-5, 256, 16384)
    fit = (radiances * (radiances + .0245786) - .000090537) / (radiances * (.983729*radiances + .432951) + .238081)
    incident = np.interp(np.clip(fitted, 0, .99), fit, radiances)
    linear = np.maximum(0, incident @ np.linalg.inv(aces_input).T) * (.6 / 1.05)

    # Preserve the HDR cloud highlights and join the original probe above 15 degrees.
    altitude = (.5 - (np.arange(height) + .5) / height) * 180
    smooth = sky_tools.clouds.smooth_step
    band = smooth((altitude + 2)/2) * (1 - smooth((altitude - 5)/10))
    weight = band[:, None] * (1 - smooth((np.max(display_rgb, axis=2) - .76)/.19))
    return sky_tools.encoded((water + (linear - water)*weight[:, :, None]) / scale)


def reflected_clouds(display, hdr, previous, daylight, scale):
    """Reconstruct incident sky light in the same directions as the visible clouds."""
    clouds = sky_tools.clouds
    old_rgb = sky_tools.linear(previous) * scale
    height, width = old_rgb.shape[:2]
    image_width, image_height = display.size
    rgb = sky_tools.linear(display).reshape(
        height, image_height//height, width, image_width//width, 3
    ).mean(axis=(1, 3), dtype=float)
    luma = rgb @ clouds.LUMA

    # Invert the viewing curve on neutral exposures. Above its shoulder the
    # disk-free HDR supplies the extra radiance carried by bright cloud tops.
    stops = np.linspace(-12, 7, 1800)
    grey = np.tile(np.exp2(stops)[:, None], (1, 3))
    swatches = Image.fromarray(clouds.exposure.display_rgb(grey)[:, None, :])
    transfer = sky_tools.linear(swatches)[:, 0] @ clouds.LUMA
    unique, indices = np.unique(transfer, return_index=True)
    incident = np.exp2(np.interp(np.clip(luma, 0, .95), unique, stops[indices]))
    latitude = (.5 - (np.arange(height) + .5)/height) * np.pi
    longitude = ((np.arange(width) + .5)/width - .5) * 2*np.pi
    elevation, azimuth = np.radians([daylight["elevation"], daylight["azimuth"]])
    cosine = (np.sin(latitude)[:, None]*np.sin(elevation)
              + np.cos(latitude)[:, None]*np.cos(elevation)*np.cos(longitude-azimuth))
    disk = cosine > np.cos(np.radians(1.5))
    ring = (cosine > np.cos(np.radians(3))) & ~disk
    # The water shader adds the directional sun glint separately.
    incident[disk] = np.median(incident[ring])
    rgb[disk] = np.median(rgb[ring], axis=0)
    luma = rgb @ clouds.LUMA
    sunlit = (luma > .90) & (latitude[:, None] > 0)
    hdr_luma = hdr @ clouds.LUMA
    highlight = hdr_luma / max(.001, np.median(hdr_luma[sunlit]))
    incident *= 1 + clouds.smooth_step((luma-.90)/.10)*np.clip(highlight-1, 0, 1)
    new = rgb * incident[:, :, None] / np.maximum(luma[:, :, None], .0001)

    # Preserve the calibrated spectrum at each elevation of the hemisphere.
    # Low-angle light dominates the sea when looking across from the bank.
    def band_mean(pixels):
        return gaussian_filter1d(pixels.mean(axis=1), 2.5, axis=0, mode="nearest")[:, None, :]

    target = band_mean(old_rgb)
    pattern = np.maximum(new, 1e-5) / np.maximum(band_mean(new), 1e-5)
    new = target * pattern**.78
    new *= target / np.maximum(band_mean(new), 1e-5)
    mix = clouds.smooth_step((np.degrees(latitude)+2)/3)[:, None, None]
    previous = sky_tools.encoded((old_rgb + mix*(new-old_rgb))/scale)
    return match_water_horizon(display, previous, scale)


def bake(assets, output, clouds):
    sky = json.loads((SCENE / "references/waterfront-before-sunny.json").read_text())
    original = sunny.read_asset(assets, sky["texture"], ".jpeg")
    water_size = sunny.read_asset(assets, sky["radiance"]["waterTexture"], ".png").size
    display, hdr = sunny_panorama(original, clouds, sky["daylight"], water_size)
    output.mkdir(parents=True, exist_ok=True)
    # Effective ground reflectance for the open waterfront and paved city blocks.
    sunny.save_daylight(assets, output, original, display, sky, sunlit_ground=(.34, .325, .295),
                        air_half_distance=78000, direct_fraction=.79, diffuse_gain=3.2,
                        water_sky=lambda image, previous: reflected_clouds(
                            image, hdr, previous, sky["daylight"], sky["radiance"]["scale"]))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("clouds", type=Path, help="Poly Haven Sunflowers (Pure Sky), 4K HDR")
    parser.add_argument("--assets", type=Path, default=SCENE / "assets")
    args = parser.parse_args()
    bake(args.assets, args.output, args.clouds)
