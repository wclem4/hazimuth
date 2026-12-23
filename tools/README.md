# Rebuilding the bundled maps

Installation needs none of these tools. To regenerate the data, use pyshp 3.2, Shapely 2.2, pmtiles 3.8.2, mapbox-vector-tile 2.3 and the pmtiles CLI 1.31.2.

Place the [Natural Earth](https://www.naturalearthdata.com/downloads/10m-physical-vectors/) 1:10m ZIPs in a temporary directory along with the [Census inputs](build_map.py) and [state boundaries](https://www2.census.gov/geo/tiger/GENZ2025/shp/cb_2025_us_state_20m.zip). Use land, lakes, rivers_lake_centerlines, admin_1_states_provinces_lines, admin_0_boundary_lines_land, roads and populated_places_simple. Set DATA to that directory.

Set PLANET to a local [Protomaps](https://docs.protomaps.com/basemaps/downloads) planet file or a current download URL. The included extract used the December 22, 2026 build. Run from the repository root with an empty custom_components/hazimuth/frontend/atlas directory except for NOTICE.txt.

~~~sh
python3 tools/build_overview.py "$DATA"
python3 tools/build_map.py "$DATA"
python3 tools/build_labels.py
python3 tools/build_atlas.py "$DATA/cb_2025_us_state_20m.zip" --outline "$DATA/states.geojson"
for z in 7 10; do
  pmtiles extract "$PLANET" "$DATA/us-$z.pmtiles" --minzoom="$z" --maxzoom="$z" --region="$DATA/states.geojson"
done
python3 tools/build_atlas.py "$DATA/us-7.pmtiles" "$DATA/us-10.pmtiles"
~~~

For airports, put [OurAirports](https://ourairports.com/data/) airports.csv and runways.csv in the data directory and run `python3 tools/build_airports.py "$DATA"`. This build uses the December 23, 2026 snapshot.

For alerts, download the April 16, 2026 NWS [public](https://www.weather.gov/gis/PublicZones), [county](https://www.weather.gov/gis/Counties), [fire](https://www.weather.gov/gis/FireZones) and [coastal and offshore](https://www.weather.gov/gis/MarineZones) ZIPs listed in [build_zones.py](build_zones.py). Keep them zipped and run `python3 tools/build_zones.py "$DATA"`. Rebuild at NWS boundary changes and bump the resource version.
