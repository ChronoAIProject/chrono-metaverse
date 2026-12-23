# /// script
# requires-python = ">=3.11,<3.12"
# dependencies = ["bpy==4.5.17", "numpy<2"]
# ///
"""Blender CPU 网格处理。仅接收 trees.py 新增短叶簇的顶点和索引。"""

import json
import math
import sys

import bpy
from mathutils import Matrix, Vector

# bpy 在初始化时注册 bmesh，必须先导入。
bmesh = __import__("bmesh")


def bend(bm, verts, bounds, cfg, index):
    # 从叶柄向外依次处理三对顶点。叶柄固定，中段抬起、叶尖下弯，绕叶轴轻扭。
    base = [v.co.copy() for v in verts]
    start = (base[0] + base[1]) * 0.5
    cross = (base[1] - base[0]).normalized()
    up = Vector((0, 0, 1))
    axis = cross if cross.cross(base[2] - base[0]).dot(up) > 0 else -cross
    phase = index * 2.399963229728653
    lift = math.radians(cfg["archDegrees"]) * (0.8 + 0.2 * math.cos(phase))
    droop = math.radians(cfg["tipDegrees"]) * (0.84 + 0.16 * math.sin(phase))
    twist = math.radians(cfg["twistDegrees"]) * math.sin(phase + 0.7)

    def rotate(row, pivot, direction, angle):
        bmesh.ops.rotate(
            bm, verts=row, cent=pivot, matrix=Matrix.Rotation(angle, 3, direction)
        )

    rotate(verts[2:], start, axis, lift)
    hinge = (verts[2].co + verts[3].co) * 0.5
    rotate(verts[4:], hinge, axis, -(lift + droop))
    end = (verts[4].co + verts[5].co) * 0.5
    rotate(verts[4:], end, end - hinge, twist)
    # 当叶尖靠近原单株范围时，按同一比例缩回整簇的位移，避免截平叶缘。
    scale = 1.0
    for p, v in zip(base, verts, strict=True):
        for k, delta in enumerate(v.co - p):
            if delta:
                scale = min(scale, (bounds[int(delta > 0)][k] - p[k]) / delta)
    if scale < 1:
        for v, origin in zip(verts[2:], base[2:], strict=True):
            v.co = origin.lerp(v.co, max(0, scale * 0.995))
    return scale < 1


def gltf(v):
    return [v.x, v.z, -v.y]


def main(payload):
    cfg, bounds = payload["parameters"], payload["bounds"]
    positions = [(x, -z, y) for x, y, z in payload["positions"]]
    triangles = payload["triangles"]
    if len(positions) != len(bounds) * 6 or len(triangles) != len(bounds) * 4:
        raise ValueError("叶簇拓扑不符")
    mesh = bpy.data.meshes.new("Fullerton short sprays")
    bm = bmesh.new()
    try:
        mesh.from_pydata(positions, [], triangles)
        if mesh.validate():
            raise ValueError("Blender 发现损坏网格")
        bm.from_mesh(mesh)
        vertices = list(bm.verts)
        limited = 0
        for i, (lo, hi) in enumerate(bounds):
            box = ((lo[0], -hi[2], lo[1]), (hi[0], -lo[2], hi[1]))
            limited += bend(bm, vertices[6 * i : 6 * i + 6], box, cfg, i)
        for face in bm.faces:
            face.smooth = True
        bm.normal_update()
        bm.to_mesh(mesh)
        mesh.update()
        if [list(f.vertices) for f in mesh.polygons] != triangles:
            raise ValueError("Blender 三角面索引顺序发生变化")
        return {
            "version": bpy.app.version_string,
            "limited": limited,
            "positions": [gltf(v.co) for v in mesh.vertices],
            "normals": [gltf(v.normal) for v in mesh.vertices],
        }
    finally:
        bm.free()
        bpy.data.meshes.remove(mesh)


if __name__ == "__main__":
    print(json.dumps(main(json.load(sys.stdin)), allow_nan=False))
