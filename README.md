# RYYN-1 Forest Intelligence Mesh (`Ryyn-01`)

Modular software prototype and interactive Digital Twin dashboard for **RYYN-1**, tailored to the Nilgiri forest ecosystem (`11.0°N–11.7°N, 76.2°E–77.0°E`).

> **Scope & Modularity**
> This core prototype covers **RYYN-1** only: event-driven MEMS sleep/wake telemetry, zero-API-key Macro+Micro FIRMS correlation, twist-ready degradation & sensor fusion rules, and an acres/sq-km deployment cost calculator.
>
> Downstream mission modules (**Pyro-Guard** and **CorridorPulse**) are intentionally **not** implemented here; clean extension hooks (`on_fire_event`, `on_wildlife_detection`, `on_tamper_event`, `on_telemetry_stream`, `on_environment_update`) are exposed via [ryyn1/interfaces.py](ryyn1/interfaces.py) and [examples/extension_stub_demo.py](examples/extension_stub_demo.py).

## Key Features
- **Zero-API-Key Data Adapter ([ryyn1/adapters.py](ryyn1/adapters.py)):** Works immediately offline using bundled Nilgiri GIS/weather data and sample NASA FIRMS VIIRS thermal hotspots ([data/nilgiris/nilgiris_firms_hotspots.csv](data/nilgiris/nilgiris_firms_hotspots.csv)), plus an optional `FIRMS_MAP_KEY` env-var hook for live NASA FIRMS API polling and synthetic telemetry replay.
- **Macro + Micro Correlation View:** Combines satellite FIRMS thermal hotspots (`bright_ti4`, `frp`, `confidence`) with hyper-local RYYN-1 pod wakes and highlights sub-canopy ground ignitions detected under 180–200 ft canopy before satellite threshold crossing.
- **Nilgiri Topographic Map:** Bundled SRTM shaded relief terrain (`100 m` / `500 m` contours), styled OSM ghat roads, peaks, settlements, `360°` pod coverage rings, LoRa mesh links, and TDOA acoustic triangulation rays.
- **Event-Driven MEMS Sleep/Wake Pipeline:** Continuous `1.2 mW` MEMS sensing → `2.5 s` RAM circular audio ring buffer (`48 mW`) → full Edge AI inference (`2,250 mW`) with battery-first + trickle-solar power accounting under canopy shade and fog.
- **Twist-Ready Sensor Rules & Fog Mode:** Live sliders for visibility/dropout plus runtime-adjustable modality base weights and fog thresholds (`/api/rules`).
- **Configurable Cost & Scale Calculator:** Interactive switching between `sq km` and `acres`, `₹15,000`/pod (configurable), coverage radius, spacing, and corridor vs. full-scale deployment density.

## Quick Start

```bash
uv sync
uv run pytest -v
uv run uvicorn api.main:app --host 127.0.0.1 --port 8000
```

Optional live NASA FIRMS polling (falls back automatically to local CSV if unset or offline):
```bash
export FIRMS_MAP_KEY="your_nasa_firms_key"
```
