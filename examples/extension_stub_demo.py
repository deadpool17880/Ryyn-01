"""Example showing how future modules (Pyro-Guard / CorridorPulse) plug into RYYN-1.

Run: uv run python examples/extension_stub_demo.py
"""

from __future__ import annotations

from ryyn1.interfaces import RYYNExtensionPlugin
from ryyn1.models import FireAnomalyEvent, TriggerType, WildlifeDetectionEvent
from ryyn1.simulator import RYYNMeshSimulator


class PyroGuardBlueprintStub(RYYNExtensionPlugin):
    """Minimal example showing where Pyro-Guard fire-spread logic attaches later."""

    plugin_id = "pyro_guard_blueprint"
    name = "Pyro-Guard Interface Stub"
    description = "Receives FireAnomalyEvent without touching core RYYN-1 code."

    def on_fire_event(self, event: FireAnomalyEvent) -> dict:
        return {
            "status": "hook_received",
            "ignition_node": event.node_id,
            "wind_kmh": event.wind_speed_kmh,
        }


class CorridorPulseBlueprintStub(RYYNExtensionPlugin):
    """Minimal example showing where CorridorPulse 30-min trajectory prediction attaches later."""

    plugin_id = "corridor_pulse_blueprint"
    name = "CorridorPulse Interface Stub"
    description = "Receives WildlifeDetectionEvent without touching core RYYN-1 code."

    def on_wildlife_detection(self, event: WildlifeDetectionEvent) -> dict:
        return {
            "status": "hook_received",
            "species_or_label": event.species_or_label,
            "tdoa": event.tdoa_triangulated_latlon,
        }


def main() -> None:
    sim = RYYNMeshSimulator()
    sim.event_bus.register(PyroGuardBlueprintStub())
    sim.event_bus.register(CorridorPulseBlueprintStub())

    fire_alert = sim.inject_event(TriggerType.HEAT_FIRE_ANOMALY, node_id="RYYN-05")
    wild_alert = sim.inject_event(TriggerType.WILDLIFE_ANOMALY, node_id="RYYN-02")

    print("Fire Alert Hook Outputs:", fire_alert.metadata["hook_outputs"])
    print("Wildlife Alert Hook Outputs:", wild_alert.metadata["hook_outputs"])


if __name__ == "__main__":
    main()
