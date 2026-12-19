# RYYN dashboard redesign

The dashboard has been updated to follow the approved field-operations visual direction: warm off-white surfaces, deep forest-green actions, compact status cards, a clear operations hierarchy, and restrained motion.

## What changed
- Overview now surfaces active pods, gateways, alert count, network health, recent signals, and environment readings using live values from the simulator API.
- Sensor diagnostics, visibility presets, fog controls, sensor-trust indicators, and hold-to-reset are grouped in a collapsible section so the primary operations view stays uncluttered.
- Pyro-Guard and CorridorPulse have dedicated module headers, state indicators, empty states, and scenario actions while retaining the existing forecast/track data and map overlays.
- The existing map canvas, pan/zoom/recenter interactions, search, simulation menu, deployment calculator, and API-backed simulation flows are retained.

## Map data and accuracy
The map continues to use the repository's bundled Nilgiri hillshade and OSM-derived roads, settlements, water features, and reserve boundaries. NASA FIRMS markers use the bundled sample hotspot dataset unless live FIRMS polling is configured. Google Maps was used only as a design/interaction reference; Google basemap tiles are not embedded. The interface labels sample data accordingly and does not claim the sample feed is live.

## Performance notes
The map is rendered on the existing canvas and redraws only when the view or data changes. Motion respects `prefers-reduced-motion`. This package has passed the automated Python test suite and JavaScript syntax validation; device-specific frame-rate and browser profiling should still be performed on the deployment hardware.
