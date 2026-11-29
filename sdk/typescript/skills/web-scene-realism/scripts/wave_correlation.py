"""Measure temporal correlation in aligned water crops. Requires OpenCV, Pillow and NumPy."""

import argparse
from collections import deque
import json
from pathlib import Path

import cv2
import numpy as np

from compare_motion import numbered_frames


def measure(folder, mask_path, fps, lags):
    frames = sorted(numbered_frames(folder).items())
    largest = max(lags)
    if fps <= 0 or not np.isfinite(fps) or min(lags) < 1 or largest >= len(frames):
        raise ValueError("Use a positive frame rate and lags shorter than the sequence.")
    size = None
    mask = None
    history = deque(maxlen=largest)
    correlations = {lag: [] for lag in lags}
    for number, path in frames:
        gray = cv2.imread(str(path), cv2.IMREAD_GRAYSCALE)
        if gray is None:
            raise ValueError(f"Unreadable frame {number}.")
        if size is None:
            size = gray.shape
            mask = np.ones(size, dtype=bool)
            if mask_path:
                image = cv2.imread(str(mask_path), cv2.IMREAD_GRAYSCALE)
                if image is None or image.shape != size:
                    raise ValueError("The water mask must match the frame dimensions.")
                mask = image > 127
            # Discard the same five-pixel border as the reference-footage analysis.
            mask[:5] = mask[-5:] = False
            mask[:, :5] = mask[:, -5:] = False
            if not mask.any():
                raise ValueError("No water pixels remain inside the crop.")
        if gray.shape != size:
            raise ValueError(f"Frame {number} has different dimensions.")
        values = gray.astype(np.float32)
        band = cv2.GaussianBlur(values, (0, 0), 1) - cv2.GaussianBlur(values, (0, 0), 4)
        water = band[mask]
        norm = np.linalg.norm(water)
        # A constant frame supplies no temporal contrast for this measure.
        current = water / norm if norm > 1e-4 * np.sqrt(water.size) else None
        for lag, pairs in correlations.items():
            if len(history) >= lag and current is not None and history[-lag] is not None:
                pairs.append(float(np.dot(current, history[-lag])))
        history.append(current)
    if any(not pairs for pairs in correlations.values()):
        raise ValueError("At least one lag has no frame pair with measurable water contrast.")
    return {
        "frames": len(frames),
        "fps": fps,
        "waterPixels": int(mask.sum()),
        "lags": [
            {"frames": lag, "seconds": lag / fps, "pairs": len(pairs),
             "correlation": float(np.median(pairs))}
            for lag, pairs in correlations.items()
        ],
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path, help="Consecutive, numbered grayscale or RGB PNGs.")
    parser.add_argument("--fps", required=True, type=float)
    parser.add_argument("--mask", type=Path, help="White pixels select open water inside each crop.")
    parser.add_argument("--lags", type=int, nargs="+", default=[1, 2, 3, 4, 6, 8, 12, 18])
    args = parser.parse_args()
    try:
        result = measure(args.folder, args.mask, args.fps, sorted(set(args.lags)))
    except (ValueError, OSError) as error:
        parser.error(str(error))
    print(json.dumps(result, indent=2, allow_nan=False))


if __name__ == "__main__":
    main()
