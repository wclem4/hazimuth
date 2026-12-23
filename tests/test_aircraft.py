"""Offline checks for location privacy, aircraft filtering and the shared cache."""

import asyncio
from contextlib import asynccontextmanager
import json
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, patch

from custom_components.hazimuth import aircraft as sky


class SkyTests(unittest.TestCase):
    now = 1800000000
    aircraft = dict(hex="a03b22", lat=39.8, lon=-105.1, flight=" RTE42  ",
                    category="A7", seen_pos=1.5, alt_baro=1600)

    def test_location_defaults_and_override(self):
        home = SimpleNamespace(latitude=39.7392, longitude=-104.9903)
        self.assertEqual(sky.map_center({}, home), (39.7392, -104.9903))
        self.assertEqual(sky.region(sky.map_center({}, home)), (40, -105))
        self.assertEqual(sky.map_center({"center":"  47.6, -122.3 "}, home), (47.6, -122.3))
        for center in ((61.22, -149.9), (21.31, -157.86), (52.9, 173.2)):
            self.assertEqual(sky.map_center({"center": f"{center[0]},{center[1]}"}, home), center)
        for invalid in ("62,-181", "12,20", "50,100", "31", "1,2,3", "NaN,-94", "39,Infinity", "Boston"):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                sky.map_center({"center":invalid}, home)

    def test_fields_are_limited(self):
        data = {"now": self.now * 1000, "ac": [dict(self.aircraft, other="unused")]}
        flight, = sky.snapshot(data, self.now)["flights"]
        self.assertEqual(flight["flight"], "RTE42")
        self.assertTrue(flight["rotor"])
        self.assertEqual(flight["seen"], self.now - 2)
        self.assertNotIn("other", flight)

    def test_trails_only_connect_recent_real_observations(self):
        def report(seconds, lon):
            return {"time":self.now+seconds, "flights":[dict(
                id="a03b22", lat=39.8, lon=lon, seen=self.now+seconds)]}

        prior = report(0, -105.1)
        prior["flights"][0]["trail"] = [[-105.15, 39.8, self.now-355]]
        current = report(20, -105.08)
        sky.add_trails(current, prior)
        self.assertEqual(current["flights"][0]["trail"], [[-105.1,39.8,self.now]])
        for new in (report(120,-105.07), report(40,-82.8), report(20,-105.1)):
            sky.add_trails(new, prior)
            self.assertNotIn("trail", new["flights"][0])

    def test_filter_ground_missing_or_stale_positions(self):
        changes = [{"lat": None}, {"lon": 181}, {"alt_baro": "ground"},
                   {"seen_pos": 65}, {"hex": "bad!"}, {"lat": True}]
        data = {"now": self.now, "ac": [dict(self.aircraft, **c) for c in changes]}
        self.assertEqual(sky.snapshot(data, self.now)["flights"], [])
        with self.assertRaises(ValueError):
            sky.snapshot(data, self.now + 100)


class FeedTests(unittest.IsolatedAsyncioTestCase):
    async def test_shared_cache_and_outage_backoff(self):
        feed = sky.FlightFeed(None)
        center = (32.8, -96.8)
        with patch.object(feed, "_fetch", new_callable=AsyncMock) as fetch:
            fetch.return_value = {"time": 123, "flights": []}
            results = await asyncio.gather(*(feed.read(center) for _ in range(5)))
            self.assertTrue(all(r == results[0] for r in results))
            fetch.assert_awaited_once_with((33, -97))
            fetch.side_effect = TimeoutError
            self.assertIsNone(await feed.read((42.2, -71.1)))
            self.assertIsNone(await feed.read((42.2, -71.1)))
            self.assertEqual(fetch.await_count, 2)

    async def test_outbound_request_and_limits(self):
        calls = []
        payload = b'{"now":1800000000,"ac":[]}'
        async def chunks(size):
            yield payload

        @asynccontextmanager
        async def get(url, **kwargs):
            calls.append((url, kwargs))
            yield SimpleNamespace(status=200, content=SimpleNamespace(iter_chunked=chunks))

        with patch.object(sky.time, "time", return_value=1800000000):
            feed = sky.FlightFeed(SimpleNamespace(get=get))
            self.assertEqual((await feed.read((39.7392, -104.9903)))["flights"], [])
            self.assertEqual(calls[0][0], "https://opendata.adsb.fi/api/v3/lat/40/lon/-105/dist/250")
            self.assertFalse(calls[0][1]["allow_redirects"])
            payload = b" " * (sky.MAX_BYTES + 1)
            self.assertIsNone(await feed.read((42.2, -71.1)))


if __name__ == "__main__":
    unittest.main()
