"""Rebuild the overview from Natural Earth 1:10m physical and cultural archives."""
import json
from pathlib import Path
import sys

import shapefile
from shapely.geometry import box, shape

source = Path(sys.argv[1])
target = Path(__file__).resolve().parents[1] / "custom_components/hazimuth/frontend/national-map.json"
# Keep the western Aleutian islands on the same side as mainland Alaska.
windows = [(box(-180, 9, -49, 81), 0), (box(154, 9, 180, 81), -360)]


def reader(name):
    return shapefile.Reader(str(source / f"ne_10m_{name}.zip"))


def parts(geom, closed):
    if geom.is_empty:
        return
    if hasattr(geom, "geoms"):
        for part in geom.geoms:
            yield from parts(part, closed)
    elif closed and geom.geom_type == "Polygon" and geom.area >= .009:
        yield geom.exterior
        for hole in geom.interiors:
            if hole.length > .55:
                yield hole
    elif not closed and geom.geom_type == "LineString" and geom.length > .1:
        yield geom


def paths(name, closed=False, include=lambda row: True, tolerance=.025):
    lines = []
    with reader(name) as records:
        for row in records.iterRecords():
            if not include(row):
                continue
            feature = records.shape(row.oid)
            if not any(clip.intersects(box(*feature.bbox)) for clip, _ in windows):
                continue
            geom = shape(feature.__geo_interface__)
            if closed and not geom.is_valid:
                geom = geom.buffer(0)
            for clip, shift in windows:
                if not clip.intersects(geom):
                    continue
                reduced = geom.intersection(clip).simplify(tolerance, preserve_topology=False)
                for line in parts(reduced, closed):
                    lines.append([[round(x + shift, 3), round(y, 3)] for x, y in line.coords])
    return lines


with reader("populated_places_simple") as cities:
    towns = [[round(c.longitude - (360 if c.longitude >= 154 else 0), 3), round(c.latitude, 3), c.name]
             for c in sorted(cities.iterRecords(), key=lambda c: -c.pop_max)
             if 9 <= c.latitude <= 81 and (c.longitude <= -49 or c.longitude >= 154)]

data = {
    "source": "Made with Natural Earth. Free vector and raster map data at naturalearthdata.com.",
    "attribution": "https://www.naturalearthdata.com/",
    "license": "Public domain",
    "land": paths("land", closed=True),
    "lakes": paths("lakes", closed=True),
    "state": paths("admin_1_states_provinces_lines", include=lambda r: r.ADM0_A3 in ("USA", "CAN", "MEX")),
    "border": paths("admin_0_boundary_lines_land"),
    "rivers": paths("rivers_lake_centerlines", include=lambda r: r.scalerank <= 4),
    "highways": paths("roads", include=lambda r: r.type == "Major Highway" and r.scalerank <= 4),
    "towns": towns
}
target.write_text(json.dumps(data, separators=(",", ":")) + "\n", encoding="utf-8")
print({k: len(v) for k, v in data.items() if isinstance(v, list)}, target.stat().st_size)
