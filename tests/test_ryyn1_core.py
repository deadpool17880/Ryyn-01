"""Automated verification suite for RYYN-1 Forest Intelligence Mesh core prototype."""

from __future__ import annotations

from fastapi.testclient import TestClient

from api.main import create_app
from ryyn1.cost_model import CostScaleConfig, calculate_deployment_cost
from ryyn1.degradation import compute_degraded_weights
from ryyn1.interfaces import RYYNExtensionPlugin
from ryyn1.models import (
    EnvironmentConditions,
    FireAnomalyEvent,
    HardwareProfile,
    MountType,
    PowerState,
    RYYNNode,
    TamperAlertEvent,
    TelemetryPacket,
    TriggerType,
    WildlifeDetectionEvent,
)
from ryyn1.power_model import compute_solar_harvest_mw, estimate_autonomy_days_no_sun, update_node_power_tick
from ryyn1.simulator import RYYNMeshSimulator


class RecordingPlugin(RYYNExtensionPlugin):
    """Test plugin verifying clean event hook delivery."""

    plugin_id = "recording_test"
    name = "Recording Plugin"

    def __init__(self) -> None:
        self.fire_events: list[FireAnomalyEvent] = []
        self.wildlife_events: list[WildlifeDetectionEvent] = []
        self.tamper_events: list[TamperAlertEvent] = []
        self.telemetry_count = 0
        self.env_updates = 0

    def on_fire_event(self, event: FireAnomalyEvent) -> dict:
        self.fire_events.append(event)
        return {"handled": "fire", "node": event.node_id}

    def on_wildlife_detection(self, event: WildlifeDetectionEvent) -> dict:
        self.wildlife_events.append(event)
        return {"handled": "wildlife", "category": event.category}

    def on_tamper_event(self, event: TamperAlertEvent) -> dict:
        self.tamper_events.append(event)
        return {"handled": "tamper"}

    def on_telemetry_stream(self, packet: TelemetryPacket) -> None:
        self.telemetry_count += 1

    def on_environment_update(self, env: EnvironmentConditions) -> None:
        self.env_updates += 1


class BrokenPlugin(RYYNExtensionPlugin):
    """Plugin that intentionally raises to verify core fault isolation."""

    plugin_id = "broken_test"
    name = "Broken Plugin"

    def on_fire_event(self, event: FireAnomalyEvent) -> dict:
        raise RuntimeError("Simulated third-party module failure")


def test_mems_power_and_solar_harvest_under_fog_and_canopy() -> None:
    hw = HardwareProfile()
    shaded = RYYNNode(
        node_id="T-1",
        name="Shaded Collar",
        zone="Interior",
        lat=11.5,
        lon=76.6,
        altitude_m=1500.0,
        mount_type=MountType.DUAL_SIDED_COLLAR,
        canopy_occlusion_pct=75.0,
    )
    ridge = shaded.model_copy(update={"node_id": "T-2", "mount_type": MountType.RIDGE_MAST, "canopy_occlusion_pct": 10.0})

    clear_noon = EnvironmentConditions(visibility_m=2200.0, cloud_cover_pct=15.0, hour_of_day=12.0)
    dense_fog = EnvironmentConditions(visibility_m=45.0, cloud_cover_pct=95.0, hour_of_day=12.0, fog_mode_active=True)

    assert compute_solar_harvest_mw(ridge, clear_noon, hw) > compute_solar_harvest_mw(shaded, clear_noon, hw)
    assert compute_solar_harvest_mw(ridge, clear_noon, hw) > compute_solar_harvest_mw(ridge, dense_fog, hw)

    # Nighttime idle MEMS baseline should consume tiny energy (< 5 mWh in 60 min)
    night = EnvironmentConditions(hour_of_day=2.0)
    before_wh = shaded.battery_wh
    update_node_power_tick(shaded, night, hw, tick_minutes=60.0, wake_events_in_tick=0)
    assert 0.0 < (before_wh - shaded.battery_wh) < 0.005
    assert estimate_autonomy_days_no_sun(hw, expected_wakes_per_day=24.0) > 100.0


def test_event_driven_wakes_and_plugin_hooks_isolated() -> None:
    sim = RYYNMeshSimulator()
    rec = RecordingPlugin()
    sim.event_bus.register(rec)
    sim.event_bus.register(BrokenPlugin())

    fire_alert = sim.inject_event(TriggerType.HEAT_FIRE_ANOMALY, node_id="RYYN-05")
    assert fire_alert.metadata["pyrotechnic_suppression"] is False
    assert len(rec.fire_events) == 1
    assert rec.fire_events[0].pyrotechnic_suppression_used is False

    gunshot_alert = sim.inject_event(TriggerType.GUNSHOT_POACHING, node_id="RYYN-04")
    assert gunshot_alert.triangulated_coords is not None
    assert len(gunshot_alert.metadata["tdoa_nodes"]) >= 3
    assert len(rec.wildlife_events) == 1
    assert rec.wildlife_events[0].tdoa_triangulated_latlon is not None

    tamper_alert = sim.inject_event(TriggerType.ANTI_TAMPER, node_id="RYYN-01")
    assert tamper_alert.severity == "critical"
    assert len(rec.tamper_events) == 1
    node1 = next(n for n in sim.nodes if n.node_id == "RYYN-01")
    assert node1.power_state == PowerState.TAMPER_LOCKDOWN
    assert sim.reset_tamper("RYYN-01") is True
    assert node1.sensors.anti_tamper_lock == "armed"

    sim.step_tick(minutes=15.0)
    assert rec.telemetry_count >= len(sim.nodes)


def test_hour12_fog_descends_degradation_and_dropouts() -> None:
    clear = compute_degraded_weights(EnvironmentConditions(visibility_m=2000.0, rain_mist_pct=10.0))
    fog = compute_degraded_weights(EnvironmentConditions(visibility_m=50.0, rain_mist_pct=85.0, fog_mode_active=True))

    assert clear.vision_cv > fog.vision_cv * 3.0
    assert fog.acoustic_ml > clear.acoustic_ml
    assert fog.thermal_ir > clear.thermal_ir
    assert abs((fog.vision_cv + fog.acoustic_ml + fog.deadzone_index + fog.thermal_ir) - 1.0) < 0.01

    sim = RYYNMeshSimulator()
    snap = sim.apply_preset("fog_descends")
    assert snap["modality_weights"]["mode"] == "FOG_DEGRADED_ACOUSTIC_THERMAL"
    assert snap["fleet_summary"]["online_pods"] < snap["fleet_summary"]["total_pods"]


def test_configurable_cost_and_scale_calculator() -> None:
    dense_grid = calculate_deployment_cost(
        CostScaleConfig(unit_cost_inr=15000.0, topology="2d_grid", grid_spacing_m=100.0, target_area_km2=10.0)
    )
    hybrid = calculate_deployment_cost(
        CostScaleConfig(
            unit_cost_inr=15000.0,
            topology="hybrid_border_plus_sparse",
            grid_spacing_m=150.0,
            target_area_km2=10.0,
            corridor_length_km=12.0,
        )
    )
    sparse = calculate_deployment_cost(
        CostScaleConfig(unit_cost_inr=15000.0, topology="corridor_fence", grid_spacing_m=600.0, corridor_length_km=12.0)
    )

    assert dense_grid.probe_count == 1000
    assert hybrid.probe_count < dense_grid.probe_count
    assert dense_grid.tdoa_triangulation_feasible is True
    assert sparse.tdoa_triangulation_feasible is False


def test_fastapi_endpoints_end_to_end() -> None:
    client = TestClient(create_app())

    assert client.get("/").status_code == 200
    state = client.get("/api/state").json()
    assert state["fleet_summary"]["total_pods"] == 10

    cost_res = client.post("/api/cost/calculate", json={"unit_cost_inr": 15000, "topology": "corridor_fence"}).json()
    assert cost_res["probe_capex_inr"] == cost_res["probe_count"] * 15000

    inj = client.post("/api/events/inject", json={"trigger_type": "heat_fire_anomaly", "node_id": "RYYN-05"}).json()
    assert inj["alert"]["node_id"] == "RYYN-05"
    assert len(inj["state"]["hook_trace"]) >= 1

    fog = client.post("/api/environment/preset", json={"preset": "fog_descends"}).json()
    assert fog["environment"]["fog_mode_active"] is True

    ctx = client.get("/api/map/context").json()
    assert ctx["terrain_available"] is True
    assert len(ctx["roads"]) > 100
    assert client.get("/api/map/terrain.png").headers["content-type"] == "image/png"
    assert client.get("/tiles/11/1460/955.png").headers["content-type"] == "image/png"
    assert client.get("/api/samples").status_code == 200

    # Reset clears fog preset/dropouts, then manual pod toggle changes 10 -> 9 -> 10
    reset_state = client.post("/api/reset").json()
    assert reset_state["tick"] == 0 and len(reset_state["alerts"]) == 0
    assert reset_state["fleet_summary"]["online_pods"] == 10

    off_state = client.post("/api/nodes/RYYN-02/toggle-offline").json()
    assert off_state["fleet_summary"]["online_pods"] == 9
    on_state = client.post("/api/nodes/RYYN-02/toggle-offline").json()
    assert on_state["fleet_summary"]["online_pods"] == 10
