"""Build regional airport layers from OurAirports airports.csv and runways.csv."""
from collections import defaultdict
import csv
import gzip
import json
import math
from pathlib import Path
import sys

OUT = Path("custom_components/hazimuth/frontend/airports")
TYPES = {"large_airport": "major", "medium_airport": "regional", "small_airport": "field",
         "heliport": "heliport", "seaplane_base": "seaplane"}


def number(value):
    return int(float(value)) if value else None


def end(row, side):
    if not (row[side+"_latitude_deg"] and row[side+"_longitude_deg"]):
        return None
    return [round(float(row[side+"_longitude_deg"]), 6), round(float(row[side+"_latitude_deg"]), 6)]


def write(name, data):
    raw = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode()
    (OUT / (name + ".bin")).write_bytes(gzip.compress(raw, compresslevel=9, mtime=0))


def main(source):
    OUT.mkdir(exist_ok=True)
    airports = {}
    with (source / "airports.csv").open(encoding="utf-8-sig") as file:
        for row in csv.DictReader(file):
            if row["iso_country"] != "US" or row["type"] not in TYPES:
                continue
            code = row["icao_code"] or row["gps_code"] or row["local_code"] or row["ident"]
            airports[row["id"]] = {
                "code": code, "iata": row["iata_code"], "name": row["name"], "kind": TYPES[row["type"]],
                "lon": round(float(row["longitude_deg"]), 6), "lat": round(float(row["latitude_deg"]), 6),
                "elevation": number(row["elevation_ft"]), "runways": [],
            }
    with (source / "runways.csv").open(encoding="utf-8-sig") as file:
        for row in csv.DictReader(file):
            airport = airports.get(row["airport_ref"])
            if not airport or row["closed"] == "1":
                continue
            runway = {"name": "/".join(filter(None, (row["le_ident"], row["he_ident"]))),
                      "length": number(row["length_ft"]), "width": number(row["width_ft"]),
                      "surface": row["surface"]}
            a, b = end(row, "le"), end(row, "he")
            if a and b and all(abs(lon-airport["lon"]) < .15 and abs(lat-airport["lat"]) < .15
                               for lon, lat in (a, b)):
                runway["ends"] = [a, b]
            airport["runways"].append(runway)
    major, regions = [], defaultdict(list)
    for airport in airports.values():
        airport["runways"].sort(key=lambda r: -(r["length"] or 0))
        if airport["kind"] in ("major", "regional"):
            major.append(airport)
        else:
            lon = airport["lon"]
            if lon >= 154:
                lon -= 360
            regions[f'{math.floor(lon/10)}_{math.floor(airport["lat"]/10)}'].append(airport)
    write("index", {"airports": major, "regions": sorted(regions)})
    for key, items in sorted(regions.items()):
        write(key, items)
    print(len(airports), "airports and heliports,", len(major), "major and regional airports,",
          sum("ends" in r for a in airports.values() for r in a["runways"]), "runway outlines")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
