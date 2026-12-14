# RYYN-1 Forest Intelligence Mesh (`Ryyn-01`)

Modular software prototype and interactive Digital Twin dashboard for **RYYN-1**, an event-driven Nilgiris forest sensor mesh designed for rapid adaptation during **The Summit Expedition (Ooty Hacks 2026)**.

> **Scope & Modularity**
> This core prototype focuses strictly on the **RYYN-1 node architecture**, **MEMS sleep/wake telemetry & power harvesting**, **multimodal detection & alert pipeline**, **Hour 12 ("The Fog Descends") degradation resilience**, **configurable cost/scale calculator**, and **plugin extension hooks** (`on_fire_event`, `on_wildlife_detection`, `on_tamper_event`, `on_telemetry_stream`, `on_environment_update`).
>
> Downstream mission modules (**Pyro-Guard** and **CorridorPulse**) are intentionally **not** built here; see [ryyn1/interfaces.py](ryyn1/interfaces.py) and [examples/extension_stub_demo.py](examples/extension_stub_demo.py) for how they plug in cleanly via `PluginEventBus`.

## Key Features
- **Nilgiris Topographic Digital Twin Map:** Bundled SRTM-derived shaded relief terrain with 100 m contour lines, styled OSM ghat roads, peaks, settlements, real-scale sensor coverage radii, LoRa mesh links, TDOA acoustic triangulation rays, zoom/pan, and hover telemetry tooltips.
- **Event-Driven MEMS Sleep/Wake Simulator:** Simulates ultra-low-power MEMS continuous sensing (`1.2 mW`) → `2.5 s` RAM circular audio buffer verification (`48 mW`) → full Edge AI wake bursts (`2,250 mW`) → alert generation & solar/canopy energy accounting.
- **Hour 12 ("The Fog Descends") Degradation Engine:** Smoothly shifts fusion trust from Optical CV toward Acoustic MEMS, Bioacoustic Dead-Zone silence, and Thermal IR as visibility drops, plus node dropout simulation.
- **Configurable Cost & Scale Calculator:** Live sizing for `₹15,000`/pod (configurable), 1D corridor vs 2D grid vs hybrid border+sparse topologies, 3-year TCO, TDOA triangulation overlap checks, and no-sun battery autonomy days.
- **Clean Extension Bus:** Fault-isolated `PluginEventBus` ready for future `Pyro-Guard` and `CorridorPulse` plugins.

## Quick Start

```bash
# 1. Install dependencies (Python 3.12 via uv)
uv sync

# 2. Run test suite
uv run pytest -v

# 3. Launch dashboard + API server (works offline out of the box)
uv run uvicorn api.main:app --host 127.0.0.1 --port 8000
```

Open `http://127.0.0.1:8000` in your browser.
