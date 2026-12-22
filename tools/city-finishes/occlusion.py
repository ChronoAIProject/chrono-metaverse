import collections
import hashlib
import json
import pathlib
import struct

# 按材质比对历史模型与现版的全部顶点、三角形和 UV，消除旧遮蔽图的失效绑定。
out = pathlib.Path(__file__).resolve().parents[2] / ".scene-audit/upgrade"
repo = out.parents[1]
paths = {
    a["hash"]: pathlib.Path(a["path"])
    for a in json.loads((out.parent / "manifest.json").read_bytes())["assets"]
}


def get(h):
    if len(h) != 64 or any(c not in "0123456789abcdef" for c in h):
        raise ValueError(h)
    path = (
        repo / paths.get(h, pathlib.Path("scenes/marina-bay/assets") / (h + ".glb"))
    ).resolve()
    if not path.is_relative_to(repo):
        raise ValueError(path)
    b = path.read_bytes()
    if hashlib.sha256(b).hexdigest() != h:
        raise ValueError(h)
    return b


def info(h, slot):
    b = get(h)
    n = struct.unpack_from("<I", b, 12)[0]
    g = json.loads(b[20 : 20 + n])

    def arr(i):
        a = g["accessors"][i]
        if "sparse" in a:
            raise ValueError("不支持稀疏访问器")
        buf = g["bufferViews"][a["bufferView"]]
        pos = 28 + n + buf.get("byteOffset", 0) + a.get("byteOffset", 0)
        fmt = (
            "<"
            + {"VEC3": "3", "VEC2": "2", "SCALAR": "1"}[a["type"]]
            + {5126: "f", 5125: "I", 5123: "H", 5121: "B"}[a["componentType"]]
        )
        stride = buf.get("byteStride", struct.calcsize(fmt))
        return [struct.unpack_from(fmt, b, pos + j * stride) for j in range(a["count"])]

    faces = []
    slots = []
    samplers = []
    for m in g["meshes"]:
        for p in m["primitives"]:
            if "material" not in p:
                continue
            mat = g["materials"][p["material"]]
            if mat.get("name") != slot:
                continue
            tex = mat["pbrMetallicRoughness"]["baseColorTexture"]
            if tex.get("texCoord", 0) != 0 or "extensions" in tex:
                raise ValueError("采样方式不匹配")
            samplers.append("occlusionTexture" in mat)
            if p.get("mode", 4) != 4:
                raise ValueError("需要三角网格")
            attrs = p["attributes"]
            pos = arr(attrs["POSITION"])
            uv = arr(attrs["TEXCOORD_0"])
            t = list(zip(pos, uv, strict=True))
            idx = [k for (k,) in arr(p["indices"])] if "indices" in p else range(len(t))
            f = [
                tuple(sorted((t[idx[j]], t[idx[j + 1]], t[idx[j + 2]])))
                for j in range(0, len(idx), 3)
            ]
            faces.extend(f)
            slots.append(len(f))
    return (
        collections.Counter(faces),
        slots,
        samplers,
        [
            {
                k: n[k]
                for k in [
                    "translation",
                    "scale",
                    "rotation",
                    "matrix",
                    "mesh",
                    "children",
                ]
                if k in n
            }
            for n in g["nodes"]
        ],
    )


def main():
    out.mkdir(exist_ok=True)
    snap = json.loads((out.parent / "base.json").read_bytes())
    items = []
    for e in snap["entities"]:
        body = e["body"]
        ao = body.get("props", {}).get("modelOcclusion")
        if ao is None or ao["sourceAsset"] == body["assetHash"]:
            continue
        if ao["texture"] not in body["textures"]:
            raise ValueError("缺少遮蔽图")
        get(ao["texture"])
        old, slots, _, nodes = info(ao["sourceAsset"], ao["material"])
        now, new, embedded, nn = info(body["assetHash"], ao["material"])
        item = {
            "id": e["id"],
            "label": body["label"],
            "current": body["assetHash"],
            "externalAO": ao,
            "originalFaces": slots,
            "currentFaces": new,
            "common": sum((old & now).values()),
            "matchingFaces": bool(old) and old == now,
            "nodeMatch": nodes == nn,
            "embeddedAO": embedded,
        }
        items.append(item)
        if not item["matchingFaces"] or not item["nodeMatch"] or any(embedded):
            raise ValueError(e["id"])
    (out / "occlusion.json").write_text(json.dumps(items, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
