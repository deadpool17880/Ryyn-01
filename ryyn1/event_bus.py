"""Fault-isolated event bus dispatching typed RYYN-1 streams to extension plugins."""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass
from time import perf_counter
from typing import Any

from ryyn1.interfaces import RYYNExtensionPlugin
from ryyn1.models import (
    EnvironmentConditions,
    FireAnomalyEvent,
    TamperAlertEvent,
    TelemetryPacket,
    WildlifeDetectionEvent,
    utc_now_iso,
)


@dataclass
class HookExecutionRecord:
    """Audit record captured each time an extension hook runs."""

    timestamp: str
    plugin_id: str
    hook_name: str
    latency_ms: float
    status: str
    output: dict[str, Any] | None = None
    error: str | None = None


class PluginEventBus:
    """In-memory pub/sub dispatcher decoupling RYYN-1 core from downstream plugins."""

    def __init__(self, max_history: int = 80) -> None:
        self._plugins: dict[str, RYYNExtensionPlugin] = {}
        self._hook_trace: deque[HookExecutionRecord] = deque(maxlen=max_history)
        self._telemetry_samples: deque[TelemetryPacket] = deque(maxlen=200)

    def register(self, plugin: RYYNExtensionPlugin) -> None:
        """Register or replace an extension plugin by its unique plugin_id."""
        self._plugins[plugin.plugin_id] = plugin

    def unregister(self, plugin_id: str) -> bool:
        """Remove a plugin by ID; returns True if removed."""
        return self._plugins.pop(plugin_id, None) is not None

    def list_plugins(self) -> list[dict[str, Any]]:
        """Describe all registered extension plugins."""
        return [p.describe() for p in self._plugins.values()]

    def recent_hook_trace(self, limit: int = 25) -> list[dict[str, Any]]:
        """Return recent hook invocation records newest-first."""
        items = list(self._hook_trace)[-limit:]
        items.reverse()
        return [
            {
                "timestamp": rec.timestamp,
                "plugin_id": rec.plugin_id,
                "hook_name": rec.hook_name,
                "latency_ms": rec.latency_ms,
                "status": rec.status,
                "output": rec.output,
                "error": rec.error,
            }
            for rec in items
        ]

    def recent_telemetry(self, limit: int = 40) -> list[dict[str, Any]]:
        """Return recent telemetry stream frames newest-first."""
        items = list(self._telemetry_samples)[-limit:]
        items.reverse()
        return [pkt.model_dump() for pkt in items]

    def _invoke(self, hook_name: str, payload: Any, record_trace: bool = True) -> list[dict[str, Any]]:
        outputs: list[dict[str, Any]] = []
        for plugin in self._plugins.values():
            fn = getattr(plugin, hook_name, None)
            if fn is None:
                continue
            t0 = perf_counter()
            try:
                res = fn(payload)
                dt_ms = round((perf_counter() - t0) * 1000.0, 3)
                if record_trace:
                    self._hook_trace.append(
                        HookExecutionRecord(
                            timestamp=utc_now_iso(),
                            plugin_id=plugin.plugin_id,
                            hook_name=hook_name,
                            latency_ms=dt_ms,
                            status="ok",
                            output=res if isinstance(res, dict) else None,
                        )
                    )
                if isinstance(res, dict):
                    outputs.append({"plugin_id": plugin.plugin_id, **res})
            except Exception as exc:  # Isolate plugin failures from core pipeline
                dt_ms = round((perf_counter() - t0) * 1000.0, 3)
                self._hook_trace.append(
                    HookExecutionRecord(
                        timestamp=utc_now_iso(),
                        plugin_id=plugin.plugin_id,
                        hook_name=hook_name,
                        latency_ms=dt_ms,
                        status="error",
                        error=str(exc),
                    )
                )
        return outputs

    def emit_fire_event(self, event: FireAnomalyEvent) -> list[dict[str, Any]]:
        """Dispatch a confirmed fire anomaly to all `on_fire_event` subscribers."""
        return self._invoke("on_fire_event", event)

    def emit_wildlife_detection(self, event: WildlifeDetectionEvent) -> list[dict[str, Any]]:
        """Dispatch a wildlife/bioacoustic/gunshot event to `on_wildlife_detection` subscribers."""
        return self._invoke("on_wildlife_detection", event)

    def emit_tamper_event(self, event: TamperAlertEvent) -> list[dict[str, Any]]:
        """Dispatch a node anti-tamper alert to `on_tamper_event` subscribers."""
        return self._invoke("on_tamper_event", event)

    def emit_telemetry(self, packet: TelemetryPacket) -> None:
        """Stream a telemetry packet to `on_telemetry_stream` subscribers without trace spam."""
        self._telemetry_samples.append(packet)
        self._invoke("on_telemetry_stream", packet, record_trace=False)

    def emit_environment_update(self, env: EnvironmentConditions) -> None:
        """Broadcast environmental / fog degradation updates to subscribers."""
        self._invoke("on_environment_update", env)
