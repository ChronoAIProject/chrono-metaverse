"""本地交接包仅含派生模型、来源说明和增量。依赖原 349 版，不附第三方地图缓存。"""

import hashlib
import json
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / ".scene-audit/upgrade"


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
    temp = OUT / "Marina-Bay.zip.tmp"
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
        for name in [
            "vegetation/report.json",
            "ground/report.json",
            "occlusion.json",
            "summary.json",
            "delta.json",
        ]:
            write(name, (OUT / name).read_bytes())
        for name in [
            "vegetation.md",
            "ground.md",
            "edition.json",
            "vegetation.v1.json",
            "ground.v1.json",
        ]:
            write(name, Path(__file__).with_name(name).read_bytes())
        write(
            "说明.txt",
            """滨海湾外景 · 349 版本地增量
依赖原 349 版快照、静态资产和配套网页着色器。模型按 SHA-256 收录在 assets 目录。
summary.json 按实体记录模型摘要、原始包围盒和预算。delta.json 保存逐项修改和撤销时的前后值。
应用前须验证基线摘要、实体原值、地块权限和模型。回滚时逐项验证现值。禁止直接覆盖已有编辑。
本地交接使用，未含地图瓦片或直播内容。逐项归属见各实体 props 及相应 report.json。
王棕改编自 0 A.D. / Wildfire Games，底色和反光已调整，沿用 CC BY-SA 3.0。
https://creativecommons.org/licenses/by-sa/3.0/
""".encode(),
        )
        write("checksums.json", json.dumps(index, sort_keys=True, indent=2).encode())
    with zipfile.ZipFile(temp) as archive:
        if len(index) != len(archive.namelist()):
            raise ValueError("交接清单不完整")
        for name, sha in index.items():
            if digest(archive.read(name)) != sha:
                raise ValueError(name)
    output = OUT / "Marina-Bay.zip"
    temp.replace(output)
    print(
        "已回读", len(index), "项", output.stat().st_size, digest(output.read_bytes())
    )


if __name__ == "__main__":
    make()
