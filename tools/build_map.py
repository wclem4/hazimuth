"""Rebuild the U.S. detail layer from the Census Bureau's 2025 public data.

Run python3 tools/build_map.py INPUT_DIRECTORY with pyshp 3.2 and shapely 2.2.
"""
import csv
import io
import json
from pathlib import Path
import re
import sys
from zipfile import ZipFile

import shapefile
from shapely.geometry import shape

# Download these two archives into the input directory. No build is needed to install.
# https://www2.census.gov/geo/docs/maps-data/data/gazetteer/2025_Gazetteer/2025_Gaz_place_national.zip
# https://www2.census.gov/geo/tiger/TIGER2025/PRIMARYROADS/tl_2025_us_primaryroads.zip
source = Path(sys.argv[1])
target = Path(__file__).resolve().parents[1] / 'custom_components/hazimuth/frontend/detail-map.json'
places = []
with ZipFile(source/'2025_Gaz_place_national.zip') as archive:
    with archive.open('2025_Gaz_place_national.txt') as raw:
        for row in csv.DictReader(io.TextIOWrapper(raw, encoding='utf-8'), delimiter='|'):
            if row['USPS'] in ('PR','VI','GU','AS','MP'):
                continue
            name = re.sub(r' (CDP|city|town|village|borough|municipality)$', '', row['NAME'])
            lon = float(row['INTPTLONG'])
            places.append([round(lon-360 if lon>0 else lon,4),round(float(row['INTPTLAT']),4),name])

# The national layer contains the primary cities and their label priority.
# Keep additional towns in degree buckets so a pan only visits nearby labels.
cities = json.loads((target.parent/'national-map.json').read_text())['towns']
buckets = {}
for lon,lat,name in places:
    if any(city == name and abs(lon-x)<0.2 and abs(lat-y)<0.2 for x,y,city in cities):
        continue
    buckets.setdefault(f'{int(lon)},{int(lat)}', []).append([lon,lat,name])
roads = []
with shapefile.Reader(str(source/'tl_2025_us_primaryroads.zip')) as reader:
    for obj in reader.iterShapes():
        x,y,_,_ = obj.bbox
        if -66 < x < 160 or y < 18 or y > 72:
            continue
        geometry = shape(obj.__geo_interface__).simplify(0.003, preserve_topology=False)
        for line in getattr(geometry, 'geoms', [geometry]):
            if line.length > 0.01:
                roads.append([[round(lon-360 if lon>0 else lon,4),round(lat,4)] for lon,lat in line.coords])
target.write_text(json.dumps({'source':'U.S. Census Bureau, 2025 Gazetteer Places and TIGER/Line Primary Roads',
                              'places':buckets,'roads':roads},separators=(',',':'))+'\n')
print(len(places),'places,',len(roads),'road segments,',target.stat().st_size,'bytes')
