"""Configurable Cost & Deployment Scale Calculator for RYYN-1 Forest Mesh."""

from __future__ import annotations

import math
from typing import Literal

from pydantic import BaseModel, Field

from ryyn1.models import HardwareProfile
from ryyn1.power_model import estimate_autonomy_days_no_sun

ACRES_PER_KM2 = 247.105381


class CostScaleConfig(BaseModel):
    """Configurable deployment scale, area units (sq km / acres), density, and unit cost."""

    unit_cost_inr: float = Field(default=15000.0, gt=0, description="Cost per RYYN-1 probe (INR)")
    topology: Literal["corridor_fence", "2d_grid", "hybrid_border_plus_sparse"] = "hybrid_border_plus_sparse"
    deployment_density: Literal["corridor_sparse", "balanced_hybrid", "full_scale_dense"] = "balanced_hybrid"
    density_multiplier: float = Field(default=1.0, ge=0.25, le=4.0)
    coverage_radius_m: float = Field(default=150.0, ge=30.0, le=1000.0)
    grid_spacing_m: float = Field(default=250.0, ge=50.0, le=1500.0)
    area_unit: Literal["km2", "acres"] = "km2"
    target_area_km2: float = Field(default=12.0, ge=0.05, le=5000.0)
    target_area_value: float | None = Field(default=None, gt=0, description="Area in `area_unit` (overrides target_area_km2)")
    corridor_length_km: float = Field(default=15.0, ge=0.5, le=500.0)
    gateway_range_km: float = Field(default=3.5, ge=0.5, le=25.0)
    gateway_cost_inr: float = Field(default=18000.0, ge=0.0)
    annual_maintenance_pct: float = Field(default=12.0, ge=0.0, le=50.0)
    expected_wakes_per_day: float = Field(default=24.0, ge=1.0, le=500.0)


class CostScaleResult(BaseModel):
    """Calculated node counts, CapEx/OpEx/TCO, area unit conversions, and TDOA feasibility."""

    topology: str
    deployment_density: str
    target_area_km2: float
    target_area_acres: float
    probe_count: int
    gateway_count: int
    probe_capex_inr: float
    gateway_capex_inr: float
    total_capex_inr: float
    annual_opex_inr: float
    three_year_tco_inr: float
    cost_per_km2_inr: float
    cost_per_acre_inr: float
    cost_per_corridor_km_inr: float
    pods_per_km2: float
    tdoa_triangulation_feasible: bool
    tdoa_note: str
    autonomy_days_no_sun: float
    deployment_notes: list[str]


def calculate_deployment_cost(
    cfg: CostScaleConfig,
    hw: HardwareProfile | None = None,
) -> CostScaleResult:
    """Compute RYYN-1 mesh sizing, CapEx/OpEx, acres/km2 metrics, TDOA overlap & autonomy."""
    profile = hw or HardwareProfile()

    if cfg.target_area_value is not None:
        area_km2 = cfg.target_area_value / ACRES_PER_KM2 if cfg.area_unit == "acres" else cfg.target_area_value
    else:
        area_km2 = cfg.target_area_km2
    area_km2 = max(0.05, area_km2)
    area_acres = area_km2 * ACRES_PER_KM2

    density_factor = cfg.density_multiplier
    if cfg.deployment_density == "corridor_sparse" and cfg.density_multiplier == 1.0:
        density_factor = 0.75
    elif cfg.deployment_density == "full_scale_dense" and cfg.density_multiplier == 1.0:
        density_factor = 1.5

    if cfg.topology == "corridor_fence":
        base_probes = math.ceil((cfg.corridor_length_km * 1000.0) / cfg.grid_spacing_m) + 1
        probe_count = max(3, math.ceil(base_probes * density_factor))
    elif cfg.topology == "2d_grid":
        spacing_km = cfg.grid_spacing_m / 1000.0
        base_probes = math.ceil(area_km2 / (spacing_km**2))
        probe_count = max(4, math.ceil(base_probes * density_factor))
    else:
        border_nodes = math.ceil((cfg.corridor_length_km * 1000.0) / cfg.grid_spacing_m) + 1
        interior_spacing_km = (cfg.grid_spacing_m * 2.5) / 1000.0
        interior_nodes = math.ceil(area_km2 / (interior_spacing_km**2))
        probe_count = max(4, math.ceil((border_nodes + interior_nodes) * density_factor))

    gateway_coverage_km2 = math.pi * (cfg.gateway_range_km**2) * 0.75
    if cfg.topology == "corridor_fence":
        gateway_count = max(1, math.ceil(cfg.corridor_length_km / (cfg.gateway_range_km * 1.6)))
    else:
        gateway_count = max(1, math.ceil(area_km2 / max(1.0, gateway_coverage_km2)))

    probe_capex = probe_count * cfg.unit_cost_inr
    gateway_capex = gateway_count * cfg.gateway_cost_inr
    total_capex = probe_capex + gateway_capex
    annual_opex = total_capex * (cfg.annual_maintenance_pct / 100.0)
    three_year_tco = total_capex + 3.0 * annual_opex

    cost_per_km2 = total_capex / area_km2
    cost_per_acre = total_capex / area_acres
    cost_per_corridor_km = total_capex / max(0.1, cfg.corridor_length_km)
    pods_per_km2 = probe_count / area_km2

    effective_acoustic_reach_m = max(cfg.coverage_radius_m * 1.8, 350.0)
    tdoa_feasible = cfg.grid_spacing_m <= effective_acoustic_reach_m
    if cfg.grid_spacing_m <= 250.0:
        tdoa_note = (
            f"Strong 3+ node acoustic overlap at {cfg.grid_spacing_m:.0f}m spacing "
            "(sub-meter TDOA precision with GPS 1-PPS sync)."
        )
    elif tdoa_feasible:
        tdoa_note = (
            f"Feasible for impulsive threats (~{effective_acoustic_reach_m:.0f}m acoustic reach); "
            "place pods in staggered zigzag to keep 3-node geometry."
        )
    else:
        tdoa_note = (
            f"Warning: {cfg.grid_spacing_m:.0f}m spacing exceeds ~{effective_acoustic_reach_m:.0f}m "
            "typical forest acoustic overlap; tighten border spacing for TDOA."
        )

    autonomy_days = estimate_autonomy_days_no_sun(profile, expected_wakes_per_day=cfg.expected_wakes_per_day)

    notes = [
        f"Covers {area_km2:.2f} km² ({area_acres:,.0f} acres) at ₹{cost_per_acre:,.0f}/acre (₹{cost_per_km2:,.0f}/km²).",
        f"Battery-first + trickle solar: {profile.mems_baseline_mw:.1f} mW MEMS baseline sustains ~{autonomy_days} days with zero sun.",
    ]
    if cfg.topology == "2d_grid" and cfg.grid_spacing_m <= 120.0:
        notes.append(
            "Tip: Switching dense 100m 2D grid to 'hybrid_border_plus_sparse' slashes rollout CapEx while protecting forest borders."
        )

    return CostScaleResult(
        topology=cfg.topology,
        deployment_density=cfg.deployment_density,
        target_area_km2=round(area_km2, 3),
        target_area_acres=round(area_acres, 1),
        probe_count=probe_count,
        gateway_count=gateway_count,
        probe_capex_inr=round(probe_capex, 2),
        gateway_capex_inr=round(gateway_capex, 2),
        total_capex_inr=round(total_capex, 2),
        annual_opex_inr=round(annual_opex, 2),
        three_year_tco_inr=round(three_year_tco, 2),
        cost_per_km2_inr=round(cost_per_km2, 2),
        cost_per_acre_inr=round(cost_per_acre, 2),
        cost_per_corridor_km_inr=round(cost_per_corridor_km, 2),
        pods_per_km2=round(pods_per_km2, 2),
        tdoa_triangulation_feasible=tdoa_feasible,
        tdoa_note=tdoa_note,
        autonomy_days_no_sun=autonomy_days,
        deployment_notes=notes,
    )
