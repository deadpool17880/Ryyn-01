"""Event-driven MEMS -> AI detection, TDOA localization, and safe response pipeline."""

from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np
from scipy.optimize import least_squares

from ryyn1.models import (
    EnvironmentConditions,
    FireAnomalyEvent,
    HardwareProfile,
    MEMSTriggerEvent,
    ModalityWeights,
    PowerState,
    RYYNNode,
    TamperAlertEvent,
    TriggerType,
    WildlifeDetectionEvent,
)


def speed_of_sound_mps(temp_c: float) -> float:
    """Compute acoustic speed in air adjusted for Nilgiri ambient temperature."""
    return 331.3 + 0.606 * temp_c


def latlon_to_local_m(lat: float, lon: float, ref_lat: float, ref_lon: float) -> tuple[float, float]:
    """Project WGS84 coordinates to local tangent East-North meters."""
    x = (lon - ref_lon) * 111_320.0 * math.cos(math.radians(ref_lat))
    y = (lat - ref_lat) * 110_574.0
    return x, y


def local_m_to_latlon(x_m: float, y_m: float, ref_lat: float, ref_lon: float) -> tuple[float, float]:
    """Convert local tangent East-North meters back to WGS84 (lat, lon)."""
    lat = ref_lat + y_m / 110_574.0
    lon = ref_lon + x_m / (111_320.0 * math.cos(math.radians(ref_lat)))
    return round(lat, 6), round(lon, 6)


def triangulate_tdoa_latlon(
    nodes: list[RYYNNode],
    true_source_latlon: tuple[float, float],
    temp_c: float,
    rng: np.random.Generator,
) -> tuple[tuple[float, float], float, list[str]] | None:
    """Estimate acoustic source lat/lon using 3+ online pods with GPS 1-PPS timing jitter."""
    online = [n for n in nodes if not n.is_gateway and n.power_state != PowerState.OFFLINE]
    if len(online) < 3:
        return None

    ref_lat, ref_lon = true_source_latlon
    # Select closest 4 online nodes to the event
    scored = sorted(
        online,
        key=lambda n: math.hypot(*latlon_to_local_m(n.lat, n.lon, ref_lat, ref_lon)),
    )[:4]
    xy = np.array([latlon_to_local_m(n.lat, n.lon, ref_lat, ref_lon) for n in scored], dtype=np.float64)
    c = speed_of_sound_mps(temp_c)

    # Simulate realistic GPS 1-PPS timing jitter (~0.8 ms) around true arrival times
    dists = np.linalg.norm(xy, axis=1)
    arr_t = dists / c + rng.normal(0.0, 0.0008, size=len(scored))
    ref_idx = int(np.argmin(arr_t))
    t_diffs = arr_t - arr_t[ref_idx]

    def residuals(pos: np.ndarray) -> np.ndarray:
        pred = (np.linalg.norm(xy - pos, axis=1) - np.linalg.norm(xy[ref_idx] - pos)) / c
        return pred - t_diffs

    sol = least_squares(residuals, np.mean(xy, axis=0), method="lm")
    rms_ms = round(float(np.sqrt(np.mean(sol.fun**2)) * 1000.0), 3)
    est_latlon = local_m_to_latlon(float(sol.x[0]), float(sol.x[1]), ref_lat, ref_lon)
    return est_latlon, rms_ms, [n.node_id for n in scored]


@dataclass
class PipelineOutcome:
    """Result of executing MEMS trigger -> Wake -> AI inference -> Hook payload creation."""

    mems_trigger: MEMSTriggerEvent
    pipeline_trace: list[str]
    title: str
    summary: str
    severity: str
    fused_confidence: float
    triangulated_coords: tuple[float, float] | None = None
    fire_event: FireAnomalyEvent | None = None
    wildlife_event: WildlifeDetectionEvent | None = None
    tamper_event: TamperAlertEvent | None = None
    speaker_triggered: bool = False
    metadata: dict | None = None


def execute_wake_pipeline(
    node: RYYNNode,
    all_nodes: list[RYYNNode],
    trigger_type: TriggerType,
    env: EnvironmentConditions,
    weights: ModalityWeights,
    hw: HardwareProfile,
    rng: np.random.Generator,
    species_hint: str | None = None,
) -> PipelineOutcome:
    """Execute the 4-stage RYYN-1 event-driven wake & detection pipeline for one trigger."""
    trace = [
        f"1. MEMS Always-On ({hw.mems_baseline_mw:.1f} mW) -> threshold crossed ({trigger_type.value})",
        f"2. Circular Buffer Freeze ({hw.circular_buffer_s:.1f}s RAM audio) -> verify ({hw.verify_wake_mw:.0f} mW)",
    ]

    optical_clarity = 1.0 if env.visibility_m >= 400 else max(0.08, env.visibility_m / 450.0)

    if trigger_type == TriggerType.HEAT_FIRE_ANOMALY:
        thermal_delta = round(float(rng.uniform(14.0, 26.0)), 1)
        thermal_max = round(node.ambient_temp_c + thermal_delta, 1)
        voc_ppm = round(float(rng.uniform(180.0, 420.0)), 1)
        optical_smoke = round(float(rng.uniform(0.68, 0.92) * optical_clarity), 3)
        thermal_score = min(0.98, 0.65 + thermal_delta / 40.0)
        acoustic_score = 0.42  # crackling / wind shift baseline
        deadzone_score = 0.68
        fused = round(
            weights.vision_cv * optical_smoke
            + weights.thermal_ir * thermal_score
            + weights.acoustic_ml * acoustic_score
            + weights.deadzone_index * deadzone_score,
            3,
        )
        # Boost safety floor when thermal + VOC gas independently corroborate heat anomaly
        fused = max(fused, round(0.55 * thermal_score + 0.35 * min(1.0, voc_ppm / 300.0), 3))

        node.voc_smoke_ppm = voc_ppm
        node.sensors.fire_response_mode = "siren_beacon_active"
        action = (
            "Dispatch autonomous recon/suppression drone + alert Nilgiri forest range crew "
            "(non-pyrotechnic early heat/VOC response)."
        )
        fire_evt = FireAnomalyEvent(
            node_id=node.node_id,
            lat=node.lat,
            lon=node.lon,
            altitude_m=node.altitude_m,
            thermal_max_c=thermal_max,
            thermal_delta_c=thermal_delta,
            voc_smoke_ppm=voc_ppm,
            optical_smoke_conf=optical_smoke,
            confidence=fused,
            wind_speed_kmh=env.wind_speed_kmh,
            wind_dir_deg=env.wind_dir_deg,
            recommended_action=action,
            pyrotechnic_suppression_used=False,
        )
        trace.extend(
            [
                f"3. Active Edge AI ({hw.active_ai_mw:.0f} mW) -> Thermal +{thermal_delta}°C, VOC {voc_ppm} ppm, Optical smoke {optical_smoke:.2f}",
                f"4. Safe Fire Response -> Emit FireAnomalyEvent (`on_fire_event`), zero pyrotechnics",
            ]
        )
        return PipelineOutcome(
            mems_trigger=MEMSTriggerEvent(
                node_id=node.node_id,
                trigger_type=trigger_type,
                mems_peak_db=68.5,
                thermal_delta_c=thermal_delta,
                circular_buffer_captured_s=hw.circular_buffer_s,
            ),
            pipeline_trace=trace,
            title=f"Early Heat/Smoke Anomaly at {node.name}",
            summary=(
                f"Thermal spike to {thermal_max}°C (+{thermal_delta}°C) & VOC {voc_ppm} ppm under "
                f"{env.wind_speed_kmh:.0f} km/h wind. {weights.rationale}"
            ),
            severity="critical",
            fused_confidence=fused,
            fire_event=fire_evt,
            speaker_triggered=True,
            metadata={"voc_ppm": voc_ppm, "thermal_max_c": thermal_max, "pyrotechnic_suppression": False},
        )

    if trigger_type == TriggerType.ANTI_TAMPER:
        tilt_delta = round(float(rng.uniform(18.0, 52.0)), 1)
        alt_delta = round(float(rng.uniform(-3.8, -0.8)), 2)
        node.current_tilt_deg = round(node.baseline_tilt_deg + tilt_delta, 1)
        node.power_state = PowerState.TAMPER_LOCKDOWN
        node.sensors.anti_tamper_lock = "breached"

        tamper_evt = TamperAlertEvent(
            node_id=node.node_id,
            lat=node.lat,
            lon=node.lon,
            tilt_delta_deg=tilt_delta,
            altitude_delta_m=alt_delta,
            severity="critical",
            evidence_burst_captured=True,
        )
        trace.extend(
            [
                f"3. Tamper Lock Triggered -> Tilt Δ{tilt_delta}° / Altitude Δ{alt_delta}m; capture burst frame",
                "4. Lockdown -> Immediate LoRa priority upload + Emit TamperAlertEvent (`on_tamper_event`)",
            ]
        )
        return PipelineOutcome(
            mems_trigger=MEMSTriggerEvent(
                node_id=node.node_id,
                trigger_type=trigger_type,
                mems_peak_db=74.0,
                thermal_delta_c=0.2,
                tilt_delta_deg=tilt_delta,
                circular_buffer_captured_s=hw.circular_buffer_s,
            ),
            pipeline_trace=trace,
            title=f"Anti-Tamper Lock Breached on {node.name}",
            summary=f"Node tilt shifted {tilt_delta}° (altitude {alt_delta}m). Evidence frame locked & queued over LoRa.",
            severity="critical",
            fused_confidence=0.96,
            tamper_event=tamper_evt,
            speaker_triggered=True,
            metadata={"tilt_delta_deg": tilt_delta, "altitude_delta_m": alt_delta},
        )

    if trigger_type == TriggerType.GUNSHOT_POACHING:
        # Offset source slightly (~140m) from triggering node to exercise multi-node TDOA
        src_lat = round(node.lat + float(rng.uniform(-0.0012, 0.0012)), 6)
        src_lon = round(node.lon + float(rng.uniform(-0.0012, 0.0012)), 6)
        tdoa = triangulate_tdoa_latlon(all_nodes, (src_lat, src_lon), env.ambient_temp_c, rng)
        tri_coords = tdoa[0] if tdoa else None
        rms_ms = tdoa[1] if tdoa else None
        tdoa_nodes = tdoa[2] if tdoa else []

        vision_conf = round(float(rng.uniform(0.15, 0.65) * optical_clarity), 3)
        acoustic_conf = round(float(rng.uniform(0.84, 0.95)), 3)
        deadzone_ratio = round(float(rng.uniform(0.12, 0.24)), 3)
        deadzone_score = round(1.0 - deadzone_ratio, 3)
        thermal_score = round(float(rng.uniform(0.35, 0.65)), 3)
        fused = round(
            weights.vision_cv * vision_conf
            + weights.acoustic_ml * acoustic_conf
            + weights.deadzone_index * deadzone_score
            + weights.thermal_ir * thermal_score,
            3,
        )
        # Impulsive gunshot + dead-zone silence corroboration raises floor even in zero visibility
        fused = max(fused, round(0.70 * acoustic_conf + 0.25 * deadzone_score, 3))
        node.biophony_index = deadzone_ratio

        wild_evt = WildlifeDetectionEvent(
            node_id=node.node_id,
            lat=node.lat,
            lon=node.lon,
            category="poaching_gunshot",
            species_or_label="Impulsive Gunshot + Biophony Drop",
            vision_conf=vision_conf,
            acoustic_conf=acoustic_conf,
            deadzone_drop_ratio=deadzone_ratio,
            fused_confidence=fused,
            tdoa_triangulated_latlon=tri_coords,
            tdoa_residual_ms=rms_ms,
            deterrent_speaker_triggered=False,
        )
        tdoa_msg = (
            f"TDOA pinpoint ({tri_coords[0]:.4f}, {tri_coords[1]:.4f}) residual {rms_ms} ms"
            if tri_coords
            else "Insufficient online neighbor pods (<3) for TDOA; single-node sector alert"
        )
        trace.extend(
            [
                f"3. Active Audio+Vision AI ({hw.active_ai_mw:.0f} mW) -> Gunshot AST={acoustic_conf:.2f}, Dead-Zone ratio={deadzone_ratio:.2f}",
                f"4. Multi-Node Corroboration -> {tdoa_msg}; Emit WildlifeDetectionEvent (`on_wildlife_detection`)",
            ]
        )
        return PipelineOutcome(
            mems_trigger=MEMSTriggerEvent(
                node_id=node.node_id,
                trigger_type=trigger_type,
                mems_peak_db=142.0,
                thermal_delta_c=0.4,
                circular_buffer_captured_s=hw.circular_buffer_s,
            ),
            pipeline_trace=trace,
            title=f"Acoustic Impulsive Threat near {node.name}",
            summary=f"{tdoa_msg}. {weights.rationale}",
            severity="high",
            fused_confidence=fused,
            triangulated_coords=tri_coords,
            wildlife_event=wild_evt,
            speaker_triggered=False,
            metadata={"tdoa_residual_ms": rms_ms, "tdoa_nodes": tdoa_nodes, "deadzone_drop_ratio": deadzone_ratio},
        )

    # Default: WILDLIFE_ANOMALY (elephant/leopard/gaur corridor detection + optional deterrent speaker)
    species = species_hint or str(rng.choice(["Asian Elephant (Corridor)", "Indian Leopard", "Sloth Bear", "Indian Gaur"]))
    vision_conf = round(float(rng.uniform(0.76, 0.93) * optical_clarity), 3)
    acoustic_conf = round(float(rng.uniform(0.62, 0.88)), 3)
    deadzone_ratio = round(float(rng.uniform(0.32, 0.58)), 3)
    deadzone_score = round(1.0 - deadzone_ratio, 3)
    thermal_score = round(float(rng.uniform(0.70, 0.90)), 3)
    fused = round(
        weights.vision_cv * vision_conf
        + weights.acoustic_ml * acoustic_conf
        + weights.deadzone_index * deadzone_score
        + weights.thermal_ir * thermal_score,
        3,
    )
    deterrent = "Elephant" in species and "Border" in node.zone
    if deterrent:
        node.sensors.speaker_deterrent = "active"

    wild_evt = WildlifeDetectionEvent(
        node_id=node.node_id,
        lat=node.lat,
        lon=node.lon,
        category="animal_panic_anomaly" if deadzone_ratio < 0.4 else "wildlife_presence",
        species_or_label=species,
        vision_conf=vision_conf,
        acoustic_conf=acoustic_conf,
        deadzone_drop_ratio=deadzone_ratio,
        fused_confidence=fused,
        deterrent_speaker_triggered=deterrent,
    )
    trace.extend(
        [
            f"3. Active Edge AI ({hw.active_ai_mw:.0f} mW) -> {species} (CV={vision_conf:.2f}, Audio={acoustic_conf:.2f})",
            f"4. Corridor Event -> {'Bioacoustic deterrent active; ' if deterrent else ''}Emit WildlifeDetectionEvent (`on_wildlife_detection`)",
        ]
    )
    return PipelineOutcome(
        mems_trigger=MEMSTriggerEvent(
            node_id=node.node_id,
            trigger_type=trigger_type,
            mems_peak_db=81.0,
            thermal_delta_c=1.6,
            circular_buffer_captured_s=hw.circular_buffer_s,
        ),
        pipeline_trace=trace,
        title=f"Wildlife Detection: {species} at {node.name}",
        summary=(
            f"CV {vision_conf:.0%}, Acoustic {acoustic_conf:.0%}, Thermal {thermal_score:.0%}. "
            f"{'Bioacoustic bee/predator deterrent engaged on border pod. ' if deterrent else ''}{weights.rationale}"
        ),
        severity="warning" if deterrent else "info",
        fused_confidence=fused,
        wildlife_event=wild_evt,
        speaker_triggered=deterrent,
        metadata={"species": species, "deterrent_triggered": deterrent},
    )
