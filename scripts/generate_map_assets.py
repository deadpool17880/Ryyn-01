"""Build compact, GitHub-friendly Nilgiris topographic hillshade & OSM assets from ooty-hacks-prep."""

from __future__ import annotations

import json
import math
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
PREP_DATA = ROOT.parent / "ooty-hacks-prep" / "data" / "nilgiris"
OUT_DATA = ROOT / "data" / "nilgiris"

# Frame covering Mudumalai, Masinagudi, Sigur, Gudalur, Kalhatti, Doddabetta, Ooty, Coonoor
FRAME = {
    "lat_north": 11.655,
    "lat_south": 11.345,
    "lon_west": 76.455,
    "lon_east": 76.825,
}


def lon_to_merc_x(lon: float, z: int = 11) -> float:
    return ((lon + 180.0) / 360.0) * 256.0 * (2**z)


def lat_to_merc_y(lat: float, z: int = 11) -> float:
    rad = math.radians(lat)
    return ((1.0 - math.asinh(math.tan(rad)) / math.pi) / 2.0) * 256.0 * (2**z)


def build_terrain_hillshade() -> None:
    dem = np.load(PREP_DATA / "dem" / "nilgiris_dem.npz")
    meta = json.loads((PREP_DATA / "dem" / "dem_meta.json").read_text())
    elev_full = dem["elevation_m"]  # 1024 x 1280 in exact z=11 Web Mercator pixels

    b = meta["bounds"]
    wx_full_0 = lon_to_merc_x(b["lon_west"])
    wy_full_0 = lat_to_merc_y(b["lat_north"])

    c0 = int(round(lon_to_merc_x(FRAME["lon_west"]) - wx_full_0))
    c1 = int(round(lon_to_merc_x(FRAME["lon_east"]) - wx_full_0))
    r0 = int(round(lat_to_merc_y(FRAME["lat_north"]) - wy_full_0))
    r1 = int(round(lat_to_merc_y(FRAME["lat_south"]) - wy_full_0))

    crop = elev_full[r0:r1, c0:c1]

    # Upsample 2x cleanly using Pillow bicubic so hillshade & 100m contours look razor-sharp
    h_out, w_out = crop.shape[0] * 2, crop.shape[1] * 2
    elev_img = Image.fromarray(crop.astype(np.float32), mode="F").resize((w_out, h_out), Image.Resampling.BICUBIC)
    elev = np.asarray(elev_img, dtype=np.float32)

    # Recompute exact pixel spacing (~37.3 m) on upsampled grid
    px_m = 37.3
    dy, dx = np.gradient(elev, px_m, px_m)
    slope = np.arctan(np.hypot(dx, dy))
    aspect = np.arctan2(-dx, dy)

    # Lambertian northwest hillshade (azimuth 315 deg, altitude 42 deg)
    az = math.radians(315.0)
    alt = math.radians(42.0)
    hs = np.sin(alt) * np.cos(slope) + np.cos(alt) * np.sin(slope) * np.cos(az - aspect)
    hs = np.clip(hs, 0.0, 1.0)

    # Hypsometric Nilgiris biome color ramp
    stops = np.array([300.0, 850.0, 1100.0, 1550.0, 2000.0, 2350.0, 2650.0])
    palette = np.array(
        [
            [24, 46, 36],   # Lower Bhavani / valley floor
            [33, 62, 42],   # Mudumalai / Sigur dry deciduous
            [42, 77, 50],   # Foothill scrub & corridors
            [44, 86, 61],   # Mid-elevation ghat forest
            [53, 98, 76],   # Montane Shola & plateau
            [72, 112, 92],  # High grassland ridge
            [104, 126, 114],  # Doddabetta crest
        ],
        dtype=np.float32,
    )
    rgb = np.zeros((h_out, w_out, 3), dtype=np.float32)
    for ch in range(3):
        rgb[:, :, ch] = np.interp(elev, stops, palette[:, ch])

    # Apply shaded relief contrast
    shade_factor = 0.56 + 0.72 * hs
    rgb *= shade_factor[:, :, None]

    # Add crisp 100 m topographic contour lines and 500 m index contours
    minor_contour = np.abs(((elev + 5.0) % 100.0) - 5.0) < 3.2
    major_contour = np.abs(((elev + 7.0) % 500.0) - 7.0) < 5.5
    rgb[minor_contour] *= 0.84
    rgb[major_contour] *= 0.68

    out_png = OUT_DATA / "nilgiris_terrain_hillshade.png"
    OUT_DATA.mkdir(parents=True, exist_ok=True)
    Image.fromarray(np.clip(rgb, 0, 255).astype(np.uint8)).save(out_png, optimize=True)

    # Compute exact lat/lon bounds of the integer pixel crop so projection matches pixel-for-pixel
    actual_lon_w = ((wx_full_0 + c0) / (256.0 * (2**11))) * 360.0 - 180.0
    actual_lon_e = ((wx_full_0 + c1) / (256.0 * (2**11))) * 360.0 - 180.0
    actual_lat_n = math.degrees(math.atan(math.sinh(math.pi * (1.0 - 2.0 * (wy_full_0 + r0) / (256.0 * (2**11))))))
    actual_lat_s = math.degrees(math.atan(math.sinh(math.pi * (1.0 - 2.0 * (wy_full_0 + r1) / (256.0 * (2**11))))))

    meta_out = {
        "bounds": {
            "lat_north": actual_lat_n,
            "lat_south": actual_lat_s,
            "lon_west": actual_lon_w,
            "lon_east": actual_lon_e,
        },
        "shape": [h_out, w_out],
        "elev_min_m": float(np.min(crop)),
        "elev_max_m": float(np.max(crop)),
    }
    (OUT_DATA / "terrain_meta.json").write_text(json.dumps(meta_out, indent=2))
    print(f"Saved {out_png} ({out_png.stat().st_size / 1024:.1f} KB) shape={h_out}x{w_out}")


def build_compact_osm_and_weather() -> None:
    osm_src = PREP_DATA / "osm" / "nilgiris_features.geojson"
    if osm_src.exists():
        raw = json.loads(osm_src.read_text())
        roads = []
        settlements = []
        peaks = []
        for feat in raw.get("features", []):
            props = feat.get("properties", {})
            geom = feat.get("geometry", {})
            cat = props.get("category")
            if cat == "settlement" and props.get("name"):
                lon, lat = geom["coordinates"]
                if FRAME["lat_south"] <= lat <= FRAME["lat_north"] and FRAME["lon_west"] <= lon <= FRAME["lon_east"]:
                    settlements.append(
                        {"name": props["name"], "place": props.get("place", "village"), "lat": round(lat, 5), "lon": round(lon, 5)}
                    )
            elif cat == "peak" and props.get("name"):
                lon, lat = geom["coordinates"]
                if FRAME["lat_south"] <= lat <= FRAME["lat_north"] and FRAME["lon_west"] <= lon <= FRAME["lon_east"]:
                    peaks.append({"name": props["name"], "ele": props.get("ele"), "lat": round(lat, 5), "lon": round(lon, 5)})
            elif cat == "road":
                hw = props.get("highway", "tertiary")
                if hw not in ("trunk", "primary", "secondary", "tertiary"):
                    continue
                coords = geom.get("coordinates", [])
                in_frame = any(
                    FRAME["lat_south"] <= c[1] <= FRAME["lat_north"] and FRAME["lon_west"] <= c[0] <= FRAME["lon_east"]
                    for c in coords
                )
                if not in_frame or len(coords) < 2:
                    continue
                step = max(1, len(coords) // 20)
                pts = [[round(c[1], 5), round(c[0], 5)] for c in coords[::step]]
                last = [round(coords[-1][1], 5), round(coords[-1][0], 5)]
                if pts[-1] != last:
                    pts.append(last)
                roads.append({"highway": hw, "name": props.get("name"), "ref": props.get("ref"), "pts": pts})

        compact_path = OUT_DATA / "nilgiris_osm_compact.json"
        existing_compact = json.loads(compact_path.read_text()) if compact_path.exists() else {}
        compact_path.write_text(
            json.dumps(
                {
                    "settlements": settlements,
                    "peaks": peaks,
                    "roads": roads,
                    "reserves": existing_compact.get("reserves", []),
                    "waterbodies": existing_compact.get("waterbodies", []),
                    "waterways": existing_compact.get("waterways", []),
                }
            )
        )
        print(
            f"Saved {compact_path} ({compact_path.stat().st_size / 1024:.1f} KB): "
            f"{len(roads)} roads, {len(settlements)} settlements, {len(peaks)} peaks"
        )

    weather_src = PREP_DATA / "weather" / "nilgiris_weather_snapshot.json"
    if weather_src.exists():
        weather_dst = OUT_DATA / "nilgiris_weather_snapshot.json"
        weather_dst.write_text(weather_src.read_text())
        print(f"Copied weather snapshot ({weather_dst.stat().st_size / 1024:.1f} KB)")


def main() -> None:
    build_terrain_hillshade()
    build_compact_osm_and_weather()


if __name__ == "__main__":
    main()
