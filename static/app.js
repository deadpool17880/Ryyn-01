const DEFAULT_VIEW = { centerLat: 11.505, centerLon: 76.625, zoom: 11.15 };
const ACRES_PER_KM2 = 247.105381;
const REDUCED_MOTION =
  typeof window !== "undefined" &&
  window.matchMedia &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const state = {
  snapshot: null,
  mapContext: null,
  selectedNodeId: "RYYN-02",
  hoveredItem: null,
  autoTimer: null,
  basemapMode: "google_topo",
  tileCache: new Map(),
  terrainImg: null,
  coverageRadiusM: 150,
  pulsePhase: 0,
  view: { ...DEFAULT_VIEW },
  flyAnim: null,
  drag: {
    active: false,
    moved: false,
    startX: 0,
    startY: 0,
    startWx: 0,
    startWy: 0,
  },
  canvasCssW: 880,
  canvasCssH: 540,
  dpr: 1,
  staticDirty: true,
  staticKey: "",
  staticCanvas: document.createElement("canvas"),
  rafScheduled: false,
  pulseRaf: 0,
  domKeys: {},
  searchIndex: [],
  searchMatches: [],
  searchActiveIdx: -1,
};

// ------------------ Web Mercator Math ------------------
function lonToWorldX(lon, z) {
  return ((lon + 180) / 360) * 256 * Math.pow(2, z);
}

function latToWorldY(lat, z) {
  const rad = (lat * Math.PI) / 180;
  return ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * 256 * Math.pow(2, z);
}

function worldXToLon(wx, z) {
  return (wx / (256 * Math.pow(2, z))) * 360 - 180;
}

function worldYToLat(wy, z) {
  const n = Math.PI - (2 * Math.PI * wy) / (256 * Math.pow(2, z));
  return (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
}

function getViewport(width, height) {
  const z = state.view.zoom;
  const cx = lonToWorldX(state.view.centerLon, z);
  const cy = latToWorldY(state.view.centerLat, z);
  return { z, wx0: cx - width / 2, wy0: cy - height / 2, width, height };
}

function projectToCanvas(lat, lon, vp) {
  return {
    x: lonToWorldX(lon, vp.z) - vp.wx0,
    y: latToWorldY(lat, vp.z) - vp.wy0,
  };
}

function canvasToLatLon(px, py, vp) {
  return {
    lat: worldYToLat(vp.wy0 + py, vp.z),
    lon: worldXToLon(vp.wx0 + px, vp.z),
  };
}

function metersToPixels(meters, lat, z) {
  const mPerPx = (156543.03392 * Math.cos((lat * Math.PI) / 180)) / Math.pow(2, z);
  return meters / mPerPx;
}

function getLayerFlags() {
  return {
    reserves: document.getElementById("lyr-reserves")?.checked ?? true,
    water: document.getElementById("lyr-water")?.checked ?? true,
    roads: document.getElementById("lyr-roads")?.checked ?? true,
    hotspots: document.getElementById("lyr-hotspots")?.checked ?? true,
    links: document.getElementById("lyr-links")?.checked ?? true,
    radii: document.getElementById("lyr-radii")?.checked ?? true,
    terrain: document.getElementById("lyr-terrain")?.checked ?? true,
    tiles: document.getElementById("lyr-tiles")?.checked ?? true,
  };
}

// ------------------ Coalesced rAF Scheduler ------------------
function invalidateStaticAndDraw() {
  state.staticDirty = true;
  scheduleDraw();
}

function scheduleDraw() {
  if (state.rafScheduled) return;
  state.rafScheduled = true;
  requestAnimationFrame(() => {
    state.rafScheduled = false;
    renderMap();
  });
}

function flyTo(lat, lon, targetZoom = Math.max(state.view.zoom, 12.1)) {
  if (REDUCED_MOTION) {
    state.view = { centerLat: lat, centerLon: lon, zoom: targetZoom };
    invalidateStaticAndDraw();
    return;
  }
  const startLat = state.view.centerLat;
  const startLon = state.view.centerLon;
  const startZoom = state.view.zoom;
  const t0 = performance.now();
  const dur = 460;
  state.flyAnim = { startLat, startLon, startZoom, lat, lon, targetZoom, t0, dur };

  const step = (now) => {
    if (!state.flyAnim) return;
    const raw = Math.min(1, (now - t0) / dur);
    const ease = 1 - Math.pow(1 - raw, 3);
    state.view.centerLat = startLat + (lat - startLat) * ease;
    state.view.centerLon = startLon + (lon - startLon) * ease;
    state.view.zoom = startZoom + (targetZoom - startZoom) * ease;
    state.staticDirty = true;
    renderMap();
    if (raw < 1) {
      requestAnimationFrame(step);
    } else {
      state.flyAnim = null;
    }
  };
  requestAnimationFrame(step);
}

// ------------------ Tile Loaders (Google Maps, NASA GIBS, Offline Fallback) ------------------
function loadCachedImageTile(cacheKey, url) {
  if (state.tileCache.has(cacheKey)) return state.tileCache.get(cacheKey);
  const img = new Image();
  img.crossOrigin = "anonymous";
  img.onload = () => {
    invalidateStaticAndDraw();
  };
  img.onerror = () => {
    img._failed = true;
  };
  img.src = url;
  state.tileCache.set(cacheKey, img);
  return img;
}

function drawXYZLayer(ctx, vp, sourceKey, tileZ, urlBuilder, alpha = 1) {
  const { width, height } = vp;
  const scaleFactor = Math.pow(2, vp.z - tileZ);
  const tileScreenPx = 256 * scaleFactor;
  const vpTileLeft = vp.wx0 / scaleFactor;
  const vpTileTop = vp.wy0 / scaleFactor;

  const txMin = Math.floor(vpTileLeft / 256);
  const txMax = Math.floor((vpTileLeft + width / scaleFactor) / 256);
  const tyMin = Math.floor(vpTileTop / 256);
  const tyMax = Math.floor((vpTileTop + height / scaleFactor) / 256);

  const maxIdx = Math.pow(2, tileZ);
  let drawn = 0;
  ctx.save();
  ctx.globalAlpha = alpha;
  for (let tx = txMin; tx <= txMax; tx++) {
    if (tx < 0 || tx >= maxIdx) continue;
    for (let ty = tyMin; ty <= tyMax; ty++) {
      if (ty < 0 || ty >= maxIdx) continue;
      const key = `${sourceKey}:${tileZ}/${tx}/${ty}`;
      const img = loadCachedImageTile(key, urlBuilder(tileZ, tx, ty));
      if (img.complete && !img._failed && img.naturalWidth > 1) {
        const dx = (tx * 256 - vpTileLeft) * scaleFactor;
        const dy = (ty * 256 - vpTileTop) * scaleFactor;
        ctx.drawImage(img, dx, dy, tileScreenPx + 0.65, tileScreenPx + 0.65);
        drawn++;
      }
    }
  }
  ctx.restore();
  return drawn;
}

// ------------------ Typography Helpers & Collision Culling ------------------
function drawTextHalo(ctx, text, x, y, fill, stroke = "rgba(7, 11, 10, 0.9)", lineW = 3) {
  ctx.lineWidth = lineW;
  ctx.lineJoin = "round";
  ctx.strokeStyle = stroke;
  ctx.strokeText(text, x, y);
  ctx.fillStyle = fill;
  ctx.fillText(text, x, y);
}

function boxesOverlap(a, b, pad = 6) {
  return !(
    a.x + a.w + pad < b.x ||
    b.x + b.w + pad < a.x ||
    a.y + a.h + pad < b.y ||
    b.y + b.h + pad < a.y
  );
}

function drawPolygonRings(ctx, rings, vp) {
  ctx.beginPath();
  for (const ring of rings) {
    ring.forEach((pt, idx) => {
      const p = projectToCanvas(pt[0], pt[1], vp);
      if (idx === 0) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
    });
    ctx.closePath();
  }
}

function ringCentroid(ring) {
  let sx = 0, sy = 0;
  for (const pt of ring) {
    sx += pt[0];
    sy += pt[1];
  }
  return [sx / Math.max(1, ring.length), sy / Math.max(1, ring.length)];
}

// ------------------ Static Layer Offscreen Renderer ------------------
function renderStaticBasemap(vp, layers) {
  const { width, height } = vp;
  const off = state.staticCanvas;
  const targetW = Math.round(width * state.dpr);
  const targetH = Math.round(height * state.dpr);
  if (off.width !== targetW || off.height !== targetH) {
    off.width = targetW;
    off.height = targetH;
  }
  const ctx = off.getContext("2d");
  ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);

  const isLightTheme = document.documentElement.getAttribute("data-theme") === "light";
  const isGoogleLightBasemap =
    (state.basemapMode === "google_topo" || state.basemapMode === "google_street") &&
    isLightTheme;

  ctx.fillStyle = isGoogleLightBasemap ? "#e5e9e6" : "#08120e";
  ctx.fillRect(0, 0, width, height);

  // 1) Offline DEM shaded relief base (instant fallback or Offline Relief mode)
  const useOfflineBase = state.basemapMode === "offline_relief";
  if (state.terrainImg && state.terrainImg.complete && state.mapContext?.terrain_bounds) {
    const tb = state.mapContext.terrain_bounds;
    const tl = projectToCanvas(tb.lat_north, tb.lon_west, vp);
    const br = projectToCanvas(tb.lat_south, tb.lon_east, vp);
    ctx.save();
    ctx.globalAlpha = useOfflineBase ? 0.96 : 0.45;
    ctx.drawImage(state.terrainImg, tl.x, tl.y, br.x - tl.x, br.y - tl.y);
    ctx.restore();
  }

  // 2) Live Basemap Tiles (Google Topo / Google Street / NASA Worldview) or Offline XYZ fallback
  let liveDrawn = 0;
  const intZ = Math.min(16, Math.max(9, Math.round(vp.z)));
  if (state.basemapMode === "google_topo") {
    liveDrawn = drawXYZLayer(
      ctx,
      vp,
      "gp",
      intZ,
      (z, x, y) => `https://mt${(x + y) & 3}.google.com/vt/lyrs=p&x=${x}&y=${y}&z=${z}`,
      1.0
    );
  } else if (state.basemapMode === "google_street") {
    liveDrawn = drawXYZLayer(
      ctx,
      vp,
      "gm",
      intZ,
      (z, x, y) => `https://mt${(x + y) & 3}.google.com/vt/lyrs=m&x=${x}&y=${y}&z=${z}`,
      1.0
    );
  } else if (state.basemapMode === "nasa_earth") {
    // NASA GIBS VIIRS NOAA-20 True Color + high-res satellite detail on zoom
    liveDrawn = drawXYZLayer(
      ctx,
      vp,
      "gibs_viirs",
      9,
      (z, x, y) =>
        `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/VIIRS_NOAA20_CorrectedReflectance_TrueColor/default/GoogleMapsCompatible_Level9/${z}/${y}/${x}.jpg`,
      0.94
    );
    if (vp.z >= 11.1) {
      liveDrawn += drawXYZLayer(
        ctx,
        vp,
        "gsat",
        intZ,
        (z, x, y) => `https://mt${(x + y) & 3}.google.com/vt/lyrs=y&x=${x}&y=${y}&z=${z}`,
        0.74
      );
    }
  }

  // Subtle dark tint on Google bright tiles only in Dark mode so neon telemetry pops while Google map features remain unmistakable
  if (liveDrawn > 0 && !isLightTheme && (state.basemapMode === "google_topo" || state.basemapMode === "google_street")) {
    ctx.fillStyle = layers.terrain ? "rgba(7, 12, 10, 0.22)" : "rgba(7, 12, 10, 0.12)";
    ctx.fillRect(0, 0, width, height);
  }

  // Fallback local prepared tiles if offline or on offline_relief
  if ((state.basemapMode === "offline_relief" || (layers.tiles && liveDrawn === 0)) && state.mapContext?.tiles_available) {
    const locZ = Math.min(13, Math.max(10, Math.round(vp.z)));
    drawXYZLayer(
      ctx,
      vp,
      "local",
      locZ,
      (z, x, y) => `/tiles/${z}/${x}/${y}.png`,
      layers.terrain ? 0.28 : 0.78
    );
  }

  // Nilgiri Biosphere framing guide
  if (state.snapshot?.bbox) {
    const bb = state.snapshot.bbox;
    const tl = projectToCanvas(bb.lat_north || bb.lat_max, bb.lon_west || bb.lon_min, vp);
    const br = projectToCanvas(bb.lat_south || bb.lat_min, bb.lon_east || bb.lon_max, vp);
    ctx.save();
    ctx.strokeStyle = "rgba(52, 211, 153, 0.28)";
    ctx.lineWidth = 1;
    ctx.setLineDash([5, 5]);
    ctx.strokeRect(tl.x, tl.y, br.x - tl.x, br.y - tl.y);
    ctx.restore();
  }

  const labelStroke = isGoogleLightBasemap ? "rgba(255, 255, 255, 0.92)" : "rgba(7, 11, 10, 0.9)";
  const placedBoxes = [];
  const tryPlace = (x, y, w, h) => {
    const box = { x, y, w, h };
    for (const prev of placedBoxes) {
      if (boxesOverlap(box, prev, 4)) return false;
    }
    placedBoxes.push(box);
    return true;
  };

  // 3) Real OSM Protected Reserves (Mudumalai, Bandipur, Mukurthi, Silent Valley)
  if (layers.reserves && state.mapContext?.reserves?.length) {
    for (const res of state.mapContext.reserves) {
      if (!res.rings?.length) continue;
      ctx.save();
      drawPolygonRings(ctx, res.rings, vp);
      ctx.fillStyle = "rgba(22, 163, 74, 0.12)";
      ctx.fill();
      ctx.strokeStyle = "rgba(74, 222, 128, 0.56)";
      ctx.lineWidth = 1.4;
      ctx.setLineDash([6, 4]);
      ctx.stroke();
      ctx.restore();

      const [clat, clon] = ringCentroid(res.rings[0]);
      const cp = projectToCanvas(clat, clon, vp);
      ctx.font = "600 10px Inter, sans-serif";
      const lbl = res.name.toUpperCase();
      const lw = ctx.measureText(lbl).width;
      if (cp.x > 0 && cp.x < width && cp.y > 0 && cp.y < height && tryPlace(cp.x - lw / 2, cp.y - 8, lw, 13)) {
        drawTextHalo(
          ctx,
          lbl,
          cp.x - lw / 2,
          cp.y,
          isGoogleLightBasemap ? "#14532d" : "rgba(134, 239, 172, 0.85)",
          labelStroke,
          3
        );
      }
    }
  }

  // 4) Real OSM Waterbodies & Rivers (Google Hydrography Blue)
  if (layers.water) {
    for (const wb of state.mapContext?.waterbodies || []) {
      if (!wb.rings?.length) continue;
      ctx.save();
      drawPolygonRings(ctx, wb.rings, vp);
      ctx.fillStyle = "rgba(56, 189, 248, 0.42)";
      ctx.fill();
      ctx.strokeStyle = "#0284c7";
      ctx.lineWidth = 1.1;
      ctx.stroke();
      ctx.restore();

      const [clat, clon] = ringCentroid(wb.rings[0]);
      const cp = projectToCanvas(clat, clon, vp);
      ctx.font = "italic 600 9.5px Inter, sans-serif";
      const lw = ctx.measureText(wb.name).width;
      if (tryPlace(cp.x + 4, cp.y - 6, lw, 12)) {
        drawTextHalo(ctx, wb.name, cp.x + 4, cp.y + 3, isGoogleLightBasemap ? "#0369a1" : "#7dd3fc", labelStroke, 2.5);
      }
    }
    for (const ww of state.mapContext?.waterways || []) {
      for (const line of ww.lines || []) {
        ctx.save();
        ctx.beginPath();
        line.forEach((pt, idx) => {
          const p = projectToCanvas(pt[0], pt[1], vp);
          if (idx === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        });
        ctx.strokeStyle = "rgba(56, 189, 248, 0.62)";
        ctx.lineWidth = vp.z > 12 ? 2.8 : 2.0;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.stroke();
        ctx.restore();
      }
    }
  }

  // 5) OSM Vector Roads + Casing + Google Highway Route Shields (offline_relief or boosted overlays)
  if (layers.roads && state.mapContext) {
    const showVectorRoads = state.basemapMode === "offline_relief" || state.basemapMode === "nasa_earth" || liveDrawn === 0;
    if (showVectorRoads) {
      const roadStyles = {
        trunk: { casing: "rgba(10, 14, 12, 0.88)", fill: "#f59e0b", cw: 4.2, fw: 2.0 },
        primary: { casing: "rgba(10, 14, 12, 0.84)", fill: "#fbbf24", cw: 3.4, fw: 1.6 },
        secondary: { casing: "rgba(10, 14, 12, 0.65)", fill: "rgba(226, 232, 240, 0.72)", cw: 2.3, fw: 1.0 },
        tertiary: { casing: null, fill: "rgba(148, 163, 184, 0.42)", cw: 0, fw: 0.85 },
      };

      const drawPass = (pass) => {
        for (const road of state.mapContext.roads || []) {
          const pts = road.pts || road;
          const hw = road.highway || "secondary";
          const st = roadStyles[hw] || roadStyles.tertiary;
          if (pass === "casing" && !st.casing) continue;

          ctx.beginPath();
          pts.forEach((pt, idx) => {
            const p = projectToCanvas(pt[0], pt[1], vp);
            if (idx === 0) ctx.moveTo(p.x, p.y);
            else ctx.lineTo(p.x, p.y);
          });
          ctx.lineCap = "round";
          ctx.lineJoin = "round";
          ctx.strokeStyle = pass === "casing" ? st.casing : st.fill;
          ctx.lineWidth = pass === "casing" ? st.cw : st.fw;
          ctx.stroke();
        }
      };
      drawPass("casing");
      drawPass("fill");
    }

    // Highway Shields (shown softly across modes whenever route refs exist)
    const placedRefs = new Map();
    for (const road of state.mapContext.roads || []) {
      const ref = road.ref;
      if (!ref || !["trunk", "primary", "secondary"].includes(road.highway)) continue;
      const pts = road.pts || [];
      if (pts.length < 2) continue;
      const mid = pts[Math.floor(pts.length / 2)];
      const mp = projectToCanvas(mid[0], mid[1], vp);
      if (mp.x < 24 || mp.x > width - 48 || mp.y < 24 || mp.y > height - 24) continue;
      const prev = placedRefs.get(ref);
      if (prev && Math.hypot(mp.x - prev.x, mp.y - prev.y) < 160) continue;

      ctx.font = "700 8.5px JetBrains Mono, ui-monospace, monospace";
      const tw = ctx.measureText(ref).width + 10;
      if (!tryPlace(mp.x - tw / 2, mp.y - 7, tw, 15)) continue;
      placedRefs.set(ref, mp);

      ctx.save();
      ctx.fillStyle = road.highway === "trunk" ? "#b45309" : road.highway === "primary" ? "#0f766e" : "#1e293b";
      ctx.strokeStyle = "#f8fafc";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(mp.x - tw / 2, mp.y - 7, tw, 14, 3);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "#ffffff";
      ctx.fillText(ref, mp.x - tw / 2 + 5, mp.y + 3);
      ctx.restore();
    }

    // Peaks (collision-culled)
    ctx.font = "600 9.5px Inter, sans-serif";
    for (const pk of state.mapContext.peaks || []) {
      const p = projectToCanvas(pk.lat, pk.lon, vp);
      if (p.x < -10 || p.x > width + 10 || p.y < -10 || p.y > height + 10) continue;
      const lbl = pk.ele ? `${pk.name} (${pk.ele}m)` : pk.name;
      const lw = ctx.measureText(lbl).width;
      if (!tryPlace(p.x + 6, p.y - 8, lw, 13)) continue;

      ctx.fillStyle = "#fde68a";
      ctx.beginPath();
      ctx.moveTo(p.x, p.y - 4.5);
      ctx.lineTo(p.x - 4, p.y + 3);
      ctx.lineTo(p.x + 4, p.y + 3);
      ctx.closePath();
      ctx.fill();
      drawTextHalo(ctx, lbl, p.x + 6, p.y + 2, isGoogleLightBasemap ? "#78350f" : "#fde68a", labelStroke, 2.5);
    }

    // Settlements (major always prioritized, smaller shown on zoom >= 11.8 with collision culling)
    const priorityNames = ["Masinagudi", "Mudumalai", "Gudalur", "Ooty", "Udhagamandalam", "Coonoor", "Theppakadu", "Bokkapuram", "Pykara", "Kotagiri"];
    const sortedSettlements = [...(state.mapContext.settlements || [])].sort((a, b) => {
      const aPri = ["town", "city"].includes(a.place) || priorityNames.some((k) => a.name.includes(k)) ? 1 : 0;
      const bPri = ["town", "city"].includes(b.place) || priorityNames.some((k) => b.name.includes(k)) ? 1 : 0;
      return bPri - aPri;
    });
    for (const st of sortedSettlements) {
      const major = ["town", "city"].includes(st.place) || priorityNames.some((k) => st.name.includes(k));
      if (!major && vp.z < 11.8) continue;
      const p = projectToCanvas(st.lat, st.lon, vp);
      if (p.x < -20 || p.x > width + 20 || p.y < -20 || p.y > height + 20) continue;
      ctx.font = major ? "700 10.5px Inter, sans-serif" : "500 9.5px Inter, sans-serif";
      const lw = ctx.measureText(st.name).width;
      if (!tryPlace(p.x + 6, p.y - 8, lw, 13)) continue;

      ctx.fillStyle = major ? "#f8fafc" : "#cbd5e1";
      ctx.strokeStyle = "#0b1210";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(p.x, p.y, major ? 3.1 : 2.0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      drawTextHalo(
        ctx,
        st.name,
        p.x + 6,
        p.y + 3,
        isGoogleLightBasemap ? "#0f172a" : (major ? "#f8fafc" : "#cbd5e1"),
        labelStroke,
        2.8
      );
    }
  }
}

function drawMapHud(ctx, vp) {
  const { width, height } = vp;
  const mPerPx = (156543.03392 * Math.cos((state.view.centerLat * Math.PI) / 180)) / Math.pow(2, vp.z);
  const niceSteps = [500, 1000, 2000, 5000, 10000, 20000];
  const barMeters = niceSteps.find((m) => m >= mPerPx * 92 * 0.7) || 5000;
  const barPx = barMeters / mPerPx;
  const label = barMeters >= 1000 ? `${barMeters / 1000} km` : `${barMeters} m`;

  const bx = width - barPx - 60;
  const by = height - 16;
  ctx.fillStyle = "rgba(8, 12, 11, 0.76)";
  ctx.beginPath();
  ctx.roundRect(bx - 8, by - 17, barPx + 16, 24, 6);
  ctx.fill();
  ctx.strokeStyle = "#e6efe9";
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(bx, by - 4);
  ctx.lineTo(bx, by);
  ctx.lineTo(bx + barPx, by);
  ctx.lineTo(bx + barPx, by - 4);
  ctx.stroke();
  ctx.fillStyle = "#e6efe9";
  ctx.font = "700 9.5px JetBrains Mono, ui-monospace, monospace";
  ctx.fillText(label, bx + barPx / 2 - ctx.measureText(label).width / 2, by - 5);

  const nx = width - 26;
  const ny = height - 24;
  ctx.fillStyle = "rgba(8, 12, 11, 0.8)";
  ctx.strokeStyle = "rgba(255,255,255,0.16)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(nx, ny, 14, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = "#34d399";
  ctx.beginPath();
  ctx.moveTo(nx, ny - 9);
  ctx.lineTo(nx - 3.5, ny + 3);
  ctx.lineTo(nx, ny);
  ctx.lineTo(nx + 3.5, ny + 3);
  ctx.closePath();
  ctx.fill();
}

// ------------------ Fast Dynamic Composite Render ------------------
function renderMap() {
  const canvas = document.getElementById("nilgiris-map");
  if (!canvas || !state.snapshot) return;

  const width = state.canvasCssW;
  const height = state.canvasCssH;
  const targetW = Math.round(width * state.dpr);
  const targetH = Math.round(height * state.dpr);
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }

  const ctx = canvas.getContext("2d");
  const vp = getViewport(width, height);
  const layers = getLayerFlags();

  const sKey = `${width}x${height}@${state.dpr}:${state.view.centerLat.toFixed(6)},${state.view.centerLon.toFixed(6)},${state.view.zoom.toFixed(3)}:${state.basemapMode}:${JSON.stringify(layers)}:${Boolean(state.terrainImg?.complete)}`;
  if (state.staticDirty || sKey !== state.staticKey) {
    renderStaticBasemap(vp, layers);
    state.staticDirty = false;
    state.staticKey = sKey;
  }

  ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(state.staticCanvas, 0, 0, width, height);

  // 1) NASA FIRMS 375m VIIRS Pixels + Macro↔Micro Correlation Links
  if (layers.hotspots && state.snapshot.correlation?.correlations) {
    for (const corr of state.snapshot.correlation.correlations) {
      const hp = projectToCanvas(corr.latitude, corr.longitude, vp);
      corr._canvasX = hp.x;
      corr._canvasY = hp.y;

      const pod = state.snapshot.nodes.find((n) => n.node_id === corr.nearest_node_id);
      if (pod) {
        const pp = projectToCanvas(pod.lat, pod.lon, vp);
        ctx.save();
        ctx.strokeStyle =
          corr.status === "CONFIRMED_CORRELATION" ? "rgba(239, 68, 68, 0.85)" : "rgba(251, 146, 60, 0.55)";
        ctx.lineWidth = corr.status === "CONFIRMED_CORRELATION" ? 2.0 : 1.2;
        if (corr.status !== "CONFIRMED_CORRELATION") ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(hp.x, hp.y);
        ctx.lineTo(pp.x, pp.y);
        ctx.stroke();
        ctx.restore();
      }

      // Authentic NASA VIIRS 375m ground footprint box (min 9px visible at regional zoom, true metric >= 375m zoomed in)
      const pixPx = Math.max(9, metersToPixels(375, corr.latitude, vp.z));
      const confirmed = corr.status === "CONFIRMED_CORRELATION";
      ctx.save();
      ctx.translate(hp.x, hp.y);
      ctx.fillStyle = confirmed ? "rgba(239, 68, 68, 0.28)" : "rgba(251, 146, 60, 0.22)";
      ctx.strokeStyle = confirmed ? "#ef4444" : "#fb923c";
      ctx.lineWidth = 1.4;
      ctx.fillRect(-pixPx / 2, -pixPx / 2, pixPx, pixPx);
      ctx.strokeRect(-pixPx / 2, -pixPx / 2, pixPx, pixPx);
      // Hot thermal core diamond
      ctx.rotate(Math.PI / 4);
      ctx.fillStyle = corr.bright_ti4 >= 345 ? "#fef08a" : "#fb923c";
      ctx.fillRect(-3.2, -3.2, 6.4, 6.4);
      ctx.restore();

      ctx.font = "700 8.5px JetBrains Mono, ui-monospace, monospace";
      drawTextHalo(ctx, `${corr.hotspot_id} · ${corr.frp}MW`, hp.x + pixPx / 2 + 5, hp.y - 3, "#fed7aa");
    }
  }

  // 2) LoRa Mesh Links
  const gateways = state.snapshot.nodes.filter((n) => n.is_gateway);
  if (layers.links) {
    for (const node of state.snapshot.nodes) {
      if (node.is_gateway || node.power_state === "OFFLINE") continue;
      let bestGw = gateways[0];
      let bestD = Infinity;
      for (const gw of gateways) {
        const d = Math.hypot(node.lat - gw.lat, node.lon - gw.lon);
        if (d < bestD) { bestD = d; bestGw = gw; }
      }
      if (bestGw) {
        const p1 = projectToCanvas(node.lat, node.lon, vp);
        const p2 = projectToCanvas(bestGw.lat, bestGw.lon, vp);
        ctx.strokeStyle = "rgba(56, 189, 248, 0.36)";
        ctx.lineWidth = 1.2;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(p1.x, p1.y);
        ctx.lineTo(p2.x, p2.y);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }
  }

  // 3) TDOA Acoustic Rays & Target Reticle
  const tdoaAlert = (state.snapshot.alerts || []).find((a) => a.triangulated_coords);
  if (tdoaAlert) {
    const tp = projectToCanvas(tdoaAlert.triangulated_coords[0], tdoaAlert.triangulated_coords[1], vp);
    for (const nid of tdoaAlert.metadata?.tdoa_nodes || []) {
      const pn = state.snapshot.nodes.find((n) => n.node_id === nid);
      if (!pn) continue;
      const np = projectToCanvas(pn.lat, pn.lon, vp);
      ctx.strokeStyle = "rgba(239, 68, 68, 0.7)";
      ctx.lineWidth = 1.4;
      ctx.setLineDash([5, 3]);
      ctx.beginPath();
      ctx.moveTo(np.x, np.y);
      ctx.lineTo(tp.x, tp.y);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.strokeStyle = "#ef4444";
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.arc(tp.x, tp.y, 13, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(tp.x - 18, tp.y); ctx.lineTo(tp.x + 18, tp.y);
    ctx.moveTo(tp.x, tp.y - 18); ctx.lineTo(tp.x, tp.y + 18);
    ctx.stroke();
    ctx.font = "700 9.5px JetBrains Mono, ui-monospace, monospace";
    drawTextHalo(
      ctx,
      `TDOA ${tdoaAlert.triangulated_coords[0].toFixed(3)}, ${tdoaAlert.triangulated_coords[1].toFixed(3)}`,
      tp.x + 16,
      tp.y - 4,
      "#fecaca"
    );
  }

  // 4) Fog Visibility Veil
  const vis = state.snapshot.environment.visibility_m;
  if (vis < 320) {
    const mistAlpha = Math.min(0.4, ((320 - vis) / 320) * 0.4);
    ctx.fillStyle = `rgba(210, 224, 226, ${mistAlpha})`;
    ctx.fillRect(0, 0, width, height);
  }

  // 5) RYYN-1 Pods & LoRa Gateways
  const colorByState = {
    DEEP_SLEEP_MEMS: "#34d399",
    MEMS_TRIGGER_VERIFY: "#f59e0b",
    ACTIVE_AI_INFERENCE: "#f59e0b",
    TAMPER_LOCKDOWN: "#c084fc",
    ECO_MEMS_ONLY: "#38bdf8",
    OFFLINE: "#6b7280",
  };

  for (const node of state.snapshot.nodes) {
    const p = projectToCanvas(node.lat, node.lon, vp);
    node._canvasX = p.x;
    node._canvasY = p.y;
    const isSelected = node.node_id === state.selectedNodeId;
    const isHovered = state.hoveredItem?.id === node.node_id;
    const color = node.is_gateway ? "#38bdf8" : colorByState[node.power_state] || "#34d399";

    if (layers.radii && !node.is_gateway && node.power_state !== "OFFLINE") {
      const rPx = Math.max(11, metersToPixels(state.coverageRadiusM * 2.0, node.lat, vp.z));
      ctx.fillStyle =
        node.power_state === "ACTIVE_AI_INFERENCE" ? "rgba(245, 158, 11, 0.14)" : "rgba(16, 185, 129, 0.08)";
      ctx.strokeStyle =
        node.power_state === "ACTIVE_AI_INFERENCE" ? "rgba(245, 158, 11, 0.45)" : "rgba(52, 211, 153, 0.25)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(p.x, p.y, rPx, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    if (node.power_state === "ACTIVE_AI_INFERENCE" || node.power_state === "TAMPER_LOCKDOWN") {
      const phase = state.pulsePhase % 1;
      const pulseR = 11 + phase * 18;
      const pulseA = 1.0 - phase;
      ctx.strokeStyle =
        node.power_state === "TAMPER_LOCKDOWN" ? `rgba(192,132,252,${pulseA})` : `rgba(245,158,11,${pulseA})`;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(p.x, p.y, pulseR, 0, Math.PI * 2);
      ctx.stroke();
    }

    if (isSelected || isHovered) {
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = isSelected ? 2.2 : 1.5;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 10, 0, Math.PI * 2);
      ctx.stroke();
    }

    ctx.fillStyle = color;
    ctx.strokeStyle = "#070b0a";
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    if (node.is_gateway) {
      ctx.rect(p.x - 5.5, p.y - 5.5, 11, 11);
    } else {
      ctx.arc(p.x, p.y, 6, 0, Math.PI * 2);
    }
    ctx.fill();
    ctx.stroke();

    ctx.font = "700 9.5px JetBrains Mono, ui-monospace, monospace";
    const podOffsets = {
      "RYYN-01": [-54, -9],
      "RYYN-02": [-54, 12],
      "RYYN-03": [10, -8],
      "RYYN-04": [10, 4],
      "RYYN-05": [10, 14],
    };
    const [ox, oy] = podOffsets[node.node_id] || [10, 3];
    drawTextHalo(ctx, node.node_id, p.x + ox, p.y + oy, "#f1f5f9");
  }

  drawMapHud(ctx, vp);
}

function updatePulseAnimationState() {
  if (REDUCED_MOTION || !state.snapshot) {
    if (state.pulseRaf) cancelAnimationFrame(state.pulseRaf);
    state.pulseRaf = 0;
    return;
  }
  const hasPulse = state.snapshot.nodes.some(
    (n) => n.power_state === "ACTIVE_AI_INFERENCE" || n.power_state === "TAMPER_LOCKDOWN"
  );
  const meshVisible = document.getElementById("tab-mesh")?.classList.contains("active");
  if (hasPulse && meshVisible && !state.pulseRaf) {
    let last = performance.now();
    const tick = (now) => {
      if (!state.snapshot) { state.pulseRaf = 0; return; }
      const active =
        document.getElementById("tab-mesh")?.classList.contains("active") &&
        state.snapshot.nodes.some(
          (n) => n.power_state === "ACTIVE_AI_INFERENCE" || n.power_state === "TAMPER_LOCKDOWN"
        );
      if (!active) { state.pulseRaf = 0; return; }
      const dt = Math.min(0.08, (now - last) / 1000);
      last = now;
      state.pulsePhase = (state.pulsePhase + dt * 0.95) % 1;
      renderMap();
      state.pulseRaf = requestAnimationFrame(tick);
    };
    state.pulseRaf = requestAnimationFrame(tick);
  }
}

// ------------------ Search Index & Search Expand ------------------
function rebuildSearchIndex() {
  const items = [];
  if (state.snapshot) {
    for (const n of state.snapshot.nodes) {
      items.push({
        id: n.node_id,
        label: `${n.node_id} · ${n.name}`,
        kind: n.is_gateway ? "GATEWAY" : "RYYN POD",
        lat: n.lat,
        lon: n.lon,
        zoom: 12.6,
        nodeId: n.node_id,
      });
    }
    for (const c of state.snapshot.correlation?.correlations || []) {
      items.push({
        id: c.hotspot_id,
        label: `${c.hotspot_id} (${c.frp} MW · ${c.status.split("_")[0]})`,
        kind: "FIRMS 375m",
        lat: c.latitude,
        lon: c.longitude,
        zoom: 12.5,
      });
    }
  }
  if (state.mapContext) {
    for (const r of state.mapContext.reserves || []) {
      if (r.rings?.[0]) {
        const [lat, lon] = ringCentroid(r.rings[0]);
        items.push({ id: r.id, label: r.name, kind: "RESERVE", lat, lon, zoom: 11.4 });
      }
    }
    for (const w of state.mapContext.waterbodies || []) {
      if (w.rings?.[0]) {
        const [lat, lon] = ringCentroid(w.rings[0]);
        items.push({ id: w.id, label: w.name, kind: "RESERVOIR", lat, lon, zoom: 12.8 });
      }
    }
    for (const pk of state.mapContext.peaks || []) {
      items.push({
        id: `pk:${pk.name}`,
        label: pk.ele ? `${pk.name} (${pk.ele}m)` : pk.name,
        kind: "PEAK",
        lat: pk.lat,
        lon: pk.lon,
        zoom: 12.7,
      });
    }
    for (const st of state.mapContext.settlements || []) {
      items.push({
        id: `st:${st.name}`,
        label: st.name,
        kind: (st.place || "town").toUpperCase(),
        lat: st.lat,
        lon: st.lon,
        zoom: 12.5,
      });
    }
  }
  state.searchIndex = items;
}

function setupSearchExpand() {
  const wrap = document.getElementById("map-search-wrap");
  const toggleBtn = document.getElementById("btn-search-toggle");
  const input = document.getElementById("map-search-input");
  const clearBtn = document.getElementById("btn-search-clear");
  const resultsEl = document.getElementById("map-search-results");

  const openSearch = () => {
    wrap.classList.add("expanded");
    toggleBtn.setAttribute("aria-expanded", "true");
    input.focus();
    updateSearchResults();
  };

  const closeSearch = () => {
    wrap.classList.remove("expanded");
    toggleBtn.setAttribute("aria-expanded", "false");
    resultsEl.classList.add("hidden");
    state.searchActiveIdx = -1;
  };

  const selectResult = (item) => {
    if (!item) return;
    if (item.nodeId) {
      state.selectedNodeId = item.nodeId;
      renderAll();
    }
    flyTo(item.lat, item.lon, item.zoom || 12.4);
    input.value = "";
    clearBtn.classList.add("hidden");
    closeSearch();
  };

  const updateSearchResults = () => {
    const q = input.value.trim();
    clearBtn.classList.toggle("hidden", !q);

    // Check direct "lat, lon" coordinate jump
    const coordMatch = q.match(/^(-?\d+(?:\.\d+)?)\s*[,;\s]\s*(-?\d+(?:\.\d+)?)$/);
    let matches = [];
    if (coordMatch) {
      const lat = Number(coordMatch[1]);
      const lon = Number(coordMatch[2]);
      if (lat >= -85 && lat <= 85 && lon >= -180 && lon <= 180) {
        matches = [{ label: `Fly to ${lat.toFixed(4)}°N, ${lon.toFixed(4)}°E`, kind: "COORDS", lat, lon, zoom: 12.6 }];
      }
    } else if (!q) {
      matches = state.searchIndex.slice(0, 8);
    } else {
      const ql = q.toLowerCase();
      matches = state.searchIndex.filter((it) => it.label.toLowerCase().includes(ql) || it.kind.toLowerCase().includes(ql)).slice(0, 8);
    }

    state.searchMatches = matches;
    state.searchActiveIdx = matches.length ? 0 : -1;
    if (!matches.length) {
      resultsEl.innerHTML = `<div class="search-item"><span class="muted">No matching Nilgiri feature</span></div>`;
    } else {
      resultsEl.innerHTML = matches
        .map(
          (m, idx) => `
          <button class="search-item ${idx === 0 ? "active" : ""}" data-sidx="${idx}" type="button" role="option">
            <span>${m.label}</span>
            <span class="search-item-kind">${m.kind}</span>
          </button>`
        )
        .join("");
      resultsEl.querySelectorAll("[data-sidx]").forEach((el) => {
        el.onclick = () => selectResult(matches[Number(el.dataset.sidx)]);
      });
    }
    resultsEl.classList.remove("hidden");
  };

  toggleBtn.onclick = () => {
    if (wrap.classList.contains("expanded")) closeSearch();
    else openSearch();
  };
  clearBtn.onclick = () => {
    input.value = "";
    updateSearchResults();
    input.focus();
  };
  input.addEventListener("input", updateSearchResults);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      closeSearch();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      if (state.searchMatches.length) {
        state.searchActiveIdx = (state.searchActiveIdx + 1) % state.searchMatches.length;
        resultsEl.querySelectorAll("[data-sidx]").forEach((el, i) => el.classList.toggle("active", i === state.searchActiveIdx));
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (state.searchMatches.length) {
        state.searchActiveIdx = (state.searchActiveIdx - 1 + state.searchMatches.length) % state.searchMatches.length;
        resultsEl.querySelectorAll("[data-sidx]").forEach((el, i) => el.classList.toggle("active", i === state.searchActiveIdx));
      }
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (state.searchActiveIdx >= 0) selectResult(state.searchMatches[state.searchActiveIdx]);
    }
  });

  document.addEventListener("click", (e) => {
    if (!wrap.contains(e.target) && wrap.classList.contains("expanded")) {
      closeSearch();
    }
  });
  window.addEventListener("keydown", (e) => {
    if (e.key === "/" && !["INPUT", "SELECT", "TEXTAREA"].includes(document.activeElement?.tagName || "")) {
      e.preventDefault();
      document.querySelector('.tab-btn[data-tab="mesh"]')?.click();
      openSearch();
    }
  });
}

// ------------------ 9 Motion & Micro-Interaction Controllers ------------------
function positionPillIndicator(containerSel, activeBtnSel, indicatorSel) {
  const container = document.querySelector(containerSel);
  const active = container?.querySelector(activeBtnSel);
  const pill = container?.querySelector(indicatorSel);
  if (!container || !active || !pill) return;
  pill.style.width = `${active.offsetWidth}px`;
  pill.style.transform = `translateX(${active.offsetLeft}px)`;
}

function setupOriginMenu(triggerId, menuId) {
  const trigger = document.getElementById(triggerId);
  const menu = document.getElementById(menuId);
  if (!trigger || !menu) return;

  const setOrigin = () => {
    const tRect = trigger.getBoundingClientRect();
    const mRect = menu.getBoundingClientRect();
    const ox = tRect.left + tRect.width / 2 - mRect.left;
    const oy = tRect.top + tRect.height / 2 - mRect.top;
    menu.style.transformOrigin = `${ox}px ${oy}px`;
  };

  trigger.addEventListener("click", (e) => {
    e.stopPropagation();
    const open = menu.classList.toggle("is-open");
    trigger.setAttribute("aria-expanded", String(open));
    if (open) setOrigin();
  });

  document.addEventListener("click", (e) => {
    if (menu.classList.contains("is-open") && !menu.contains(e.target) && e.target !== trigger) {
      menu.classList.remove("is-open");
      trigger.setAttribute("aria-expanded", "false");
    }
  });
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && menu.classList.contains("is-open")) {
      menu.classList.remove("is-open");
      trigger.setAttribute("aria-expanded", "false");
    }
  });
}

function setupMagneticButtons() {
  if (REDUCED_MOTION) return;
  document.querySelectorAll(".magnetic-btn").forEach((btn) => {
    btn.addEventListener("pointermove", (e) => {
      const r = btn.getBoundingClientRect();
      const dx = ((e.clientX - (r.left + r.width / 2)) / Math.max(1, r.width / 2)) * 6;
      const dy = ((e.clientY - (r.top + r.height / 2)) / Math.max(1, r.height / 2)) * 4;
      btn.style.transform = `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0) scale(1.02)`;
    });
    btn.addEventListener("pointerleave", () => {
      btn.style.transform = "";
    });
  });
}

function setupVelocityTiltCards() {
  if (REDUCED_MOTION) return;
  document.querySelectorAll(".velocity-tilt").forEach((card) => {
    let lastX = 0, lastT = 0, rx = 0, ry = 0, trx = 0, tryy = 0, scale = 1, tScale = 1, raf = 0;
    const animate = () => {
      rx += (trx - rx) * 0.22;
      ry += (tryy - ry) * 0.22;
      scale += (tScale - scale) * 0.22;
      card.style.transform = `perspective(760px) scale(${scale.toFixed(4)}) rotateX(${rx.toFixed(2)}deg) rotateY(${ry.toFixed(2)}deg)`;
      if (Math.abs(rx - trx) > 0.05 || Math.abs(ry - tryy) > 0.05 || Math.abs(scale - tScale) > 0.002) {
        raf = requestAnimationFrame(animate);
      } else {
        raf = 0;
        if (trx === 0 && tryy === 0) card.style.transform = "";
      }
    };
    card.addEventListener("pointermove", (e) => {
      const r = card.getBoundingClientRect();
      const nx = (e.clientX - r.left) / Math.max(1, r.width) - 0.5;
      const ny = (e.clientY - r.top) / Math.max(1, r.height) - 0.5;
      const now = performance.now();
      const vx = lastT ? Math.max(-1.8, Math.min(1.8, (e.clientX - lastX) / Math.max(8, now - lastT))) : 0;
      lastX = e.clientX;
      lastT = now;
      trx = -ny * 7.2;
      tryy = nx * 7.8 + vx * 2.8;
      tScale = 1.014;
      card.style.setProperty("--tilt-mx", `${((nx + 0.5) * 100).toFixed(1)}%`);
      card.style.setProperty("--tilt-my", `${((ny + 0.5) * 100).toFixed(1)}%`);
      if (!raf) raf = requestAnimationFrame(animate);
    });
    card.addEventListener("pointerleave", () => {
      lastT = 0;
      trx = 0;
      tryy = 0;
      tScale = 1;
      if (!raf) raf = requestAnimationFrame(animate);
    });
  });
}

function attachHoldConfirm(btn, onConfirm) {
  if (!btn) return;
  const holdMs = Number(btn.dataset.holdMs || 620);
  const labelEl = btn.querySelector(".btn-label");
  const defaultLabel = labelEl?.textContent || btn.textContent;
  let raf = 0;
  let start = 0;
  let confirmed = false;
  let wasHolding = false;

  const cancelHold = (showShortTapHint = false) => {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    const elapsed = performance.now() - start;
    btn.classList.remove("is-holding");
    btn.style.setProperty("--hold-progress", "0");
    if (!confirmed && labelEl) {
      if (showShortTapHint && wasHolding && elapsed > 20 && elapsed < holdMs) {
        btn.classList.remove("hold-nudge");
        void btn.offsetWidth;
        btn.classList.add("hold-nudge");
        labelEl.textContent = "Hold 0.6s ↓";
        setTimeout(() => {
          btn.classList.remove("hold-nudge");
          if (labelEl && !btn.classList.contains("is-holding")) labelEl.textContent = defaultLabel;
        }, 700);
      } else {
        labelEl.textContent = defaultLabel;
      }
    }
    wasHolding = false;
  };

  const beginHold = (e) => {
    if (e.button && e.button !== 0) return;
    if (btn.disabled) return;
    confirmed = false;
    wasHolding = true;
    start = performance.now();
    btn.classList.add("is-holding");
    if (labelEl) labelEl.textContent = "Holding…";

    const step = (now) => {
      const p = Math.min(1, (now - start) / holdMs);
      btn.style.setProperty("--hold-progress", p.toFixed(3));
      if (p >= 1) {
        confirmed = true;
        cancelHold(false);
        if (labelEl) labelEl.textContent = "Confirmed ✓";
        Promise.resolve(onConfirm()).finally(() => {
          setTimeout(() => {
            if (labelEl) labelEl.textContent = defaultLabel;
          }, 900);
        });
      } else {
        raf = requestAnimationFrame(step);
      }
    };
    raf = requestAnimationFrame(step);
  };

  btn.addEventListener("pointerdown", beginHold);
  btn.addEventListener("pointerup", () => cancelHold(true));
  btn.addEventListener("pointerleave", () => cancelHold(false));
  btn.addEventListener("pointercancel", () => cancelHold(false));
  btn.addEventListener("keydown", (e) => {
    if ((e.key === "Enter" || e.key === " ") && !e.repeat) {
      e.preventDefault();
      beginHold(e);
    }
  });
  btn.addEventListener("keyup", (e) => {
    if (e.key === "Enter" || e.key === " ") cancelHold(true);
  });
}

async function runWithButtonProgress(btn, busyLabel, doneLabel, task) {
  if (!btn) return task();
  const labelEl = btn.querySelector(".btn-label");
  const orig = labelEl ? labelEl.textContent : btn.textContent;
  const startedAt = performance.now();
  btn.disabled = true;
  btn.classList.add("is-busy");
  if (labelEl) labelEl.textContent = busyLabel;
  try {
    const out = await task();
    const waitMore = Math.max(0, 280 - (performance.now() - startedAt));
    if (waitMore > 0) await new Promise((r) => setTimeout(r, waitMore));
    btn.classList.remove("is-busy");
    btn.classList.add("is-done");
    if (labelEl) labelEl.textContent = doneLabel;
    setTimeout(() => {
      btn.classList.remove("is-done");
      if (labelEl) labelEl.textContent = orig;
    }, 900);
    return out;
  } catch (err) {
    btn.classList.remove("is-busy");
    if (labelEl) labelEl.textContent = orig;
    throw err;
  } finally {
    btn.disabled = false;
  }
}

// ------------------ Differential DOM State Rendering ------------------
function formatHour(h) {
  const hr = Math.floor(h) % 24;
  const mn = Math.round((h - Math.floor(h)) * 60);
  return `${String(hr).padStart(2, "0")}:${String(mn).padStart(2, "0")} IST`;
}

function setHtmlIfChanged(key, elId, html) {
  if (state.domKeys[key] === html) return false;
  state.domKeys[key] = html;
  const el = document.getElementById(elId);
  if (el) el.innerHTML = html;
  return true;
}

function renderAll() {
  const s = state.snapshot;
  if (!s) return;

  const pill = document.getElementById("mode-pill");
  pill.textContent = s.modality_weights.mode;
  pill.className =
    "pill " +
    (s.modality_weights.mode.includes("FOG")
      ? "pill-fog"
      : s.modality_weights.mode.includes("MIST")
      ? "pill-mist"
      : "pill-clear");

  document.getElementById("sim-clock").textContent = `Tick ${s.tick} · ${formatHour(s.environment.hour_of_day)}`;
  document.getElementById("kpi-online").textContent = `${s.fleet_summary.online_pods} / ${s.fleet_summary.total_pods}`;
  document.getElementById("kpi-sleeping").textContent = `${s.fleet_summary.sleeping_pods} in MEMS Deep Sleep (${s.hardware_profile.mems_baseline_mw} mW)`;
  document.getElementById("kpi-battery").textContent = `${s.fleet_summary.avg_battery_pct}%`;
  const lastPt = s.power_history[s.power_history.length - 1] || { avg_solar_mw: 0, avg_draw_mw: 0 };
  document.getElementById("kpi-solar").textContent = `Battery-first · Trickle solar +${lastPt.avg_solar_mw} / -${lastPt.avg_draw_mw} mW`;
  document.getElementById("kpi-wakes").textContent = String(s.fleet_summary.total_wakes);
  document.getElementById("kpi-plugins").textContent = String((s.plugins || []).length);

  const select = document.getElementById("target-node-select");
  const pods = s.nodes.filter((n) => !n.is_gateway);
  if (select.options.length !== pods.length) {
    select.innerHTML = pods.map((n) => `<option value="${n.node_id}">${n.node_id} — ${n.name}</option>`).join("");
  }
  select.value = state.selectedNodeId;

  const pipeHtml = (s.last_mems_pipeline || []).map((st) => `<li>${st}</li>`).join("");
  setHtmlIfChanged("pipeline", "pipeline-steps", pipeHtml);

  const sel = s.nodes.find((n) => n.node_id === state.selectedNodeId) || pods[0];
  if (sel) {
    document.getElementById("btn-reset-tamper").classList.toggle("hidden", sel.sensors.anti_tamper_lock !== "breached");
    const offlineBtn = document.getElementById("btn-toggle-offline");
    offlineBtn.classList.toggle("hidden", sel.is_gateway);
    offlineBtn.textContent = sel.power_state === "OFFLINE" ? "Restore Pod Online" : "Simulate Pod Offline";
    const inspHtml = `
      <div class="insp-item"><span>Pod / Elevation</span><strong>${sel.node_id} (${sel.altitude_m}m)</strong></div>
      <div class="insp-item"><span>${sel.coverage_angle_deg}° Mount / Canopy</span><strong>${sel.mount_type} (${sel.canopy_height_ft}ft · ${sel.canopy_occlusion_pct}% shade)</strong></div>
      <div class="insp-item"><span>Power State</span><strong>${sel.power_state}</strong></div>
      <div class="insp-item"><span>Battery-First / Trickle Solar</span><strong>${sel.battery_pct}% (+${sel.solar_harvest_mw} / -${sel.power_draw_mw} mW)</strong></div>
      <div class="insp-item"><span>Optical / Thermal</span><strong>${sel.sensors.optical_camera} / ${sel.sensors.thermal_camera}</strong></div>
      <div class="insp-item"><span>GPS 1-PPS / Lock</span><strong>${sel.sensors.gps_1pps_sync} / ${sel.sensors.anti_tamper_lock}</strong></div>
    `;
    setHtmlIfChanged("inspector", "node-inspector", inspHtml);
  }

  document.getElementById("alert-count").textContent = `${s.alerts.length} alerts`;
  const alertsHtml = s.alerts.length
    ? s.alerts
        .map(
          (a) => `
        <div class="alert-item ${a.severity}">
          <div class="alert-meta">
            <span>${a.node_id} · ${a.trigger_type}</span>
            <strong>Conf ${(a.fused_confidence * 100).toFixed(0)}%</strong>
          </div>
          <strong>${a.title}</strong>
          <p class="muted">${a.summary}</p>
        </div>`
        )
        .join("")
    : `<p class="muted">No events injected yet. Trigger any event or replay the Nilgiri sequence below the map.</p>`;
  setHtmlIfChanged("alerts", "alert-feed", alertsHtml);

  const hsStatus = s.hotspot_source_status || {};
  const keyTag = hsStatus.firms_key_configured ? "FIRMS_MAP_KEY ready" : "Zero-Key Offline Mode";
  document.getElementById("firms-source-badge").textContent = `${hsStatus.source_mode || "LOCAL_CSV_OFFLINE"} · ${keyTag}`;

  const subAlerts = s.correlation?.subcanopy_early_alerts || [];
  const subBanner = document.getElementById("subcanopy-banner");
  if (subAlerts.length) {
    subBanner.classList.remove("hidden");
    subBanner.innerHTML =
      `<strong>Sub-Canopy Micro Advantage (${subAlerts.length}):</strong> ` +
      subAlerts
        .map((sa) => `${sa.node_id} (${sa.node_name}) detected ground heat/VOC before satellite FIRMS pixel threshold.`)
        .join(" ");
  } else {
    subBanner.classList.add("hidden");
  }

  const corrHtml = (s.correlation?.correlations || [])
    .map(
      (c) => `
    <tr>
      <td><strong>${c.hotspot_id}</strong></td>
      <td>${c.latitude.toFixed(4)}°N, ${c.longitude.toFixed(4)}°E</td>
      <td>${c.bright_ti4.toFixed(1)} K</td>
      <td>${c.frp.toFixed(1)} MW</td>
      <td>${c.confidence}</td>
      <td>${c.nearest_node_id} (${c.distance_km} km)</td>
      <td>
        <span class="state-tag ${c.status === "CONFIRMED_CORRELATION" ? "state-ACTIVE_AI_INFERENCE" : "state-ECO_MEMS_ONLY"}">${c.status}</span>
        <div class="muted">${c.note}</div>
      </td>
    </tr>`
    )
    .join("");
  setHtmlIfChanged("corr", "correlation-table-body", corrHtml);

  const nodesHtml = s.nodes
    .map(
      (n) => `
    <tr class="${n.node_id === state.selectedNodeId ? "selected" : ""}" data-node="${n.node_id}">
      <td><strong>${n.node_id}</strong></td>
      <td>${n.name}<br><span class="muted">${n.zone}</span></td>
      <td>${n.mount_type} (${n.coverage_angle_deg}°)</td>
      <td>${n.canopy_occlusion_pct}% (${n.canopy_height_ft}ft)</td>
      <td><span class="state-tag state-${n.power_state}">${n.power_state}</span></td>
      <td>${n.battery_pct}%</td>
      <td>+${n.solar_harvest_mw} / -${n.power_draw_mw} mW</td>
      <td>Opt: ${n.sensors.optical_camera} · Lock: ${n.sensors.anti_tamper_lock}</td>
      <td>${n.wake_count}</td>
    </tr>`
    )
    .join("");
  if (setHtmlIfChanged("nodes", "nodes-table-body", nodesHtml)) {
    document.querySelectorAll("#nodes-table-body tr").forEach((tr) => {
      tr.onclick = () => {
        state.selectedNodeId = tr.dataset.node;
        const found = s.nodes.find((nd) => nd.node_id === tr.dataset.node);
        if (found) flyTo(found.lat, found.lon, Math.max(state.view.zoom, 11.9));
        renderAll();
      };
    });
  }

  const mw = s.modality_weights;
  document.getElementById("fusion-mode-badge").textContent = mw.mode;
  document.getElementById("fusion-rationale").textContent = mw.rationale;
  const bars = [
    { label: "Optical Vision (CV)", val: mw.vision_cv, color: "#38bdf8" },
    { label: "Acoustic MEMS + ML", val: mw.acoustic_ml, color: "#34d399" },
    { label: "Bioacoustic Dead-Zone", val: mw.deadzone_index, color: "#c084fc" },
    { label: "Thermal IR Anomaly", val: mw.thermal_ir, color: "#f59e0b" },
  ];
  const weightsHtml = bars
    .map(
      (b) => `
    <div class="weight-row">
      <div style="display:flex;justify-content:space-between;"><span>${b.label}</span><strong>${(b.val * 100).toFixed(1)}%</strong></div>
      <div class="weight-track"><div class="weight-fill" style="width:${b.val * 100}%;background:${b.color};"></div></div>
    </div>`
    )
    .join("");
  setHtmlIfChanged("weights", "weight-bars", weightsHtml);

  syncEnvControls(s.environment);
  if (s.fusion_rules) syncRuleControls(s.fusion_rules);
  renderPowerChart(s.power_history);

  const pluginsHtml = (s.plugins || [])
    .map(
      (p) => `
    <div class="plugin-item">
      <div class="slot-head"><strong>${p.name}</strong><span class="badge">${p.plugin_id} v${p.version}</span></div>
      <p class="muted">${p.description}</p>
      <p class="muted">Hooks: ${p.subscribed_hooks.map((h) => `<code>${h}</code>`).join(" ")}</p>
    </div>`
    )
    .join("");
  setHtmlIfChanged("plugins", "plugin-list", pluginsHtml);

  const traceHtml = (s.hook_trace || []).length
    ? s.hook_trace
        .map(
          (rec) => `
        <div class="trace-item">
          <div class="alert-meta"><span><code>${rec.hook_name}</code> → ${rec.plugin_id}</span><span>${rec.latency_ms} ms (${rec.status})</span></div>
          <pre style="margin:4px 0 0;font-size:0.72rem;color:#cbd5e1;white-space:pre-wrap;">${JSON.stringify(rec.output || rec.error || {}, null, 2)}</pre>
        </div>`
        )
        .join("")
    : `<p class="muted">Inject a fire, wildlife, or tamper trigger to inspect live EventBus hook payloads.</p>`;
  setHtmlIfChanged("trace", "hook-trace", traceHtml);

  rebuildSearchIndex();
  updatePulseAnimationState();
  scheduleDraw();
}

function syncEnvControls(env) {
  const pairs = [
    ["inp-vis", "val-vis", env.visibility_m],
    ["inp-cloud", "val-cloud", env.cloud_cover_pct],
    ["inp-mist", "val-mist", env.rain_mist_pct],
    ["inp-shade", "val-shade", env.canopy_shade_bias_pct],
    ["inp-dropout", "val-dropout", env.node_dropout_pct],
    ["inp-hour", "val-hour", env.hour_of_day],
    ["inp-wind", "val-wind", env.wind_speed_kmh],
    ["inp-temp", "val-temp", env.ambient_temp_c],
  ];
  for (const [id, vid, val] of pairs) {
    document.getElementById(id).value = val;
    document.getElementById(vid).textContent = val;
  }
}

function syncRuleControls(rules) {
  const pairs = [
    ["inp-rw-vis", "val-rw-vis", rules.base_vision_weight],
    ["inp-rw-aud", "val-rw-aud", rules.base_acoustic_weight],
    ["inp-rw-dz", "val-rw-dz", rules.base_deadzone_weight],
    ["inp-rw-th", "val-rw-th", rules.base_thermal_weight],
    ["inp-rw-thresh", "val-rw-thresh", rules.fog_visibility_threshold_m],
    ["inp-rw-rain", "val-rw-rain", rules.rain_optical_penalty],
  ];
  for (const [id, vid, val] of pairs) {
    document.getElementById(id).value = val;
    document.getElementById(vid).textContent = val;
  }
}

function renderPowerChart(history) {
  const svg = document.getElementById("power-chart");
  if (!svg || !history.length) return;
  const w = 540, h = 180, pad = 26;
  const maxVal = Math.max(200, ...history.map((p) => Math.max(p.avg_solar_mw, p.avg_draw_mw)));
  const xAt = (i) => pad + (i / Math.max(1, history.length - 1)) * (w - pad * 2);
  const yAt = (v) => h - pad - (v / maxVal) * (h - pad * 2);
  const solarPts = history.map((p, i) => `${xAt(i)},${yAt(p.avg_solar_mw)}`).join(" ");
  const drawPts = history.map((p, i) => `${xAt(i)},${yAt(p.avg_draw_mw)}`).join(" ");
  const svgHtml = `
    <line x1="${pad}" y1="${h - pad}" x2="${w - pad}" y2="${h - pad}" stroke="#243830" />
    <polyline fill="none" stroke="#34d399" stroke-width="2.5" points="${solarPts}" />
    <polyline fill="none" stroke="#f59e0b" stroke-width="2.2" points="${drawPts}" />
    <text x="${pad}" y="18" fill="#34d399" font-size="11">● Avg Trickle Solar (mW)</text>
    <text x="195" y="18" fill="#f59e0b" font-size="11">● Avg Power Draw (mW)</text>
    <text x="${w - 110}" y="18" fill="#93a89d" font-size="11">Peak: ${maxVal.toFixed(0)} mW</text>
  `;
  if (state.domKeys.powerSvg !== svgHtml) {
    state.domKeys.powerSvg = svgHtml;
    svg.innerHTML = svgHtml;
  }
}

async function apiPost(url, body = {}) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return res.json();
}

async function recalculateCost() {
  const areaUnit = document.getElementById("cost-area-unit").value;
  const areaVal = Math.max(1, Number(document.getElementById("cost-area-val").value) || 12);
  const densityPreset = document.getElementById("cost-density").value;
  const densityMult = Number(document.getElementById("cost-density-mult").value);

  const cfg = {
    topology: document.getElementById("cost-topology").value,
    deployment_density: densityPreset,
    density_multiplier: densityMult,
    unit_cost_inr: Number(document.getElementById("cost-unit").value),
    grid_spacing_m: Number(document.getElementById("cost-spacing").value),
    coverage_radius_m: Number(document.getElementById("cost-radius").value),
    area_unit: areaUnit,
    target_area_value: areaVal,
    corridor_length_km: Number(document.getElementById("cost-corridor").value),
    gateway_cost_inr: Number(document.getElementById("cost-gw").value),
    expected_wakes_per_day: Number(document.getElementById("cost-wakes").value),
  };
  state.coverageRadiusM = cfg.coverage_radius_m;
  document.getElementById("lbl-area-unit").textContent = areaUnit === "acres" ? "acres" : "km²";
  document.getElementById("val-area").textContent = areaVal;
  document.getElementById("val-density-mult").textContent = densityMult;
  document.getElementById("val-spacing").textContent = cfg.grid_spacing_m;
  document.getElementById("val-radius").textContent = cfg.coverage_radius_m;
  document.getElementById("val-corridor").textContent = cfg.corridor_length_km;
  document.getElementById("val-daily-wakes").textContent = cfg.expected_wakes_per_day;

  const data = await apiPost("/api/cost/calculate", cfg);
  document.getElementById("tdoa-badge").textContent = data.tdoa_triangulation_feasible ? "TDOA Overlap: OK" : "TDOA Overlap: Sparse";
  document.getElementById("tdoa-note").textContent = data.tdoa_note;
  document.getElementById("cost-output").innerHTML = `
    <div class="cost-box"><span>RYYN-1 Pods / Gateways</span><strong>${data.probe_count} pods · ${data.gateway_count} GW</strong></div>
    <div class="cost-box"><span>Coverage Footprint</span><strong>${data.target_area_km2} km² (${Number(data.target_area_acres).toLocaleString("en-IN")} ac)</strong></div>
    <div class="cost-box"><span>Total CapEx</span><strong>₹${Number(data.total_capex_inr).toLocaleString("en-IN")}</strong></div>
    <div class="cost-box"><span>3-Year TCO (incl. OpEx)</span><strong>₹${Number(data.three_year_tco_inr).toLocaleString("en-IN")}</strong></div>
    <div class="cost-box"><span>Cost / Acre &amp; km²</span><strong>₹${Number(data.cost_per_acre_inr).toLocaleString("en-IN")}/ac · ₹${Number(data.cost_per_km2_inr).toLocaleString("en-IN")}/km²</strong></div>
    <div class="cost-box"><span>Density &amp; No-Sun Autonomy</span><strong>${data.pods_per_km2} pods/km² · ${data.autonomy_days_no_sun} d</strong></div>
  `;
  document.getElementById("cost-notes").innerHTML = data.deployment_notes.map((n) => `<li>${n}</li>`).join("");
  scheduleDraw();
}

// ------------------ Boot & Wiring ------------------
async function init() {
  setupMagneticButtons();
  setupVelocityTiltCards();
  setupSearchExpand();
  setupOriginMenu("btn-layers-trigger", "layers-popover");
  setupOriginMenu("btn-presets-trigger", "presets-popover");

  // HiDPI Map ResizeObserver
  const stageEl = document.getElementById("map-stage");
  const updateCanvasSize = () => {
    const r = stageEl.getBoundingClientRect();
    state.canvasCssW = Math.max(320, Math.round(r.width));
    state.canvasCssH = Math.max(300, Math.round(r.height));
    state.dpr = Math.min(2, window.devicePixelRatio || 1);
    invalidateStaticAndDraw();
  };
  new ResizeObserver(updateCanvasSize).observe(stageEl);
  updateCanvasSize();

  // Sliding tab pill indicators + ResizeObserver
  const syncIndicators = () => {
    positionPillIndicator(".tab-bar", ".tab-btn.active", ".tab-pill-indicator");
    positionPillIndicator(".basemap-bar", ".bm-btn.active", ".basemap-pill-indicator");
  };
  new ResizeObserver(syncIndicators).observe(document.body);
  requestAnimationFrame(syncIndicators);

  const [stateResp, ctxResp, samplesResp] = await Promise.all([
    fetch("/api/state").then((r) => r.json()),
    fetch("/api/map/context").then((r) => r.json()),
    fetch("/api/samples").then((r) => r.json()),
    REDUCED_MOTION ? Promise.resolve() : new Promise((r) => setTimeout(r, 240)),
  ]);
  state.snapshot = stateResp;
  state.mapContext = ctxResp;

  if (ctxResp.terrain_available) {
    const tImg = new Image();
    tImg.onload = invalidateStaticAndDraw;
    tImg.src = "/api/map/terrain.png";
    state.terrainImg = tImg;
  }

  // Smooth Skeleton Handoff -> hydrated content
  document.body.classList.remove("is-loading");
  document.querySelectorAll(".kpi-card, .side-stack .card").forEach((el) => {
    el.classList.add("handoff-enter");
    setTimeout(() => el.classList.remove("handoff-enter"), 420);
  });

  renderAll();
  await recalculateCost();

  if (samplesResp.ml_ready && (samplesResp.images.length || samplesResp.audio.length)) {
    const bar = document.getElementById("sample-media-bar");
    const sel = document.getElementById("sample-media-select");
    sel.innerHTML = [
      ...samplesResp.images.map((f) => `<option value="image:${f}">[Image] ${f}</option>`),
      ...samplesResp.audio.map((f) => `<option value="audio:${f}">[Audio] ${f}</option>`),
    ].join("");
    bar.classList.remove("hidden");
  }
}

// Workspace Tab Pill Glide
document.querySelectorAll(".tab-btn").forEach((btn) => {
  btn.onclick = () => {
    document.querySelectorAll(".tab-btn").forEach((b) => {
      b.classList.remove("active");
      b.setAttribute("aria-selected", "false");
    });
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
    btn.classList.add("active");
    btn.setAttribute("aria-selected", "true");
    document.getElementById(`tab-${btn.dataset.tab}`).classList.add("active");
    positionPillIndicator(".tab-bar", ".tab-btn.active", ".tab-pill-indicator");
    updatePulseAnimationState();
    if (btn.dataset.tab === "mesh") invalidateStaticAndDraw();
  };
});

// Basemap Segmented Control Pill Glide
const ATTRIB_NAMES = {
  google_topo: "Google Terrain + NASA FIRMS VIIRS 375m",
  google_street: "Google Maps Vectors + NASA FIRMS VIIRS 375m",
  nasa_earth: "NASA GIBS VIIRS NOAA-20 + FIRMS 375m Pixels",
  offline_relief: "Offline SRTM Shaded Relief + OSM Protected Reserves",
};
document.querySelectorAll(".bm-btn").forEach((btn) => {
  btn.onclick = () => {
    document.querySelectorAll(".bm-btn").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    state.basemapMode = btn.dataset.basemap;
    document.getElementById("map-source-attrib").textContent = ATTRIB_NAMES[state.basemapMode] || "";
    positionPillIndicator(".basemap-bar", ".bm-btn.active", ".basemap-pill-indicator");
    invalidateStaticAndDraw();
  };
});

// Map Drag/Wheel/Hover/Click (Zero-Lag Coalesced Panning)
const mapCanvas = document.getElementById("nilgiris-map");
const tooltipEl = document.getElementById("map-tooltip");
const coordsEl = document.getElementById("map-coords");

mapCanvas.addEventListener("pointerdown", (ev) => {
  state.flyAnim = null;
  state.drag.active = true;
  state.drag.moved = false;
  state.drag.startX = ev.clientX;
  state.drag.startY = ev.clientY;
  state.drag.startWx = lonToWorldX(state.view.centerLon, state.view.zoom);
  state.drag.startWy = latToWorldY(state.view.centerLat, state.view.zoom);
});

window.addEventListener("pointermove", (ev) => {
  if (!state.drag.active) return;
  const dx = ev.clientX - state.drag.startX;
  const dy = ev.clientY - state.drag.startY;
  if (Math.hypot(dx, dy) > 4) state.drag.moved = true;
  state.view.centerLon = worldXToLon(state.drag.startWx - dx, state.view.zoom);
  state.view.centerLat = worldYToLat(state.drag.startWy - dy, state.view.zoom);
  invalidateStaticAndDraw();
});

window.addEventListener("pointerup", () => {
  state.drag.active = false;
});

mapCanvas.addEventListener("pointermove", (ev) => {
  if (!state.snapshot) return;
  const rect = mapCanvas.getBoundingClientRect();
  const cx = ev.clientX - rect.left;
  const cy = ev.clientY - rect.top;
  const vp = getViewport(state.canvasCssW, state.canvasCssH);
  const ll = canvasToLatLon(cx, cy, vp);
  coordsEl.textContent = `${ll.lat.toFixed(4)}°N, ${ll.lon.toFixed(4)}°E · z${state.view.zoom.toFixed(1)}`;

  if (state.drag.active) {
    tooltipEl.classList.add("hidden");
    return;
  }

  const hitNode = state.snapshot.nodes.find((n) => Math.hypot(cx - n._canvasX, cy - n._canvasY) <= 13);
  const hitHotspot = (state.snapshot.correlation?.correlations || []).find(
    (c) => c._canvasX !== undefined && Math.hypot(cx - c._canvasX, cy - c._canvasY) <= 12
  );

  if (hitNode) {
    if (state.hoveredItem?.id !== hitNode.node_id) {
      state.hoveredItem = { type: "node", id: hitNode.node_id };
      scheduleDraw();
    }
    mapCanvas.style.cursor = "pointer";
    tooltipEl.innerHTML = `
      <strong>${hitNode.node_id} · ${hitNode.name}</strong><br/>
      Zone: ${hitNode.zone} (${hitNode.altitude_m}m)<br/>
      ${hitNode.coverage_angle_deg}° ${hitNode.mount_type} (${hitNode.canopy_height_ft}ft · ${hitNode.canopy_occlusion_pct}% shade)<br/>
      State: ${hitNode.power_state} · Bat ${hitNode.battery_pct}%<br/>
      Solar +${hitNode.solar_harvest_mw} mW / Draw -${hitNode.power_draw_mw} mW
    `;
    tooltipEl.style.left = `${Math.min(rect.width - 220, cx + 14)}px`;
    tooltipEl.style.top = `${Math.max(10, cy - 18)}px`;
    tooltipEl.classList.remove("hidden");
  } else if (hitHotspot) {
    if (state.hoveredItem?.id !== hitHotspot.hotspot_id) {
      state.hoveredItem = { type: "hotspot", id: hitHotspot.hotspot_id };
      scheduleDraw();
    }
    mapCanvas.style.cursor = "pointer";
    tooltipEl.innerHTML = `
      <strong>${hitHotspot.hotspot_id} (NASA FIRMS 375m)</strong><br/>
      T4: ${hitHotspot.bright_ti4} K · FRP: ${hitHotspot.frp} MW · Conf: ${hitHotspot.confidence}<br/>
      Nearest Pod: ${hitHotspot.nearest_node_id} (${hitHotspot.distance_km} km)<br/>
      Status: ${hitHotspot.status}
    `;
    tooltipEl.style.left = `${Math.min(rect.width - 220, cx + 14)}px`;
    tooltipEl.style.top = `${Math.max(10, cy - 18)}px`;
    tooltipEl.classList.remove("hidden");
  } else {
    if (state.hoveredItem !== null) {
      state.hoveredItem = null;
      scheduleDraw();
    }
    mapCanvas.style.cursor = "grab";
    tooltipEl.classList.add("hidden");
  }
});

mapCanvas.addEventListener("pointerleave", () => {
  state.hoveredItem = null;
  tooltipEl.classList.add("hidden");
  scheduleDraw();
});

mapCanvas.addEventListener(
  "wheel",
  (ev) => {
    ev.preventDefault();
    state.flyAnim = null;
    const rect = mapCanvas.getBoundingClientRect();
    const mx = ev.clientX - rect.left;
    const my = ev.clientY - rect.top;
    const vpBefore = getViewport(state.canvasCssW, state.canvasCssH);
    const focus = canvasToLatLon(mx, my, vpBefore);
    const delta = ev.deltaY < 0 ? 0.34 : -0.34;
    const nextZoom = Math.min(14.5, Math.max(9.6, state.view.zoom + delta));
    if (nextZoom === state.view.zoom) return;
    // Zoom anchored cleanly toward cursor
    state.view.zoom = nextZoom;
    const fx = lonToWorldX(focus.lon, nextZoom);
    const fy = latToWorldY(focus.lat, nextZoom);
    const newCx = fx - (mx - state.canvasCssW / 2);
    const newCy = fy - (my - state.canvasCssH / 2);
    state.view.centerLon = worldXToLon(newCx, nextZoom);
    state.view.centerLat = worldYToLat(newCy, nextZoom);
    invalidateStaticAndDraw();
  },
  { passive: false }
);

mapCanvas.addEventListener("click", (ev) => {
  if (!state.snapshot || state.drag.moved) return;
  const rect = mapCanvas.getBoundingClientRect();
  const cx = ev.clientX - rect.left;
  const cy = ev.clientY - rect.top;
  for (const n of state.snapshot.nodes) {
    if (Math.hypot(cx - n._canvasX, cy - n._canvasY) <= 14) {
      state.selectedNodeId = n.node_id;
      renderAll();
      return;
    }
  }
});

document.getElementById("btn-zoom-in").onclick = () => {
  flyTo(state.view.centerLat, state.view.centerLon, Math.min(14.5, state.view.zoom + 0.55));
};
document.getElementById("btn-zoom-out").onclick = () => {
  flyTo(state.view.centerLat, state.view.centerLon, Math.max(9.6, state.view.zoom - 0.55));
};
document.getElementById("btn-zoom-reset").onclick = () => {
  flyTo(DEFAULT_VIEW.centerLat, DEFAULT_VIEW.centerLon, DEFAULT_VIEW.zoom);
};

["lyr-reserves", "lyr-water", "lyr-terrain", "lyr-tiles", "lyr-roads", "lyr-hotspots", "lyr-links", "lyr-radii"].forEach((id) => {
  const el = document.getElementById(id);
  if (el) el.onchange = invalidateStaticAndDraw;
});

// ------------------ Simulation & Action Wiring (Button-to-Progress + Hold-Confirm) ------------------
document.getElementById("target-node-select").onchange = (e) => {
  state.selectedNodeId = e.target.value;
  renderAll();
};

document.querySelectorAll("[data-trigger]").forEach((btn) => {
  if (btn.classList.contains("hold-confirm")) {
    attachHoldConfirm(btn, async () => {
      const out = await apiPost("/api/events/inject", {
        trigger_type: btn.dataset.trigger,
        node_id: state.selectedNodeId,
      });
      if (out.state) {
        state.snapshot = out.state;
        renderAll();
      }
    });
  } else {
    btn.onclick = () =>
      runWithButtonProgress(btn, "Waking Pod…", "Dispatched ✓", async () => {
        const out = await apiPost("/api/events/inject", {
          trigger_type: btn.dataset.trigger,
          node_id: state.selectedNodeId,
        });
        if (out.state) {
          state.snapshot = out.state;
          renderAll();
        }
      });
  }
});

document.getElementById("btn-replay-scenario").onclick = (ev) =>
  runWithButtonProgress(ev.currentTarget, "Replaying…", "Replayed ✓", async () => {
    state.snapshot = await apiPost("/api/replay", { scenario: "subcanopy_and_corridor" });
    renderAll();
  });

document.getElementById("btn-refresh-firms").onclick = (ev) =>
  runWithButtonProgress(ev.currentTarget, "Polling FIRMS…", "Synced ✓", async () => {
    state.snapshot = await apiPost("/api/hotspots/refresh", { prefer_live: true });
    renderAll();
  });

document.getElementById("inp-firms-csv").onchange = async (ev) => {
  const file = ev.target.files?.[0];
  if (!file) return;
  const csvText = await file.text();
  state.snapshot = await apiPost("/api/hotspots/csv", { csv_text: csvText });
  renderAll();
};

document.getElementById("btn-reset-tamper").onclick = async () => {
  state.snapshot = await apiPost(`/api/nodes/${state.selectedNodeId}/reset-tamper`);
  renderAll();
};

document.getElementById("btn-toggle-offline").onclick = async () => {
  state.snapshot = await apiPost(`/api/nodes/${state.selectedNodeId}/toggle-offline`);
  renderAll();
};

attachHoldConfirm(document.getElementById("btn-reset-demo"), async () => {
  state.snapshot = await apiPost("/api/reset");
  renderAll();
});

document.getElementById("btn-tick").onclick = (ev) =>
  runWithButtonProgress(ev.currentTarget, "Stepping…", "+15m ✓", async () => {
    state.snapshot = await apiPost("/api/tick", { minutes: 15 });
    renderAll();
  });

const autoToggle = document.getElementById("btn-autotick-toggle");
const autoHiddenBtn = document.getElementById("btn-autotick");
autoToggle.addEventListener("change", () => {
  if (autoToggle.checked) {
    state.autoTimer = setInterval(async () => {
      state.snapshot = await apiPost("/api/tick", { minutes: 15 });
      renderAll();
    }, 2000);
    autoHiddenBtn.dataset.running = "true";
    autoHiddenBtn.textContent = "Auto-Tick: ON";
  } else {
    clearInterval(state.autoTimer);
    state.autoTimer = null;
    autoHiddenBtn.dataset.running = "false";
    autoHiddenBtn.textContent = "Auto-Tick: OFF";
  }
});

const themeToggle = document.getElementById("btn-theme-toggle");
themeToggle.addEventListener("change", () => {
  document.documentElement.setAttribute("data-theme", themeToggle.checked ? "light" : "dark");
  invalidateStaticAndDraw();
});

document.querySelectorAll("[data-preset]").forEach((btn) => {
  btn.onclick = async () => {
    document.getElementById("presets-popover")?.classList.remove("is-open");
    await runWithButtonProgress(btn, "Applying…", "Applied ✓", async () => {
      state.snapshot = await apiPost("/api/environment/preset", { preset: btn.dataset.preset });
      renderAll();
    });
  };
});

[
  "inp-vis", "inp-cloud", "inp-mist", "inp-shade", "inp-dropout", "inp-hour", "inp-wind", "inp-temp",
  "inp-rw-vis", "inp-rw-aud", "inp-rw-dz", "inp-rw-th", "inp-rw-thresh", "inp-rw-rain",
].forEach((id) => {
  document.getElementById(id).oninput = (e) => {
    const vid = id.replace("inp-", "val-");
    document.getElementById(vid).textContent = e.target.value;
  };
});

document.getElementById("btn-apply-env").onclick = (ev) =>
  runWithButtonProgress(ev.currentTarget, "Updating…", "Applied ✓", async () => {
    const vis = Number(document.getElementById("inp-vis").value);
    state.snapshot = await apiPost("/api/environment", {
      visibility_m: vis,
      cloud_cover_pct: Number(document.getElementById("inp-cloud").value),
      rain_mist_pct: Number(document.getElementById("inp-mist").value),
      canopy_shade_bias_pct: Number(document.getElementById("inp-shade").value),
      node_dropout_pct: Number(document.getElementById("inp-dropout").value),
      hour_of_day: Number(document.getElementById("inp-hour").value),
      wind_speed_kmh: Number(document.getElementById("inp-wind").value),
      ambient_temp_c: Number(document.getElementById("inp-temp").value),
      wind_dir_deg: 75.0,
      fog_mode_active: vis < Number(document.getElementById("inp-rw-thresh").value),
    });
    renderAll();
  });

document.getElementById("btn-apply-rules").onclick = (ev) =>
  runWithButtonProgress(ev.currentTarget, "Saving…", "Updated ✓", async () => {
    state.snapshot = await apiPost("/api/rules", {
      base_vision_weight: Number(document.getElementById("inp-rw-vis").value),
      base_acoustic_weight: Number(document.getElementById("inp-rw-aud").value),
      base_deadzone_weight: Number(document.getElementById("inp-rw-dz").value),
      base_thermal_weight: Number(document.getElementById("inp-rw-th").value),
      fog_visibility_threshold_m: Number(document.getElementById("inp-rw-thresh").value),
      fog_transition_width_m: 60.0,
      rain_optical_penalty: Number(document.getElementById("inp-rw-rain").value),
      alert_confidence_threshold: 0.55,
    });
    renderAll();
  });

document.getElementById("cost-area-unit").addEventListener("change", (ev) => {
  const inp = document.getElementById("cost-area-val");
  const cur = Number(inp.value) || 12;
  inp.value =
    ev.target.value === "acres"
      ? Math.round(cur * ACRES_PER_KM2)
      : Math.max(1, Number((cur / ACRES_PER_KM2).toFixed(1)));
  recalculateCost();
});

document.getElementById("cost-density").addEventListener("change", (ev) => {
  const multMap = { corridor_sparse: 0.75, balanced_hybrid: 1.0, full_scale_dense: 1.5 };
  document.getElementById("cost-density-mult").value = multMap[ev.target.value] || 1.0;
  recalculateCost();
});

[
  "cost-topology", "cost-density", "cost-density-mult", "cost-unit", "cost-area-unit", "cost-area-val",
  "cost-spacing", "cost-radius", "cost-corridor", "cost-gw", "cost-wakes",
].forEach((id) => {
  document.getElementById(id).addEventListener("input", recalculateCost);
});

document.getElementById("btn-run-sample").onclick = (ev) => {
  const raw = document.getElementById("sample-media-select").value;
  const [media_type, filename] = raw.split(":");
  return runWithButtonProgress(ev.currentTarget, "Running Edge ML…", "Verified ✓", async () => {
    const out = await apiPost("/api/events/run-sample-media", {
      media_type,
      filename,
      node_id: state.selectedNodeId,
    });
    if (out.state) {
      state.snapshot = out.state;
      renderAll();
    }
  });
};

init();
