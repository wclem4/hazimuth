"""Pack NWS map boundaries as shared lines, in small files by zone type and state."""
from collections import defaultdict
import gzip
import json
import math
from pathlib import Path
import sys

import shapefile
from shapely import LineString

OUT = Path("custom_components/hazimuth/frontend/zones")
SOURCES = {"z_16ap26": "forecast", "c_16ap26": "county", "fz16ap26": "fire",
           "mz16ap26": "marine", "oz16ap26": "offshore"}


def identifier(kind, record):
    if kind == "county":
        return record.STATE + "C" + record.FIPS[-3:]
    if kind in ("forecast", "fire"):
        return record.STATE + "Z" + record.ZONE
    return record.ID


def pack(shapes):
    # Cut rings at junctions before simplifying. Adjacent zones reference
    # the same line in reverse, so shared borders disappear on a multi-zone watch.
    zones = defaultdict(list)
    neighbors = {}
    for code, shape in shapes:
        for start, end in zip(shape.parts, [*shape.parts[1:], len(shape.points)]):
            line = []
            for x, y in shape.points[start:end]:
                point = (round((x - 360 if x >= 154 else x) * 10000), round(y * 10000))
                if not line or point != line[-1]:
                    line.append(point)
            if line and line[0] == line[-1]:
                line.pop()
            if len(line) < 3:
                continue
            for i, point in enumerate(line):
                a, b = line[i-1], line[(i+1) % len(line)]
                pair = (a, b) if a < b else (b, a)
                if neighbors.setdefault(point, pair) != pair:
                    neighbors[point] = None
            zones[code].append(line)
    ids, arcs = {}, []

    def arc(points):
        key = tuple(points)
        if key in ids:
            return ids[key]
        if key[::-1] in ids:
            return -ids[key[::-1]]
        simplified = LineString(points).simplify(12, preserve_topology=True)
        coords = [(int(x), int(y)) for x, y in simplified.coords]
        if points[0] == points[-1] and len(coords) < 4:
            coords = points
        arcs.append([n for pt in coords for n in pt])
        ids[key] = len(arcs)
        return len(arcs)

    refs, bounds = {}, {}
    for code, rings in zones.items():
        xs, ys = zip(*(pt for ring in rings for pt in ring))
        bounds[code] = [math.floor(min(xs)/1000), math.floor(min(ys)/1000),
                        math.ceil(max(xs)/1000), math.ceil(max(ys)/1000)]
        refs[code] = []
        for line in rings:
            cuts = [i for i, p in enumerate(line) if neighbors[p] is None] or [0]
            cuts.append(cuts[0] + len(line))
            loop = line + line[:cuts[0] + 1]
            refs[code].append([arc(loop[a:b+1]) for a, b in zip(cuts, cuts[1:])])
    return bounds, {"arcs": arcs, "zones": refs}


def main(source):
    OUT.mkdir(exist_ok=True)
    index = {}
    for stem, kind in SOURCES.items():
        with shapefile.Reader(str(source / (stem + ".zip")), encoding="latin1") as reader:
            groups = defaultdict(list)
            for i, row in enumerate(reader.iterRecords()):
                code = identifier(kind, row)
                groups[code[:2]].append((code, i))
            for prefix, records in sorted(groups.items()):
                name = kind + "-" + prefix
                bounds, data = pack((code, reader.shape(i)) for code, i in records)
                index[name] = bounds
                raw = json.dumps(data, separators=(",", ":")).encode()
                (OUT / (name + ".bin")).write_bytes(gzip.compress(raw, compresslevel=7, mtime=0))
        print(kind, len(groups), flush=True)
    raw = json.dumps(index, separators=(",", ":")).encode()
    (OUT / "index.bin").write_bytes(gzip.compress(raw, compresslevel=7, mtime=0))


if __name__ == "__main__":
    main(Path(sys.argv[1]))
