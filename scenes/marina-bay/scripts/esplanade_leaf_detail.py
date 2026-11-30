"""Resolve scanned foliage in the two Esplanade materials.

The reference maps contain the CC0 Poly Haven Island Tree 01 and Jacaranda Tree
in stacked halves. Each of the five depth slices was rasterised from the leaf and
branch triangles at 960 px, using their source UV transforms and alpha masks, and
box-filtered to 320 px. The sky map records five upper-hemisphere visibility tests
at those same texels, with a quarter weight overhead and the rest at 37° elevation.
"""

import numpy as np
from PIL import Image
from scipy.ndimage import distance_transform_edt, gaussian_filter


def linear(values):
    return np.where(values <= .04045, values / 12.92, ((values + .055) / 1.055) ** 2.4)


def srgb(values):
    values = np.clip(values, 0, 1)
    encoded = np.where(values <= .0031308, values * 12.92, 1.055 * values ** (1 / 2.4) - .055)
    return np.rint(255 * encoded).astype(np.uint8)


def project_crown_detail(base, references):
    """Keep the surveyed crown tones while resolving leaf gaps and local skylight occlusion."""
    with Image.open(references / "esplanade-leaf-scan.webp") as scan_file:
        scan = scan_file.convert("RGBA")
    with Image.open(references / "esplanade-leaf-sky.webp") as sky_file:
        sky = sky_file.convert("L")
    if scan.size != sky.size or scan.size != (base.width * 2, base.height * 2):
        raise ValueError("Expected projected leaf and sky maps at twice the base atlas resolution")

    result = Image.new("RGBA", scan.size)
    tile = base.width // 5
    for row, column in np.ndindex(6, 5):
        x, y = column * tile, row * tile
        cell = (x, y, x + tile, y + tile)
        box = tuple(n * 2 for n in cell)
        coarse = base.crop(cell)
        size = (2 * tile, 2 * tile)
        color = np.asarray(coarse.convert("RGB").resize(size, Image.Resampling.BILINEAR), np.float32) / 255
        mask = np.asarray(coarse.getchannel("A").resize(size, Image.Resampling.BILINEAR), np.float32) / 255
        leaves = np.asarray(scan.crop(box), np.float32) / 255
        visible_sky = np.asarray(sky.crop(box), np.float32) / 255

        # Calibrate coverage over several leaf clusters while preserving smaller holes in each slice.
        coverage = leaves[:, :, 3]
        target = gaussian_filter(mask, 6)
        average = gaussian_filter(coverage, 6)
        alpha = np.where(
            average > target,
            coverage * target / np.maximum(.002, average),
            1 - (1 - coverage) * (1 - target) / np.maximum(.002, 1 - average),
        )

        # Each texel records a scanned leaf and the visible fraction of its upper hemisphere.
        # Keep a diffuse fill for the shaded leaves and remove light gradients already in the base.
        irradiance = linear(leaves[:, :, :3]) * (.25 + .75 * visible_sky[:, :, None])
        mean = gaussian_filter(irradiance * coverage[:, :, None], (6, 6, 0)) / np.maximum(
            .00001, average[:, :, None]
        )
        detail = np.clip((irradiance + .005) / (mean + .005), .22, 3.)
        neighbours = distance_transform_edt(coverage < .02, return_distances=False, return_indices=True)
        rgb = srgb(linear(color) * detail[tuple(neighbours)])
        opacity = np.rint(255 * np.clip(alpha, 0, 1)).astype(np.uint8)
        result.paste(Image.fromarray(np.dstack((rgb, opacity))), box)

    # Filter the opacity reconstruction at half a texel before MSAA and mip filtering in the renderer.
    alpha = gaussian_filter(np.asarray(result.getchannel("A"), np.float32), .5)
    result.putalpha(Image.fromarray(np.rint(alpha).astype(np.uint8)))
    result.format = "PNG"
    return result
