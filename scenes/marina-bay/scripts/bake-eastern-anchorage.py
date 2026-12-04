"""Bake historical offshore silhouettes as a single georeferenced 3D tile."""

import argparse
import json
import struct
from pathlib import Path

import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter, map_coordinates

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "references/eastern-anchorage"


def tangent_frame(longitude, latitude):
    """Columns are east, north and up in WGS84 Earth-centered coordinates."""
    lon, lat = np.radians([longitude, latitude])
    slon, clon, slat, clat = np.sin(lon), np.cos(lon), np.sin(lat), np.cos(lat)
    radius = 6378137 / np.sqrt(1 - 0.0066943799901413165 * slat**2)
    point = radius * np.array([clat * clon, clat * slon, (1 - 0.0066943799901413165) * slat])
    return point, np.array([[-slon, -slat * clon, clat * clon],
                            [clon, -slat * slon, clat * slon], [0, clat, slat]])


def linear(srgb):
    return np.where(srgb <= 0.04045, srgb / 12.92, ((srgb + 0.055) / 1.055) ** 2.4)


def hull_faces(vessel, deck):
    length = vessel["length"]
    beam = min(vessel["beam"], 0.21 * length)
    freeboard = np.clip(0.20 * beam, 4, 10)
    # Keep the visible freeboard distinct from the waterline at kilometre range.
    # Follow the range of the existing paint samples when estimating the side colour.
    deck_middle = np.median(deck, axis=0)
    side = np.clip(.44 * deck_middle + [32, 37, 39], 55, 150)
    stations = [(-0.5, 0.3), (-0.42, 0.46), (-0.27, 0.5), (-0.04, 0.5),
                (0.17, 0.49), (0.32, 0.46), (0.43, 0.3), (0.5, 0.025)]
    for i, ((start, width), (end, next_width)) in enumerate(zip(stations, stations[1:])):
        x, u, w, v = start * length, end * length, width * beam, next_width * beam
        yield [(x, freeboard, -w), (x, freeboard, w), (u, freeboard, v),
               (u, freeboard, -v)], 0.72 * deck[i] + [17, 19, 18]
        for sign in [-1, 1]:
            for low, high, lower, upper, color in [
                (-3, 1.3, 0.84, 0.91, side * 0.8), (1.3, freeboard, 0.91, 1, side),
            ]:
                face = [(x, low, sign*w*lower), (u, low, sign*v*lower),
                        (u, high, sign*v*upper), (x, high, sign*w*upper)]
                yield face if sign == 1 else face[::-1], color
    for fraction, width in [stations[0], stations[-1]]:
        x, w = fraction * length, beam * width
        end = [(x, -3, -w*0.84), (x, -3, w*0.84), (x, freeboard, w), (x, freeboard, -w)]
        yield end if x < 0 else end[::-1], side

    # Seven longitudinal colour samples constrain which stretches of deck look alike.
    # The cuboids represent estimated hatches and the accommodation block at viewing distance.
    cabin_x = -.33 * length
    levels = np.clip(np.round(length / 48), 2, 5)
    cabin_top = freeboard + levels * 2.65
    walls = np.clip(deck[0] * .30 + [146, 149, 147], 163, 225)
    yield from deckhouse(cabin_x, .13 * length, .64 * beam, freeboard, cabin_top, walls)
    yield from deckhouse(cabin_x + .017 * length, .11 * length, .74 * beam,
                         cabin_top, cabin_top + 1.6, [94, 112, 117])
    yield from deckhouse(cabin_x + .017 * length, .115 * length, .76 * beam,
                         cabin_top + 1.6, cabin_top + 2.1, walls * 1.05)
    yield from deckhouse(cabin_x - .074 * length, .033 * length, .19 * beam,
                         freeboard, cabin_top + 2.8, side * .89)
    station_length = length * .115
    for i in range(1, 6):
        x = (i - 3) * station_length
        if abs(x - cabin_x) < .13 * length:
            continue
        # Bright, varied deck regions produce a stepped profile; uniform low decks
        # get shallow coamings with more of the underlying deck visible.
        change = np.linalg.norm(deck[i] - .5 * (deck[i-1] + deck[i+1]))
        height = .65 + np.clip((change - 8) / 56, 0, 1) * min(4.8, .12 * beam)
        if change > 34 and length > 155:
            # Raised longitudinal bays break the outline of the longest cargo decks.
            height += 2.6 * np.clip(np.rint((change-25)/27), 1, 3)
        elif np.mean(deck[i]) > 204:
            height += min(2.3, .06 * beam)
        yield from deckhouse(x, .84 * station_length, .67 * beam, freeboard,
                             freeboard + height, .81 * deck[i] + 10)


def deckhouse(center, length, width, low, high, color):
    x, u = center - length / 2, center + length / 2
    half = width / 2
    outline = [(x, -half), (x, half), (u, half), (u, -half)]
    roof = [(a, high, b) for a, b in outline]
    for i, (a, b) in enumerate(outline):
        j = (i + 1) % len(outline)
        c, d = outline[j]
        yield [(c, low, d), roof[j], roof[i], (a, low, b)], .91 * np.asarray(color)
    yield roof, np.asarray(color)


def geometry(vessels, origin, frame):
    positions, colors, indices = [], [], []
    setting = json.loads((ROOT / 'build/environment.json').read_bytes())['props']['environment']
    reference = setting['map']
    sky = setting['sky']
    day = sky['daylight']
    az, el = np.radians([day['azimuth'] - sky['yaw'], day['elevation']])
    world = np.array([np.cos(el)*np.cos(az), np.sin(el), np.cos(el)*np.sin(az)])
    heading = np.radians(reference['heading'])
    # Map from member east/north to the harbour tile's local east/up/south.
    sun = np.array([-np.cos(heading)*world[0] + np.sin(heading)*world[2], world[1],
                    -np.sin(heading)*world[0] - np.cos(heading)*world[2]])
    fraction = day['directFraction']
    direct = fraction * np.asarray(day['sunColor']) / max(.1, sun[1])
    diffuse = (1-fraction) * np.asarray(day['skyColor'])
    marine = reference['marineAir']
    with Image.open(ROOT / 'assets' / (marine['texture'] + '.png')) as image:
        path = np.asarray(image.convert('L'), dtype=float) / 255
    with Image.open(ROOT / 'assets' / (sky['texture'] + '.jpeg')) as image:
        display = np.asarray(image.convert('RGB'), dtype=float) / 255
    # The middle of the bounded bay uses equal interpolation of the four
    # preintegrated marine sightlines, as on the geographic water surface.
    strips = np.mean(np.split(path, 4, axis=0), axis=0)
    with Image.open(ROOT / 'assets' / (sky['radiance']['waterTexture'] + '.png')) as image:
        env = linear(np.asarray(image.convert('RGB'), dtype=float)/255) * sky['radiance']['scale']
    env = gaussian_filter(env, (env.shape[0]*.024, env.shape[1]*.021, 0), mode=('nearest','wrap','nearest'))
    half_distance = sky['airHalfDistance']
    eye = np.asarray(marine['center'])
    for vessel in vessels:
        anchor, local = tangent_frame(vessel["longitude"], vessel["latitude"])
        east = 111319.49 * np.cos(np.radians(reference['latitude'])) * (vessel['longitude'] - reference['longitude'])
        north = 110574.3 * (vessel['latitude'] - reference['latitude'])
        ray = np.array([-east*np.cos(heading)+north*np.sin(heading),
                        east*np.sin(heading)+north*np.cos(heading)]) + np.asarray(reference['origin'])[[0,2]] - eye
        distance = np.linalg.norm(ray)
        # A representative elevated look from the bay; variation within the
        # camera area is small compared with the filtered sky reflection.
        eye_direction = np.array([-east, 75., north])
        eye_direction /= np.linalg.norm(eye_direction)
        angle = np.arctan2(ray[0],ray[1])
        col = (angle / (2*np.pi) * strips.shape[1]) % strips.shape[1]
        row = np.clip(distance / marine['range'],0,1) * (strips.shape[0]-1)
        water_path = map_coordinates(strips, [[row],[col]], order=1,mode='grid-wrap')[0]*marine['range']
        optical = max(0, distance-250) + (marine['density']-1)*water_path
        transmission = np.exp2(-optical / half_distance)
        lon = np.arctan2(ray[1],ray[0])+np.radians(sky['yaw'])
        x = (lon / (2*np.pi)+.5)*display.shape[1]-.5
        y = (.5 - np.arctan(.012)/np.pi)*display.shape[0]-.5
        horizon = linear(np.array([map_coordinates(channel,[[y],[x]],order=1,mode='grid-wrap')[0]
                                   for channel in display.transpose(2,0,1)]))
        bearing = np.radians(vessel["bearing"])
        deck = np.asarray(vessel["deck"])
        luma = deck @ [0.2126, 0.7152, 0.0722]
        # Build from the estimated stern toward the bow. Rotate the hull and
        # reverse its colour samples together to keep them on their surveyed ends.
        if luma[-2:].mean() > luma[:2].mean():
            bearing += np.pi
            deck = deck[::-1]
        sine, cosine = np.sin(bearing), np.cos(bearing)
        ship = np.array([[sine, 0, cosine], [cosine, 0, -sine], [0, 1, 0]])
        for face, pigment in hull_faces(vessel, deck):
            corners = anchor + np.asarray(face) @ (local @ ship).T
            enu = (corners - origin) @ frame
            gltf = enu[:, [0, 2, 1]].copy()
            gltf[:, 2] *= -1
            normal = np.cross(gltf[1]-gltf[0], gltf[2]-gltf[0])
            normal /= np.linalg.norm(normal)
            sky_view = (.72 + .28 * np.clip(normal[1], -1, 1))
            # Upwelling daylight from the sea is visible to the shaded hull.
            # Use a low hemispherical reflectance, fading out on upward-facing decks.
            bounce = (1 - np.clip(normal[1], 0, 1)) * .10 * np.array([.75, .95, 1.04])
            surface = linear(np.clip(pigment, 0, 255) / 255) * (diffuse * sky_view + bounce + direct * max(0, normal @ sun))
            # The vessels are several kilometres beyond the walkable area. Bake one
            # daylight appearance for the observed rooftop and shore viewing sector.
            cosine = np.clip(normal @ eye_direction, 0, 1)
            reflected = 2 * cosine * normal - eye_direction
            sx = -np.cos(heading)*reflected[0] - np.sin(heading)*reflected[2]
            sz = np.sin(heading)*reflected[0] - np.cos(heading)*reflected[2]
            longitude = np.arctan2(sz, sx) + np.radians(sky['yaw'])
            u = int((longitude/(2*np.pi)+.5) * env.shape[1]) % env.shape[1]
            v = int(np.clip((.5 - np.arcsin(np.clip(reflected[1],0,1))/np.pi)*env.shape[0], 0, env.shape[0]-1))
            water_weight = np.clip(-reflected[1]/.2, 0, 1)
            incoming = (1-water_weight)*env[v,u] + water_weight*np.array([.055,.088,.093])
            coat = .048 + .50*(1-cosine)**5
            surface = (1-coat)*surface + coat*incoming
            face_rgb = surface * transmission + horizon * (1 - transmission)
            # Store the baked radiance in glTF's unit-range vertex colours.
            # Roll the brightest glints into white while retaining their chroma.
            peak = face_rgb.max()
            if peak > .90:
                face_rgb *= (.90 - .10 * np.expm1(-10 * (peak - .90))) / peak
            colors.extend([face_rgb] * len(gltf))
            offset = len(positions)
            positions.extend(gltf)
            indices.extend(offset + i for i in (0, 1, 2, 0, 2, 3))
    return np.array(positions, '<f4'), np.asarray(colors, '<f4'), np.array(indices, '<u2')


def write_tile(output):
    survey = json.loads((SOURCE / "survey.json").read_text())
    vessels = survey["vessels"]
    center = np.mean([[v["longitude"], v["latitude"]] for v in vessels], axis=0)
    origin, frame = tangent_frame(*center)
    positions, colors, indices = geometry(vessels, origin, frame)
    if colors.shape != positions.shape or not np.isfinite(colors).all() or np.any((colors < 0) | (colors > 1)):
        raise ValueError("Each harbour vertex needs a finite linear RGB colour")
    arrays = [positions, colors, indices]
    material = {"name": "Daylit offshore silhouettes", "extensions": {"KHR_materials_unlit": {}}}
    views, binary = [], bytearray()
    for data in arrays:
        views.append({"buffer": 0, "byteOffset": len(binary), "byteLength": data.nbytes})
        binary.extend(data.tobytes())
        binary.extend(bytes(-len(binary) % 4))
    gltf = {
        "asset": {"version": "2.0"}, "extensionsUsed": ["KHR_materials_unlit"],
        "scene": 0, "scenes": [{"nodes": [0]}], "nodes": [{"mesh": 0}],
        "meshes": [{"primitives": [{"attributes": {"POSITION": 0, "COLOR_0": 1},
                                   "indices": 2, "material": 0}]}], "materials": [material],
        "buffers": [{"byteLength": len(binary)}], "bufferViews": views,
        "accessors": [
            {"bufferView": 0, "componentType": 5126, "count": len(positions), "type": "VEC3",
             "min": positions.min(0).tolist(), "max": positions.max(0).tolist()},
            {"bufferView": 1, "componentType": 5126, "count": len(colors), "type": "VEC3"},
            {"bufferView": 2, "componentType": 5123, "count": len(indices), "type": "SCALAR"},
        ],
    }
    document = json.dumps(gltf, separators=(",", ":")).encode()
    document += b" " * (-len(document) % 4)
    output.mkdir(parents=True, exist_ok=True)
    with (output / "anchorage.glb").open("wb") as stream:
        stream.write(struct.pack("<4sII", b"glTF", 2, 28 + len(document) + len(binary)))
        for tag, payload in [(b"JSON", document), (b"BIN\0", binary)]:
            stream.write(struct.pack("<I4s", len(payload), tag))
            stream.write(payload)
    enu = positions[:, [0, 2, 1]].copy()
    enu[:, 1] *= -1
    lower, upper = enu.min(0), enu.max(0)
    box = ((lower+upper)*0.5).tolist() + np.diag((upper-lower)*0.5+0.1).ravel().tolist()
    transform = np.eye(4)
    transform[:3, :3], transform[:3, 3] = frame, origin
    tileset = {"asset": {"version": "1.1"}, "geometricError": 0, "root": {
        "boundingVolume": {"box": box}, "geometricError": 0, "refine": "ADD",
        "transform": transform.T.ravel().tolist(), "content": {"uri": "anchorage.glb"}}}
    (output / "tileset.json").write_text(json.dumps(tileset, indent=2) + "\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, nargs="?", default=SOURCE / "tiles")
    write_tile(parser.parse_args().output)
