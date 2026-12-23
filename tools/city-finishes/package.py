"""本地交接包仅含派生模型、来源说明和增量。依赖原 349 版，不附第三方地图缓存。"""

import hashlib
import json
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
STREET = "--street" in sys.argv
OUT = ROOT / ".scene-audit" / ("street" if STREET else "upgrade")


def load(name):
    return json.loads((OUT / name).read_bytes())


def digest(data):
    return hashlib.sha256(data).hexdigest()


def make():
    summary = load("summary.json")
    files = load("files.json")
    delta = load("delta.json")
    candidate = (OUT / "candidate.json").read_bytes()
    if summary["candidate"] != digest(candidate):
        raise ValueError("候选摘要不符")
    changed = {e["id"]: e for e in delta["changes"]}
    index = {}
    output = OUT / ("Fullerton.zip" if STREET else "Marina-Bay.zip")
    temp = output.with_suffix(".zip.tmp")
    with zipfile.ZipFile(temp, "w") as archive:

        def write(name, data):
            archive.writestr(zipfile.ZipInfo(name), data)
            index[name] = digest(data)

        for name, model in summary["results"].items():
            sha = model["hash"]
            path = (ROOT / files[sha]).resolve()
            if (
                not path.is_relative_to(OUT)
                or changed[name]["after"]["assetHash"] != sha
            ):
                raise ValueError(name)
            glb = path.read_bytes()
            if digest(glb) != sha:
                raise ValueError(name)
            key = "assets/" + sha + ".glb"
            if key not in index:
                write(key, glb)
        reports = (
            [
                "front/report.json",
                "trees/report.json",
                "verge/report.json",
                "blender.json",
            ]
            if STREET
            else [
                "vegetation/report.json",
                "ground/report.json",
                "occlusion.json",
            ]
        )
        for name in [*reports, "summary.json", "delta.json"]:
            write(name, (OUT / name).read_bytes())
        source = Path(__file__).parent
        if STREET:
            source /= "street"
        configs = (
            ["front.v1.json", "trees.v1.json", "verge.v1.json", "trees.md", "verge.md"]
            if STREET
            else [
                "vegetation.md",
                "ground.md",
                "edition.json",
                "vegetation.v1.json",
                "ground.v1.json",
            ]
        )
        for name in configs:
            write(name, (source / name).read_bytes())
        write(
            "说明.txt",
            (
                """浮尔顿路 · 本地网页增量
依赖上轮城市材质版本及对应网页渲染器。输入摘要见 summary.json 的 source。
四份 GLB 含 Blender 加工的近景细节，街铺为设计估算。反射图集取自本地上版网页。
原模型、来源署名和许可按 delta.json 的 before 与 after 记录。贴图含 Poly Haven 和 ambientCG 的 CC0 素材。
仅供本地试验。引用的第三方地图及影像另有使用限制，未附地图缓存。保留素材原有许可。
网页版先检查输入、资产摘要、权限、原始实体，确认一致后才可应用。撤销时同样核对现值。
"""
                if STREET
                else """滨海湾外景 · 349 版本地增量
依赖原 349 版快照、静态资产和配套网页着色器。模型按 SHA-256 收录在 assets 目录。
summary.json 按实体记录模型摘要、原始包围盒和预算。delta.json 保存逐项修改和撤销时的前后值。
应用前须验证基线摘要、实体原值、地块权限和模型。回滚时逐项验证现值。禁止直接覆盖已有编辑。
本地交接使用，未含地图瓦片或直播内容。逐项归属见各实体 props 及相应 report.json。
王棕改编自 0 A.D. / Wildfire Games，底色和反光已调整，沿用 CC BY-SA 3.0。
https://creativecommons.org/licenses/by-sa/3.0/
"""
            ).encode(),
        )
        write("checksums.json", json.dumps(index, sort_keys=True, indent=2).encode())
    with zipfile.ZipFile(temp) as archive:
        if len(index) != len(archive.namelist()):
            raise ValueError("交接清单不完整")
        for name, sha in index.items():
            if digest(archive.read(name)) != sha:
                raise ValueError(name)
    temp.replace(output)
    print(
        "已回读", len(index), "项", output.stat().st_size, digest(output.read_bytes())
    )


if __name__ == "__main__":
    make()
