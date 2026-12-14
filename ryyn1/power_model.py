"""Event-driven power, MEMS sleep/wake energy accounting, and Nilgiris solar harvesting."""

from __future__ import annotations

import math

from ryyn1.models import EnvironmentConditions, HardwareProfile, MountType, PowerState, RYYNNode

# Effective solar exposure multiplier by mounting geometry under Nilgiri forest canopies
MOUNT_SOLAR_FACTOR: dict[MountType, float] = {
    MountType.DUAL_SIDED_COLLAR: 0.72,
    MountType.CANOPY_SUSPENDED: 0.92,
    MountType.RIDGE_MAST: 1.00,
}


def compute_solar_harvest_mw(
    node: RYYNNode,
    env: EnvironmentConditions,
    hw: HardwareProfile,
) -> float:
    """Estimate instantaneous solar harvesting power (mW) under Nilgiri canopy, clouds, and fog."""
    # Daylight elevation envelope (~06:15 to ~18:15 IST in Nilgiris)
    if env.hour_of_day < 6.25 or env.hour_of_day > 18.25:
        return 0.0

    day_angle = math.pi * (env.hour_of_day - 6.25) / 12.0
    diurnal_irradiance = max(0.0, math.sin(day_angle)) ** 1.15

    effective_shade = min(98.0, max(0.0, node.canopy_occlusion_pct + env.canopy_shade_bias_pct))
    canopy_transmittance = 1.0 - 0.88 * (effective_shade / 100.0)
    cloud_transmittance = 1.0 - 0.65 * (env.cloud_cover_pct / 100.0)
    # Dense Nilgiri fog scatters/attenuates solar irradiance sharply below 400 m visibility
    fog_transmittance = 0.28 + 0.72 * min(1.0, env.visibility_m / 600.0)
    mount_factor = MOUNT_SOLAR_FACTOR.get(node.mount_type, 0.8)

    harvest_w = (
        hw.solar_panel_wp
        * diurnal_irradiance
        * canopy_transmittance
        * cloud_transmittance
        * fog_transmittance
        * mount_factor
    )
    return round(max(0.0, harvest_w * 1000.0), 2)


def compute_wake_burst_energy_wh(
    hw: HardwareProfile,
    include_speaker: bool = False,
) -> float:
    """Compute energy consumed (Wh) by one MEMS verify -> active AI inference cycle."""
    verify_wh = (hw.verify_wake_mw / 1000.0) * (hw.verify_duration_s / 3600.0)
    active_power_mw = hw.active_ai_mw + (hw.speaker_deterrent_mw if include_speaker else 0.0)
    active_wh = (active_power_mw / 1000.0) * (hw.active_duration_s / 3600.0)
    return verify_wh + active_wh


def update_node_power_tick(
    node: RYYNNode,
    env: EnvironmentConditions,
    hw: HardwareProfile,
    tick_minutes: float = 5.0,
    wake_events_in_tick: int = 0,
    speaker_triggered: bool = False,
) -> RYYNNode:
    """Advance node battery & power telemetry by `tick_minutes`."""
    if node.power_state == PowerState.OFFLINE:
        node.solar_harvest_mw = 0.0
        node.power_draw_mw = 0.0
        return node

    harvest_mw = compute_solar_harvest_mw(node, env, hw)
    tick_hours = tick_minutes / 60.0

    # Continuous ultra-low-power MEMS sleep baseline + any discrete AI wake bursts
    baseline_mw = hw.mems_baseline_mw
    baseline_wh = (baseline_mw / 1000.0) * tick_hours
    wake_wh = wake_events_in_tick * compute_wake_burst_energy_wh(hw, include_speaker=speaker_triggered)
    harvest_wh = (harvest_mw / 1000.0) * tick_hours

    net_wh = harvest_wh - (baseline_wh + wake_wh)
    node.battery_wh = float(min(hw.battery_capacity_wh, max(0.0, node.battery_wh + net_wh)))
    node.battery_pct = round((node.battery_wh / hw.battery_capacity_wh) * 100.0, 2)
    node.solar_harvest_mw = harvest_mw

    # Instantaneous average draw over tick
    total_draw_wh = baseline_wh + wake_wh
    node.power_draw_mw = round((total_draw_wh / tick_hours) * 1000.0, 2)

    if node.battery_pct <= 15.0 and node.power_state != PowerState.TAMPER_LOCKDOWN:
        node.power_state = PowerState.ECO_MEMS_ONLY
    elif wake_events_in_tick == 0 and node.power_state not in (PowerState.TAMPER_LOCKDOWN, PowerState.ECO_MEMS_ONLY):
        node.power_state = PowerState.DEEP_SLEEP_MEMS

    return node


def estimate_autonomy_days_no_sun(
    hw: HardwareProfile,
    expected_wakes_per_day: float = 24.0,
    battery_pct: float = 100.0,
) -> float:
    """Estimate how many days a pod lasts in complete shade/fog without solar recharge."""
    usable_wh = hw.battery_capacity_wh * (battery_pct / 100.0)
    daily_mems_wh = (hw.mems_baseline_mw / 1000.0) * 24.0
    daily_wake_wh = expected_wakes_per_day * compute_wake_burst_energy_wh(hw)
    daily_total = daily_mems_wh + daily_wake_wh
    return round(usable_wh / max(daily_total, 1e-6), 1)
