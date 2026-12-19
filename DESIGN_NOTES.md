# RYYN dashboard redesign

The dashboard has been updated to follow the approved field-operations visual direction: warm off-white surfaces, deep forest-green actions, compact status cards, a clear operations hierarchy, and restrained motion.

## What changed
- Overview now surfaces active pods, gateways, alert count, network health, recent signals, and environment readings using live values from the simulator API.
- Sensor diagnostics, visibility presets, fog controls, sensor-trust indicators, and hold-to-reset are grouped in a collapsible section so the primary operations view stays uncluttered.
- Pyro-Guard and CorridorPulse have dedicated module headers, state indicators, empty states, and scenario actions while retaining the existing forecast/track data and map overlays.
- The existing map canvas, pan/zoom/recenter interactions, search, simulation menu, deployment calculator, and API-backed simulation flows are retained.

## Map data and accuracy
The map renders real Web Mercator satellite and topographic basemap layers (Google Satellite default, Google Terrain, NASA Worldview VIIRS reflectance, plus bundled Nilgiri SRTM hillshade offline fallback) overlaid with OSM-derived roads, settlements, water features, and reserve boundaries. NASA FIRMS markers use the bundled sample hotspot dataset unless live FIRMS polling is configured.

## Performance notes
The map renders in Web Mercator on a HiDPI canvas with a bounded tile cache, precomputed Path2D geometry, and collision-culled labels, while CSS transforms/opacity drive all 9 tactile UI transitions and respect `prefers-reduced-motion`.
