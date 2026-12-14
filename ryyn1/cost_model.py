"""Configurable Cost & Deployment Scale Calculator for RYYN-1 Forest Mesh."""

from __future__ import annotations

import math
from typing import Literal

from pydantic import BaseModel, Field

from ryyn1.models import HardwareProfile
from ryyn1.power_model import estimate_autonomy_days_no_sun


class CostScaleConfig(BaseModel):
    """Configurable deployment scale, spacing, and unit cost parameters."""

    unit_cost_inr: float = Field(default=15000.0, gt=0, description="Cost per RYYN-1 probe (INR)")
    topology: Literal["corridor_fence", "2d_grid", "hybrid_border_plus_sparse"] = "hybrid_border_plus_sparse"
    coverage_radius_m: float = Field(default=150.0, ge=30.0, le=1000.0)
    grid_spacing_m: float = Field(default=250.0, ge=50.0, le=1500.0)
    target_area_km2: float = Field(default=12.0, ge=0.25, le=2000.0)
    corridor_length_km: float = Field(default=15.0, ge=0.5, le=500.0)
    gateway_range_km: float = Field(default=3.5, ge=0.5, le=25.0)
    gateway_cost_inr: float = Field(default=18000.0, ge=0.0)
    annual_maintenance_pct: float = Field(default=12.0, ge=0.0, le=50.0)
    expected_wakes_per_day: float = Field(default=24.0, ge=1.0, le=500.0)


class CostScaleResult(BaseModel):
    """Calculated node counts, CapEx/OpEx/TCO, TDOA overlap, and deployment recommendations."""

    topology: str
    probe_count: int
    gateway_count: int
    probe_capex_inr: float
    gateway_capex_inr: float
    total_capex_inr: float
    annual_opex_inr: float
    three_year_tco_inr: float
    cost_per_km2_inr: float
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
    """Compute RYYN-1 mesh sizing, CapEx/OpEx, TDOA geometry feasibility, and autonomy."""
    profile = hw or HardwareProfile()

    if cfg.topology == "corridor_fence":
        # 1D linear virtual fence with staggered alternating nodes every grid_spacing_m
        probe_count = max(3, math.ceil((cfg.corridor_length_km * 1000.0) / cfg.grid_spacing_m) + 1)
    elif cfg.topology == "2d_grid":
        spacing_km = cfg.grid_spacing_m / 1000.0
        probe_count = max(4, math.ceil(cfg.target_area_km2 / (spacing_km**2)))
    else:
        # Hybrid: dense spacing along high-risk corridor/border + wider 2.5x interior acoustic grid
        border_nodes = math.ceil((cfg.corridor_length_km * 1000.0) / cfg.grid_spacing_m) + 1
        interior_spacing_km = (cfg.grid_spacing_m * 2.5) / 1000.0
        interior_nodes = math.ceil(cfg.target_area_km2 / (interior_spacing_km**2))
        probe_count = max(4, border_nodes + interior_nodes)

    gateway_coverage_km2 = math.pi * (cfg.gateway_range_km**2) * 0.75
    if cfg.topology == "corridor_fence":
        gateway_count = max(1, math.ceil(cfg.corridor_length_km / (cfg.gateway_range_km * 1.6)))
    else:
        gateway_count = max(1, math.ceil(cfg.target_area_km2 / max(1.0, gateway_coverage_km2)))

    probe_capex = probe_count * cfg.unit_cost_inr
    gateway_capex = gateway_count * cfg.gateway_cost_inr
    total_capex = probe_capex + gateway_capex
    annual_opex = total_capex * (cfg.annual_maintenance_pct / 100.0)
    three_year_tco = total_capex + 3.0 * annual_opex

    cost_per_km2 = total_capex / max(0.1, cfg.target_area_km2)
    cost_per_corridor_km = total_capex / max(0.1, cfg.corridor_length_km)
    pods_per_km2 = probe_count / max(0.1, cfg.target_area_km2)

    # High-energy gunshots/chainsaws carry up to ~450-500m in forest; visual/ambient range uses coverage_radius_m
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
        f"MEMS continuous draw {profile.mems_baseline_mw:.1f} mW keeps deep-sleep pods alive ~{autonomy_days} days without sun.",
        f"Unit CapEx ₹{cfg.unit_cost_inr:,.0f}/pod x {probe_count} pods + {gateway_count} hilltop LoRa gateway(s).",
    ]
    if cfg.topology == "2d_grid" and cfg.grid_spacing_m <= 120.0:
        notes.append(
            "Tip: Switching dense 100m 2D grid to 'hybrid_border_plus_sparse' cuts fleet cost dramatically while preserving border deterrence."
        )

    return CostScaleResult(
        topology=cfg.topology,
        probe_count=probe_count,
        gateway_count=gateway_count,
        probe_capex_inr=round(probe_capex, 2),
        gateway_capex_inr=round(gateway_capex, 2),
        total_capex_inr=round(total_capex, 2),
        annual_opex_inr=round(annual_opex, 2),
        three_year_tco_inr=round(three_year_tco, 2),
        cost_per_km2_inr=round(cost_per_km2, 2),
        cost_per_corridor_km_inr=round(cost_per_corridor_km, 2),
        pods_per_km2=round(pods_per_km2, 2),
        tdoa_triangulation_feasible=tdoa_feasible,
        tdoa_note=tdoa_note,
        autonomy_days_no_sun=autonomy_days,
        deployment_notes=notes,
    )
