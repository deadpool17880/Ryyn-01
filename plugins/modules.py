"""Pyro-Guard (fire spread + crew approach) and CorridorPulse (30-min wildlife movement)."""

from __future__ import annotations

import json
import math
import zlib
from collections import deque
from pathlib import Path
from typing import Any

from ryyn1.interfaces import RYYNExtensionPlugin
from ryyn1.models import FireAnomalyEvent, WildlifeDetectionEvent

R_KM = 6371.0
OSM = Path(__file__).resolve().parent.parent / "data" / "nilgiris" / "nilgiris_osm_compact.json"


def dest(lat: float, lon: float, bearing: float, km: float) -> list[float]:
    b, d = math.radians(bearing), km / R_KM
    p1, l1 = math.radians(lat), math.radians(lon)
    p2 = math.asin(math.sin(p1) * math.cos(d) + math.cos(p1) * math.sin(d) * math.cos(b))
    l2 = l1 + math.atan2(math.sin(b) * math.sin(d) * math.cos(p1), math.cos(d) - math.sin(p1) * math.sin(p2))
    return [round(math.degrees(p2), 5), round(math.degrees(l2), 5)]


def dist_km(a: float, o: float, a2: float, o2: float) -> float:
    p1, p2 = math.radians(a), math.radians(a2)
    h = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(math.radians(o2 - o) / 2) ** 2
    return 2 * R_KM * math.asin(math.sqrt(h))


def bearing(a: float, o: float, a2: float, o2: float) -> float:
    p1, p2, dl = math.radians(a), math.radians(a2), math.radians(o2 - o)
    y = math.sin(dl) * math.cos(p2)
    x = math.cos(p1) * math.sin(p2) - math.sin(p1) * math.cos(p2) * math.cos(dl)
    return (math.degrees(math.atan2(y, x)) + 360) % 360


def compass(deg: float) -> str:
    return ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][int(((deg % 360) + 22.5) // 45) % 8]


class PyroGuardPlugin(RYYNExtensionPlugin):
    plugin_id = "pyro_guard"
    name = "Pyro-Guard"
    version = "0.2.0"
    description = "Wind-driven fire spread forecast and upwind crew approach point."
    subscribed_hooks = ("on_fire_event",)

    def __init__(self) -> None:
        self.incidents: deque[dict[str, Any]] = deque(maxlen=20)

    def on_fire_event(self, event: FireAnomalyEvent) -> dict[str, Any]:
        heading = round((event.wind_dir_deg + 180) % 360)  # wind blows FROM wind_dir_deg
        ros = round(0.6 + 0.09 * event.wind_speed_kmh + max(0.0, event.thermal_delta_c) / 120, 2)
        origin = [round(event.lat, 5), round(event.lon, 5)]
        spread = [
            {"hours": h, "km": round(ros * h, 1), "point": dest(event.lat, event.lon, heading, ros * h)}
            for h in (1, 2, 4)
        ]
        approach_bearing = (heading + 180) % 360
        approach = dest(event.lat, event.lon, approach_bearing, 1.0)
        inc = {
            "id": event.event_id,
            "node_id": event.node_id,
            "origin": origin,
            "heading_deg": heading,
            "ros_kmh": ros,
            "wind_kmh": round(event.wind_speed_kmh),
            "confidence": round(event.confidence, 2),
            "spread": spread,
            "approach": approach,
            "advice": (
                f"Fire moves {compass(heading)} at about {ros} km/h. Approach from the "
                f"{compass(approach_bearing)}, upwind, about 1 km from the origin, and hold the flanks."
            ),
        }
        self.incidents.appendleft(inc)
        return {"pyro_guard": "forecast_ready", "heading_deg": heading}


class CorridorPulsePlugin(RYYNExtensionPlugin):
    plugin_id = "corridor_pulse"
    name = "CorridorPulse"
    version = "0.2.0"
    description = "30-minute animal movement forecast and village early warning."
    subscribed_hooks = ("on_wildlife_detection",)
    SPEED = {"elephant": 1.8, "leopard": 2.5, "bear": 1.5, "gaur": 1.2}

    def __init__(self) -> None:
        self.tracks: deque[dict[str, Any]] = deque(maxlen=20)
        try:
            data = json.loads(OSM.read_text())
            self.villages = [s for s in data.get("settlements", []) if s.get("name")]
        except Exception:
            self.villages = []

    def on_wildlife_detection(self, event: WildlifeDetectionEvent) -> dict[str, Any] | None:
        if event.category not in ("wildlife_presence", "animal_panic_anomaly") or not self.villages:
            return None
        label = event.species_or_label.lower()
        speed = next((v for k, v in self.SPEED.items() if k in label), 1.5)
        v = min(self.villages, key=lambda s: dist_km(event.lat, event.lon, s["lat"], s["lon"]))
        base = bearing(event.lat, event.lon, v["lat"], v["lon"])
        jitter = (zlib.crc32(event.event_id.encode()) % 41) - 20
        heading = round((base + jitter) % 360)
        to = dest(event.lat, event.lon, heading, speed * 0.5)
        d_now = dist_km(event.lat, event.lon, v["lat"], v["lon"])
        left = round(dist_km(to[0], to[1], v["lat"], v["lon"]), 1)
        eta = round(d_now / speed * 60)
        self.tracks.appendleft(
            {
                "id": event.event_id,
                "node_id": event.node_id,
                "species": event.species_or_label,
                "from": [round(event.lat, 5), round(event.lon, 5)],
                "to": to,
                "heading_deg": heading,
                "village": v["name"],
                "village_pos": [v["lat"], v["lon"]],
                "km_to_village": left,
                "eta_min": eta,
                "alert": d_now < 6 and eta <= 240,
            }
        )
        return {"corridor_pulse": "track_added", "village": v["name"]}
