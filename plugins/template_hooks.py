"""Built-in telemetry audit plugin & interface blueprints for future modules.

Note: Pyro-Guard and CorridorPulse are intentionally NOT implemented here.
The stub blueprints below demonstrate how future plugins subscribe to RYYN-1 events.
"""

from __future__ import annotations

from typing import Any

from ryyn1.interfaces import RYYNExtensionPlugin
from ryyn1.models import (
    EnvironmentConditions,
    FireAnomalyEvent,
    TamperAlertEvent,
    TelemetryPacket,
    WildlifeDetectionEvent,
)


class CoreTelemetryAuditPlugin(RYYNExtensionPlugin):
    """Lightweight active subscriber validating RYYN-1 event bus hook execution."""

    plugin_id = "core_audit_logger"
    name = "Core Hook Dispatch Monitor"
    version = "0.1.0"
    description = "Verifies typed event contracts (`on_fire_event`, `on_wildlife_detection`, `on_tamper_event`) in real time."

    def __init__(self) -> None:
        self.telemetry_frames_seen = 0

    def on_fire_event(self, event: FireAnomalyEvent) -> dict[str, Any]:
        return {
            "forwarded_to_future_module": "Pyro-Guard (unattached)",
            "thermal_max_c": event.thermal_max_c,
            "pyrotechnics": event.pyrotechnic_suppression_used,
        }

    def on_wildlife_detection(self, event: WildlifeDetectionEvent) -> dict[str, Any]:
        return {
            "forwarded_to_future_module": "CorridorPulse (unattached)",
            "category": event.category,
            "fused_confidence": event.fused_confidence,
        }

    def on_tamper_event(self, event: TamperAlertEvent) -> dict[str, Any]:
        return {
            "security_action": "Lockdown frame queued",
            "tilt_delta_deg": event.tilt_delta_deg,
        }

    def on_telemetry_stream(self, packet: TelemetryPacket) -> None:
        self.telemetry_frames_seen += 1

    def on_environment_update(self, env: EnvironmentConditions) -> None:
        return None
