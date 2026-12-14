const state = {
  snapshot: null,
  mapContext: null,
  selectedNodeId: "RYYN-02",
  hoveredNodeId: null,
  autoTimer: null,
  tileCache: new Map(),
  terrainImg: null,
  coverageRadiusM: 150,
  pulsePhase: 0,
  view: {
    centerLat: 11.505,
    centerLon: 76.625,
    zoom: 11.35,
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

const DEFAULT_VIEW = { centerLat: 11.505, centerLon: 76.625, zoom: 11.35 };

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
  const wx0 = cx - width / 2;
  const wy0 = cy - height / 2;
  return { z, wx0, wy0, width, height };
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
  // Scale bar (bottom-right, left of compass)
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

  // North compass badge (bottom-right corner)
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
  const showLinks = document.getElementById("lyr-links")?.checked ?? true;
  const showRadii = document.getElementById("lyr-radii")?.checked ?? true;

  // 1) Real SRTM Shaded Relief Terrain Backdrop
  if (showTerrain && state.terrainImg && state.terrainImg.complete && state.mapContext?.terrain_bounds) {
    const tb = state.mapContext.terrain_bounds;
    const tl = projectToCanvas(tb.lat_north, tb.lon_west, vp);
    const br = projectToCanvas(tb.lat_south, tb.lon_east, vp);
    ctx.drawImage(state.terrainImg, tl.x, tl.y, br.x - tl.x, br.y - tl.y);
  }

  // 2) Cached XYZ map tiles blended cleanly for waterbodies, borders, and labels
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
    ctx.globalAlpha = showTerrain ? 0.32 : 0.78;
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

  // 3) Subtle ecological zone context labels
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

  // 4) Styled OSM road hierarchy, natural peaks & settlements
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

    // Peaks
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

    // Settlements
    for (const st of state.mapContext.settlements || []) {
      const p = projectToCanvas(st.lat, st.lon, vp);
      if (p.x < -30 || p.x > width + 30 || p.y < -20 || p.y > height + 20) continue;
      const major = ["town", "city"].includes(st.place) || ["Masinagudi", "Mudumalai", "Gudalur", "Ooty", "Coonoor", "Theppakadu", "Bokkapuram"].some((k) => st.name.includes(k));
      if (!major && vp.zoom < 11.8) continue;

      ctx.fillStyle = major ? "#f8fafc" : "#cbd5e1";
      ctx.beginPath();
      ctx.arc(p.x, p.y, major ? 3.2 : 2.0, 0, Math.PI * 2);
      ctx.fill();
      ctx.font = major ? "bold 11px sans-serif" : "10px sans-serif";
      drawTextWithHalo(ctx, st.name, p.x + 6, p.y + 3, major ? "#f8fafc" : "#cbd5e1");
    }
  }

  // 5) LoRa mesh links from pods to closest gateway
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

  // 6) Latest TDOA acoustic triangulation rays + source marker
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

  // 7) Fog / Mist visibility haze overlay
  const vis = state.snapshot.environment.visibility_m;
  if (vis < 320) {
    const mistAlpha = Math.min(0.42, ((320 - vis) / 320) * 0.42);
    ctx.fillStyle = `rgba(210, 224, 226, ${mistAlpha})`;
    ctx.fillRect(0, 0, width, height);
  }

  // 8) RYYN-1 pods & LoRa gateways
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
    const isHovered = node.node_id === state.hoveredNodeId;
    const color = node.is_gateway ? "#38bdf8" : (colorByState[node.power_state] || "#34d399");

    // True geographic coverage radius (synced from cost tab, min visual floor)
    if (showRadii && !node.is_gateway && node.power_state !== "OFFLINE") {
      const rPx = Math.max(12, metersToPixels(state.coverageRadiusM * 2.0, node.lat, vp.z));
      ctx.fillStyle = node.power_state === "ACTIVE_AI_INFERENCE" ? "rgba(245, 158, 11, 0.16)" : "rgba(52, 211, 153, 0.08)";
      ctx.strokeStyle = node.power_state === "ACTIVE_AI_INFERENCE" ? "rgba(245, 158, 11, 0.45)" : "rgba(52, 211, 153, 0.28)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(p.x, p.y, rPx, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    // Active pulse ring on woken or tampered pod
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
  document.getElementById("kpi-solar").textContent = `Avg harvest ${lastPt.avg_solar_mw} mW vs draw ${lastPt.avg_draw_mw} mW`;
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
      <div class="insp-item"><span>Pod / Altitude</span><strong>${sel.node_id} (${sel.altitude_m}m)</strong></div>
      <div class="insp-item"><span>Mount Geometry</span><strong>${sel.mount_type} (${sel.canopy_occlusion_pct}% shade)</strong></div>
      <div class="insp-item"><span>Power State</span><strong>${sel.power_state}</strong></div>
      <div class="insp-item"><span>Solar vs Draw</span><strong>+${sel.solar_harvest_mw} mW / -${sel.power_draw_mw} mW</strong></div>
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
    : `<p class="muted">No events injected yet. Click any trigger button under the map to test MEMS wake → Edge AI → Hook dispatch.</p>`;

  document.getElementById("nodes-table-body").innerHTML = s.nodes.map((n) => `
    <tr class="${n.node_id === state.selectedNodeId ? "selected" : ""}" data-node="${n.node_id}">
      <td><strong>${n.node_id}</strong></td>
      <td>${n.name}<br><span class="muted">${n.zone}</span></td>
      <td>${n.mount_type}</td>
      <td>${n.canopy_occlusion_pct}%</td>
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
    <text x="${pad}" y="18" fill="#34d399" font-size="11">● Avg Solar Harvest (mW)</text>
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
  const cfg = {
    topology: document.getElementById("cost-topology").value,
    unit_cost_inr: Number(document.getElementById("cost-unit").value),
    grid_spacing_m: Number(document.getElementById("cost-spacing").value),
    coverage_radius_m: Number(document.getElementById("cost-radius").value),
    target_area_km2: Number(document.getElementById("cost-area").value),
    corridor_length_km: Number(document.getElementById("cost-corridor").value),
    gateway_cost_inr: Number(document.getElementById("cost-gw").value),
    expected_wakes_per_day: Number(document.getElementById("cost-wakes").value),
  };
  state.coverageRadiusM = cfg.coverage_radius_m;
  document.getElementById("val-spacing").textContent = cfg.grid_spacing_m;
  document.getElementById("val-radius").textContent = cfg.coverage_radius_m;
  document.getElementById("val-area").textContent = cfg.target_area_km2;
  document.getElementById("val-corridor").textContent = cfg.corridor_length_km;
  document.getElementById("val-daily-wakes").textContent = cfg.expected_wakes_per_day;

  const data = await apiPost("/api/cost/calculate", cfg);
  document.getElementById("tdoa-badge").textContent = data.tdoa_triangulation_feasible ? "TDOA Overlap: OK" : "TDOA Overlap: Sparse";
  document.getElementById("tdoa-note").textContent = data.tdoa_note;
  document.getElementById("cost-output").innerHTML = `
    <div class="cost-box"><span>RYYN-1 Probes</span><strong>${data.probe_count} pods</strong></div>
    <div class="cost-box"><span>Hilltop Gateways</span><strong>${data.gateway_count} gateway(s)</strong></div>
    <div class="cost-box"><span>Total CapEx</span><strong>₹${Number(data.total_capex_inr).toLocaleString("en-IN")}</strong></div>
    <div class="cost-box"><span>3-Year TCO (incl. OpEx)</span><strong>₹${Number(data.three_year_tco_inr).toLocaleString("en-IN")}</strong></div>
    <div class="cost-box"><span>Cost / km²</span><strong>₹${Number(data.cost_per_km2_inr).toLocaleString("en-IN")}</strong></div>
    <div class="cost-box"><span>No-Sun Autonomy</span><strong>${data.autonomy_days_no_sun} days</strong></div>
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

// Map interactions: pan, wheel zoom, hover tooltip, click select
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

  const hit = state.snapshot.nodes.find((n) => Math.hypot(cx - n._canvasX, cy - n._canvasY) <= 13);
  if (hit) {
    state.hoveredNodeId = hit.node_id;
    mapCanvas.style.cursor = "pointer";
    tooltipEl.innerHTML = `
      <strong>${hit.node_id} · ${hit.name}</strong><br/>
      Zone: ${hit.zone} (${hit.altitude_m}m)<br/>
      Mount: ${hit.mount_type} (${hit.canopy_occlusion_pct}% shade)<br/>
      State: ${hit.power_state} · Bat ${hit.battery_pct}%<br/>
      Solar +${hit.solar_harvest_mw} mW / Draw -${hit.power_draw_mw} mW
    `;
    tooltipEl.style.left = `${Math.min(rect.width - 210, ev.clientX - rect.left + 14)}px`;
    tooltipEl.style.top = `${Math.max(10, ev.clientY - rect.top - 18)}px`;
    tooltipEl.classList.remove("hidden");
    renderMap();
  } else {
    if (state.hoveredNodeId !== null) {
      state.hoveredNodeId = null;
      renderMap();
    }
    mapCanvas.style.cursor = "grab";
    tooltipEl.classList.add("hidden");
  }
});

mapCanvas.addEventListener("mouseleave", () => {
  state.hoveredNodeId = null;
  tooltipEl.classList.add("hidden");
});

mapCanvas.addEventListener("wheel", (ev) => {
  ev.preventDefault();
  const delta = ev.deltaY < 0 ? 0.28 : -0.28;
  state.view.zoom = Math.min(13.5, Math.max(10.2, state.view.zoom + delta));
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
  state.view.zoom = Math.max(10.2, state.view.zoom - 0.35);
  renderMap();
};
document.getElementById("btn-zoom-reset").onclick = () => {
  state.view = { ...DEFAULT_VIEW };
  renderMap();
};
["lyr-terrain", "lyr-tiles", "lyr-roads", "lyr-links", "lyr-radii"].forEach((id) => {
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

["inp-vis", "inp-cloud", "inp-mist", "inp-shade", "inp-dropout", "inp-hour", "inp-wind", "inp-temp"].forEach((id) => {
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
    fog_mode_active: vis < 180,
  });
  renderAll();
};

["cost-topology", "cost-unit", "cost-spacing", "cost-radius", "cost-area", "cost-corridor", "cost-gw", "cost-wakes"].forEach((id) => {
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
