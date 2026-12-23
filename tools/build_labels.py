"""Pack labels separately so a local view never needs nationwide road geometry."""
from collections import defaultdict
import gzip
import json
import math
from pathlib import Path

root = Path(__file__).resolve().parents[1] / 'custom_components/hazimuth/frontend'
output = root / 'atlas' / 'labels'
output.mkdir(exist_ok=True)
groups = defaultdict(dict)
for key, points in json.loads((root / 'detail-map.json').read_bytes())['places'].items():
    for point in points:
        lon, lat, _ = point
        region = f'{math.floor(lon / 10)}_{math.floor(lat / 10)}'
        groups[region].setdefault(key, []).append(point)


def write(name, data):
    raw = json.dumps(data, separators=(',', ':')).encode()
    (output / (name + '.bin')).write_bytes(gzip.compress(raw, mtime=0))


for name, points in sorted(groups.items()):
    write(name, points)
write('cities', {'towns': json.loads((root / 'national-map.json').read_bytes())['towns'],
                 'regions': sorted(groups)})
