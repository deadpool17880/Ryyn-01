const state = {
  snapshot: null,
  mapContext: null,
  selectedNodeId: "RYYN-02",
  hoveredItem: null,
  autoTimer: null,
  tileCache: new Map(),
  terrainImg: null,
  coverageRadiusM: 150,
  pulsePhase: 0,
  view: {
    centerLat: 11.495,
    centerLon: 76.635,
    zoom: 10.9,
  },
  drag: {
    active: false,
    moved: false,
    startX: 0,
    startY: 0,
    startWx: 0,
    startWy: 0,
  },
};

const DEFAULT_VIEW = { centerLat: 11.495, centerLon: 76.635, zoom: 10.9 };
const ACRES_PER_KM2 = 247.105381;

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

function loadTile(z, x, y, onReady) {
  const key = `${z}/${x}/${y}`;
  if (state.tileCache.has(key)) return state.tileCache.get(key);
  const img = new Image();
  img.src = `/tiles/${z}/${x}/${y}.png`;
  img.onload = onReady;
  state.tileCache.set(key, img);
  return img;
}

function drawTextWithHalo(ctx, text, x, y, fill, stroke = "rgba(8, 14, 12, 0.92)", lineW = 3) {
  ctx.lineWidth = lineW;
  ctx.strokeStyle = stroke;
  ctx.strokeText(text, x, y);
  ctx.fillStyle = fill;
  ctx.fillText(text, x, y);
}

function drawMapHud(ctx, vp) {
  const { width, height } = vp;
  const mPerPx = (156543.03392 * Math.cos((state.view.centerLat * Math.PI) / 180)) / Math.pow(2, vp.z);
  const targetMeters = mPerPx * 95;
  const niceSteps = [500, 1000, 2000, 5000, 10000, 20000];
  const barMeters = niceSteps.find((m) => m >= targetMeters * 0.7) || 5000;
  const barPx = barMeters / mPerPx;
  const label = barMeters >= 1000 ? `${barMeters / 1000} km` : `${barMeters} m`;

  const bx = width - barPx - 64;
  const by = height - 18;
  ctx.fillStyle = "rgba(11, 18, 16, 0.78)";
  ctx.fillRect(bx - 8, by - 18, barPx + 16, 26);
  ctx.strokeStyle = "#e6efe9";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(bx, by - 5);
  ctx.lineTo(bx, by);
  ctx.lineTo(bx + barPx, by);
  ctx.lineTo(bx + barPx, by - 5);
  ctx.stroke();
  ctx.fillStyle = "#e6efe9";
  ctx.font = "bold 10px sans-serif";
  ctx.fillText(label, bx + barPx / 2 - 12, by - 6);

  const nx = width - 28;
  const ny = height - 26;
  ctx.fillStyle = "rgba(11, 18, 16, 0.82)";
  ctx.strokeStyle = "#243830";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(nx, ny, 16, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = "#34d399";
  ctx.beginPath();
  ctx.moveTo(nx, ny - 10);
  ctx.lineTo(nx - 4, ny + 3);
  ctx.lineTo(nx, ny);
  ctx.lineTo(nx + 4, ny + 3);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = "#e6efe9";
  ctx.font = "bold 9px sans-serif";
  ctx.fillText("N", nx - 3, ny + 12);
}

function renderMap() {
  const canvas = document.getElementById("nilgiris-map");
  if (!canvas || !state.snapshot) return;
  const ctx = canvas.getContext("2d");
  const { width, height } = canvas;
  const vp = getViewport(width, height);

  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = "#102119";
  ctx.fillRect(0, 0, width, height);

  const showTerrain = document.getElementById("lyr-terrain")?.checked ?? true;
  const showTiles = document.getElementById("lyr-tiles")?.checked ?? true;
  const showRoads = document.getElementById("lyr-roads")?.checked ?? true;
  const showHotspots = document.getElementById("lyr-hotspots")?.checked ?? true;
  const showLinks = document.getElementById("lyr-links")?.checked ?? true;
  const showRadii = document.getElementById("lyr-radii")?.checked ?? true;

  // 1) Real SRTM Shaded Relief Terrain Backdrop
  if (showTerrain && state.terrainImg && state.terrainImg.complete && state.mapContext?.terrain_bounds) {
    const tb = state.mapContext.terrain_bounds;
    const tl = projectToCanvas(tb.lat_north, tb.lon_west, vp);
    const br = projectToCanvas(tb.lat_south, tb.lon_east, vp);
    ctx.drawImage(state.terrainImg, tl.x, tl.y, br.x - tl.x, br.y - tl.y);
  }

  // 2) Cached XYZ map tiles blended softly
  if (showTiles && state.mapContext?.tiles_available) {
    const tileZ = Math.min(13, Math.max(10, Math.round(vp.zoom)));
    const scaleFactor = Math.pow(2, vp.z - tileZ);
    const tileScreenPx = 256 * scaleFactor;
    const vpTileLeft = vp.wx0 / scaleFactor;
    const vpTileTop = vp.wy0 / scaleFactor;

    const txMin = Math.floor(vpTileLeft / 256);
    const txMax = Math.floor((vpTileLeft + width / scaleFactor) / 256);
    const tyMin = Math.floor(vpTileTop / 256);
    const tyMax = Math.floor((vpTileTop + height / scaleFactor) / 256);

    ctx.save();
    ctx.globalAlpha = showTerrain ? 0.30 : 0.78;
    for (let tx = txMin; tx <= txMax; tx++) {
      for (let ty = tyMin; ty <= tyMax; ty++) {
        const img = loadTile(tileZ, tx, ty, renderMap);
        if (img.complete && img.naturalWidth > 1) {
          const dx = (tx * 256 - vpTileLeft) * scaleFactor;
          const dy = (ty * 256 - vpTileTop) * scaleFactor;
          ctx.drawImage(img, dx, dy, tileScreenPx + 0.8, tileScreenPx + 0.8);
        }
      }
    }
    ctx.restore();
  }

  // Draw Nilgiris Ecosystem Bounding Box outline (~11.0-11.7N, 76.2-77.0E)
  if (state.snapshot.bbox) {
    const bb = state.snapshot.bbox;
    const bTL = projectToCanvas(bb.lat_max, bb.lon_min, vp);
    const bBR = projectToCanvas(bb.lat_min, bb.lon_max, vp);
    ctx.save();
    ctx.strokeStyle = "rgba(52, 211, 153, 0.35)";
    ctx.lineWidth = 1.2;
    ctx.setLineDash([6, 5]);
    ctx.strokeRect(bTL.x, bTL.y, bBR.x - bTL.x, bBR.y - bTL.y);
    ctx.restore();
  }

  // 3) Ecological zone labels
  const zones = [
    { name: "MUDUMALAI TIGER RESERVE", lat: 11.592, lon: 76.545 },
    { name: "SIGUR WILDLIFE CORRIDOR", lat: 11.568, lon: 76.682 },
    { name: "NILGIRI SHOLA CREST", lat: 11.452, lon: 76.645 },
  ];
  ctx.save();
  ctx.font = "italic 600 10px sans-serif";
  for (const zn of zones) {
    const zp = projectToCanvas(zn.lat, zn.lon, vp);
    drawTextWithHalo(ctx, zn.name, zp.x - 65, zp.y, "rgba(167, 243, 208, 0.62)", "rgba(8, 14, 12, 0.7)", 2.5);
  }
  ctx.restore();

  // 4) Styled OSM roads, peaks, settlements
  if (showRoads && state.mapContext) {
    const roadStyles = {
      trunk: { casing: "rgba(15, 23, 20, 0.85)", fill: "#f59e0b", cw: 3.8, fw: 1.8 },
      primary: { casing: "rgba(15, 23, 20, 0.82)", fill: "#eab308", cw: 3.2, fw: 1.5 },
      secondary: { casing: "rgba(15, 23, 20, 0.65)", fill: "rgba(226, 232, 240, 0.68)", cw: 2.2, fw: 1.0 },
      tertiary: { casing: null, fill: "rgba(148, 163, 184, 0.42)", cw: 0, fw: 0.8 },
    };

    const drawRoadLayer = (pass) => {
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
    drawRoadLayer("casing");
    drawRoadLayer("fill");

    ctx.font = "600 10px sans-serif";
    for (const pk of state.mapContext.peaks || []) {
      const p = projectToCanvas(pk.lat, pk.lon, vp);
      if (p.x < -20 || p.x > width + 20 || p.y < -20 || p.y > height + 20) continue;
      ctx.fillStyle = "#fde68a";
      ctx.beginPath();
      ctx.moveTo(p.x, p.y - 5);
      ctx.lineTo(p.x - 4.5, p.y + 3);
      ctx.lineTo(p.x + 4.5, p.y + 3);
      ctx.closePath();
      ctx.fill();
      const lbl = pk.ele ? `${pk.name} (${pk.ele}m)` : pk.name;
      drawTextWithHalo(ctx, lbl, p.x + 6, p.y + 3, "#fde68a");
    }

    for (const st of state.mapContext.settlements || []) {
      const p = projectToCanvas(st.lat, st.lon, vp);
      if (p.x < -30 || p.x > width + 30 || p.y < -20 || p.y > height + 20) continue;
      const major = ["town", "city"].includes(st.place) || ["Masinagudi", "Mudumalai", "Gudalur", "Ooty", "Coonoor", "Theppakadu", "Bokkapuram"].some((k) => st.name.includes(k));
      if (!major && vp.zoom < 11.7) continue;

      ctx.fillStyle = major ? "#f8fafc" : "#cbd5e1";
      ctx.beginPath();
      ctx.arc(p.x, p.y, major ? 3.2 : 2.0, 0, Math.PI * 2);
      ctx.fill();
      ctx.font = major ? "bold 11px sans-serif" : "10px sans-serif";
      drawTextWithHalo(ctx, st.name, p.x + 6, p.y + 3, major ? "#f8fafc" : "#cbd5e1");
    }
  }

  // 5) Macro NASA FIRMS Hotspots + Macro-Micro Correlation Links
  if (showHotspots && state.snapshot.correlation?.correlations) {
    for (const corr of state.snapshot.correlation.correlations) {
      const hp = projectToCanvas(corr.latitude, corr.longitude, vp);
      corr._canvasX = hp.x;
      corr._canvasY = hp.y;

      const pod = state.snapshot.nodes.find((n) => n.node_id === corr.nearest_node_id);
      if (pod) {
        const pp = projectToCanvas(pod.lat, pod.lon, vp);
        ctx.save();
        ctx.strokeStyle = corr.status === "CONFIRMED_CORRELATION" ? "rgba(239, 68, 68, 0.85)" : "rgba(251, 146, 60, 0.55)";
        ctx.lineWidth = corr.status === "CONFIRMED_CORRELATION" ? 2.0 : 1.2;
        if (corr.status !== "CONFIRMED_CORRELATION") ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(hp.x, hp.y);
        ctx.lineTo(pp.x, pp.y);
        ctx.stroke();
        ctx.restore();
      }

      const sz = Math.min(11, Math.max(6, 5 + corr.frp / 7));
      ctx.save();
      ctx.translate(hp.x, hp.y);
      ctx.rotate(Math.PI / 4);
      ctx.fillStyle = corr.status === "CONFIRMED_CORRELATION" ? "#ef4444" : "#fb923c";
      ctx.strokeStyle = "#fff7ed";
      ctx.lineWidth = 1.4;
      ctx.fillRect(-sz / 2, -sz / 2, sz, sz);
      ctx.strokeRect(-sz / 2, -sz / 2, sz, sz);
      ctx.restore();

      ctx.font = "bold 9px sans-serif";
      drawTextWithHalo(ctx, `${corr.hotspot_id} (${corr.frp}MW)`, hp.x + 9, hp.y - 4, "#fed7aa");
    }
  }

  // 6) LoRa mesh links from pods to closest gateway
  const gateways = state.snapshot.nodes.filter((n) => n.is_gateway);
  if (showLinks) {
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
        ctx.strokeStyle = "rgba(56, 189, 248, 0.35)";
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

  // 7) Latest TDOA acoustic triangulation rays + source marker
  const tdoaAlert = (state.snapshot.alerts || []).find((a) => a.triangulated_coords);
  if (tdoaAlert) {
    const tp = projectToCanvas(tdoaAlert.triangulated_coords[0], tdoaAlert.triangulated_coords[1], vp);
    const tdoaNodeIds = tdoaAlert.metadata?.tdoa_nodes || [];
    for (const nid of tdoaNodeIds) {
      const pn = state.snapshot.nodes.find((n) => n.node_id === nid);
      if (!pn) continue;
      const np = projectToCanvas(pn.lat, pn.lon, vp);
      ctx.strokeStyle = "rgba(239, 68, 68, 0.65)";
      ctx.lineWidth = 1.4;
      ctx.setLineDash([5, 3]);
      ctx.beginPath();
      ctx.moveTo(np.x, np.y);
      ctx.lineTo(tp.x, tp.y);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    ctx.strokeStyle = "#ef4444";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(tp.x, tp.y, 14, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(tp.x - 20, tp.y); ctx.lineTo(tp.x + 20, tp.y);
    ctx.moveTo(tp.x, tp.y - 20); ctx.lineTo(tp.x, tp.y + 20);
    ctx.stroke();
    ctx.font = "bold 11px sans-serif";
    drawTextWithHalo(
      ctx,
      `TDOA (${tdoaAlert.triangulated_coords[0].toFixed(3)}, ${tdoaAlert.triangulated_coords[1].toFixed(3)})`,
      tp.x + 17,
      tp.y - 5,
      "#fecaca"
    );
  }

  // 8) Fog / Mist visibility haze overlay
  const vis = state.snapshot.environment.visibility_m;
  if (vis < 320) {
    const mistAlpha = Math.min(0.42, ((320 - vis) / 320) * 0.42);
    ctx.fillStyle = `rgba(210, 224, 226, ${mistAlpha})`;
    ctx.fillRect(0, 0, width, height);
  }

  // 9) RYYN-1 pods & LoRa gateways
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
    const color = node.is_gateway ? "#38bdf8" : (colorByState[node.power_state] || "#34d399");

    if (showRadii && !node.is_gateway && node.power_state !== "OFFLINE") {
      const rPx = Math.max(11, metersToPixels(state.coverageRadiusM * 2.0, node.lat, vp.z));
      ctx.fillStyle = node.power_state === "ACTIVE_AI_INFERENCE" ? "rgba(245, 158, 11, 0.16)" : "rgba(52, 211, 153, 0.08)";
      ctx.strokeStyle = node.power_state === "ACTIVE_AI_INFERENCE" ? "rgba(245, 158, 11, 0.45)" : "rgba(52, 211, 153, 0.28)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(p.x, p.y, rPx, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    if (node.power_state === "ACTIVE_AI_INFERENCE" || node.power_state === "TAMPER_LOCKDOWN") {
      const pulseR = 11 + ((state.pulsePhase % 1) * 18);
      const pulseA = 1.0 - (state.pulsePhase % 1);
      ctx.strokeStyle = node.power_state === "TAMPER_LOCKDOWN" ? `rgba(192,132,252,${pulseA})` : `rgba(245,158,11,${pulseA})`;
      ctx.lineWidth = 2;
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
    ctx.strokeStyle = "#0b1210";
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    if (node.is_gateway) {
      ctx.rect(p.x - 6, p.y - 6, 12, 12);
    } else {
      ctx.arc(p.x, p.y, 6.2, 0, Math.PI * 2);
    }
    ctx.fill();
    ctx.stroke();

    ctx.font = "bold 10px sans-serif";
    drawTextWithHalo(ctx, node.node_id, p.x + 9, p.y + 3, "#f1f5f9");
  }

  drawMapHud(ctx, vp);
}

function formatHour(h) {
  const hr = Math.floor(h) % 24;
  const mn = Math.round((h - Math.floor(h)) * 60);
  return `${String(hr).padStart(2, "0")}:${String(mn).padStart(2, "0")} IST`;
}

function renderAll() {
  const s = state.snapshot;
  if (!s) return;

  const pill = document.getElementById("mode-pill");
  pill.textContent = s.modality_weights.mode;
  pill.className = "pill " + (
    s.modality_weights.mode.includes("FOG") ? "pill-fog" :
    s.modality_weights.mode.includes("MIST") ? "pill-mist" : "pill-clear"
  );
  document.getElementById("sim-clock").textContent = `Tick ${s.tick} · ${formatHour(s.environment.hour_of_day)}`;
  document.getElementById("kpi-online").textContent = `${s.fleet_summary.online_pods} / ${s.fleet_summary.total_pods}`;
  document.getElementById("kpi-sleeping").textContent = `${s.fleet_summary.sleeping_pods} in MEMS Deep Sleep (${s.hardware_profile.mems_baseline_mw} mW)`;
  document.getElementById("kpi-battery").textContent = `${s.fleet_summary.avg_battery_pct}%`;
  const lastPt = s.power_history[s.power_history.length - 1] || { avg_solar_mw: 0, avg_draw_mw: 0 };
  document.getElementById("kpi-solar").textContent = `Battery-first · Trickle solar +${lastPt.avg_solar_mw} mW / -${lastPt.avg_draw_mw} mW`;
  document.getElementById("kpi-wakes").textContent = String(s.fleet_summary.total_wakes);
  document.getElementById("kpi-plugins").textContent = String((s.plugins || []).length);

  const select = document.getElementById("target-node-select");
  const pods = s.nodes.filter((n) => !n.is_gateway);
  if (select.options.length !== pods.length) {
    select.innerHTML = pods.map((n) => `<option value="${n.node_id}">${n.node_id} — ${n.name}</option>`).join("");
  }
  select.value = state.selectedNodeId;

  document.getElementById("pipeline-steps").innerHTML = (s.last_mems_pipeline || []).map((st) => `<li>${st}</li>`).join("");

  const sel = s.nodes.find((n) => n.node_id === state.selectedNodeId) || pods[0];
  if (sel) {
    document.getElementById("btn-reset-tamper").classList.toggle("hidden", sel.sensors.anti_tamper_lock !== "breached");
    const offlineBtn = document.getElementById("btn-toggle-offline");
    offlineBtn.classList.toggle("hidden", sel.is_gateway);
    offlineBtn.textContent = sel.power_state === "OFFLINE" ? "Restore Pod Online" : "Simulate Pod Offline";
    document.getElementById("node-inspector").innerHTML = `
      <div class="insp-item"><span>Pod / Elevation</span><strong>${sel.node_id} (${sel.altitude_m}m)</strong></div>
      <div class="insp-item"><span>${sel.coverage_angle_deg}° Mount / Canopy</span><strong>${sel.mount_type} (${sel.canopy_height_ft}ft · ${sel.canopy_occlusion_pct}% shade)</strong></div>
      <div class="insp-item"><span>Power State</span><strong>${sel.power_state}</strong></div>
      <div class="insp-item"><span>Battery-First / Trickle Solar</span><strong>${sel.battery_pct}% (+${sel.solar_harvest_mw} / -${sel.power_draw_mw} mW)</strong></div>
      <div class="insp-item"><span>Optical / Thermal</span><strong>${sel.sensors.optical_camera} / ${sel.sensors.thermal_camera}</strong></div>
      <div class="insp-item"><span>GPS 1-PPS / Lock</span><strong>${sel.sensors.gps_1pps_sync} / ${sel.sensors.anti_tamper_lock}</strong></div>
    `;
  }

  document.getElementById("alert-count").textContent = `${s.alerts.length} alerts`;
  document.getElementById("alert-feed").innerHTML = s.alerts.length
    ? s.alerts.map((a) => `
        <div class="alert-item ${a.severity}">
          <div class="alert-meta">
            <span>${a.node_id} · ${a.trigger_type}</span>
            <strong>Conf ${(a.fused_confidence * 100).toFixed(0)}%</strong>
          </div>
          <strong>${a.title}</strong>
          <p class="muted">${a.summary}</p>
        </div>
      `).join("")
    : `<p class="muted">No events injected yet. Click any trigger button or Replay Nilgiri Sequence under the map.</p>`;

  // Macro + Micro Correlation Table
  const hsStatus = s.hotspot_source_status || {};
  const keyTag = hsStatus.firms_key_configured ? "FIRMS_MAP_KEY ready" : "Zero-Key Offline Mode";
  document.getElementById("firms-source-badge").textContent = `${hsStatus.source_mode || "LOCAL_CSV_OFFLINE"} · ${keyTag}`;

  const subAlerts = s.correlation?.subcanopy_early_alerts || [];
  const subBanner = document.getElementById("subcanopy-banner");
  if (subAlerts.length) {
    subBanner.classList.remove("hidden");
    subBanner.innerHTML = `<strong>Sub-Canopy Micro Advantage (${subAlerts.length}):</strong> ` +
      subAlerts.map((sa) => `${sa.node_id} (${sa.node_name}) detected ground heat/VOC before satellite FIRMS pixel threshold.`).join(" ");
  } else {
    subBanner.classList.add("hidden");
  }

  document.getElementById("correlation-table-body").innerHTML = (s.correlation?.correlations || []).map((c) => `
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
    </tr>
  `).join("");

  document.getElementById("nodes-table-body").innerHTML = s.nodes.map((n) => `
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
    </tr>
  `).join("");

  document.querySelectorAll("#nodes-table-body tr").forEach((tr) => {
    tr.onclick = () => { state.selectedNodeId = tr.dataset.node; renderAll(); };
  });

  const mw = s.modality_weights;
  document.getElementById("fusion-mode-badge").textContent = mw.mode;
  document.getElementById("fusion-rationale").textContent = mw.rationale;
  const bars = [
    { label: "Optical Vision (CV)", val: mw.vision_cv, color: "#38bdf8" },
    { label: "Acoustic MEMS + ML", val: mw.acoustic_ml, color: "#34d399" },
    { label: "Bioacoustic Dead-Zone", val: mw.deadzone_index, color: "#c084fc" },
    { label: "Thermal IR Anomaly", val: mw.thermal_ir, color: "#f59e0b" },
  ];
  document.getElementById("weight-bars").innerHTML = bars.map((b) => `
    <div class="weight-row">
      <div style="display:flex;justify-content:space-between;"><span>${b.label}</span><strong>${(b.val * 100).toFixed(1)}%</strong></div>
      <div class="weight-track"><div class="weight-fill" style="width:${b.val * 100}%;background:${b.color};"></div></div>
    </div>
  `).join("");

  syncEnvControls(s.environment);
  if (s.fusion_rules) syncRuleControls(s.fusion_rules);
  renderPowerChart(s.power_history);

  document.getElementById("plugin-list").innerHTML = (s.plugins || []).map((p) => `
    <div class="plugin-item">
      <div class="slot-head"><strong>${p.name}</strong><span class="badge">${p.plugin_id} v${p.version}</span></div>
      <p class="muted">${p.description}</p>
      <p class="muted">Hooks: ${p.subscribed_hooks.map((h) => `<code>${h}</code>`).join(" ")}</p>
    </div>
  `).join("");

  document.getElementById("hook-trace").innerHTML = (s.hook_trace || []).length
    ? s.hook_trace.map((rec) => `
        <div class="trace-item">
          <div class="alert-meta"><span><code>${rec.hook_name}</code> → ${rec.plugin_id}</span><span>${rec.latency_ms} ms (${rec.status})</span></div>
          <pre style="margin:4px 0 0;font-size:0.74rem;color:#cbd5e1;white-space:pre-wrap;">${JSON.stringify(rec.output || rec.error || {}, null, 2)}</pre>
        </div>
      `).join("")
    : `<p class="muted">Inject a fire, wildlife, or tamper trigger to inspect live EventBus hook payloads.</p>`;

  renderMap();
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

  svg.innerHTML = `
    <line x1="${pad}" y1="${h - pad}" x2="${w - pad}" y2="${h - pad}" stroke="#243830" />
    <polyline fill="none" stroke="#34d399" stroke-width="2.5" points="${solarPts}" />
    <polyline fill="none" stroke="#f59e0b" stroke-width="2.2" points="${drawPts}" />
    <text x="${pad}" y="18" fill="#34d399" font-size="11">● Avg Trickle Solar (mW)</text>
    <text x="195" y="18" fill="#f59e0b" font-size="11">● Avg Power Draw (mW)</text>
    <text x="${w - 110}" y="18" fill="#93a89d" font-size="11">Peak: ${maxVal.toFixed(0)} mW</text>
  `;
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
  renderMap();
}

function startPulseLoop() {
  setInterval(() => {
    if (!state.snapshot) return;
    const hasPulse = state.snapshot.nodes.some(
      (n) => n.power_state === "ACTIVE_AI_INFERENCE" || n.power_state === "TAMPER_LOCKDOWN"
    );
    if (hasPulse && document.getElementById("tab-mesh").classList.contains("active")) {
      state.pulsePhase += 0.06;
      renderMap();
    }
  }, 60);
}

async function init() {
  const [stateResp, ctxResp, samplesResp] = await Promise.all([
    fetch("/api/state").then((r) => r.json()),
    fetch("/api/map/context").then((r) => r.json()),
    fetch("/api/samples").then((r) => r.json()),
  ]);
  state.snapshot = stateResp;
  state.mapContext = ctxResp;

  if (ctxResp.terrain_available) {
    const tImg = new Image();
    tImg.src = "/api/map/terrain.png";
    tImg.onload = renderMap;
    state.terrainImg = tImg;
  }

  renderAll();
  await recalculateCost();
  startPulseLoop();

  if (samplesResp.ml_ready && (samplesResp.images.length || samplesResp.audio.length)) {
    const bar = document.getElementById("sample-media-bar");
    const sel = document.getElementById("sample-media-select");
    const opts = [
      ...samplesResp.images.map((f) => `<option value="image:${f}">[Image] ${f}</option>`),
      ...samplesResp.audio.map((f) => `<option value="audio:${f}">[Audio] ${f}</option>`),
    ];
    sel.innerHTML = opts.join("");
    bar.classList.remove("hidden");
  }
}

// Tab switching
document.querySelectorAll(".tab-btn").forEach((btn) => {
  btn.onclick = () => {
    document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
    btn.classList.add("active");
    document.getElementById(`tab-${btn.dataset.tab}`).classList.add("active");
    if (btn.dataset.tab === "mesh") renderMap();
  };
});

// Map interactions
const mapCanvas = document.getElementById("nilgiris-map");
const tooltipEl = document.getElementById("map-tooltip");
const coordsEl = document.getElementById("map-coords");

mapCanvas.addEventListener("mousedown", (ev) => {
  const rect = mapCanvas.getBoundingClientRect();
  state.drag.active = true;
  state.drag.moved = false;
  state.drag.startX = ev.clientX;
  state.drag.startY = ev.clientY;
  state.drag.scaleX = mapCanvas.width / rect.width;
  state.drag.scaleY = mapCanvas.height / rect.height;
  state.drag.startWx = lonToWorldX(state.view.centerLon, state.view.zoom);
  state.drag.startWy = latToWorldY(state.view.centerLat, state.view.zoom);
});

window.addEventListener("mousemove", (ev) => {
  if (!state.drag.active) return;
  const dx = (ev.clientX - state.drag.startX) * state.drag.scaleX;
  const dy = (ev.clientY - state.drag.startY) * state.drag.scaleY;
  if (Math.hypot(dx, dy) > 4) state.drag.moved = true;
  state.view.centerLon = worldXToLon(state.drag.startWx - dx, state.view.zoom);
  state.view.centerLat = worldYToLat(state.drag.startWy - dy, state.view.zoom);
  renderMap();
});

window.addEventListener("mouseup", () => { state.drag.active = false; });

mapCanvas.addEventListener("mousemove", (ev) => {
  if (!state.snapshot) return;
  const rect = mapCanvas.getBoundingClientRect();
  const cx = ((ev.clientX - rect.left) / rect.width) * mapCanvas.width;
  const cy = ((ev.clientY - rect.top) / rect.height) * mapCanvas.height;
  const vp = getViewport(mapCanvas.width, mapCanvas.height);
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
    state.hoveredItem = { type: "node", id: hitNode.node_id };
    mapCanvas.style.cursor = "pointer";
    tooltipEl.innerHTML = `
      <strong>${hitNode.node_id} · ${hitNode.name}</strong><br/>
      Zone: ${hitNode.zone} (${hitNode.altitude_m}m)<br/>
      ${hitNode.coverage_angle_deg}° ${hitNode.mount_type} (${hitNode.canopy_height_ft}ft · ${hitNode.canopy_occlusion_pct}% shade)<br/>
      State: ${hitNode.power_state} · Bat ${hitNode.battery_pct}%<br/>
      Solar +${hitNode.solar_harvest_mw} mW / Draw -${hitNode.power_draw_mw} mW
    `;
    tooltipEl.style.left = `${Math.min(rect.width - 210, ev.clientX - rect.left + 14)}px`;
    tooltipEl.style.top = `${Math.max(10, ev.clientY - rect.top - 18)}px`;
    tooltipEl.classList.remove("hidden");
    renderMap();
  } else if (hitHotspot) {
    state.hoveredItem = { type: "hotspot", id: hitHotspot.hotspot_id };
    mapCanvas.style.cursor = "pointer";
    tooltipEl.innerHTML = `
      <strong>${hitHotspot.hotspot_id} (Macro FIRMS)</strong><br/>
      T4: ${hitHotspot.bright_ti4} K · FRP: ${hitHotspot.frp} MW · Conf: ${hitHotspot.confidence}<br/>
      Nearest Pod: ${hitHotspot.nearest_node_id} (${hitHotspot.distance_km} km)<br/>
      Status: ${hitHotspot.status}
    `;
    tooltipEl.style.left = `${Math.min(rect.width - 210, ev.clientX - rect.left + 14)}px`;
    tooltipEl.style.top = `${Math.max(10, ev.clientY - rect.top - 18)}px`;
    tooltipEl.classList.remove("hidden");
  } else {
    if (state.hoveredItem !== null) {
      state.hoveredItem = null;
      renderMap();
    }
    mapCanvas.style.cursor = "grab";
    tooltipEl.classList.add("hidden");
  }
});

mapCanvas.addEventListener("mouseleave", () => {
  state.hoveredItem = null;
  tooltipEl.classList.add("hidden");
});

mapCanvas.addEventListener("wheel", (ev) => {
  ev.preventDefault();
  const delta = ev.deltaY < 0 ? 0.28 : -0.28;
  state.view.zoom = Math.min(13.5, Math.max(9.6, state.view.zoom + delta));
  renderMap();
}, { passive: false });

mapCanvas.addEventListener("click", (ev) => {
  if (!state.snapshot || state.drag.moved) return;
  const rect = mapCanvas.getBoundingClientRect();
  const cx = ((ev.clientX - rect.left) / rect.width) * mapCanvas.width;
  const cy = ((ev.clientY - rect.top) / rect.height) * mapCanvas.height;
  for (const n of state.snapshot.nodes) {
    if (Math.hypot(cx - n._canvasX, cy - n._canvasY) <= 14) {
      state.selectedNodeId = n.node_id;
      renderAll();
      return;
    }
  }
});

document.getElementById("btn-zoom-in").onclick = () => {
  state.view.zoom = Math.min(13.5, state.view.zoom + 0.35);
  renderMap();
};
document.getElementById("btn-zoom-out").onclick = () => {
  state.view.zoom = Math.max(9.6, state.view.zoom - 0.35);
  renderMap();
};
document.getElementById("btn-zoom-reset").onclick = () => {
  state.view = { ...DEFAULT_VIEW };
  renderMap();
};
["lyr-terrain", "lyr-tiles", "lyr-roads", "lyr-hotspots", "lyr-links", "lyr-radii"].forEach((id) => {
  document.getElementById(id).onchange = renderMap;
});

// Simulation Controls
document.getElementById("target-node-select").onchange = (e) => {
  state.selectedNodeId = e.target.value;
  renderAll();
};

document.querySelectorAll("[data-trigger]").forEach((btn) => {
  btn.onclick = async () => {
    const out = await apiPost("/api/events/inject", {
      trigger_type: btn.dataset.trigger,
      node_id: state.selectedNodeId,
    });
    if (out.state) { state.snapshot = out.state; renderAll(); }
  };
});

document.getElementById("btn-replay-scenario").onclick = async () => {
  state.snapshot = await apiPost("/api/replay", { scenario: "subcanopy_and_corridor" });
  renderAll();
};

document.getElementById("btn-refresh-firms").onclick = async () => {
  state.snapshot = await apiPost("/api/hotspots/refresh", { prefer_live: true });
  renderAll();
};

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

document.getElementById("btn-reset-demo").onclick = async () => {
  state.snapshot = await apiPost("/api/reset");
  renderAll();
};

document.getElementById("btn-tick").onclick = async () => {
  state.snapshot = await apiPost("/api/tick", { minutes: 15 });
  renderAll();
};

document.getElementById("btn-autotick").onclick = (e) => {
  const running = e.target.dataset.running === "true";
  if (running) {
    clearInterval(state.autoTimer);
    state.autoTimer = null;
    e.target.dataset.running = "false";
    e.target.textContent = "Auto-Tick: OFF";
  } else {
    state.autoTimer = setInterval(async () => {
      state.snapshot = await apiPost("/api/tick", { minutes: 15 });
      renderAll();
    }, 2000);
    e.target.dataset.running = "true";
    e.target.textContent = "Auto-Tick: ON";
  }
};

document.querySelectorAll("[data-preset]").forEach((btn) => {
  btn.onclick = async () => {
    state.snapshot = await apiPost("/api/environment/preset", { preset: btn.dataset.preset });
    renderAll();
  };
});

["inp-vis", "inp-cloud", "inp-mist", "inp-shade", "inp-dropout", "inp-hour", "inp-wind", "inp-temp",
 "inp-rw-vis", "inp-rw-aud", "inp-rw-dz", "inp-rw-th", "inp-rw-thresh", "inp-rw-rain"].forEach((id) => {
  document.getElementById(id).oninput = (e) => {
    const vid = id.replace("inp-", "val-");
    document.getElementById(vid).textContent = e.target.value;
  };
});

document.getElementById("btn-apply-env").onclick = async () => {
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
};

document.getElementById("btn-apply-rules").onclick = async () => {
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
};

document.getElementById("cost-area-unit").addEventListener("change", (ev) => {
  const inp = document.getElementById("cost-area-val");
  const cur = Number(inp.value) || 12;
  inp.value = ev.target.value === "acres"
    ? Math.round(cur * ACRES_PER_KM2)
    : Math.max(1, Number((cur / ACRES_PER_KM2).toFixed(1)));
  recalculateCost();
});

document.getElementById("cost-density").addEventListener("change", (ev) => {
  const multMap = { corridor_sparse: 0.75, balanced_hybrid: 1.0, full_scale_dense: 1.5 };
  document.getElementById("cost-density-mult").value = multMap[ev.target.value] || 1.0;
  recalculateCost();
});

["cost-topology", "cost-density", "cost-density-mult", "cost-unit", "cost-area-unit", "cost-area-val",
 "cost-spacing", "cost-radius", "cost-corridor", "cost-gw", "cost-wakes"].forEach((id) => {
  document.getElementById(id).addEventListener("input", recalculateCost);
});

document.getElementById("btn-run-sample").onclick = async () => {
  const raw = document.getElementById("sample-media-select").value;
  const [media_type, filename] = raw.split(":");
  const btn = document.getElementById("btn-run-sample");
  btn.textContent = "Running Offline ML...";
  btn.disabled = true;
  try {
    const out = await apiPost("/api/events/run-sample-media", {
      media_type,
      filename,
      node_id: state.selectedNodeId,
    });
    if (out.state) { state.snapshot = out.state; renderAll(); }
  } finally {
    btn.textContent = "Run Offline ML Through Wake Pipeline";
    btn.disabled = false;
  }
};

init();
