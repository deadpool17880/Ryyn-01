"""Typed data models for the RYYN-1 Forest Intelligence Mesh."""

from __future__ import annotations

from datetime import datetime, timezone
from enum import Enum
from typing import Any, Literal
from uuid import uuid4

from pydantic import BaseModel, Field


def utc_now_iso() -> str:
    """Return current UTC timestamp in ISO-8601 format."""
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


class MountType(str, Enum):
    """Physical tree/terrain mounting geometries addressing trunk blind spots & canopy shade."""

    DUAL_SIDED_COLLAR = "dual_sided_collar"
    CANOPY_SUSPENDED = "canopy_suspended"
    RIDGE_MAST = "ridge_mast"


class PowerState(str, Enum):
    """Event-driven node power states."""

    DEEP_SLEEP_MEMS = "DEEP_SLEEP_MEMS"
    MEMS_TRIGGER_VERIFY = "MEMS_TRIGGER_VERIFY"
    ACTIVE_AI_INFERENCE = "ACTIVE_AI_INFERENCE"
    TAMPER_LOCKDOWN = "TAMPER_LOCKDOWN"
    ECO_MEMS_ONLY = "ECO_MEMS_ONLY"
    OFFLINE = "OFFLINE"


class TriggerType(str, Enum):
    """Wake triggers supported by the MEMS + anti-tamper front-end."""

    NONE = "none"
    GUNSHOT_POACHING = "gunshot_poaching"
    WILDLIFE_ANOMALY = "wildlife_anomaly"
    HEAT_FIRE_ANOMALY = "heat_fire_anomaly"
    ANTI_TAMPER = "anti_tamper"


class HardwareProfile(BaseModel):
    """Configurable RYYN-1 edge hardware power & sensing budget."""

    mems_baseline_mw: float = Field(default=1.2, gt=0, description="Continuous MEMS audio+thermal comparator draw (mW)")
    verify_wake_mw: float = Field(default=48.0, gt=0, description="Short MEMS ring-buffer verification draw (mW)")
    active_ai_mw: float = Field(default=2250.0, gt=0, description="Full SoC + camera + AI + LoRa TX draw (mW)")
    speaker_deterrent_mw: float = Field(default=1200.0, gt=0, description="Optional bioacoustic speaker burst (mW)")
    verify_duration_s: float = Field(default=0.25, gt=0)
    active_duration_s: float = Field(default=2.8, gt=0)
    circular_buffer_s: float = Field(default=2.5, gt=0, description="Pre-wake RAM audio ring buffer (s)")
    battery_capacity_wh: float = Field(default=37.0, gt=0, description="Primary LiFePO4/Li-ion pack (Wh)")
    solar_panel_wp: float = Field(default=6.0, ge=0, description="Low-light solar harvesting panel rating (Wp)")


class SensorBundleStatus(BaseModel):
    """Health and readiness state of onboard RYYN-1 peripherals."""

    thermal_camera: Literal["ready", "sleeping", "degraded", "offline"] = "ready"
    optical_camera: Literal["sleeping", "active", "fog_degraded", "offline"] = "sleeping"
    acoustic_mems: Literal["always_on", "degraded", "offline"] = "always_on"
    env_voc_sensor: Literal["ready", "offline"] = "ready"
    speaker_deterrent: Literal["standby", "active", "offline"] = "standby"
    gps_1pps_sync: Literal["locked", "holdover", "lost"] = "locked"
    anti_tamper_lock: Literal["armed", "breached"] = "armed"
    fire_response_mode: Literal["early_alert_dispatch", "siren_beacon_active"] = "early_alert_dispatch"


class RYYNNode(BaseModel):
    """Runtime telemetry and physical deployment state of one RYYN-1 pod."""

    node_id: str
    name: str
    zone: str
    lat: float
    lon: float
    altitude_m: float
    mount_type: MountType = MountType.DUAL_SIDED_COLLAR
    mount_height_m: float = 4.5
    coverage_angle_deg: int = Field(default=360, description="360-deg dual-sided or suspended pod field of view")
    canopy_height_ft: float = Field(default=190.0, description="Surrounding Nilgiri canopy height (180-200 ft)")
    canopy_occlusion_pct: float = Field(default=55.0, ge=0, le=98)
    baseline_tilt_deg: float = 2.0
    current_tilt_deg: float = 2.0
    power_state: PowerState = PowerState.DEEP_SLEEP_MEMS
    battery_pct: float = Field(default=84.0, ge=0, le=100)
    battery_wh: float = 31.08
    solar_harvest_mw: float = 0.0
    power_draw_mw: float = 1.2
    ambient_temp_c: float = 16.5
    voc_smoke_ppm: float = 18.0
    biophony_index: float = 0.78
    wake_count: int = 0
    last_wake_reason: TriggerType = TriggerType.NONE
    last_updated: str = Field(default_factory=utc_now_iso)
    sensors: SensorBundleStatus = Field(default_factory=SensorBundleStatus)
    is_gateway: bool = False


class EnvironmentConditions(BaseModel):
    """Shared environmental & Hour 12 degradation parameters."""

    visibility_m: float = Field(default=1800.0, ge=10.0, le=10000.0)
    cloud_cover_pct: float = Field(default=35.0, ge=0.0, le=100.0)
    canopy_shade_bias_pct: float = Field(default=0.0, ge=-30.0, le=45.0)
    rain_mist_pct: float = Field(default=15.0, ge=0.0, le=100.0)
    ambient_temp_c: float = Field(default=15.5, ge=-5.0, le=48.0)
    wind_speed_kmh: float = Field(default=11.0, ge=0.0, le=120.0)
    wind_dir_deg: float = Field(default=75.0, ge=0.0, le=360.0)
    hour_of_day: float = Field(default=10.5, ge=0.0, lt=24.0)
    node_dropout_pct: float = Field(default=0.0, ge=0.0, le=80.0)
    fog_mode_active: bool = False


class ModalityWeights(BaseModel):
    """Normalized confidence fusion weights under current environmental visibility."""

    vision_cv: float
    acoustic_ml: float
    deadzone_index: float
    thermal_ir: float
    mode: str
    rationale: str


class FusionRuleConfig(BaseModel):
    """Twist-ready adjustable sensor fusion weights and fog-degradation rules."""

    base_vision_weight: float = Field(default=0.46, ge=0.05, le=0.90)
    base_acoustic_weight: float = Field(default=0.30, ge=0.05, le=0.90)
    base_deadzone_weight: float = Field(default=0.12, ge=0.0, le=0.60)
    base_thermal_weight: float = Field(default=0.12, ge=0.05, le=0.70)
    fog_visibility_threshold_m: float = Field(default=190.0, ge=30.0, le=1000.0)
    fog_transition_width_m: float = Field(default=60.0, ge=15.0, le=300.0)
    rain_optical_penalty: float = Field(default=0.35, ge=0.0, le=0.90)
    alert_confidence_threshold: float = Field(default=0.55, ge=0.20, le=0.95)


class MacroHotspot(BaseModel):
    """Macro satellite thermal hotspot record matching NASA FIRMS VIIRS CSV schema."""

    hotspot_id: str
    latitude: float
    longitude: float
    bright_ti4: float
    frp: float
    acq_date: str
    acq_time: str
    confidence: str
    source: str = "LOCAL_FIRMS_CSV"


class MacroMicroCorrelation(BaseModel):
    """Correlation link between a macro satellite hotspot and micro ground RYYN-1 pods."""

    hotspot_id: str
    latitude: float
    longitude: float
    bright_ti4: float
    frp: float
    confidence: str
    nearest_node_id: str
    nearest_node_name: str
    distance_km: float
    status: Literal["CONFIRMED_CORRELATION", "MACRO_UNCONFIRMED_WATCH"]
    note: str


class MEMSTriggerEvent(BaseModel):
    """Low-power MEMS wake trigger emitted before full AI processor boot."""

    event_id: str = Field(default_factory=lambda: f"mems-{uuid4().hex[:8]}")
    timestamp: str = Field(default_factory=utc_now_iso)
    node_id: str
    trigger_type: TriggerType
    mems_peak_db: float
    thermal_delta_c: float
    tilt_delta_deg: float = 0.0
    circular_buffer_captured_s: float = 2.5


class FireAnomalyEvent(BaseModel):
    """Structured early heat/smoke/fire event exposed to Pyro-Guard & external hooks."""

    event_id: str = Field(default_factory=lambda: f"fire-{uuid4().hex[:8]}")
    timestamp: str = Field(default_factory=utc_now_iso)
    node_id: str
    lat: float
    lon: float
    altitude_m: float
    thermal_max_c: float
    thermal_delta_c: float
    voc_smoke_ppm: float
    optical_smoke_conf: float
    confidence: float
    wind_speed_kmh: float
    wind_dir_deg: float
    recommended_action: str
    pyrotechnic_suppression_used: bool = False


class WildlifeDetectionEvent(BaseModel):
    """Structured acoustic/visual/dead-zone detection exposed to CorridorPulse & hooks."""

    event_id: str = Field(default_factory=lambda: f"wild-{uuid4().hex[:8]}")
    timestamp: str = Field(default_factory=utc_now_iso)
    node_id: str
    lat: float
    lon: float
    category: Literal["wildlife_presence", "animal_panic_anomaly", "poaching_gunshot", "deadzone_silence"]
    species_or_label: str
    vision_conf: float
    acoustic_conf: float
    deadzone_drop_ratio: float
    fused_confidence: float
    tdoa_triangulated_latlon: tuple[float, float] | None = None
    tdoa_residual_ms: float | None = None
    deterrent_speaker_triggered: bool = False


class TamperAlertEvent(BaseModel):
    """Anti-tamper altitude/tilt/removal lock breach alert."""

    event_id: str = Field(default_factory=lambda: f"tamp-{uuid4().hex[:8]}")
    timestamp: str = Field(default_factory=utc_now_iso)
    node_id: str
    lat: float
    lon: float
    tilt_delta_deg: float
    altitude_delta_m: float
    severity: Literal["warning", "critical"] = "critical"
    evidence_burst_captured: bool = True


class TelemetryPacket(BaseModel):
    """Periodic or wake-triggered node telemetry frame streamed to subscribers."""

    timestamp: str = Field(default_factory=utc_now_iso)
    node_id: str
    power_state: PowerState
    battery_pct: float
    solar_harvest_mw: float
    power_draw_mw: float
    ambient_temp_c: float
    voc_smoke_ppm: float
    biophony_index: float
    gps_1pps_sync: str
    anti_tamper_lock: str


class FusedAlert(BaseModel):
    """Unified operator alert generated after MEMS wake -> Edge AI -> Degradation weighting."""

    alert_id: str = Field(default_factory=lambda: f"alt-{uuid4().hex[:8]}")
    timestamp: str = Field(default_factory=utc_now_iso)
    node_id: str
    node_name: str
    lat: float
    lon: float
    trigger_type: TriggerType
    severity: Literal["info", "warning", "high", "critical"]
    title: str
    summary: str
    fused_confidence: float
    pipeline_trace: list[str]
    modality_weights: ModalityWeights
    triangulated_coords: tuple[float, float] | None = None
    metadata: dict[str, Any] = Field(default_factory=dict)
