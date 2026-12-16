"""Hour 12 ('The Fog Descends') sensor degradation and modality fusion engine."""

from __future__ import annotations

import math

from ryyn1.models import EnvironmentConditions, FusionRuleConfig, ModalityWeights, PowerState, RYYNNode


def compute_degraded_weights(
    env: EnvironmentConditions,
    active_node_ratio: float = 1.0,
    rules: FusionRuleConfig | None = None,
) -> ModalityWeights:
    """Dynamically reweight vision, acoustic, dead-zone, and thermal signals by visibility."""
    cfg = rules or FusionRuleConfig()
    # Smooth sigmoid roll-off driven by twist-ready threshold & transition width
    exponent = max(-40.0, min(40.0, -(env.visibility_m - cfg.fog_visibility_threshold_m) / cfg.fog_transition_width_m))
    vision_rel = 1.0 / (1.0 + math.exp(exponent))
    rain_penalty = 1.0 - cfg.rain_optical_penalty * (env.rain_mist_pct / 100.0)
    vision_rel *= max(0.2, rain_penalty)

    fallback_boost = 1.0 - vision_rel
    raw = {
        "vision_cv": cfg.base_vision_weight * vision_rel * max(0.15, active_node_ratio),
        "acoustic_ml": cfg.base_acoustic_weight + 0.28 * fallback_boost,
        "deadzone_index": cfg.base_deadzone_weight + 0.16 * fallback_boost,
        "thermal_ir": cfg.base_thermal_weight + 0.14 * fallback_boost,
    }
    total = sum(raw.values())
    w_v = round(raw["vision_cv"] / total, 3)
    w_a = round(raw["acoustic_ml"] / total, 3)
    w_d = round(raw["deadzone_index"] / total, 3)
    w_t = round(1.0 - (w_v + w_a + w_d), 3)

    if env.visibility_m < cfg.fog_visibility_threshold_m or env.fog_mode_active:
        mode = "FOG_DEGRADED_ACOUSTIC_THERMAL"
        rationale = (
            f"Visibility {env.visibility_m:.0f}m (<{cfg.fog_visibility_threshold_m:.0f}m) degrades optical CV ({w_v:.0%}); "
            f"trust shifted to Acoustic MEMS ({w_a:.0%}), Dead-Zone ({w_d:.0%}), and Thermal IR ({w_t:.0%})."
        )
    elif env.visibility_m < cfg.fog_visibility_threshold_m * 2.4:
        mode = "MIST_TRANSITION"
        rationale = (
            f"Partial mist ({env.visibility_m:.0f}m); balanced optical ({w_v:.0%}) "
            f"with heightened acoustic/thermal verification."
        )
    else:
        mode = "CLEAR_MULTIMODAL"
        rationale = f"Clear visibility ({env.visibility_m:.0f}m); full multimodal Vision + Acoustic + Thermal fusion."

    return ModalityWeights(
        vision_cv=w_v,
        acoustic_ml=w_a,
        deadzone_index=w_d,
        thermal_ir=w_t,
        mode=mode,
        rationale=rationale,
    )


def apply_environment_to_nodes(nodes: list[RYYNNode], env: EnvironmentConditions) -> list[RYYNNode]:
    """Update optical camera status & simulated node dropouts when environment shifts."""
    non_gw = [n for n in nodes if not n.is_gateway]
    dropout_count = round(len(non_gw) * (env.node_dropout_pct / 100.0))

    # Deterministically mark last N non-gateway pods offline when dropout_pct > 0
    offline_ids = {n.node_id for n in non_gw[-dropout_count:]} if dropout_count > 0 else set()

    for node in nodes:
        if node.node_id in offline_ids:
            node.power_state = PowerState.OFFLINE
            node.sensors.optical_camera = "offline"
            node.sensors.acoustic_mems = "offline"
            node.sensors.thermal_camera = "offline"
            node.sensors.gps_1pps_sync = "lost"
        else:
            if node.power_state == PowerState.OFFLINE:
                node.power_state = PowerState.DEEP_SLEEP_MEMS
            node.sensors.acoustic_mems = "always_on"
            node.sensors.thermal_camera = "ready"
            node.sensors.gps_1pps_sync = "locked"
            if env.visibility_m < 220.0 or env.fog_mode_active:
                node.sensors.optical_camera = "fog_degraded"
            elif node.power_state == PowerState.ACTIVE_AI_INFERENCE:
                node.sensors.optical_camera = "active"
            else:
                node.sensors.optical_camera = "sleeping"
        node.ambient_temp_c = round(env.ambient_temp_c - max(0.0, (node.altitude_m - 1200.0) * 0.0055), 1)
    return nodes
