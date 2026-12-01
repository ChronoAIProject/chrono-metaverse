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
    return resolve_leaf_edges(result, references)

def resize_field(field, size):
    return np.asarray(Image.fromarray(field.astype(np.float32)).resize(size, Image.Resampling.LANCZOS))


def block_mean(field):
    return (field[::2, ::2] + field[1::2, ::2] + field[::2, 1::2] + field[1::2, 1::2]) * .25


def double(field):
    return np.repeat(np.repeat(field, 2, axis=0), 2, axis=1)


def resolve_leaf_tile(original, leaves, sky, size):
    # Match the surveyed optical coverage within each source texel.
    coverage = leaves[:, :, 3]
    target = double(original[:, :, 3])
    sampled = double(block_mean(coverage))
    opacity = np.where(
        target < sampled, coverage * target / np.maximum(1e-6, sampled),
        1 - (1 - coverage) * (1 - target) / np.maximum(1e-6, 1 - sampled),
    )
    nearest = distance_transform_edt(coverage < .02, return_indices=True, return_distances=False)
    light = (linear(leaves[:, :, :3]) * (.25 + .75 * sky[:, :, None]))[tuple(nearest)]
    local = block_mean(light * opacity[:, :, None]) / np.maximum(.0001, block_mean(opacity)[:, :, None])
    residual = (light + .007) / (double(local) + .007)
    projected = srgb(linear(double(original[:, :, :3])) * np.clip(residual, .45, 2.2))
    projected = projected.astype(np.float32) / 255
    opacity = np.rint(255 * np.clip(opacity, 0, 1)).astype(np.float32) / 255

    base_alpha = np.clip(resize_field(original[:, :, 3], size), 0, 1)
    edge_alpha = np.clip(resize_field(opacity, size), 0, 1)
    base_color = np.stack([resize_field(linear(original[:, :, c]), size) for c in range(3)], axis=-1)
    edge_color = np.stack([resize_field(linear(projected[:, :, c]) * opacity, size) for c in range(3)], axis=-1)
    # Give transparent texels the surrounding leaf colour so mip filtering preserves lit edges.
    edge_color = (edge_color + base_color * .18) / (edge_alpha[:, :, None] + .18)
    weight = np.clip(gaussian_filter(edge_alpha, .85) * 1.4, 0, 1)
    color = srgb(base_color + .42 * weight[:, :, None] * (edge_color - base_color))
    alpha = np.rint(255 * (.7 * base_alpha + .3 * edge_alpha)).astype(np.uint8)
    return Image.fromarray(np.dstack((color, alpha)))


def resolve_leaf_edges(base, references):
    """Reconstruct the leaf gaps of both stands from 640-pixel depth slices of the CC0 scans."""
    source_size = 640
    tile_size = (400, 340)
    result = Image.new("RGBA", (5 * tile_size[0], 6 * tile_size[1]))
    with (Image.open(references / "esplanade-leaf-scan-640.webp") as leaves,
          Image.open(references / "esplanade-leaf-sky-640.webp") as sky):
        if base.size != (1600, 1920) or leaves.size != (3200, 3840) or sky.size != leaves.size:
            raise ValueError("Unexpected Esplanade crown atlas dimensions")
        leaf_pixels, sky_pixels = leaves.convert("RGBA"), sky.convert("L")
        for row, column in np.ndindex(6, 5):
            x, y = column * source_size, row * source_size
            box = (x, y, x + source_size, y + source_size)
            rgba = np.asarray(leaf_pixels.crop(box), np.float32) / 255
            irradiance = np.asarray(sky_pixels.crop(box), np.float32) / 255
            original = np.asarray(base.crop(tuple(i // 2 for i in box)), np.float32) / 255
            tile = resolve_leaf_tile(original, rgba, irradiance, tile_size)
            result.paste(tile, (column * tile_size[0], row * tile_size[1]))
    result.format = "PNG"
    return result
