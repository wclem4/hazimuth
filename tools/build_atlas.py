"""Build the offline US detail tiles. See README for inputs and dependencies."""
import argparse
from collections import defaultdict
import gzip
import json
from pathlib import Path

from mapbox_vector_tile.Mapbox import vector_tile_pb2
from pmtiles.reader import MmapSource, all_tiles

TARGET = Path(__file__).resolve().parents[1] / "custom_components/hazimuth/frontend/atlas"
GROUP = {7: 4, 10: 8}


def select(layer, kind, detail, geometry):
    if layer == "water":
        if geometry == 3 and kind != "reef":
            return "sea" if kind == "ocean" else "lake"
        if geometry == 2 and kind in {"river", "canal"}:
            return "river"
    if layer == "roads" and geometry == 2:
        if kind == "highway" or detail == "trunk":
            return "highway"
        if kind == "major_road":
            return "road" if detail == "primary" else "minor"
    if layer == "boundaries" and geometry == 2:
        return {"region": "state", "country": "border", "county": "county"}.get(kind)
    if layer == "landuse" and geometry == 3 and kind in {"national_park", "nature_reserve", "park"}:
        return "park"


def signed(n):
    return (n >> 1) ^ -(n & 1)


def extract(blob):
    """Keep buffered vector paths. Only keep labels inside the unbuffered tile."""
    data = defaultdict(list)
    tile = vector_tile_pb2.tile.FromString(gzip.decompress(blob))
    for layer in tile.layers:
        if layer.name not in ("water", "roads", "boundaries", "landuse", "places"):
            continue
        assert layer.extent == 4096
        keys = list(layer.keys)
        values = [v.ListFields()[0][1] for v in layer.values]
        for f in layer.features:
            tags = f.tags
            props = {keys[i]: values[j] for i, j in zip(tags[::2], tags[1::2])}
            kind = props.get("kind")
            if f.type == 1:
                if layer.name not in ("water", "places") or not props.get("name"):
                    continue
                if layer.name == "places" and kind != "locality":
                    continue
                x, y = signed(f.geometry[1]), signed(f.geometry[2])
                if 0 <= x < 4096 and 0 <= y < 4096:
                    name = props.get("name:en") or props["name"]
                    data["towns" if layer.name == "places" else "waterNames"].append(
                        [x, y, name, props.get("min_zoom", 11)])
                continue
            key = select(layer.name, kind, props.get("kind_detail"), f.type)
            if key:
                # Preserve the standard MVT geometry commands, including holes.
                data[key].append(list(f.geometry))
    return data


def write_block(output, key, rows):
    raw = json.dumps(sorted(rows), separators=(",", ":")).encode()
    (output / (key + ".bin")).write_bytes(gzip.compress(raw, compresslevel=6, mtime=0))


def blocks(archive, output):
    output.mkdir(parents=True, exist_ok=True)
    # PMTiles traverses in Hilbert order, so every square block is contiguous.
    previous = None
    seen = set()
    rows = []
    with archive.open("rb") as source:
        for (z, x, y), blob in all_tiles(MmapSource(source)):
            if z not in GROUP:
                continue
            if x >= (1 << z) // 2:  # Western Aleutians across the date line.
                x -= 1 << z
            key = ("wide_" if z == 7 else "") + f"{x // GROUP[z]}_{y // GROUP[z]}"
            if previous != key:
                if rows:
                    write_block(output, previous, rows)
                rows = []
                assert key not in seen
                seen.add(key)
                previous = key
            rows.append([x, y, extract(blob)])
    if not rows:
        raise ValueError("Expected a zoom 7 or 10 Protomaps extract")
    write_block(output, previous, rows)
    return seen


def build(archives, output):
    seen = set()
    for archive in archives:
        seen.update(blocks(archive, output))
    print(f"{len(seen)} blocks, {sum((output / (k+'.bin')).stat().st_size for k in seen):,} bytes")
    (output / "index.json").write_text(json.dumps(sorted(seen), separators=(",", ":")) + "\n")


def outline(states, output):
    import shapefile
    from shapely import union_all
    from shapely.geometry import box, mapping, shape

    with shapefile.Reader(str(states)) as reader:
        areas = [shape(row.shape.__geo_interface__) for row in reader.iterShapeRecords()
                 if int(row.record.STATEFP) < 57]
    assert len(areas) == 51
    region = union_all(areas).buffer(.18).simplify(.035).intersection(box(-180, 10, 180, 75))
    output.write_text(json.dumps(mapping(region)))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path, nargs="+")
    parser.add_argument("--outline", type=Path, help="Write a state outline for pmtiles extract")
    parser.add_argument("--output", type=Path, default=TARGET)
    args = parser.parse_args()
    if args.outline:
        outline(args.input[0], args.outline)
    else:
        build(args.input, args.output)
