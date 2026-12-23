# /// script
# requires-python = ">=3.12"
# dependencies = ["pillow==13.0.0"]
# ///
"""逐帧验证机位和 PNG，生成浮尔顿路的离线对照页。"""

import hashlib
import json
import math
from pathlib import Path

from PIL import Image, ImageChops

SRC = Path(__file__).resolve().parent
OUT = SRC.parents[2] / ".scene-audit/street"


def read(path):
    return json.loads(path.read_bytes())


def check(value, message):
    if not value:
        raise ValueError(message)


def checked(path, digest):
    raw = path.read_bytes()
    check(hashlib.sha256(raw).hexdigest() == digest, f"文件摘要不一致 {path}")


def main():
    labels = read(SRC / "labels.json")
    views = read(SRC / "views.json")
    summary = read(OUT / "summary.json")
    project = read(OUT / "blender.json")
    check(views.keys() == labels.keys(), "机位与说明不匹配")
    check(
        project["candidate"]
        == summary["candidate"]
        == read(OUT / "walk/inputs.json")["source"],
        "漫游或工程过期",
    )
    for file, spec in project["files"].items():
        check(
            (OUT / (file + ".blend")).stat().st_size == spec["bytes"],
            "工程文件长度不符",
        )
    images = {}
    indices = set()
    for name, source, version in [
        ("base", OUT.parent / "upgrade", summary["source"]),
        ("upgraded", OUT, summary["candidate"]),
    ]:
        checked(source / "candidate.json", version)
        report = read(OUT / f"{name}-frames.json")
        movie = read(OUT / f"{name}-movie.json")
        indices.update([movie["index"], report["index"]])
        check(
            movie["source"] == version
            and not movie["errors"]
            and movie["movie"]["frames"] == 288
            and movie["movie"]["fps"] == 24,
            "录像与场景不匹配",
        )
        checked(OUT / f"{name}.mp4", movie["movie"]["sha256"])
        check(
            report["source"] == version
            and not report["errors"]
            and report["frames"].keys() == views.keys(),
            "画面与场景不匹配",
        )
        images[name] = {}
        for key, frame in report["frames"].items():
            eye, target = views[key]
            check(
                frame["target"] == target and math.dist(frame["eye"], eye) < 1e-7,
                "相机偏移",
            )
            check(
                frame["map"]["mapReady"] == "true"
                and frame["map"]["modelsLoaded"] == "507"
                and not frame["glError"],
                "图层未就绪",
            )
            path = OUT / f"{name}-{key}.png"
            checked(path, frame["sha256"])
            with Image.open(path) as frame_image:
                check(frame_image.size == (1280, 720), "分辨率不匹配")
                images[name][key] = frame_image.convert("RGB")
    check(len(indices) == 1, "两版录像和静帧必须使用同一份瓦片索引")
    result = {}
    for key, b in images["upgraded"].items():
        d = ImageChops.difference(images["base"][key], b)
        r, g, blue = d.split()
        h = ImageChops.lighter(ImageChops.lighter(r, g), blue).histogram()
        result[key] = {"changed": sum(h[1:]), "over8": sum(h[9:])}
        b.resize((288, 162), Image.Resampling.LANCZOS).save(
            OUT / f"thumb-{key}.jpg", quality=88
        )
    check(
        all(result[k]["over8"] > 1000 for k in ["shop", "arcade", "neighbours"]),
        "关键视角未出现变化",
    )
    page = (SRC / "gallery.html").read_text()
    credits = (
        (SRC.parent / "gallery.html")
        .read_text()
        .split('<footer class="credits">')[1]
        .split("</footer>")[0]
    )
    credits = credits[credits.index("王棕素材") :]
    page = page.replace("<!-- credits -->", credits).replace(
        "/* labels */ {}", json.dumps(labels, ensure_ascii=False)
    )
    (OUT / "diff.json").write_text(
        json.dumps(
            {
                "source": summary["source"],
                "candidate": summary["candidate"],
                "frames": result,
            },
            indent=2,
        )
    )
    (OUT / "index.html").write_text(page)
    print(result)


if __name__ == "__main__":
    main()
