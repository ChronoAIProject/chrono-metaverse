"""使用 Blender 的网格倒角和遮挡射线，输出供 glTF 直接使用的顶点属性。"""

import math

import bpy  # isort: split

# bpy 初始化 Blender 后才能导入其内置模块。
import bmesh
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree


class EdgeFinish:
    def __init__(self, recipe):
        self.recipe = recipe
        self.stats = {
            "version": bpy.app.version_string,
            "beveled": 0,
            "edges": 0,
            "rays": 0,
            "occluded": 0,
        }

    def bar(self, group, corner, right, up, front, tone, stone):
        # 每件单独在原点加工，避免相邻窗框焊接及长街坐标降低浮点精度。
        width, height, depth = map(float, map(np.linalg.norm, [right, up, front]))
        radius = min(
            self.recipe["stone" if stone else "metal"], min(width, height, depth) * 0.21
        )
        if radius <= 0:
            raise ValueError("倒角厚度无效")
        axes = np.array([right / width, up / height, front / depth])
        # 右、上、朝街在此局部系中为左手系，发出三角形时反转绕序。
        pos, norm, tex, col = group
        mesh = bmesh.new()
        try:
            vertices = [
                mesh.verts.new((x, y, z))
                for z in (0, depth)
                for y in (0, height)
                for x in (0, width)
            ]
            for face in [
                (4, 5, 7, 6),
                (0, 1, 5, 4),
                (3, 2, 6, 7),
                (1, 3, 7, 5),
                (2, 0, 4, 6),
            ]:
                mesh.faces.new([vertices[i] for i in face])
            mesh.normal_update()
            edges = [
                edge
                for edge in mesh.edges
                if edge.is_manifold and all(v.co.z > depth * 0.5 for v in edge.verts)
            ]
            if len(edges) != 4:
                raise ValueError("构件前缘未闭合")
            bmesh.ops.bevel(
                mesh,
                geom=edges,
                offset=radius,
                segments=self.recipe["segments"],
                profile=0.5,
                affect="EDGES",
                clamp_overlap=True,
            )
            mesh.normal_update()
            for triangle in mesh.calc_loop_triangles():
                local = triangle[0].face.normal
                n = np.array(local) @ axes
                factor = tone * (1 - 0.55 * max(0, -local.y) - 0.23 * abs(local.x))
                for loop in reversed(triangle):
                    p = loop.vert.co
                    pos.append(corner + np.array(p) @ axes)
                    norm.append(n)
                    tex.append(
                        (
                            p.x if abs(local.x) < 0.7 else p.z,
                            p.y if abs(local.y) < 0.7 else p.z,
                        )
                    )
                    col.append([factor] * 3)
            self.stats["edges"] += len(edges)
            self.stats["beveled"] += 1
        finally:
            mesh.free()

    def shade(self, groups):
        # 忽略透光玻璃与灯具，以免把它们烘成不透光的墙。
        opaque = [
            data
            for name, data in groups.items()
            if name not in ("Street glazing", "Recessed canopy lamp")
        ]
        vertices = [p for group in opaque for p in group[0]]
        tree = BVHTree.FromPolygons(
            vertices,
            [(i, i + 1, i + 2) for i in range(0, len(vertices), 3)],
            all_triangles=True,
        )
        steps = self.recipe["rays"]
        spiral = [
            (
                math.cos(i * 2.399963) * math.sqrt((i + 0.5) / steps),
                math.sin(i * 2.399963) * math.sqrt((i + 0.5) / steps),
                math.sqrt(1 - (i + 0.5) / steps),
            )
            for i in range(steps)
        ]
        directions = {}
        for pos, norm, _, color in opaque:
            # 法线相同的共面顶点复用方向。偏移射线源，避免边缘自遮挡。
            for i, (point, normal) in enumerate(zip(pos, norm, strict=True)):
                n = Vector(normal)
                key = tuple(n)
                rays = directions.get(key)
                if rays is None:
                    u = n.orthogonal().normalized()
                    v = n.cross(u)
                    rays = directions[key] = [
                        x * u + y * v + z * n for x, y, z in spiral
                    ]
                origin = Vector(point) + 0.002 * n
                limit = self.recipe["reach"]
                hits = 0
                for ray in rays:
                    distance = tree.ray_cast(origin, ray, limit)[3]
                    if distance is not None:
                        hits += 1 - distance / limit
                        self.stats["occluded"] += 1
                self.stats["rays"] += steps
                color[i] = np.multiply(
                    color[i], 1 - self.recipe["strength"] * hits / steps
                )
        if not self.stats["occluded"] or not self.stats["edges"]:
            raise ValueError("未生成 Blender 网格细节")
