"""HAzimuth dashboard card and authenticated, on-demand aircraft service."""

from pathlib import Path

from homeassistant.components import frontend, websocket_api
from homeassistant.components.http import StaticPathConfig
from homeassistant.core import callback
from homeassistant.helpers.aiohttp_client import async_get_clientsession

from .aircraft import FLIGHT_RADIUS_NM, FlightFeed, map_center, region

DOMAIN = "hazimuth"
CARD = "/hazimuth/loader.js?v=0.3.3"


async def async_setup(hass, config):
    """Register the public static assets and authenticated WebSocket handlers once."""
    await hass.http.async_register_static_paths([
        StaticPathConfig("/hazimuth", str(Path(__file__).parent / "frontend"), False)
    ])
    websocket_api.async_register_command(hass, ws_settings)
    websocket_api.async_register_command(hass, ws_aircraft)
    return True


async def async_setup_entry(hass, entry):
    """Make the card available without editing dashboards or resources."""
    feed = FlightFeed(async_get_clientsession(hass)) if entry.data["aircraft"] else None
    hass.data[DOMAIN] = (entry.data, feed)
    frontend.add_extra_js_url(hass, CARD)
    return True


async def async_unload_entry(hass, entry):
    """Stop serving data and remove the frontend module."""
    hass.data.pop(DOMAIN, None)
    frontend.remove_extra_js_url(hass, CARD)
    return True


def _settings(hass, connection, msg):
    if DOMAIN not in hass.data:
        connection.send_error(msg["id"], "not_loaded", "Set up HAzimuth first")
        return None
    settings, feed = hass.data[DOMAIN]
    try:
        center = map_center(settings, hass.config)
    except ValueError:
        connection.send_error(msg["id"], "unsupported_location", "Check HAzimuth's map center")
        return None
    return settings, center, feed


@websocket_api.websocket_command({"type": "hazimuth/settings"})
@callback
def ws_settings(hass, connection, msg):
    """Use local HA coordinates in the browser, returning only the region by default."""
    if (data := _settings(hass, connection, msg)) is None:
        return
    settings, center, feed = data
    connection.send_result(msg["id"], {
        "center": center if settings.get("center", "").strip() else None,
        "region": region(center),
        "radius_nm": FLIGHT_RADIUS_NM if feed else 0,
    })


@websocket_api.websocket_command({"type": "hazimuth/aircraft"})
@websocket_api.async_response
async def ws_aircraft(hass, connection, msg):
    """No client-supplied URL, coordinates or credentials."""
    if (data := _settings(hass, connection, msg)) is None:
        return
    _, center, feed = data
    if feed is None:
        connection.send_error(msg["id"], "disabled", "Aircraft are disabled")
        return
    snapshot = await feed.read(center)
    if snapshot is None:
        connection.send_error(msg["id"], "unavailable", "Flight feed unavailable")
        return
    connection.send_result(msg["id"], snapshot)
