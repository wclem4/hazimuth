# HAzimuth

Weather radar and nearby aircraft on one Home Assistant dashboard. Pan and zoom, replay observed radar or check the three-hour forecast. Tap a plane, airport or active alert for details.

**Coverage** includes a basemap for all 50 U.S. states and D.C. The precipitation radar covers the lower 48. Tested with Home Assistant Core 2026.12.2. No API key, shell command or separate server is required.

[Quick start](#quick-start) · [How it works](#how-it-works) · [Development](#development)

<a href="docs/images/radar.png"><img src="docs/images/radar.png" width="75%" alt="Live radar and sample aircraft around Nashville, Tennessee"></a>
<a href="docs/images/forecast.png"><img src="docs/images/forecast.png" width="22%" alt="Phone view of the three-hour radar forecast near Savannah, Georgia"></a>

*Live NOAA radar near Nashville with illustrative aircraft, and a phone forecast near Savannah. Select either image to enlarge it.*

## Quick start

Use a Home Assistant admin account and a way to copy files into the configuration directory. No HACS or map build is needed.

1. Download **[hazimuth.zip](https://github.com/wclem4/hazimuth/releases/latest/download/hazimuth.zip)** from the release assets. If someone sent you that ZIP directly, use it instead. Extract it on your computer.
2. Find the folder containing `configuration.yaml`. Create `custom_components` there if needed. Copy the extracted `hazimuth` folder inside it. Check the layout before restarting.

   ```text
   configuration.yaml
   custom_components/
     hazimuth/
       manifest.json
       frontend/
       ...
   ```

3. Restart Home Assistant. [Add HAzimuth](https://my.home-assistant.io/redirect/config_flow_start/?domain=hazimuth) or go to **Settings → Devices & services → Add integration** and search for **HAzimuth**.
4. Leave the map center blank to use your Home Assistant location. For another location, enter coordinates such as `47.6062, -122.3321`. Turn off aircraft here to disable external flight lookups.
5. Refresh your browser or reopen the app. Edit a dashboard you control, add a [Panel view](https://www.home-assistant.io/dashboards/panel/) named **Radar**, and choose **HAzimuth** as its only card. The integration registers the card automatically.

**If the integration is missing**, check for a second nested `hazimuth` folder and restart after correcting it. **If the card is missing**, confirm the integration is loaded and refresh the dashboard. You can also use a Manual card.

```yaml
type: custom:hazimuth-card
```

**To update**, save your old folder outside `custom_components`, replace just `custom_components/hazimuth`, restart Home Assistant and refresh. Existing dashboards keep their settings. To change the center or flight access, select **Reconfigure** on the integration.

## How it works

- **Layers** remembers selections in each browser. Tap an aircraft count to zoom in. Zooming out past the flight region pauses aircraft. Replay shows up to five radar scans per second. Live aircraft and alerts appear only in live mode.
- **Aircraft** uses [adsb.fi](https://adsb.fi/) for [personal, non-commercial use](https://github.com/adsbfi/opendata). Home Assistant sends the map center rounded to whole degrees, with a 250 nautical mile radius. Dashboards share a short in-memory cache and six minutes of trails. Disabling aircraft in the integration blocks those lookups for everyone.
- **Airports** loads local [OurAirports](https://ourairports.com/data/) records for the U.S. Zoom in for regional airports, small fields and heliports. Runway outlines require published endpoints. Aircraft glide between consecutive observations unless reduced motion is enabled. Their displayed positions can lag the latest observation by up to one refresh.
- **Watches and warnings** use the [NWS active alert feed](https://www.weather.gov/documentation/services-web-api) and locally bundled [zone boundaries](https://www.weather.gov/gis/PublicZones) where no polygon is supplied. Each visible area gets a hazard icon and, when space permits, its event name. Zoom in for smaller areas. Tap a badge or outline to open its bulletin. Dashed lines mark watches and solid lines mark warnings. Colors follow the [NWS severity field](https://www.weather.gov/documentation/services-web-alerts). Open **Layers** for the color key. Advisories are excluded. Boundaries are simplified and can change between releases.
- **Forecast** shows three hours of simulated radar for the lower 48. On request, the browser checks [NOAA’s hourly HRRR runs](https://registry.opendata.aws/noaa-hrrr-pds/) for all 12 quarter-hour steps and downloads only the 1 km reflectivity field for each frame. It checks for updates every two minutes while Forecast is open and paused. The [Iowa Environmental Mesonet](https://mesonet.agron.iastate.edu/GIS/model.phtml) provides backup images. **Layers** shows when the model started. The timeline shows when each prediction applies. Press **Live** to return to observations.
- **Weather** comes from [NOAA radar](https://radar.weather.gov/) and [nowCOAST](https://nowcoast.noaa.gov/) lightning density. Gold outlines and bolt icons mark areas of lightning activity. Layers shows the [15-minute period](https://ocean.weather.gov/lightning/index.php) covered by the density data, which can lag the radar scan. The browser requests broad weather regions directly. Providers can see the browser’s IP and origin. Links to flight details open external sites only when selected.
- **Maps** load from your Home Assistant server. The install ZIP is about 83 MB. Other dashboard views load only a small registration script. The browser loads nearby map sections and town names first. A background worker draws the map and processes lightning on supported devices. The nationwide overview loads on demand. Detailed maps use [© OpenStreetMap contributors](https://www.openstreetmap.org/copyright) via [Protomaps](https://docs.protomaps.com/basemaps/downloads) under the [ODbL](https://opendatacommons.org/licenses/odbl/1-0/). The overview and fallback use [Natural Earth](https://www.naturalearthdata.com/), [U.S. Census Gazetteer](https://www.census.gov/geographies/reference-files/time-series/geo/gazetteer-files.html) and [TIGER/Line](https://www.census.gov/geographies/mapping-files/time-series/geo/tiger-line-file.html) data. No remote street tile service is required.

Coverage and updates can be incomplete or delayed. Use official weather alerts for safety. Do not use this map for navigation.

## Development

The tests use Node.js 26 and Python 3.14. In a virtual environment, run these commands from the repository root.

```sh
python -m pip install homeassistant==2026.12.2
python -B -m unittest discover -s tests
node --test tests/*.test.mjs
```

Build the installer with `python tools/package.py`. It packages the committed component and license, checks the version and map files, and writes `hazimuth.zip`. The map data is included in the repository. [Rebuilding it](tools/README.md) is optional.

Pull requests and pushes to `main` run the checks. To publish a release, push a matching version tag such as `v0.3.3`. The [release workflow](.github/workflows/release.yml) verifies the tag against the manifest and attaches the tested ZIP to the GitHub release.

Code is [MIT licensed](LICENSE). Map data and online services retain their own terms.
