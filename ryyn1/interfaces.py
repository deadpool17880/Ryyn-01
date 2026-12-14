"""Clean extension interfaces for plugging future modules into RYYN-1.

Future modules such as Pyro-Guard (fire spread & approach routing) and CorridorPulse
(30-minute wildlife movement prediction & village alerts) implement RYYNExtensionPlugin
and register with PluginEventBus without modifying core RYYN-1 simulator logic.
"""

from __future__ import annotations

from abc import ABC
from typing import Any

from ryyn1.models import (
    EnvironmentConditions,
    FireAnomalyEvent,
    TamperAlertEvent,
    TelemetryPacket,
    WildlifeDetectionEvent,
)


class RYYNExtensionPlugin(ABC):
    """Base extension contract for downstream RYYN-1 analytics and response modules."""

    plugin_id: str = "unnamed_plugin"
    name: str = "Unnamed RYYN Extension"
    version: str = "0.1.0"
    description: str = "Extension plugin subscribed to RYYN-1 core events."
    subscribed_hooks: tuple[str, ...] = (
        "on_fire_event",
        "on_wildlife_detection",
        "on_tamper_event",
        "on_telemetry_stream",
        "on_environment_update",
    )

    def on_fire_event(self, event: FireAnomalyEvent) -> dict[str, Any] | None:
        """Invoked when RYYN-1 confirms an early heat/smoke/fire anomaly."""
        return None

    def on_wildlife_detection(self, event: WildlifeDetectionEvent) -> dict[str, Any] | None:
        """Invoked on wildlife detections, animal anomalies, dead-zone drops, or gunshots."""
        return None

    def on_tamper_event(self, event: TamperAlertEvent) -> dict[str, Any] | None:
        """Invoked when node altitude/tilt/removal anti-tamper lock triggers."""
        return None

    def on_telemetry_stream(self, packet: TelemetryPacket) -> None:
        """Invoked on every periodic or wake-triggered node telemetry frame."""
        return None

    def on_environment_update(self, env: EnvironmentConditions) -> None:
        """Invoked whenever weather, visibility/fog, or dropout parameters change."""
        return None

    def describe(self) -> dict[str, Any]:
        """Return plugin metadata for dashboard introspection."""
        return {
            "plugin_id": self.plugin_id,
            "name": self.name,
            "version": self.version,
            "description": self.description,
            "subscribed_hooks": list(self.subscribed_hooks),
        }
