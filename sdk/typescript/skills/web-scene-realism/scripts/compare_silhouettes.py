"""Compare equal-resolution, view-matched black and white PNG masks. Requires Pillow."""

import argparse
import json
from pathlib import Path
from statistics import median

from PIL import Image, ImageChops


def read_mask(path):
    with Image.open(path) as image:
        if image.mode not in ("1", "L"):
            raise ValueError(f"{path} must contain a single grayscale coverage channel.")
        return image.convert("L").point(lambda value: 255 if value >= 128 else 0)


def files(directory):
    return {path.name: path for path in directory.glob("*.png") if path.is_file()}


def compare(reference, model):
    references, models = files(reference), files(model)
    if not references or references.keys() != models.keys():
        raise ValueError("Both directories must contain the same nonempty set of PNG filenames.")
    views = {}
    for name, path in sorted(references.items()):
        expected, actual = read_mask(path), read_mask(models[name])
        if expected.size != actual.size:
            raise ValueError(f"{name} has different reference and model dimensions.")
        target = expected.histogram()[255]
        drawn = actual.histogram()[255]
        overlap = ImageChops.darker(expected, actual).histogram()[255]
        union = target + drawn - overlap
        views[name] = {
            "reference_pixels": target,
            "model_pixels": drawn,
            "missed_pixels": target - overlap,
            "extra_pixels": drawn - overlap,
            "missed_fraction_of_reference": (target - overlap) / target if target else None,
            "extra_fraction_of_reference": (drawn - overlap) / target if target else None,
            "iou": overlap / union if union else None,
        }
    summary = {}
    for key in ("missed_fraction_of_reference", "extra_fraction_of_reference", "iou"):
        valid = [row[key] for row in views.values() if row[key] is not None]
        summary[key] = median(valid) if valid else None
    return {"views": views, "median_across_views": summary}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("reference", type=Path)
    parser.add_argument("model", type=Path)
    args = parser.parse_args()
    try:
        result = compare(args.reference, args.model)
    except (OSError, ValueError) as error:
        parser.error(str(error))
    print(json.dumps(result, indent=2, allow_nan=False))


if __name__ == "__main__":
    main()
