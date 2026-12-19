"""FastAPI server for the RYYN-1 Forest Intelligence Mesh core prototype."""

from __future__ import annotations

import base64
import json
import subprocess
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from plugins.modules import CorridorPulsePlugin, PyroGuardPlugin
from plugins.template_hooks import CoreTelemetryAuditPlugin
from ryyn1.cost_model import CostScaleConfig, calculate_deployment_cost
from ryyn1.models import EnvironmentConditions, FusionRuleConfig, TriggerType
from ryyn1.simulator import BUNDLED_DATA_DIR, PREP_DATA_DIR, RYYNMeshSimulator

ROOT = Path(__file__).resolve().parent.parent
STATIC_DIR = ROOT / "static"
PREP_ROOT = PREP_DATA_DIR.parent.parent  # .../ooty-hacks-prep

# 1x1 transparent PNG fallback for uncached outer tiles so map panning stays error-free
TRANSPARENT_PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII="
)


class TickRequest(BaseModel):
    minutes: float = 15.0


class InjectEventRequest(BaseModel):
    trigger_type: TriggerType
    node_id: str | None = None
    species_hint: str | None = None


class PresetRequest(BaseModel):
    preset: str


class SampleMediaRequest(BaseModel):
    media_type: str  # "image" or "audio"
    filename: str
    node_id: str | None = None


class HotspotRefreshRequest(BaseModel):
    prefer_live: bool = False


class HotspotCSVRequest(BaseModel):
    csv_text: str


class ReplayRequest(BaseModel):
    scenario: str = "subcanopy_and_corridor"


def create_app() -> FastAPI:
    """Create and configure the RYYN-1 FastAPI application."""
    app = FastAPI(title="RYYN-1 Forest Intelligence Mesh", version="0.1.0")
    sim = RYYNMeshSimulator()
    sim.event_bus.register(CoreTelemetryAuditPlugin())
    pyro, corridor = PyroGuardPlugin(), CorridorPulsePlugin()
    sim.event_bus.register(pyro)
    sim.event_bus.register(corridor)

    app.state.simulator = sim

    @app.api_route("/", methods=["GET", "HEAD"])
    def serve_index() -> FileResponse:
        return FileResponse(
            STATIC_DIR / "index.html",
            headers={"Cache-Control": "no-store, max-age=0"},
        )

    @app.get("/api/modules")
    def modules() -> dict[str, Any]:
        return {"pyro": list(pyro.incidents), "corridor": list(corridor.tracks)}

    @app.get("/api/state")
    def get_state() -> dict[str, Any]:
        return sim.get_state_snapshot()

    @app.post("/api/tick")
    def step_tick(req: TickRequest) -> dict[str, Any]:
        return sim.step_tick(minutes=req.minutes)

    @app.post("/api/events/inject")
    def inject_event(req: InjectEventRequest) -> dict[str, Any]:
        try:
            alert = sim.inject_event(
                trigger_type=req.trigger_type,
                node_id=req.node_id,
                species_hint=req.species_hint,
            )
            return {"alert": alert.model_dump(), "state": sim.get_state_snapshot()}
        except RuntimeError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/api/nodes/{node_id}/reset-tamper")
    def reset_tamper(node_id: str) -> dict[str, Any]:
        if not sim.reset_tamper(node_id):
            raise HTTPException(status_code=404, detail=f"Node {node_id} not found")
        return sim.get_state_snapshot()

    @app.post("/api/nodes/{node_id}/toggle-offline")
    def toggle_node_offline(node_id: str) -> dict[str, Any]:
        if not sim.toggle_node_offline(node_id):
            raise HTTPException(status_code=404, detail=f"Pod {node_id} not found")
        return sim.get_state_snapshot()

    @app.post("/api/reset")
    def reset_simulation() -> dict[str, Any]:
        pyro.incidents.clear()
        corridor.tracks.clear()
        return sim.reset_simulation()

    @app.post("/api/rules")
    def update_rules(rules: FusionRuleConfig) -> dict[str, Any]:
        return sim.update_fusion_rules(rules)

    @app.post("/api/hotspots/refresh")
    def refresh_hotspots(req: HotspotRefreshRequest) -> dict[str, Any]:
        return sim.refresh_hotspots(prefer_live=req.prefer_live)

    @app.post("/api/hotspots/csv")
    def upload_hotspots_csv(req: HotspotCSVRequest) -> dict[str, Any]:
        return sim.load_custom_firms_csv(req.csv_text)

    @app.post("/api/replay")
    def run_replay(req: ReplayRequest) -> dict[str, Any]:
        try:
            return sim.run_replay(req.scenario)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/api/environment")
    def update_environment(env: EnvironmentConditions) -> dict[str, Any]:
        return sim.update_environment(env)

    @app.post("/api/environment/preset")
    def apply_environment_preset(req: PresetRequest) -> dict[str, Any]:
        try:
            return sim.apply_preset(req.preset)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/api/cost/calculate")
    def calculate_cost(cfg: CostScaleConfig) -> dict[str, Any]:
        return calculate_deployment_cost(cfg, hw=sim.hardware).model_dump()

    @app.get("/api/map/terrain.png")
    def map_terrain_image() -> Response:
        terrain_png = BUNDLED_DATA_DIR / "nilgiris_terrain_hillshade.png"
        if terrain_png.exists():
            return Response(content=terrain_png.read_bytes(), media_type="image/png")
        return Response(content=TRANSPARENT_PNG, media_type="image/png")

    @app.get("/api/map/context")
    def map_context() -> dict[str, Any]:
        """Return Nilgiris terrain bounds, settlements, peaks, and styled OSM roads."""
        terrain_bounds = {"lat_north": 11.655, "lat_south": 11.345, "lon_west": 76.455, "lon_east": 76.825}
        meta_path = BUNDLED_DATA_DIR / "terrain_meta.json"
        if meta_path.exists():
            try:
                terrain_bounds = json.loads(meta_path.read_text()).get("bounds", terrain_bounds)
            except Exception:
                pass

        settlements: list[dict[str, Any]] = []
        peaks: list[dict[str, Any]] = []
        roads: list[dict[str, Any]] = []
        reserves: list[dict[str, Any]] = []
        waterbodies: list[dict[str, Any]] = []
        waterways: list[dict[str, Any]] = []

        compact_osm = BUNDLED_DATA_DIR / "nilgiris_osm_compact.json"
        if compact_osm.exists():
            try:
                osm = json.loads(compact_osm.read_text())
                settlements = osm.get("settlements", [])
                peaks = osm.get("peaks", [])
                roads = osm.get("roads", [])
                reserves = osm.get("reserves", [])
                waterbodies = osm.get("waterbodies", [])
                waterways = osm.get("waterways", [])
            except Exception:
                pass
        else:
            osm_path = PREP_DATA_DIR / "osm" / "nilgiris_features.geojson"
            if osm_path.exists():
                try:
                    geo = json.loads(osm_path.read_text())
                    for feat in geo.get("features", []):
                        props = feat.get("properties", {})
                        geom = feat.get("geometry", {})
                        cat = props.get("category")
                        if cat == "settlement" and props.get("name"):
                            lon, lat = geom["coordinates"]
                            settlements.append(
                                {"name": props["name"], "place": props.get("place", "village"), "lat": lat, "lon": lon}
                            )
                        elif cat == "peak" and props.get("name"):
                            lon, lat = geom["coordinates"]
                            peaks.append({"name": props["name"], "ele": props.get("ele"), "lat": lat, "lon": lon})
                        elif cat == "road" and props.get("highway") in ("trunk", "primary", "secondary", "tertiary"):
                            coords = geom.get("coordinates", [])
                            if len(coords) >= 2:
                                step = max(1, len(coords) // 18)
                                pts = [[c[1], c[0]] for c in coords[::step]]
                                if [coords[-1][1], coords[-1][0]] != pts[-1]:
                                    pts.append([coords[-1][1], coords[-1][0]])
                                roads.append(
                                    {
                                        "highway": props.get("highway"),
                                        "name": props.get("name"),
                                        "ref": props.get("ref"),
                                        "pts": pts,
                                    }
                                )
                except Exception:
                    pass

        return {
            "terrain_bounds": terrain_bounds,
            "terrain_available": (BUNDLED_DATA_DIR / "nilgiris_terrain_hillshade.png").exists(),
            "tiles_available": (PREP_DATA_DIR / "tiles").exists(),
            "settlements": settlements,
            "peaks": peaks,
            "roads": roads,
            "reserves": reserves,
            "waterbodies": waterbodies,
            "waterways": waterways,
        }

    @app.get("/tiles/{z}/{x}/{y}.png")
    def serve_tile(z: int, x: int, y: int) -> Response:
        tile_path = PREP_DATA_DIR / "tiles" / str(z) / str(x) / f"{y}.png"
        if tile_path.exists():
            return Response(content=tile_path.read_bytes(), media_type="image/png")
        return Response(content=TRANSPARENT_PNG, media_type="image/png")

    @app.get("/api/samples")
    def list_offline_samples() -> dict[str, Any]:
        """List cached Nilgiris sample images and bioacoustic WAVs if sibling prep repo is present."""
        img_dir = PREP_DATA_DIR / "echoes" / "images"
        aud_dir = PREP_DATA_DIR / "echoes" / "audio"
        images = sorted(p.name for p in img_dir.glob("*.jpg")) if img_dir.exists() else []
        audio = sorted(p.name for p in aud_dir.glob("*.wav")) if aud_dir.exists() else []
        ml_ready = (PREP_ROOT / ".venv" / "bin" / "python").exists() and (PREP_ROOT / "models").exists()
        return {"ml_ready": ml_ready, "images": images, "audio": audio}

    @app.post("/api/events/run-sample-media")
    def run_sample_media(req: SampleMediaRequest) -> dict[str, Any]:
        """Run real offline YOLO-World or AST AudioSet inference on a cached Nilgiris media file."""
        sub = "images" if req.media_type == "image" else "audio" if req.media_type == "audio" else ""
        if not sub:
            raise HTTPException(status_code=400, detail="media_type must be 'image' or 'audio'")
        safe_name = Path(req.filename).name
        target_file = (PREP_DATA_DIR / "echoes" / sub / safe_name).resolve()
        allowed_root = (PREP_DATA_DIR / "echoes" / sub).resolve()
        if not str(target_file).startswith(str(allowed_root)) or not target_file.exists():
            raise HTTPException(status_code=404, detail=f"Sample {safe_name} not found")

        py_bin = PREP_ROOT / ".venv" / "bin" / "python"
        if not py_bin.exists():
            raise HTTPException(status_code=503, detail="Offline ML prep environment not found at ../ooty-hacks-prep/.venv")

        if req.media_type == "image":
            code = (
                "import json, os, sys; "
                "os.environ.update({'HF_HUB_OFFLINE':'1','TRANSFORMERS_OFFLINE':'1','YOLO_OFFLINE':'1'}); "
                "from ultralytics import YOLO; "
                "m = YOLO(sys.argv[1]); r = m.predict(sys.argv[2], conf=0.25, verbose=False)[0]; "
                "print(json.dumps([{'label': r.names[int(b.cls)], 'conf': round(float(b.conf), 3)} for b in r.boxes]))"
            )
            model_path = PREP_ROOT / "models" / "vision" / "yolov8s-worldv2-nilgiris.pt"
            cmd = [str(py_bin), "-c", code, str(model_path), str(target_file)]
        else:
            code = (
                "import json, os, sys, librosa, numpy as np, soundfile as sf, torch; "
                "os.environ.update({'HF_HUB_OFFLINE':'1','TRANSFORMERS_OFFLINE':'1'}); "
                "from transformers import AutoFeatureExtractor, AutoModelForAudioClassification; "
                "ext = AutoFeatureExtractor.from_pretrained(sys.argv[1], local_files_only=True); "
                "mod = AutoModelForAudioClassification.from_pretrained(sys.argv[1], local_files_only=True); mod.eval(); "
                "y, sr = sf.read(sys.argv[2], dtype='float32'); "
                "y = np.mean(y, axis=1) if y.ndim > 1 else y; "
                "y = librosa.resample(y, orig_sr=sr, target_sr=16000) if sr != 16000 else y; "
                "inp = ext(y[:160000], sampling_rate=16000, return_tensors='pt'); "
                "probs = torch.softmax(mod(**inp).logits, dim=-1)[0]; "
                "vals, idxs = torch.topk(probs, k=3); "
                "print(json.dumps([{'label': mod.config.id2label[int(i)], 'conf': round(float(v), 3)} for v, i in zip(vals, idxs)]))"
            )
            model_path = PREP_ROOT / "models" / "audio" / "ast-audioset"
            cmd = [str(py_bin), "-c", code, str(model_path), str(target_file)]

        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=60, check=False)
        if proc.returncode != 0:
            raise HTTPException(status_code=500, detail=f"Offline ML error: {proc.stderr[-300:]}")

        preds = json.loads(proc.stdout.strip().splitlines()[-1])
        top_label = preds[0]["label"] if preds else "unidentified"
        trigger = TriggerType.GUNSHOT_POACHING if "gunshot" in top_label.lower() else TriggerType.WILDLIFE_ANOMALY
        if top_label.lower() in ("fire", "smoke"):
            trigger = TriggerType.HEAT_FIRE_ANOMALY
        alert = sim.inject_event(
            trigger_type=trigger,
            node_id=req.node_id,
            species_hint=f"{top_label} (Offline ML: {safe_name})",
        )
        return {"predictions": preds, "alert": alert.model_dump(), "state": sim.get_state_snapshot()}

    if STATIC_DIR.exists():
        app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")

    return app


app = create_app()
