# /// script
# requires-python = ">=3.11,<3.12"
# dependencies = ["bpy==4.5.17", "numpy<2"]
# ///
"""仅 CPU。给 verge.py 返回 BMesh 折叶和路缘截面，不重导原始模型。"""

import json
import sys
from itertools import pairwise

sys.dont_write_bytecode = True

import bpy  # isort: split

# 由 bpy 注册内置模块。
import bmesh
from mathutils import Vector


def folded_leaves(leaves, params):
    # glTF Y 向上，Blender Z 向上。中脉两边各自平滑，脊线上拆分法线。
    bm = bmesh.new()
    try:
        for i, points in enumerate(leaves):
            a, b, c, d = [Vector((x, -z, y)) for x, y, z in points]
            center = a.lerp(c, 0.5)
            # 抬升叶尖。两个翼面的卷边方向有轻微不对称。
            for side, wing in enumerate((b, d)):
                v = [bm.verts.new(p) for p in (a, wing, c, center)]
                bmesh.ops.translate(bm, verts=[v[2]], vec=(0, 0, params["tipCurl"]))
                bmesh.ops.translate(bm, verts=[v[3]], vec=(0, 0, -params["ribDip"]))
                bend = params["twist"] * (-1 if (i + side) % 2 else 1)
                bmesh.ops.translate(bm, verts=[v[1]], vec=(0, 0, bend))
                for tri in ((0, 1, 3), (3, 1, 2)):
                    f = bm.faces.new([v[j] for j in (tri[::-1] if side else tri)])
                    f.smooth = True
        bm.verts.index_update()
        bm.normal_update()
        if any(face.normal.z <= 0 or face.calc_area() <= 1e-7 for face in bm.faces):
            raise ValueError("落叶存在翻面或退化面")

        def gltf(p):
            return [p.x, p.z, -p.y]

        return {
            "position": [gltf(v.co) for v in bm.verts],
            "normal": [gltf(v.normal) for v in bm.verts],
            "indices": [[v.index for v in f.verts] for f in bm.faces],
        }
    finally:
        bm.free()


def kerb_profile(params):
    # 米制接缝半截面。两侧分别在石面处和凹槽底部相切，保留圆润倒角。
    bm = bmesh.new()
    try:
        half, depth = params["seamHalfWidth"], params["seamDepth"]
        section = []
        for fraction, h in [
            (0, -1),
            (0.18, -1),
            (0.48, -0.42),
            (0.82, -0.08),
            (1, 0),
            (1.4, 0),
        ]:
            section.append(
                [bm.verts.new((x, half * fraction, depth * h)) for x in (0, 0.15)]
            )
        for left, right in pairwise(section):
            bm.faces.new((left[0], left[1], right[1], right[0])).smooth = True
        bm.normal_update()
        return [[v.co.y, v.co.z, v.normal.y / v.normal.z] for v, _ in section]
    finally:
        bm.free()


if __name__ == "__main__":
    request = json.load(sys.stdin)
    params = request["params"]
    print(
        json.dumps(
            {
                "version": bpy.app.version_string,
                "leaves": folded_leaves(request["leaves"], params),
                "section": kerb_profile(params),
            },
            allow_nan=False,
        )
    )
