"""Zero-API-key data-source adapters (FIRMS CSV + optional live key hook) & replay telemetry."""

from __future__ import annotations

import csv
import io
import math
import os
from abc import ABC, abstractmethod
from pathlib import Path
from typing import Any

import httpx

from ryyn1.models import FusedAlert, MacroHotspot, MacroMicroCorrelation, RYYNNode, TriggerType

NILGIRIS_BBOX: dict[str, float] = {
    "lat_min": 11.0,
    "lat_max": 11.7,
    "lon_min": 76.2,
    "lon_max": 77.0,
}


def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Great-circle distance between two WGS84 points in kilometers."""
    r = 6371.0
    dlat = math.radians(lat2 - lat1)
    dlon = math.radians(lon2 - lon1)
    a = (
        math.sin(dlat / 2) ** 2
        + math.cos(math.radians(lat1)) * math.cos(math.radians(lat2)) * math.sin(dlon / 2) ** 2
    )
    return 2.0 * r * math.asin(math.sqrt(a))


def in_nilgiris_bbox(lat: float, lon: float) -> bool:
    """Check whether (lat, lon) falls inside the Nilgiri forest bounding box."""
    return (
        NILGIRIS_BBOX["lat_min"] <= lat <= NILGIRIS_BBOX["lat_max"]
        and NILGIRIS_BBOX["lon_min"] <= lon <= NILGIRIS_BBOX["lon_max"]
    )


def parse_firms_csv_text(csv_text: str, source_label: str = "LOCAL_FIRMS_CSV") -> list[MacroHotspot]:
    """Parse NASA FIRMS CSV text into validated MacroHotspot records filtered to Nilgiris."""
    reader = csv.DictReader(io.StringIO(csv_text.strip()))
    hotspots: list[MacroHotspot] = []
    for idx, row in enumerate(reader, start=1):
        try:
            lat = float(row["latitude"])
            lon = float(row["longitude"])
            if not in_nilgiris_bbox(lat, lon):
                continue
            hotspots.append(
                MacroHotspot(
                    hotspot_id=f"FIRMS-{idx:02d}",
                    latitude=lat,
                    longitude=lon,
                    bright_ti4=float(row.get("bright_ti4") or 320.0),
                    frp=float(row.get("frp") or 0.0),
                    acq_date=str(row.get("acq_date") or "unknown"),
                    acq_time=str(row.get("acq_time") or "0000"),
                    confidence=str(row.get("confidence") or "n"),
                    source=source_label,
                )
            )
        except (KeyError, TypeError, ValueError):
            continue
    return hotspots


class HotspotDataSourceAdapter(ABC):
    """Abstract adapter decoupling RYYN-1 from any specific satellite hotspot source."""

    @abstractmethod
    def load_hotspots(self) -> tuple[list[MacroHotspot], dict[str, Any]]:
        """Load hotspots and return (records, adapter_status_metadata)."""


class LocalFIRMSCSVAdapter(HotspotDataSourceAdapter):
    """Zero-API-key adapter reading local NASA FIRMS-format thermal hotspot CSVs."""

    def __init__(self, csv_path: Path) -> None:
        self.csv_path = csv_path
        self._override_csv_text: str | None = None

    def set_custom_csv(self, csv_text: str) -> None:
        """Load custom FIRMS CSV text dynamically (e.g., from upload or replay)."""
        self._override_csv_text = csv_text

    def clear_custom_csv(self) -> None:
        """Revert to the default local CSV file on disk."""
        self._override_csv_text = None

    def load_hotspots(self) -> tuple[list[MacroHotspot], dict[str, Any]]:
        if self._override_csv_text is not None:
            records = parse_firms_csv_text(self._override_csv_text, source_label="UPLOADED_FIRMS_CSV")
            return records, {
                "source_mode": "UPLOADED_FIRMS_CSV",
                "csv_path": "in-memory upload",
                "count": len(records),
            }

        if not self.csv_path.exists():
            return [], {"source_mode": "LOCAL_CSV_MISSING", "csv_path": str(self.csv_path), "count": 0}

        records = parse_firms_csv_text(self.csv_path.read_text(), source_label="LOCAL_FIRMS_CSV")
        return records, {
            "source_mode": "LOCAL_CSV_OFFLINE",
            "csv_path": self.csv_path.name,
            "count": len(records),
        }


class LiveFIRMSAPIAdapter(HotspotDataSourceAdapter):
    """Optional NASA FIRMS live API adapter activated only when FIRMS_MAP_KEY is set."""

    def __init__(self, env_var: str = "FIRMS_MAP_KEY", days: int = 2) -> None:
        self.env_var = env_var
        self.days = days

    def is_configured(self) -> bool:
        return bool(os.environ.get(self.env_var, "").strip())

    def load_hotspots(self) -> tuple[list[MacroHotspot], dict[str, Any]]:
        map_key = os.environ.get(self.env_var, "").strip()
        if not map_key:
            raise RuntimeError(f"{self.env_var} is not configured.")
        area = (
            f"{NILGIRIS_BBOX['lon_min']},{NILGIRIS_BBOX['lat_min']},"
            f"{NILGIRIS_BBOX['lon_max']},{NILGIRIS_BBOX['lat_max']}"
        )
        url = f"https://firms.modaps.eosdis.nasa.gov/api/area/csv/{map_key}/VIIRS_SNPP_NRT/{area}/{self.days}"
        resp = httpx.get(url, timeout=15.0)
        resp.raise_for_status()
        records = parse_firms_csv_text(resp.text, source_label="LIVE_FIRMS_API")
        return records, {
            "source_mode": "LIVE_FIRMS_API",
            "count": len(records),
        }


class FIRMSAdapterRouter:
    """Zero-key router: defaults to local FIRMS CSV, with optional live FIRMS_MAP_KEY toggle."""

    def __init__(self, default_csv_path: Path) -> None:
        self.local_adapter = LocalFIRMSCSVAdapter(default_csv_path)
        self.live_adapter = LiveFIRMSAPIAdapter()

    def load(self, prefer_live: bool = False) -> tuple[list[MacroHotspot], dict[str, Any]]:
        key_configured = self.live_adapter.is_configured()
        if prefer_live and key_configured:
            try:
                records, status = self.live_adapter.load_hotspots()
                status["firms_key_configured"] = True
                status["fallback_used"] = False
                return records, status
            except Exception as exc:
                records, status = self.local_adapter.load_hotspots()
                status["firms_key_configured"] = True
                status["fallback_used"] = True
                status["live_error"] = str(exc)
                return records, status

        records, status = self.local_adapter.load_hotspots()
        status["firms_key_configured"] = key_configured
        status["fallback_used"] = False
        return records, status


class SyntheticTelemetryReplayAdapter:
    """Generates deterministic multi-event Nilgiri replay sequences without live hardware."""

    SCENARIOS: dict[str, list[tuple[TriggerType, str, str | None]]] = {
        "subcanopy_and_corridor": [
            (TriggerType.WILDLIFE_ANOMALY, "RYYN-02", "Asian Elephant (Corridor)"),
            (TriggerType.HEAT_FIRE_ANOMALY, "RYYN-05", None),
            (TriggerType.GUNSHOT_POACHING, "RYYN-04", None),
        ],
        "midnight_poaching_tamper": [
            (TriggerType.GUNSHOT_POACHING, "RYYN-03", None),
            (TriggerType.ANTI_TAMPER, "RYYN-01", None),
        ],
    }

    @classmethod
    def get_sequence(cls, scenario_name: str) -> list[tuple[TriggerType, str, str | None]]:
        if scenario_name not in cls.SCENARIOS:
            raise ValueError(f"Unknown replay scenario '{scenario_name}'. Valid: {list(cls.SCENARIOS)}")
        return cls.SCENARIOS[scenario_name]


def correlate_macro_micro(
    hotspots: list[MacroHotspot],
    nodes: list[RYYNNode],
    alerts: list[FusedAlert],
    correlation_radius_km: float = 2.5,
) -> dict[str, Any]:
    """Correlate macro FIRMS hotspots with hyper-local RYYN-1 pod alerts & sub-canopy fires."""
    pods = [n for n in nodes if not n.is_gateway]
    fire_alerts = [a for a in alerts if a.trigger_type == TriggerType.HEAT_FIRE_ANOMALY]

    correlations: list[MacroMicroCorrelation] = []
    matched_alert_ids: set[str] = set()

    for hs in hotspots:
        nearest = min(pods, key=lambda p: haversine_km(hs.latitude, hs.longitude, p.lat, p.lon))
        dist_km = round(haversine_km(hs.latitude, hs.longitude, nearest.lat, nearest.lon), 2)

        nearby_fire = [
            a for a in fire_alerts if haversine_km(hs.latitude, hs.longitude, a.lat, a.lon) <= correlation_radius_km
        ]
        if nearby_fire:
            for a in nearby_fire:
                matched_alert_ids.add(a.alert_id)
            status = "CONFIRMED_CORRELATION"
            note = (
                f"Satellite VIIRS (FRP {hs.frp} MW, T4 {hs.bright_ti4}K) confirmed by ground pod "
                f"{nearby_fire[0].node_id} within {dist_km} km."
            )
        else:
            status = "MACRO_UNCONFIRMED_WATCH"
            note = (
                f"Satellite hotspot {dist_km} km from {nearest.node_id} (under {nearest.canopy_height_ft:.0f} ft canopy); "
                "monitor MEMS thermal wake."
            )

        correlations.append(
            MacroMicroCorrelation(
                hotspot_id=hs.hotspot_id,
                latitude=hs.latitude,
                longitude=hs.longitude,
                bright_ti4=hs.bright_ti4,
                frp=hs.frp,
                confidence=hs.confidence,
                nearest_node_id=nearest.node_id,
                nearest_node_name=nearest.name,
                distance_km=dist_km,
                status=status,
                note=note,
            )
        )

    subcanopy_early = [
        {
            "alert_id": a.alert_id,
            "node_id": a.node_id,
            "node_name": a.node_name,
            "lat": a.lat,
            "lon": a.lon,
            "note": "Detected under 180-200 ft canopy before satellite FIRMS pixel threshold crossed.",
        }
        for a in fire_alerts
        if a.alert_id not in matched_alert_ids
    ]

    return {
        "bbox": NILGIRIS_BBOX,
        "correlations": [c.model_dump() for c in correlations],
        "confirmed_count": sum(1 for c in correlations if c.status == "CONFIRMED_CORRELATION"),
        "watch_count": sum(1 for c in correlations if c.status == "MACRO_UNCONFIRMED_WATCH"),
        "subcanopy_early_alerts": subcanopy_early,
    }
