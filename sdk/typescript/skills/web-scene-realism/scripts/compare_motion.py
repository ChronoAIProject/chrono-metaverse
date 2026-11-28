"""Compare consecutive lossless sRGB route frames against a reference. Requires Pillow and NumPy."""

import argparse
import json
from pathlib import Path

import numpy as np

from compare_frames import check_size, difference, linear_luminance, read_frame, srgb_table, threshold


def numbered_frames(folder):
    frames = {}
    for path in folder.glob("*.png"):
        if path.stem.isascii() and path.stem.isdecimal():
            number = int(path.stem)
            if number in frames:
                raise ValueError(f"Duplicate frame number {number} in {folder}.")
            frames[number] = path
    numbers = sorted(frames)
    if len(numbers) < 2 or any(b != a + 1 for a, b in zip(numbers, numbers[1:])):
        raise ValueError(f"Expected consecutive numbered PNG frames in {folder}.")
    return frames


def display_blocks(values, size, scale):
    width, height = size
    return values.reshape(height, scale, width, scale)


def compare(args):
    folders = [args.before, args.after, args.reference, *args.repeat, *args.repeat_reference]
    sequences = [numbered_frames(folder) for folder in folders]
    for folder, frames in zip(folders[1:], sequences[1:]):
        if frames.keys() != sequences[0].keys():
            raise ValueError(f"The frame numbers in {folder} differ from {args.before}.")

    table = srgb_table()
    size = None
    previous = None
    totals = {kind: np.zeros(2) for kind in ("static", "motion")}
    samples = dict(static=0, motion=0)
    rows = []
    for number in sorted(sequences[0]):
        paths = [frames[number] for frames in sequences]
        images = [read_frame(path, keep_alpha=args.opaque_only) for path in paths]
        size = size or images[0].size
        reference_size = tuple(length * args.reference_scale for length in size)
        reference_indices = {2, *range(3 + len(args.repeat), len(images))}
        for i, (image, path) in enumerate(zip(images, paths)):
            check_size(image, reference_size if i in reference_indices else size, path)
        stable = np.ones((size[1], size[0]), dtype=bool)
        if args.opaque_only:
            for i, image in enumerate(images):
                opaque = np.asarray(image.getchannel("A")) == 255
                if i in reference_indices:
                    opaque = display_blocks(opaque, size, args.reference_scale).all(axis=(1, 3))
                stable &= opaque
            images = [image.convert("RGB") for image in images]
        before, after, reference, *repeats = images
        for repeat in repeats[:len(args.repeat)]:
            stable &= np.asarray(difference(before, repeat)) <= args.noise
        for repeat in repeats[len(args.repeat):]:
            same = np.asarray(difference(reference, repeat)) <= args.noise
            stable &= display_blocks(same, size, args.reference_scale).all(axis=(1, 3))
        target = display_blocks(linear_luminance(reference, table), size, args.reference_scale)
        target = target.mean(axis=(1, 3))
        # Differencing signed residuals gives the error in the inter-frame change,
        # including changes that go the wrong way at the correct amplitude.
        residuals = [linear_luminance(image, table) - target for image in (before, after)]
        samples["static"] += int(stable.sum())
        totals["static"] += [np.abs(error[stable]).sum() for error in residuals]
        row = {"frame": number, "stable_pixels": int(stable.sum())}
        if previous is not None:
            old_errors, old_stable = previous
            pair = stable & old_stable
            row["stable_pair_pixels"] = int(pair.sum())
            samples["motion"] += row["stable_pair_pixels"]
            totals["motion"] += [
                np.abs(error[pair] - old_error[pair]).sum()
                for error, old_error in zip(residuals, old_errors)
            ]
        rows.append(row)
        previous = residuals, stable

    result = {"size": size, "reference": str(args.reference), "frames": rows}
    if args.reference_scale != 1:
        result["reference_scale"] = args.reference_scale
    for kind, sums in totals.items():
        count = samples[kind]
        before, after = sums / count if count else (None, None)
        result[kind] = {"pixel_samples": count, "before_mae": before, "after_mae": after}
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("before", type=Path)
    parser.add_argument("after", type=Path)
    parser.add_argument("--reference", required=True, type=Path)
    parser.add_argument("--reference-scale", default=1, type=int, metavar="N",
                        help="Reference pixels per display pixel on each axis. "
                             "Area-average reference luminance in linear light.")
    parser.add_argument("--repeat", action="append", default=[], type=Path,
                        help="Repeated or restored baseline route. May be repeated.")
    parser.add_argument("--repeat-reference", action="append", default=[], type=Path,
                        help="Repeat of the same reference render. May be repeated.")
    parser.add_argument("--opaque-only", action="store_true",
                        help="Measure only pixels fully opaque in every input for that frame.")
    parser.add_argument("--noise", default=0, type=threshold,
                        help="Maximum per-channel 8-bit difference between repeated renders.")
    args = parser.parse_args()
    if args.reference_scale < 1:
        parser.error("--reference-scale must be a positive integer.")
    try:
        print(json.dumps(compare(args), indent=2, allow_nan=False))
    except (ValueError, OSError) as error:
        parser.error(str(error))


if __name__ == "__main__":
    main()
