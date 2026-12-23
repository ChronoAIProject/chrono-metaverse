# /// script
# requires-python = ">=3.12"
# dependencies = ["pillow==13.0.0"]
# ///
"""把同机位图、运动路线和模型组合成可离线浏览的静态页。"""

import hashlib
import json
from pathlib import Path

from PIL import Image, ImageChops

HERE = Path(__file__).resolve().parent
OUT = HERE.parents[1] / ".scene-audit/upgrade"


def read(file):
    return json.loads((OUT / file).read_bytes())


def main():
    keys = list(json.loads((HERE / "views.json").read_bytes()))
    summary = read("summary.json")
    if not (OUT / "Marina-Bay.zip").is_file():
        raise ValueError("请先生成模型和回滚清单")
    report = read("blender.json")
    if report["candidate"] != summary["candidate"]:
        raise ValueError("工程与候选版本不一致")
    for name, meta in report["files"].items():
        if (OUT / (name + ".blend")).stat().st_size != meta["bytes"]:
            raise ValueError(name)
    # 上一轮试铺仅作额外的对照。全新工作区可直接对照原版。
    previous = all((OUT / f"combined-{key}.png").is_file() for key in keys)
    for name in ["base", "upgraded"]:
        frames = read(name + "-frames.json")
        video = read(name + "-movie.json")
        expected = summary["source" if name == "base" else "candidate"]
        if (
            frames["source"] != expected
            or video["source"] != expected
            or not (OUT / (name + ".mp4")).stat().st_size
        ):
            raise ValueError(name)
        for key in keys:
            path = OUT / f"{name}-{key}.png"
            if (
                hashlib.sha256(path.read_bytes()).hexdigest()
                != frames["frames"][key]["sha256"]
            ):
                raise ValueError(path)
            with Image.open(path) as image:
                if image.size != (1280, 720):
                    raise ValueError(key)
                if name == "upgraded":
                    image.convert("RGB").resize(
                        (400, 225), Image.Resampling.LANCZOS
                    ).save(OUT / f"thumb-{key}.jpg", quality=89)
    changes = {}
    for k in keys:
        new = Image.open(OUT / f"upgraded-{k}.png").convert("RGB")
        changes[k] = {}
        for old in ["combined", "base"] if previous else ["base"]:
            diff = ImageChops.difference(
                new, Image.open(OUT / f"{old}-{k}.png").convert("RGB")
            )
            r, g, b = diff.split()
            strong = sum(
                ImageChops.lighter(r, ImageChops.lighter(g, b)).histogram()[9:]
            )
            if not strong:
                raise ValueError((k, old))
            changes[k][old] = strong
    (OUT / "differences.json").write_text(json.dumps(changes, indent=2))
    html = (HERE / "gallery.html").read_text()
    for asset in ("vegetation/comparison.png", "ground/ground-samples.jpg"):
        if not (OUT / asset).is_file():
            start = html.index('<a href="' + asset + '"')
            html = html[:start] + html[html.index("</a>", start) + 4 :]
    (OUT / "index.html").write_text(
        html.replace("/*PREVIOUS*/false", json.dumps(previous))
    )
    print(
        len(keys),
        "机位",
        "各机位变化像素下限",
        {kind: min(rec[kind] for rec in changes.values()) for kind in changes[keys[0]]},
    )


if __name__ == "__main__":
    main()
