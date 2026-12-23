"""Location handling and an in-memory flight cache shared by active dashboards."""

import asyncio
import json
import math
import re
import time

from aiohttp import ClientError

MAX_BYTES = 3_000_000
TRAIL_SECONDS = 360
REFRESH_SECONDS = 20
FLIGHT_RADIUS_NM = 250


def map_center(settings, config):
    """Return the local map center, rejecting invalid or unsupported locations."""
    custom = settings.get("center", "").strip()
    if custom:
        latitude, longitude = map(float, custom.split(","))
    else:
        latitude, longitude = config.latitude, config.longitude
    if number(latitude, -90, 90) is None or number(longitude, -180, 180) is None:
        raise ValueError("Invalid map center")
    contiguous = 24 <= latitude <= 50 and -125 <= longitude <= -66
    alaska = 50 <= latitude <= 72 and (longitude <= -129 or longitude >= 170)
    hawaii = 18 <= latitude <= 29 and -179 <= longitude <= -154
    if not (contiguous or alaska or hawaii):
        raise ValueError("Outside the U.S. map")
    return latitude, longitude


def region(center):
    """Only broad whole-degree coordinates may leave Home Assistant."""
    return tuple(math.floor(value + 0.5) for value in center)


def number(value, low, high):
    if type(value) in (float, int) and low <= value <= high and math.isfinite(value):
        return value
    return None


def label(value, limit):
    return " ".join(value.split())[:limit] if isinstance(value, str) else ""


def snapshot(data, now):
    if not isinstance(data, dict):
        raise ValueError("Invalid aircraft feed")
    timestamp = number(data.get("now"), 1, 1e14)
    if not timestamp or not isinstance(data.get("ac"), list):
        raise ValueError("Invalid aircraft feed")
    if timestamp > 1e11:
        timestamp /= 1000
    if not -30 <= now - timestamp <= 90:
        raise ValueError("Old aircraft feed")
    flights = []
    for a in data["ac"]:
        if not isinstance(a, dict) or a.get("alt_baro") == "ground":
            continue
        code = label(a.get("hex"), 10).lower()
        lat = number(a.get("lat"), -90, 90)
        lon = number(a.get("lon"), -180, 180)
        age = number(a.get("seen_pos", a.get("seen")), 0, 60)
        if not re.fullmatch(r"~?[a-f0-9]{6}", code) or None in (lat, lon, age):
            continue
        alt = number(a.get("alt_baro"), -1500, 100000)
        if alt is None:
            alt = number(a.get("alt_geom"), -1500, 100000)
        flights.append({
            "id": code, "lat": lat, "lon": lon,
            "seen": int(timestamp - age), "alt": alt,
            "track": number(a.get("track"), 0, 360),
            "speed": number(a.get("gs"), 0, 1800),
            "flight": label(a.get("flight"), 12), "reg": label(a.get("r"), 14),
            "model": label(a.get("desc"), 65) or label(a.get("t"), 10),
            "operator": label(a.get("ownOp"), 60),
            "rate": number(a.get("baro_rate"), -18000, 18000),
            "rotor": a.get("category") == "A7",
        })
    return {"time": int(timestamp), "flights": flights}


def add_trails(current, previous):
    """Keep a short tail of actual observations in the shared temporary cache."""
    old = {f["id"]: f for f in previous.get("flights", [])}
    for flight in current["flights"]:
        last = old.get(flight["id"])
        if not last:
            continue
        elapsed = flight["seen"] - last["seen"]
        if not 0 <= elapsed <= 90:
            continue
        # Break the line at implausible jumps, including re-used identifiers.
        north = 69 * (flight["lat"] - last["lat"])
        east = 69 * math.cos(math.radians(flight["lat"])) * (flight["lon"] - last["lon"])
        if math.hypot(north, east) > 1 + elapsed * 0.4:
            continue
        tail = [pt for pt in last.get("trail", []) if pt[2] >= current["time"] - TRAIL_SECONDS]
        if elapsed and (north or east):
            tail.append([round(last["lon"], 5), round(last["lat"], 5), last["seen"]])
        if tail:
            flight["trail"] = tail[-24:]


class FlightFeed:
    """Coalesce clients and back off on failures. No polling when nobody is watching."""

    def __init__(self, session):
        self.session = session
        self._lock = asyncio.Lock()
        self._region = None
        self._last = None
        self._until = 0
        self._failed = False

    async def _fetch(self, area):
        lat, lon = area
        url = f"https://opendata.adsb.fi/api/v3/lat/{lat}/lon/{lon}/dist/{FLIGHT_RADIUS_NM}"
        async with asyncio.timeout(10), self.session.get(
            url, headers={"User-Agent": "HAzimuth (Home Assistant)"},
            allow_redirects=False,
        ) as response:
            if response.status != 200:
                raise ValueError("Flight feed unavailable")
            body = bytearray()
            async for chunk in response.content.iter_chunked(65536):
                if len(body) + len(chunk) > MAX_BYTES:
                    raise ValueError("Unexpected response size")
                body.extend(chunk)
        return snapshot(json.loads(body), time.time())

    async def read(self, center):
        area = region(center)
        async with self._lock:
            if area != self._region:
                self._region, self._last, self._until = area, None, 0
            if time.monotonic() < self._until:
                return None if self._failed else self._last
            try:
                current = await self._fetch(area)
            except (ClientError, OSError, ValueError, RecursionError):
                self._failed = True
                self._until = time.monotonic() + 60
                return None
            if self._last:
                add_trails(current, self._last)
            self._last = current
            self._failed = False
            self._until = time.monotonic() + REFRESH_SECONDS
            return current
