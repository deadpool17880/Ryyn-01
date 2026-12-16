"""Stateful RYYN-1 Forest Intelligence Mesh simulator tying nodes, power, degradation & hooks together."""

from __future__ import annotations

import json
from collections import deque
from pathlib import Path
from typing import Any

import numpy as np

from ryyn1.adapters import (
    NILGIRIS_BBOX,
    FIRMSAdapterRouter,
    SyntheticTelemetryReplayAdapter,
    correlate_macro_micro,
)
from ryyn1.degradation import apply_environment_to_nodes, compute_degraded_weights
from ryyn1.detection import execute_wake_pipeline
from ryyn1.event_bus import PluginEventBus
from ryyn1.models import (
    EnvironmentConditions,
    FusedAlert,
    FusionRuleConfig,
    HardwareProfile,
    MountType,
    PowerState,
    RYYNNode,
    TelemetryPacket,
    TriggerType,
    utc_now_iso,
)
from ryyn1.power_model import update_node_power_tick

# Bundled compact Nilgiris data + optional sibling prep data folder
BUNDLED_DATA_DIR = Path(__file__).resolve().parent.parent / "data" / "nilgiris"
PREP_DATA_DIR = Path(__file__).resolve().parent.parent.parent / "ooty-hacks-prep" / "data" / "nilgiris"

# Default Nilgiris deployment topology: border/corridor pods + 2 hilltop LoRa gateways
DEFAULT_NODE_SPECS: list[dict[str, Any]] = [
    {"id": "RYYN-01", "name": "Mudumalai North Gate", "zone": "Mudumalai Border", "lat": 11.588, "lon": 76.566, "alt": 945, "mount": MountType.DUAL_SIDED_COLLAR, "shade": 62},
    {"id": "RYYN-02", "name": "Theppakadu River Crossing", "zone": "Elephant Corridor", "lat": 11.580, "lon": 76.584, "alt": 910, "mount": MountType.CANOPY_SUSPENDED, "shade": 58},
    {"id": "RYYN-03", "name": "Moyar Bank Watch", "zone": "Mudumalai Border", "lat": 11.576, "lon": 76.605, "alt": 890, "mount": MountType.DUAL_SIDED_COLLAR, "shade": 48},
    {"id": "RYYN-04", "name": "Masinagudi West Buffer", "zone": "Village Border", "lat": 11.571, "lon": 76.632, "alt": 965, "mount": MountType.DUAL_SIDED_COLLAR, "shade": 40},
    {"id": "RYYN-05", "name": "Sigur Plateau East", "zone": "Sigur Corridor", "lat": 11.563, "lon": 76.652, "alt": 985, "mount": MountType.RIDGE_MAST, "shade": 22},
    {"id": "RYYN-06", "name": "Bokkapuram Edge", "zone": "Village Border", "lat": 11.547, "lon": 76.636, "alt": 1080, "mount": MountType.DUAL_SIDED_COLLAR, "shade": 50},
    {"id": "RYYN-07", "name": "Kalhatti Hairpin 18", "zone": "Ghat Road Corridor", "lat": 11.515, "lon": 76.663, "alt": 1460, "mount": MountType.RIDGE_MAST, "shade": 35},
    {"id": "RYYN-08", "name": "Shola Ridge Mid", "zone": "Shola Interior", "lat": 11.482, "lon": 76.678, "alt": 1820, "mount": MountType.CANOPY_SUSPENDED, "shade": 76},
    {"id": "RYYN-09", "name": "Doddabetta North Flank", "zone": "High Altitude Shola", "lat": 11.428, "lon": 76.722, "alt": 2380, "mount": MountType.CANOPY_SUSPENDED, "shade": 72},
    {"id": "RYYN-10", "name": "Gudalur Timber Edge", "zone": "Gudalur Border", "lat": 11.512, "lon": 76.506, "alt": 1120, "mount": MountType.DUAL_SIDED_COLLAR, "shade": 66},
    {"id": "GW-SIGUR", "name": "Sigur Hilltop LoRa Gateway", "zone": "Gateway", "lat": 11.555, "lon": 76.645, "alt": 1140, "mount": MountType.RIDGE_MAST, "shade": 10, "gw": True},
    {"id": "GW-OOTY", "name": "Ooty Ridge LoRa Gateway", "zone": "Gateway", "lat": 11.418, "lon": 76.705, "alt": 2310, "mount": MountType.RIDGE_MAST, "shade": 12, "gw": True},
]


class RYYNMeshSimulator:
    """Core RYYN-1 fleet state manager, wake simulator, and extension hook dispatcher."""

    def __init__(
        self,
        event_bus: PluginEventBus | None = None,
        hardware: HardwareProfile | None = None,
        seed: int = 2026,
    ) -> None:
        self.event_bus = event_bus or PluginEventBus()
        self.hardware = hardware or HardwareProfile()
        self.rng = np.random.default_rng(seed)
        self.tick_count = 0
        self.env = self._seed_initial_environment()
        self.fusion_rules = FusionRuleConfig()
        self.hotspot_adapter = FIRMSAdapterRouter(BUNDLED_DATA_DIR / "nilgiris_firms_hotspots.csv")
        self.hotspots, self.hotspot_source_status = self.hotspot_adapter.load(prefer_live=False)
        self.nodes: list[RYYNNode] = self._build_default_nodes()
        self.alerts: deque[FusedAlert] = deque(maxlen=60)
        self.power_history: deque[dict[str, Any]] = deque(maxlen=48)
        self.last_mems_pipeline: list[str] = [
            "Mesh initialized in ultra-low-power DEEP_SLEEP_MEMS mode (1.2 mW baseline)."
        ]
        apply_environment_to_nodes(self.nodes, self.env)
        self._record_power_point()

    def _seed_initial_environment(self) -> EnvironmentConditions:
        """Load initial Nilgiris weather from bundled data or sibling prep folder."""
        candidates = [
            BUNDLED_DATA_DIR / "nilgiris_weather_snapshot.json",
            PREP_DATA_DIR / "weather" / "nilgiris_weather_snapshot.json",
        ]
        for weather_file in candidates:
            if not weather_file.exists():
                continue
            try:
                payload = json.loads(weather_file.read_text())
                station = next((s for s in payload.get("stations", []) if "Ooty" in s.get("station", "")), None)
                if station:
                    cur = station["data"].get("current", {})
                    return EnvironmentConditions(
                        visibility_m=1600.0,
                        cloud_cover_pct=float(cur.get("cloud_cover", 45.0)),
                        ambient_temp_c=float(cur.get("temperature_2m", 14.5)),
                        wind_speed_kmh=float(cur.get("wind_speed_10m", 9.0)),
                        wind_dir_deg=float(cur.get("wind_direction_10m", 110.0)),
                        hour_of_day=10.5,
                    )
            except Exception:
                pass
        return EnvironmentConditions()

    def _build_default_nodes(self) -> list[RYYNNode]:
        nodes: list[RYYNNode] = []
        for idx, spec in enumerate(DEFAULT_NODE_SPECS):
            bat_pct = round(88.0 - idx * 1.4, 1)
            nodes.append(
                RYYNNode(
                    node_id=spec["id"],
                    name=spec["name"],
                    zone=spec["zone"],
                    lat=spec["lat"],
                    lon=spec["lon"],
                    altitude_m=float(spec["alt"]),
                    mount_type=spec["mount"],
                    canopy_occlusion_pct=float(spec["shade"]),
                    battery_pct=bat_pct,
                    battery_wh=round(self.hardware.battery_capacity_wh * bat_pct / 100.0, 2),
                    is_gateway=bool(spec.get("gw", False)),
                )
            )
        return nodes

    def _active_node_ratio(self) -> float:
        pods = [n for n in self.nodes if not n.is_gateway]
        online = [n for n in pods if n.power_state != PowerState.OFFLINE]
        return len(online) / max(1, len(pods))

    def _record_power_point(self) -> None:
        pods = [n for n in self.nodes if not n.is_gateway and n.power_state != PowerState.OFFLINE]
        avg_bat = round(sum(n.battery_pct for n in pods) / max(1, len(pods)), 2)
        avg_harvest = round(sum(n.solar_harvest_mw for n in pods) / max(1, len(pods)), 1)
        avg_draw = round(sum(n.power_draw_mw for n in pods) / max(1, len(pods)), 1)
        self.power_history.append(
            {
                "tick": self.tick_count,
                "hour_of_day": round(self.env.hour_of_day, 2),
                "avg_battery_pct": avg_bat,
                "avg_solar_mw": avg_harvest,
                "avg_draw_mw": avg_draw,
            }
        )

    def _emit_node_telemetry(self, node: RYYNNode) -> None:
        self.event_bus.emit_telemetry(
            TelemetryPacket(
                node_id=node.node_id,
                power_state=node.power_state,
                battery_pct=node.battery_pct,
                solar_harvest_mw=node.solar_harvest_mw,
                power_draw_mw=node.power_draw_mw,
                ambient_temp_c=node.ambient_temp_c,
                voc_smoke_ppm=node.voc_smoke_ppm,
                biophony_index=node.biophony_index,
                gps_1pps_sync=node.sensors.gps_1pps_sync,
                anti_tamper_lock=node.sensors.anti_tamper_lock,
            )
        )

    def step_tick(self, minutes: float = 15.0) -> dict[str, Any]:
        """Advance simulation clock and update MEMS/solar/battery telemetry across all nodes."""
        self.tick_count += 1
        self.env.hour_of_day = (self.env.hour_of_day + minutes / 60.0) % 24.0
        for node in self.nodes:
            # Gradually settle any temporary active inference / speaker states back toward sleep
            if node.power_state in (PowerState.ACTIVE_AI_INFERENCE, PowerState.MEMS_TRIGGER_VERIFY):
                node.power_state = PowerState.DEEP_SLEEP_MEMS
                node.sensors.speaker_deterrent = "standby"
                node.sensors.fire_response_mode = "early_alert_dispatch"
            update_node_power_tick(node, self.env, self.hardware, tick_minutes=minutes, wake_events_in_tick=0)
            node.last_updated = utc_now_iso()
            self._emit_node_telemetry(node)

        self._record_power_point()
        return self.get_state_snapshot()

    def update_environment(self, new_env: EnvironmentConditions) -> dict[str, Any]:
        """Update environmental/Hour-12 degradation settings and notify plugins."""
        self.env = new_env
        apply_environment_to_nodes(self.nodes, self.env)
        for node in self.nodes:
            update_node_power_tick(node, self.env, self.hardware, tick_minutes=1.0, wake_events_in_tick=0)
        self.event_bus.emit_environment_update(self.env)
        self._record_power_point()
        return self.get_state_snapshot()

    def apply_preset(self, preset_name: str) -> dict[str, Any]:
        """Apply named environmental scenarios such as 'fog_descends' or 'clear_morning'."""
        presets = {
            "clear_morning": EnvironmentConditions(
                visibility_m=2200.0,
                cloud_cover_pct=20.0,
                canopy_shade_bias_pct=0.0,
                rain_mist_pct=10.0,
                ambient_temp_c=16.5,
                wind_speed_kmh=9.0,
                hour_of_day=10.5,
                node_dropout_pct=0.0,
                fog_mode_active=False,
            ),
            "fog_descends": EnvironmentConditions(
                visibility_m=55.0,
                cloud_cover_pct=96.0,
                canopy_shade_bias_pct=15.0,
                rain_mist_pct=82.0,
                ambient_temp_c=9.8,
                wind_speed_kmh=19.0,
                hour_of_day=5.2,
                node_dropout_pct=20.0,
                fog_mode_active=True,
            ),
            "dry_fire_afternoon": EnvironmentConditions(
                visibility_m=1400.0,
                cloud_cover_pct=12.0,
                canopy_shade_bias_pct=-5.0,
                rain_mist_pct=5.0,
                ambient_temp_c=24.5,
                wind_speed_kmh=26.0,
                hour_of_day=14.5,
                node_dropout_pct=0.0,
                fog_mode_active=False,
            ),
        }
        if preset_name not in presets:
            raise ValueError(f"Unknown preset '{preset_name}'. Valid: {list(presets)}")
        return self.update_environment(presets[preset_name])

    def inject_event(
        self,
        trigger_type: TriggerType,
        node_id: str | None = None,
        species_hint: str | None = None,
    ) -> FusedAlert:
        """Simulate a physical trigger on a RYYN-1 pod and dispatch extension hooks."""
        online_pods = [n for n in self.nodes if not n.is_gateway and n.power_state != PowerState.OFFLINE]
        if not online_pods:
            raise RuntimeError("No online RYYN-1 sensor pods available to process trigger.")

        target = next((n for n in online_pods if n.node_id == node_id), None) or online_pods[
            int(self.rng.integers(0, len(online_pods)))
        ]
        target.power_state = PowerState.ACTIVE_AI_INFERENCE
        target.wake_count += 1
        target.last_wake_reason = trigger_type

        weights = compute_degraded_weights(
            self.env, active_node_ratio=self._active_node_ratio(), rules=self.fusion_rules
        )
        outcome = execute_wake_pipeline(
            node=target,
            all_nodes=self.nodes,
            trigger_type=trigger_type,
            env=self.env,
            weights=weights,
            hw=self.hardware,
            rng=self.rng,
            species_hint=species_hint,
        )

        # Account for exact AI wake energy burst
        update_node_power_tick(
            target,
            self.env,
            self.hardware,
            tick_minutes=1.0,
            wake_events_in_tick=1,
            speaker_triggered=outcome.speaker_triggered,
        )
        target.last_updated = utc_now_iso()
        self._emit_node_telemetry(target)
        self._record_power_point()

        # Dispatch clean extension hooks on the EventBus
        hook_outputs: list[dict[str, Any]] = []
        if outcome.fire_event is not None:
            hook_outputs = self.event_bus.emit_fire_event(outcome.fire_event)
        elif outcome.wildlife_event is not None:
            hook_outputs = self.event_bus.emit_wildlife_detection(outcome.wildlife_event)
        elif outcome.tamper_event is not None:
            hook_outputs = self.event_bus.emit_tamper_event(outcome.tamper_event)

        self.last_mems_pipeline = outcome.pipeline_trace
        alert = FusedAlert(
            node_id=target.node_id,
            node_name=target.name,
            lat=target.lat,
            lon=target.lon,
            trigger_type=trigger_type,
            severity=outcome.severity,  # type: ignore[arg-type]
            title=outcome.title,
            summary=outcome.summary,
            fused_confidence=outcome.fused_confidence,
            pipeline_trace=outcome.pipeline_trace,
            modality_weights=weights,
            triangulated_coords=outcome.triangulated_coords,
            metadata={**(outcome.metadata or {}), "hook_outputs": hook_outputs},
        )
        self.alerts.appendleft(alert)
        return alert

    def reset_tamper(self, node_id: str) -> bool:
        """Re-arm an anti-tamper lock on a pod after ranger verification."""
        for node in self.nodes:
            if node.node_id == node_id:
                node.current_tilt_deg = node.baseline_tilt_deg
                node.sensors.anti_tamper_lock = "armed"
                if node.power_state == PowerState.TAMPER_LOCKDOWN:
                    node.power_state = PowerState.DEEP_SLEEP_MEMS
                return True
        return False

    def toggle_node_offline(self, node_id: str) -> bool:
        """Manually toggle a pod between offline and MEMS deep sleep for resilience demos."""
        for node in self.nodes:
            if node.node_id == node_id and not node.is_gateway:
                if node.power_state == PowerState.OFFLINE:
                    node.power_state = PowerState.DEEP_SLEEP_MEMS
                    node.sensors.acoustic_mems = "always_on"
                    node.sensors.thermal_camera = "ready"
                    node.sensors.gps_1pps_sync = "locked"
                    node.sensors.optical_camera = "fog_degraded" if self.env.visibility_m < 220 else "sleeping"
                else:
                    node.power_state = PowerState.OFFLINE
                    node.sensors.acoustic_mems = "offline"
                    node.sensors.thermal_camera = "offline"
                    node.sensors.optical_camera = "offline"
                    node.sensors.gps_1pps_sync = "lost"
                update_node_power_tick(node, self.env, self.hardware, tick_minutes=0.5)
                self._emit_node_telemetry(node)
                return True
        return False

    def update_fusion_rules(self, rules: FusionRuleConfig) -> dict[str, Any]:
        """Update sensor weights and fog-degradation rules live without restart."""
        self.fusion_rules = rules
        return self.get_state_snapshot()

    def refresh_hotspots(self, prefer_live: bool = False) -> dict[str, Any]:
        """Reload macro hotspots from local CSV or optional FIRMS_MAP_KEY API."""
        self.hotspots, self.hotspot_source_status = self.hotspot_adapter.load(prefer_live=prefer_live)
        return self.get_state_snapshot()

    def load_custom_firms_csv(self, csv_text: str) -> dict[str, Any]:
        """Load user-provided NASA FIRMS CSV text into the zero-key adapter."""
        self.hotspot_adapter.local_adapter.set_custom_csv(csv_text)
        return self.refresh_hotspots(prefer_live=False)

    def run_replay(self, scenario_name: str = "subcanopy_and_corridor") -> dict[str, Any]:
        """Replay a multi-step synthetic ground telemetry scenario."""
        for trigger, nid, hint in SyntheticTelemetryReplayAdapter.get_sequence(scenario_name):
            self.inject_event(trigger_type=trigger, node_id=nid, species_hint=hint)
        return self.get_state_snapshot()

    def reset_simulation(self) -> dict[str, Any]:
        """Reset mesh nodes, alerts, and environment back to clean initial baseline."""
        self.tick_count = 0
        self.env = self._seed_initial_environment()
        self.fusion_rules = FusionRuleConfig()
        self.hotspot_adapter.local_adapter.clear_custom_csv()
        self.hotspots, self.hotspot_source_status = self.hotspot_adapter.load(prefer_live=False)
        self.nodes = self._build_default_nodes()
        self.alerts.clear()
        self.power_history.clear()
        self.last_mems_pipeline = [
            "Mesh initialized in ultra-low-power DEEP_SLEEP_MEMS mode (1.2 mW baseline)."
        ]
        apply_environment_to_nodes(self.nodes, self.env)
        self._record_power_point()
        return self.get_state_snapshot()

    def get_state_snapshot(self) -> dict[str, Any]:
        """Return full serializable snapshot for API & dashboard rendering."""
        weights = compute_degraded_weights(
            self.env, active_node_ratio=self._active_node_ratio(), rules=self.fusion_rules
        )
        pods = [n for n in self.nodes if not n.is_gateway]
        online_pods = [n for n in pods if n.power_state != PowerState.OFFLINE]
        correlation = correlate_macro_micro(self.hotspots, self.nodes, list(self.alerts))

        return {
            "tick": self.tick_count,
            "bbox": NILGIRIS_BBOX,
            "environment": self.env.model_dump(),
            "fusion_rules": self.fusion_rules.model_dump(),
            "modality_weights": weights.model_dump(),
            "hardware_profile": self.hardware.model_dump(),
            "fleet_summary": {
                "total_pods": len(pods),
                "online_pods": len(online_pods),
                "sleeping_pods": sum(1 for n in pods if n.power_state == PowerState.DEEP_SLEEP_MEMS),
                "active_pods": sum(1 for n in pods if n.power_state == PowerState.ACTIVE_AI_INFERENCE),
                "tampered_pods": sum(1 for n in pods if n.power_state == PowerState.TAMPER_LOCKDOWN),
                "avg_battery_pct": round(sum(n.battery_pct for n in pods) / max(1, len(pods)), 1),
                "total_wakes": sum(n.wake_count for n in pods),
            },
            "nodes": [n.model_dump() for n in self.nodes],
            "hotspots": [h.model_dump() for h in self.hotspots],
            "hotspot_source_status": self.hotspot_source_status,
            "correlation": correlation,
            "alerts": [a.model_dump() for a in self.alerts],
            "last_mems_pipeline": self.last_mems_pipeline,
            "power_history": list(self.power_history),
            "plugins": self.event_bus.list_plugins(),
            "hook_trace": self.event_bus.recent_hook_trace(limit=20),
        }
