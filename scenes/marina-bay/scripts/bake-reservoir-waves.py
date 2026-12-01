"""Generate linear wave slope/moment maps and their quarter-cycle phases used by the Web viewer."""
import argparse
from pathlib import Path

import numpy as np
from PIL import Image


def save_slopes(path, gradient):
    signed = np.rint(127.5 + 36 * gradient).clip(0, 255)
    represented = (signed - 127.5) / 36
    moments = represented**2 * [28, 23] + [1, 32]
    channels = np.concatenate([signed, moments], axis=-1)
    # Prefilter the signed slope and squared slope separately. Subsequent GPU
    # mip levels can recover the unresolved variance from their difference.
    texels = channels.reshape(256, 2, 256, 2, 4).mean(axis=(1, 3))
    image = Image.fromarray(np.uint8(np.rint(texels).clip(0, 255)))
    image.save(path, lossless=True, exact=True, method=6)


def bake(output):
    output.mkdir(parents=True, exist_ok=True)
    rng = np.random.default_rng(1066)
    size = 512
    bands = [("gravity", 32, 0.35, 6, (0.1911, 1.8816)),
             ("ripples", 8, 6, 43, (0.135, 1.05))]
    for name, period, low, high, velocity in bands:
        axis = 2 * np.pi * np.fft.fftfreq(size, period / size)
        kx, ky = np.meshgrid(axis, axis)
        frequency = np.maximum(np.hypot(kx, ky), 0.001)
        # Directionally spread k^-4 height spectrum, windowed at both ends.
        direction = 0.12 + 0.88 * np.square(ky / frequency)
        power = direction * np.exp(-(low / frequency)**2 - (frequency / high)**4) / frequency**4
        height = np.fft.fft2(rng.normal(size=(size, size))) * np.sqrt(power)
        slopes = np.stack([1j * k * height for k in (kx, ky)])
        gradient = np.fft.ifft2(slopes).real
        rms = np.sqrt(np.mean(np.sum(gradient**2, axis=0)))
        save_slopes(output / f"reservoir-{name}.webp", np.moveaxis(gradient / rms, 0, -1))

        # Evolve modes in the translating wave frame using gravity and surface tension.
        advection = kx * velocity[0] + ky * velocity[1]
        residual = np.sqrt(9.81 * frequency + 7.2e-5 * frequency**3) * np.sign(advection) - advection
        quarter = np.fft.ifft2(slopes * (-1j * np.sign(residual))).real
        save_slopes(output / f"reservoir-{name}-phase.webp", np.moveaxis(quarter / rms, 0, -1))

        # Fit a single residual frequency to the spectrum at the two observed film intervals.
        energy = np.abs(height)**2 * (kx**2 + ky**2)
        lags = np.array([2, 5]) / 24
        target = [np.average(np.cos(residual * lag), weights=energy) for lag in lags]
        rates = np.linspace(0, 16, 1601)
        errors = np.sum((np.cos(rates[:, None] * lags) - target)**2, axis=1)
        print(f"{name} phase rate {rates[np.argmin(errors)]:.2f} rad/s")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    bake(parser.parse_args().output)
