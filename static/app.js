/* RYYN Forest Intelligence Mesh — Web Mercator Satellite/Worldview Engine & Motion UI */

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

const api = (path, body) =>
  fetch('/api/' + path, body === undefined ? {} : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }).then(async (res) => {
    if (!res.ok) {
      let detail = '';
      try { detail = (await res.json()).detail || ''; } catch (_) {}
      throw new Error(detail || String(res.status));
    }
    return res.json();
  });

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const deb = (fn, ms) => {
  let t;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
};
const esc = (s) => String(s).replace(/[&<>"]/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[m]));
const inr = (v) => '₹' + Math.round(v).toLocaleString('en-IN');
const pct = (v) => Math.round(v * 100) + '%';
const nice = (s) => String(s || '').replace(/_/g, ' ').toLowerCase();

/* ---------- Web Mercator Projection [0..1] ---------- */
const mx = (lon) => (lon + 180) / 360;
const my = (lat) => {
  const rad = Math.max(-85, Math.min(85, lat)) * (Math.PI / 180);
  return (1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2;
};
const invMx = (x) => x * 360 - 180;
const invMy = (y) => (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI;
const worldPx = (z) => 256 * Math.pow(2, z);
const toScreen = (lat, lon) => {
  const wp = worldPx(V.z);
  const cx = mx(V.lon) * wp;
  const cy = my(V.lat) * wp;
  return [W / 2 + (mx(lon) * wp - cx), H / 2 + (my(lat) * wp - cy)];
};
const screenToLatLon = (sx, sy) => {
  const wp = worldPx(V.z);
  const cx = mx(V.lon) * wp;
  const cy = my(V.lat) * wp;
  return [invMy((cy + sy - H / 2) / wp), invMx((cx + sx - W / 2) / wp)];
};

/* ---------- State ---------- */
const cv = $('#map');
const c = cv.getContext('2d');
const sheet = $('#sheet');
const body = $('#body');
const terrainImg = new Image();

let S = null;
let M = { pyro: [], corridor: [] };
let X = null;
let tab = 'mesh';
let bm = 'google_sat';
let sel = null;
let showAllSignals = false;
let autoTimer = null;
let W = 0;
let H = 0;
let dpr = 1;
let V = { lat: 11.495, lon: 76.64, z: 10.65 };
let cfg = { area: 12, unit: 15000 };
let layers = { res: true, road: true, link: true, rad: true, fire: true };
let drag = null;
let vel = [0, 0];
let moving = false;
let flyId = 0;
let dirty = true;
let lastSyncStr = '—';

const tileCache = new Map();
const MAX_TILES = 180;
const calm = deb(() => { moving = false; dirty = true; }, 110);
const touch = () => { moving = true; dirty = true; calm(); };

const BASEMAPS = {
  google_sat: {
    label: 'GOOGLE SATELLITE / NASA FIRMS / OSM',
    maxZoom: 17,
    url: (z, x, y) => `https://mt${(x + y) & 3}.google.com/vt/lyrs=s&x=${x}&y=${y}&z=${z}`,
  },
  google_topo: {
    label: 'GOOGLE TERRAIN / NASA FIRMS / OSM',
    maxZoom: 16,
    url: (z, x, y) => `https://mt${(x + y) & 3}.google.com/vt/lyrs=p&x=${x}&y=${y}&z=${z}`,
  },
  nasa_viirs: {
    label: 'NASA WORLDVIEW VIIRS / FIRMS / OSM',
    maxZoom: 9,
    url: (z, x, y) =>
      `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/VIIRS_NOAA20_CorrectedReflectance_TrueColor/default/2026-12-10/GoogleMapsCompatible_Level9/${z}/${y}/${x}.jpg`,
  },
  offline_relief: {
    label: 'BUNDLED SRTM RELIEF / NASA FIRMS SAMPLE / OSM',
    maxZoom: 0,
    url: null,
  },
};

terrainImg.src = '/api/map/terrain.png';
terrainImg.onload = () => { dirty = true; };

function toast(msg) {
  const el = $('#stat-msg');
  if (el) el.textContent = msg;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => S && updateFooter(), 2800);
}

/* ---------- Tile Loader with Bounding & Graceful Fallback ---------- */
function getTile(style, z, x, y) {
  const spec = BASEMAPS[style];
  if (!spec || !spec.url) return null;
  const n = 1 << z;
  if (y < 0 || y >= n) return null;
  const wx = ((x % n) + n) % n;
  const key = `${style}/${z}/${wx}/${y}`;
  const hit = tileCache.get(key);
  if (hit) return hit;

  if (tileCache.size >= MAX_TILES) {
    const oldest = tileCache.keys().next().value;
    tileCache.delete(oldest);
  }
  const img = new Image();
  img.crossOrigin = 'anonymous';
  const entry = { img, ready: false, failed: false };
  img.onload = () => { entry.ready = true; dirty = true; };
  img.onerror = () => { entry.failed = true; };
  img.src = spec.url(z, wx, y);
  tileCache.set(key, entry);
  return entry;
}

/* ---------- Map Context Ingestion ---------- */
const buildPathMercator = (rings, close) => {
  const p = new Path2D();
  for (const r of rings) {
    if (!r || !r.length) continue;
    r.forEach(([lat, lon], idx) => {
      const x = mx(lon);
      const y = my(lat);
      if (idx === 0) p.moveTo(x, y);
      else p.lineTo(x, y);
    });
    if (close) p.closePath();
  }
  return p;
};

api('map/context').then((m) => {
  const b = m.terrain_bounds || { lat_north: 11.655, lat_south: 11.345, lon_west: 76.455, lon_east: 76.825 };
  const isMajor = (r) => /trunk|primary/.test(r.highway || '');
  const reserves = m.reserves || [];
  const waterbodies = m.waterbodies || [];
  const waterways = m.waterways || [];
  const settlements = m.settlements || [];
  const peaks = m.peaks || [];
  const roads = m.roads || [];

  X = {
    bounds: b,
    mx0: mx(b.lon_west),
    my0: my(b.lat_north),
    mx1: mx(b.lon_east),
    my1: my(b.lat_south),
    resPath: buildPathMercator(reserves.flatMap((r) => r.rings || []), true),
    watPath: buildPathMercator(waterbodies.flatMap((w) => w.rings || []), true),
    wwPath: buildPathMercator(waterways.flatMap((w) => w.lines || []), false),
    majPath: buildPathMercator(roads.filter(isMajor).map((r) => r.pts || []), false),
    minPath: buildPathMercator(roads.filter((r) => !isMajor(r)).map((r) => r.pts || []), false),
    towns: settlements.filter((s) => /town|city/.test(s.place || '')),
    settlements,
    peaks,
    resLabels: reserves.map((r) => {
      const pts = (r.rings && r.rings[0]) || [];
      let sx = 0; let sy = 0;
      for (const [a, o] of pts) { sx += a; sy += o; }
      const n = pts.length || 1;
      return { name: r.name, lat: sx / n, lon: sy / n };
    }),
  };
  dirty = true;
}).catch(() => {});

/* ---------- Canvas Sizing & Rendering ---------- */
function size() {
  dpr = Math.min(window.devicePixelRatio || 1, 2);
  W = window.innerWidth;
  H = window.innerHeight;
  cv.width = Math.round(W * dpr);
  cv.height = Math.round(H * dpr);
  dirty = true;
  const activeTab = $('#tabs button.on');
  if (activeTab) glide($('#tabs'), activeTab, true);
  const activeBm = $('#basemaps button.on');
  if (activeBm) glide($('#basemaps'), activeBm, true);
  const activePr = $('#presets button.on');
  if (activePr) glide($('#presets'), activePr, true);
}

function labelText(txt, x, y, sizePx, color, strokeColor, align = 'left', weight = 700, boxes = null) {
  c.font = `${weight} ${sizePx}px Inter, system-ui, sans-serif`;
  if (boxes) {
    const w = c.measureText(txt).width + 8;
    const bx = align === 'center' ? x - w / 2 : x + 6;
    const by = y - sizePx / 2 - 2;
    for (const [ox, oy, ow, oh] of boxes) {
      if (bx < ox + ow && bx + w > ox && by < oy + oh && by + sizePx + 4 > oy) return false;
    }
    boxes.push([bx, by, w, sizePx + 4]);
  }
  c.textAlign = align;
  c.textBaseline = 'middle';
  c.lineJoin = 'round';
  c.lineWidth = 3.4;
  c.strokeStyle = strokeColor;
  c.strokeText(txt, align === 'center' ? x : x + 8, y);
  c.fillStyle = color;
  c.fillText(txt, align === 'center' ? x : x + 8, y);
  return true;
}

function drawTiles(wp, cx, cy, darkBasemap) {
  // Always lay bundled terrain relief underneath as fast zero-flicker fallback
  if (terrainImg.complete && terrainImg.naturalWidth && X) {
    const x0 = W / 2 + (X.mx0 * wp - cx);
    const y0 = H / 2 + (X.my0 * wp - cy);
    const x1 = W / 2 + (X.mx1 * wp - cx);
    const y1 = H / 2 + (X.my1 * wp - cy);
    if (!darkBasemap) {
      c.fillStyle = '#dfe7dd';
      c.fillRect(0, 0, W, H);
    } else {
      c.fillStyle = '#1d3123';
      c.fillRect(0, 0, W, H);
    }
    c.save();
    c.globalAlpha = darkBasemap ? 0.55 : 0.92;
    c.drawImage(terrainImg, x0, y0, x1 - x0, y1 - y0);
    c.restore();
  } else {
    c.fillStyle = darkBasemap ? '#1d3123' : '#e4ece2';
    c.fillRect(0, 0, W, H);
  }

  const spec = BASEMAPS[bm];
  if (!spec || !spec.url) {
    // Rich emerald tint for offline relief
    c.fillStyle = 'rgba(38, 86, 54, 0.20)';
    c.fillRect(0, 0, W, H);
    return;
  }

  const tz = Math.max(5, Math.min(spec.maxZoom, Math.floor(V.z)));
  const n = 1 << tz;
  const tileWorldPx = wp / n;
  const leftWorld = cx - W / 2;
  const topWorld = cy - H / 2;
  const tx0 = Math.floor(leftWorld / tileWorldPx);
  const tx1 = Math.floor((leftWorld + W) / tileWorldPx);
  const ty0 = Math.max(0, Math.floor(topWorld / tileWorldPx));
  const ty1 = Math.min(n - 1, Math.floor((topWorld + H) / tileWorldPx));

  for (let ty = ty0; ty <= ty1; ty++) {
    for (let tx = tx0; tx <= tx1; tx++) {
      const tile = getTile(bm, tz, tx, ty);
      if (tile && tile.ready && !tile.failed) {
        const sx = W / 2 + (tx * tileWorldPx - cx);
        const sy = H / 2 + (ty * tileWorldPx - cy);
        c.drawImage(tile.img, sx, sy, tileWorldPx + 0.6, tileWorldPx + 0.6);
      }
    }
  }

  if (darkBasemap) {
    // Gentle atmospheric grade so crisp green reserve tones & white boundary lines pop
    c.fillStyle = 'rgba(13, 36, 22, 0.14)';
    c.fillRect(0, 0, W, H);
  }
}

function draw() {
  dirty = false;
  const wp = worldPx(V.z);
  const cx = mx(V.lon) * wp;
  const cy = my(V.lat) * wp;
  const isSat = bm === 'google_sat' || bm === 'nasa_viirs';

  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.clearRect(0, 0, W, H);

  // 1. Satellite / Topo / Worldview / Hillshade Tiles
  drawTiles(wp, cx, cy, isSat);

  // 2. Vector GIS Overlays in exact Mercator world space
  if (X) {
    c.save();
    c.setTransform(wp * dpr, 0, 0, wp * dpr, (W / 2 - cx) * dpr, (H / 2 - cy) * dpr);

    if (layers.res) {
      c.fillStyle = isSat ? 'rgba(34, 197, 94, 0.05)' : 'rgba(25, 108, 68, 0.12)';
      c.fill(X.resPath);
      c.strokeStyle = isSat ? 'rgba(244, 250, 243, 0.72)' : 'rgba(22, 92, 59, 0.55)';
      c.lineWidth = 1.6 / wp;
      c.stroke(X.resPath);
    }

    // Waterbodies & rivers
    c.fillStyle = isSat ? 'rgba(30, 88, 125, 0.42)' : 'rgba(145, 200, 228, 0.78)';
    c.fill(X.watPath);
    c.strokeStyle = isSat ? 'rgba(120, 195, 232, 0.35)' : 'rgba(102, 166, 204, 0.8)';
    c.lineWidth = 1.0 / wp;
    c.stroke(X.wwPath);

    if (layers.road) {
      if (!moving || V.z >= 11.4) {
        c.strokeStyle = isSat ? 'rgba(255, 255, 255, 0.22)' : 'rgba(255, 255, 255, 0.65)';
        c.lineWidth = 1.0 / wp;
        c.stroke(X.minPath);
      }
      c.strokeStyle = isSat ? 'rgba(255, 248, 225, 0.55)' : 'rgba(126, 138, 131, 0.72)';
      c.lineWidth = 2.4 / wp;
      c.stroke(X.majPath);
      c.strokeStyle = isSat ? 'rgba(255, 252, 242, 0.75)' : '#ffffff';
      c.lineWidth = 1.3 / wp;
      c.stroke(X.majPath);
    }
    c.restore();
  }

  const labelBoxes = [];
  const labelInk = isSat ? '#f7fbf6' : '#1b2b21';
  const labelStroke = isSat ? 'rgba(10, 22, 15, 0.86)' : 'rgba(247, 250, 246, 0.92)';

  // Reserve & Settlement & Peak Labels (with collision culling)
  if (X && !moving) {
    if (layers.res) {
      for (const r of X.resLabels) {
        const [sx, sy] = toScreen(r.lat, r.lon);
        if (sx < -60 || sx > W + 60 || sy < 40 || sy > H - 40) continue;
        labelText(r.name, sx, sy, 11.5, isSat ? '#e5f6e8' : '#125c42', labelStroke, 'center', 700, labelBoxes);
      }
    }
    if (layers.road) {
      const places = V.z > 12.1 ? X.settlements : X.towns;
      for (const s of places) {
        const [sx, sy] = toScreen(s.lat, s.lon);
        if (sx < 20 || sx > W - 360 || sy < 70 || sy > H - 60) continue;
        const ok = labelText(s.name, sx, sy, 11, labelInk, labelStroke, 'left', 700, labelBoxes);
        if (ok) {
          c.beginPath();
          c.arc(sx, sy, 2.4, 0, Math.PI * 2);
          c.fillStyle = isSat ? '#ffffff' : '#506055';
          c.fill();
        }
      }
    }
    if (V.z > 11.2) {
      for (const p of X.peaks) {
        const [sx, sy] = toScreen(p.lat, p.lon);
        if (sx < 20 || sx > W - 360 || sy < 70 || sy > H - 60) continue;
        labelText(p.name, sx, sy, 10, isSat ? '#d5e6d8' : '#4a5a50', labelStroke, 'left', 600, labelBoxes);
      }
    }
  }

  if (!S) return;

  // 3. LoRa Mesh Links
  if (layers.link) {
    const gws = S.nodes.filter((n) => n.is_gateway);
    if (gws.length) {
      c.save();
      c.strokeStyle = isSat ? 'rgba(134, 239, 172, 0.34)' : 'rgba(23, 107, 75, 0.25)';
      c.lineWidth = 1.1;
      c.setLineDash([4, 4]);
      for (const n of S.nodes) {
        if (n.is_gateway || n.power_state === 'OFFLINE') continue;
        let near = gws[0];
        let best = Infinity;
        for (const g of gws) {
          const d = (n.lat - g.lat) ** 2 + (n.lon - g.lon) ** 2;
          if (d < best) { best = d; near = g; }
        }
        const [x1, y1] = toScreen(n.lat, n.lon);
        const [x2, y2] = toScreen(near.lat, near.lon);
        c.beginPath();
        c.moveTo(x1, y1);
        c.lineTo(x2, y2);
        c.stroke();
      }
      c.restore();
    }
  }

  // 4. NASA FIRMS Thermal Hotspots with Radial Bloom Glow
  if (layers.fire) {
    for (const h of S.hotspots || []) {
      const [hx, hy] = toScreen(h.latitude, h.longitude);
      const rGlow = Math.max(24, Math.min(48, 22 + (V.z - 9.5) * 7));
      const grad = c.createRadialGradient(hx, hy, 2, hx, hy, rGlow);
      grad.addColorStop(0, 'rgba(255, 118, 26, 0.72)');
      grad.addColorStop(0.42, 'rgba(255, 92, 22, 0.26)');
      grad.addColorStop(1, 'rgba(255, 92, 22, 0)');
      c.fillStyle = grad;
      c.beginPath();
      c.arc(hx, hy, rGlow, 0, Math.PI * 2);
      c.fill();

      c.save();
      c.translate(hx, hy);
      c.rotate(Math.PI / 4);
      c.fillStyle = '#ff5e1a';
      c.strokeStyle = '#ffffff';
      c.lineWidth = 1.6;
      c.fillRect(-5, -5, 10, 10);
      c.strokeRect(-5, -5, 10, 10);
      c.restore();
    }
  }

  // 5. Pyro-Guard Plume & Upwind Approach Route
  const pyroInc = tab === 'pyro' ? M.pyro[0] : null;
  if (pyroInc) {
    const [ox, oy] = toScreen(...pyroInc.origin);
    const [ex, ey] = toScreen(...pyroInc.spread[2].point);
    const [ax, ay] = toScreen(...pyroInc.approach);
    const dx = ex - ox;
    const dy = ey - oy;

    c.save();
    c.beginPath();
    c.moveTo(ox, oy);
    c.lineTo(ex - dy * 0.34, ey + dx * 0.34);
    c.lineTo(ex + dy * 0.34, ey - dx * 0.34);
    c.closePath();
    c.fillStyle = 'rgba(238, 104, 36, 0.22)';
    c.fill();
    c.strokeStyle = '#ff6d2e';
    c.lineWidth = 1.6;
    c.setLineDash([5, 4]);
    c.stroke();
    c.setLineDash([]);

    for (const s of pyroInc.spread) {
      const [sx, sy] = toScreen(...s.point);
      c.beginPath();
      c.arc(sx, sy, 3.8, 0, Math.PI * 2);
      c.fillStyle = '#ff6d2e';
      c.fill();
      labelText(`${s.hours}h`, sx, sy, 10, '#fff2eb', 'rgba(130, 38, 10, 0.9)', 'left', 700);
    }

    c.beginPath();
    c.moveTo(ax, ay);
    c.lineTo(ox, oy);
    c.strokeStyle = '#34d399';
    c.lineWidth = 2;
    c.stroke();
    c.beginPath();
    c.arc(ax, ay, 5.5, 0, Math.PI * 2);
    c.fillStyle = '#10b981';
    c.fill();
    c.strokeStyle = '#fff';
    c.lineWidth = 1.6;
    c.stroke();
    labelText('Crew Approach', ax, ay, 10.5, '#d1fae5', 'rgba(6, 48, 32, 0.9)', 'left', 700);
    c.restore();
  }

  // 6. CorridorPulse Trajectory Vectors & Village Shield Halos
  if (tab === 'corr') {
    for (const t of M.corridor.slice(0, 6)) {
      const [fx, fy] = toScreen(...t.from);
      const [tx, ty] = toScreen(...t.to);
      const [vx, vy] = toScreen(...t.village_pos);
      const col = t.alert ? '#ff6b2b' : '#34d399';

      c.save();
      c.beginPath();
      c.moveTo(fx, fy);
      c.lineTo(tx, ty);
      c.strokeStyle = col;
      c.lineWidth = 2.4;
      c.stroke();
      c.beginPath();
      c.arc(tx, ty, 4, 0, Math.PI * 2);
      c.fillStyle = col;
      c.fill();

      c.beginPath();
      c.arc(vx, vy, 9, 0, Math.PI * 2);
      c.strokeStyle = col;
      c.lineWidth = 1.6;
      c.stroke();
      labelText(t.village, vx, vy, 10.5, labelInk, labelStroke, 'left', 700);
      c.restore();
    }
  }

  // 7. Sensor Pods & Gateways
  for (const n of S.nodes || []) {
    const [nx, ny] = toScreen(n.lat, n.lon);
    if (n.is_gateway) {
      c.save();
      c.fillStyle = '#15221b';
      c.strokeStyle = '#ffffff';
      c.lineWidth = 1.8;
      c.beginPath();
      c.roundRect(nx - 6, ny - 6, 12, 12, 3);
      c.fill();
      c.stroke();
      c.fillStyle = '#5eead4';
      c.beginPath();
      c.arc(nx, ny, 2, 0, Math.PI * 2);
      c.fill();
      c.restore();
    } else {
      const isOff = n.power_state === 'OFFLINE';
      const isWake = /ACTIVE|TAMPER/.test(n.power_state);
      const fill = isOff ? '#94a3b8' : isWake ? '#f97316' : '#22c55e';
      const radPx = Math.max(14, (wp / 40075000) * 180);

      if (layers.rad && V.z >= 10.1 && !isOff) {
        c.beginPath();
        c.arc(nx, ny, radPx, 0, Math.PI * 2);
        c.fillStyle = isWake ? 'rgba(249, 115, 22, 0.14)' : 'rgba(34, 197, 94, 0.11)';
        c.fill();
        c.strokeStyle = isWake ? 'rgba(249, 115, 22, 0.45)' : 'rgba(134, 239, 172, 0.36)';
        c.lineWidth = 1;
        c.stroke();
      }

      if (sel === n.node_id) {
        c.beginPath();
        c.arc(nx, ny, 11, 0, Math.PI * 2);
        c.strokeStyle = '#ffffff';
        c.lineWidth = 2;
        c.stroke();
      }

      c.beginPath();
      c.arc(nx, ny, 5.2, 0, Math.PI * 2);
      c.fillStyle = fill;
      c.fill();
      c.strokeStyle = '#ffffff';
      c.lineWidth = 1.7;
      c.stroke();

      if (!moving && (V.z >= 11.15 || sel === n.node_id)) {
        labelText(n.node_id, nx, ny, 10, labelInk, labelStroke, 'left', 700, labelBoxes);
      }
    }
  }
}

(function loop() {
  if (dirty) draw();
  requestAnimationFrame(loop);
})();

/* ---------- Camera & Pointer Interactions ---------- */
function fly(lat, lon, z) {
  const id = ++flyId;
  const start = { ...V };
  const t0 = performance.now();
  (function step(now) {
    if (id !== flyId) return;
    const k = Math.min(1, (now - t0) / 560);
    const e = 1 - Math.pow(1 - k, 3);
    V.lat = start.lat + (lat - start.lat) * e;
    V.lon = start.lon + (lon - start.lon) * e;
    V.z = start.z + (z - start.z) * e;
    updateCoordLabel(V.lat, V.lon);
    dirty = true;
    if (k < 1) requestAnimationFrame(step);
  })(t0);
}

const flyTo = (lat, lon, z = 12.2) => {
  const targetZ = Math.max(V.z, z);
  const offsetLon = window.innerWidth > 780 ? 0.045 / Math.pow(2, targetZ - 10.65) : 0;
  fly(lat, lon + offsetLon, targetZ);
};

function updateCoordLabel(lat, lon) {
  const el = $('#coords');
  if (el) el.innerHTML = `${lat.toFixed(2)}° N &nbsp;/&nbsp; ${lon.toFixed(2)}° E`;
}

$('#zoom-in').onclick = () => fly(V.lat, V.lon, Math.min(15.5, V.z + 0.65));
$('#zoom-out').onclick = () => fly(V.lat, V.lon, Math.max(9.4, V.z - 0.65));
$('#recenter').onclick = () => {
  if (S && S.nodes && S.nodes.length) {
    const la = S.nodes.reduce((a, n) => a + n.lat, 0) / S.nodes.length;
    const lo = S.nodes.reduce((a, n) => a + n.lon, 0) / S.nodes.length;
    fly(la, lo + (window.innerWidth > 780 ? 0.04 : 0), 10.65);
  } else {
    fly(11.495, 76.64, 10.65);
  }
};

cv.onpointerdown = (e) => {
  cv.setPointerCapture(e.pointerId);
  vel = [0, 0];
  flyId++;
  drag = { x: e.clientX, y: e.clientY, t: performance.now(), moved: 0 };
};

cv.onpointermove = (e) => {
  const [mlat, mlon] = screenToLatLon(e.clientX, e.clientY);
  if (!drag) {
    updateCoordLabel(mlat, mlon);
    return;
  }
  const dx = e.clientX - drag.x;
  const dy = e.clientY - drag.y;
  const now = performance.now();
  const dt = Math.max(1, now - drag.t);
  const wp = worldPx(V.z);
  V.lon = invMx(mx(V.lon) - dx / wp);
  V.lat = invMy(my(V.lat) - dy / wp);
  vel = [dx / dt, dy / dt];
  drag.moved += Math.abs(dx) + Math.abs(dy);
  drag.x = e.clientX;
  drag.y = e.clientY;
  drag.t = now;
  updateCoordLabel(V.lat, V.lon);
  touch();
};

cv.onpointerup = (e) => {
  if (!drag) return;
  const wasDrag = drag.moved > 4;
  drag = null;
  if (wasDrag) coast();
  else pickNode(e);
};
cv.onpointercancel = () => { drag = null; };

function coast() {
  if (drag) return;
  vel = [vel[0] * 0.92, vel[1] * 0.92];
  if (Math.hypot(vel[0], vel[1]) < 0.025) return;
  const wp = worldPx(V.z);
  V.lon = invMx(mx(V.lon) - (vel[0] * 16) / wp);
  V.lat = invMy(my(V.lat) - (vel[1] * 16) / wp);
  touch();
  requestAnimationFrame(coast);
}

cv.addEventListener('wheel', (e) => {
  e.preventDefault();
  flyId++;
  const [latBefore, lonBefore] = screenToLatLon(e.clientX, e.clientY);
  const zNext = Math.min(16, Math.max(9.2, V.z - e.deltaY * 0.0022));
  V.z = zNext;
  const [latAfter, lonAfter] = screenToLatLon(e.clientX, e.clientY);
  V.lat += latBefore - latAfter;
  V.lon += lonBefore - lonAfter;
  updateCoordLabel(V.lat, V.lon);
  touch();
}, { passive: false });

function pickNode(e) {
  if (!S) return;
  let best = null;
  let minD = 18;
  for (const n of S.nodes || []) {
    const [nx, ny] = toScreen(n.lat, n.lon);
    const d = Math.hypot(nx - e.clientX, ny - e.clientY);
    if (d < minD) { minD = d; best = n; }
  }
  sel = best ? best.node_id : null;
  showCard();
  dirty = true;
}

function showCard() {
  const n = S && S.nodes.find((node) => node.node_id === sel);
  const card = $('#card');
  card.classList.toggle('on', Boolean(n));
  if (!n) return;
  card.innerHTML = `
    <div class="card-head">
      <b>${esc(n.name)}</b>
      <button type="button" class="card-close" id="card-close" aria-label="Close pod card">×</button>
    </div>
    <div class="m">${esc(n.zone)} · ${Math.round(n.altitude_m)} m</div>
    <div class="row"><span>Battery</span><b>${n.battery_pct}%</b></div>
    <div class="row"><span>State</span><span>${nice(n.power_state)}</span></div>
    <div class="row"><span>MEMS wakes</span><span>${n.wake_count}</span></div>
  `;
  const cls = $('#card-close');
  if (cls) cls.onclick = () => { sel = null; showCard(); dirty = true; };
}

/* ---------- Icons ---------- */
const IC = {
  pod: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m17 14 3 3.3a1 1 0 0 1-.7 1.7H4.7a1 1 0 0 1-.7-1.7L7 14h-.3a1 1 0 0 1-.7-1.7L9 9h-.2A1 1 0 0 1 8 7.3L12 3l4 4.3a1 1 0 0 1-.8 1.7H15l3 3.3a1 1 0 0 1-.7 1.7H17Z"/><path d="M12 22v-3"/></svg>',
  gw: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4.9 19.1C1 15.2 1 8.8 4.9 4.9"/><path d="M7.8 16.2c-2.3-2.3-2.3-6.1 0-8.5"/><circle cx="12" cy="12" r="2"/><path d="M16.2 7.8c2.3 2.3 2.3 6.1 0 8.5"/><path d="M19.1 4.9C23 8.8 23 15.1 19.1 19"/></svg>',
  warn: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>',
  pulse: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 12h-4l-3 9L9 3l-3 9H2"/></svg>',
  clock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>',
  leaf: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10Z"/><path d="M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12"/></svg>',
  temp: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 4v10.54a4 4 0 1 1-4 0V4a2 2 0 0 1 4 0Z"/></svg>',
  drop: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22a7 7 0 0 0 7-7c0-2-1-3.9-3-5.5s-3.5-4-4-6.5c-.5 2.5-2 4.9-4 6.5C6 11.1 5 13 5 15a7 7 0 0 0 7 7z"/></svg>',
  wind: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.7 7.7a2.5 2.5 0 1 1 1.8 4.3H2"/><path d="M9.6 4.6A2 2 0 1 1 11 8H2"/><path d="M12.6 19.4A2 2 0 1 0 14 16H2"/></svg>',
};

/* ---------- Views ---------- */
const VIEW = {
  mesh() {
    const f = S.fleet_summary;
    const e = S.environment;
    const w = S.modality_weights;
    const nodes = S.nodes || [];
    const gateways = nodes.filter((n) => n.is_gateway).length;
    const alerts = S.alerts || [];
    const visibleAlerts = showAllSignals ? alerts : alerts.slice(0, 3);
    const healthPct = Math.round(f.total_pods ? (f.online_pods / f.total_pods) * 100 : 0);
    const fogActive = Boolean(e.fog_mode_active || e.visibility_m < 200);

    return `
      <div class="ops-kpis">
        <div class="ops-kpi" data-tilt>
          <span class="ops-icon">${IC.pod}</span>
          <small>ACTIVE PODS</small>
          <b>${f.online_pods}</b>
          <em>of ${f.total_pods} online</em>
        </div>
        <div class="ops-kpi" data-tilt>
          <span class="ops-icon">${IC.gw}</span>
          <small>GATEWAYS</small>
          <b>${String(gateways).padStart(2, '0')}</b>
          <em>mesh relays</em>
        </div>
        <div class="ops-kpi" data-tilt>
          <span class="ops-icon warn">${IC.warn}</span>
          <small>ALERTS</small>
          <b>${String(alerts.length).padStart(2, '0')}</b>
          <em>${alerts.length ? 'active wakes' : 'all clear'}</em>
        </div>
      </div>

      <section class="ops-section">
        <div class="section-title">
          ${IC.pulse}
          <span>NETWORK HEALTH</span>
          <span class="health-tag ${fogActive ? 'warn' : ''}"><i></i>${fogActive ? 'Fog Degraded' : 'Optimal'}</span>
        </div>
        <div class="health-value">${healthPct}<small>%</small></div>
        <div class="health-track"><i style="width:${healthPct}%"></i></div>
        <div class="health-caption">
          <span>${f.online_pods}/${f.total_pods} pods connected</span>
          <span>${f.avg_battery_pct}% avg. battery</span>
        </div>
      </section>

      <section class="ops-section">
        <div class="section-title">
          ${IC.clock}
          <span>RECENT SIGNALS</span>
          <button type="button" class="quiet-btn" id="all-signals">${showAllSignals ? 'Show less ↑' : `View all${alerts.length > 3 ? ` (${alerts.length})` : ''} →`}</button>
        </div>
        <div class="signals-list">
          ${
            visibleAlerts.map((a) => `
              <div class="signal" data-tilt data-n="${esc(a.node_id)}">
                <i class="signal-mark ${/fire|heat|thermal|smoke/i.test(a.title) ? 'hot' : ''}"></i>
                <div>
                  <b>${esc(a.title)}</b>
                  <small>${esc(a.summary)}</small>
                </div>
                <span class="sev-pill ${esc(String(a.severity || '').toLowerCase())}">${esc(String(a.severity || 'info'))}</span>
              </div>
            `).join('') || `
              <div class="signal-empty">
                <i></i>
                <span>All quiet across the reserve</span>
                <small>MEMS nodes idling at 1.2 mW deep sleep</small>
              </div>
            `
          }
        </div>
      </section>

      <section class="ops-section">
        <div class="section-title">${IC.leaf}<span>ENVIRONMENT</span></div>
        <div class="env-grid">
          <div>${IC.temp}<b>${Number(e.ambient_temp_c || 0).toFixed(1)}°C</b><small>Temp</small></div>
          <div>${IC.drop}<b>${Math.round(Number(e.rain_mist_pct || 0))}%</b><small>Humidity</small></div>
          <div>${IC.wind}<b>${Number(e.wind_speed_kmh || 0).toFixed(0)} km/h</b><small>Wind</small></div>
        </div>
      </section>

      <button type="button" class="pbtn mag" id="replay">
        <span class="prog-fill" aria-hidden="true"></span>
        <span class="pbtn-text">▶ &nbsp; Run field simulation →</span>
      </button>

      <details class="advanced">
        <summary>Sensor diagnostics &amp; environment controls</summary>
        <h3>Conditions Preset</h3>
        <nav class="seg" id="presets" aria-label="Environment condition presets">
          <i class="pill" aria-hidden="true"></i>
          <button type="button" data-p="clear_morning">Clear</button>
          <button type="button" data-p="dry_fire_afternoon">Dry</button>
          <button type="button" data-p="fog_descends">Fog</button>
        </nav>
        <div class="row"><span>Visibility</span><span class="m" id="vis">${Math.round(e.visibility_m)} m</span></div>
        <input type="range" id="vr" min="30" max="2500" value="${Math.min(2500, Math.round(e.visibility_m))}" />
        <div class="row">
          <span>Fog mode (Hour-12 twist)</span>
          <label class="sw"><input type="checkbox" id="fog" ${e.fog_mode_active ? 'checked' : ''} /><u></u></label>
        </div>
        <div class="row">
          <span>Auto-tick simulation (2s)</span>
          <label class="sw"><input type="checkbox" id="autotick" ${autoTimer ? 'checked' : ''} /><u></u></label>
        </div>
        <h3>Modality Sensor Trust</h3>
        ${[
          ['vision_cv', 'Vision CV'],
          ['acoustic_ml', 'Acoustic ML'],
          ['thermal_ir', 'Thermal IR'],
          ['deadzone_index', 'Canopy / Dead-zone'],
        ].map(([k, label]) => `
          <div class="row" style="padding-bottom:0"><span>${label}</span><span class="m" id="wv-${k}">${pct(w[k])}</span></div>
          <div class="bar"><i id="wb-${k}" style="width:${w[k] * 100}%"></i></div>
        `).join('')}
        <button type="button" class="hold" id="reset"><i></i><span>Hold 0.8s to reset fleet</span></button>
      </details>
    `;
  },

  pyro() {
    const L = M.pyro || [];
    if (!L.length) {
      return `
        <div class="module-banner">
          <span class="module-glyph fire-glyph">↗</span>
          <div><b>Pyro-Guard</b><small>Wind-driven fire spread &amp; crew approach</small></div>
          <span class="module-state">STANDBY</span>
        </div>
        <section class="module-empty">
          <span class="module-empty-icon">⌁</span>
          <b>No active fire incidents</b>
          <p>Trigger a sub-canopy thermal anomaly to forecast 1h–4h spread vectors and compute the safest upwind crew approach point.</p>
        </section>
        <button type="button" class="module-action mag" data-module-sim="fire">
          <span class="prog-fill" aria-hidden="true"></span>
          <span class="pbtn-text">Run fire scenario →</span>
        </button>
      `;
    }
    const p = L[0];
    return `
      <div class="module-banner">
        <span class="module-glyph fire-glyph">↗</span>
        <div><b>Pyro-Guard</b><small>Wind-driven fire spread &amp; crew approach</small></div>
        <span class="module-state alert-state">ACTIVE</span>
      </div>
      <div class="kpi">
        <div><b>${p.heading_deg}°</b><span>Spread heading</span></div>
        <div><b>${p.ros_kmh}</b><span>km/h ROS</span></div>
        <div><b>${pct(p.confidence)}</b><span>Confidence</span></div>
      </div>
      <div class="subh">Projected Perimeter Distance</div>
      ${p.spread.map((s) => `<div class="row"><span>+${s.hours} h envelope</span><b>${s.km} km</b></div>`).join('')}
      <div class="subh">Upwind Crew Approach</div>
      <p style="font-size:11.5px;color:#314237;line-height:1.55">${esc(p.advice)}</p>
      <div class="row"><span>Origin pod: <b>${esc(p.node_id)}</b></span><span class="m">Wind ${p.wind_kmh} km/h</span></div>
      ${L.length > 1 ? `
        <div class="subh">Earlier Incidents</div>
        <div class="signals-list">
          ${L.slice(1, 5).map((x) => `
            <div class="al" data-tilt data-n="${esc(x.node_id)}">
              <div><b>${esc(x.node_id)}</b><small>${x.heading_deg}° vector at ${x.ros_kmh} km/h</small></div>
              <span class="sev-pill high">${pct(x.confidence)}</span>
            </div>
          `).join('')}
        </div>
      ` : ''}
      <button type="button" class="module-action mag" data-module-sim="fire">
        <span class="prog-fill" aria-hidden="true"></span>
        <span class="pbtn-text">Inject another thermal anomaly →</span>
      </button>
    `;
  },

  corr() {
    const t = M.corridor || [];
    return `
      <div class="module-banner">
        <span class="module-glyph corridor-glyph">⌁</span>
        <div><b>CorridorPulse</b><small>30-minute wildlife movement &amp; village alerts</small></div>
        <span class="module-state ${t.some((x) => x.alert) ? 'alert-state' : ''}">${t.length ? 'TRACKING' : 'STANDBY'}</span>
      </div>
      ${
        t.length
          ? `<div class="subh">Active Corridor Trajectories</div>
             <div class="signals-list">
               ${t.slice(0, 6).map((x) => `
                 <div class="al" data-tilt data-n="${esc(x.node_id)}">
                   <div>
                     <b><span class="dot ${x.alert ? 'high' : ''}"></span>${esc(x.species)}</b>
                     <small>Heading ${x.heading_deg}° → ${esc(x.village)} (${x.km_to_village} km remaining)</small>
                     ${x.alert ? `<span class="badge">Village proximity ETA · ${x.eta_min} min</span>` : ''}
                   </div>
                 </div>
               `).join('')}
             </div>
             <button type="button" class="module-action mag" data-module-sim="wildlife">
               <span class="prog-fill" aria-hidden="true"></span>
               <span class="pbtn-text">Simulate another movement →</span>
             </button>`
          : `<section class="module-empty">
               <span class="module-empty-icon">⌁</span>
               <b>No active movement tracks</b>
               <p>CorridorPulse projects 30-minute animal trajectories and flags paths approaching Nilgiri buffer settlements.</p>
             </section>
             <button type="button" class="module-action mag" data-module-sim="wildlife">
               <span class="prog-fill" aria-hidden="true"></span>
               <span class="pbtn-text">Run wildlife scenario →</span>
             </button>`
      }
    `;
  },

  cost() {
    return `
      <div class="module-banner">
        <span class="module-glyph">▤</span>
        <div><b>Deployment Calculator</b><small>Nilgiri coverage area &amp; unit capex sizing</small></div>
        <span class="module-state">CONFIG</span>
      </div>
      <div class="row"><span>Protected area</span><b id="ca">${cfg.area} km²</b></div>
      <input type="range" id="area" min="1" max="200" value="${cfg.area}" />
      <div class="row"><span>Unit probe cost</span><b id="cu">${inr(cfg.unit)}</b></div>
      <input type="range" id="unit" min="5000" max="40000" step="500" value="${cfg.unit}" />
      <div id="cr" style="margin-top:12px"><div class="sk-block"></div></div>
    `;
  },
};

/* ---------- Rendering & Transitions ---------- */
function glide(nav, targetBtn, instant) {
  if (!nav || !targetBtn) return;
  const pill = $('.pill', nav);
  if (!pill) return;
  if (instant) pill.style.transition = 'none';
  pill.style.width = targetBtn.offsetWidth + 'px';
  pill.style.transform = `translateX(${targetBtn.offsetLeft}px)`;
  if (instant) {
    pill.offsetWidth;
    pill.style.transition = '';
  }
  $$('button', nav).forEach((b) => {
    const active = b === targetBtn;
    b.classList.toggle('on', active);
    if (b.hasAttribute('aria-selected')) b.setAttribute('aria-selected', String(active));
  });
}

function updateFooter() {
  if (!S) return;
  const f = S.fleet_summary;
  const msg = $('#stat-msg');
  if (msg) {
    msg.textContent = `Last Sync: ${lastSyncStr} · ${f.online_pods}/${f.total_pods} pods online · ${(S.hotspots || []).length} FIRMS hotspots · ${S.environment.hour_of_day.toFixed(1)} h`;
  }
  const src = $('#stat-src span');
  if (src) src.textContent = `MAP DATA · ${BASEMAPS[bm].label}`;
}

function liteWeights() {
  if (!S) return;
  for (const [k, v] of Object.entries(S.modality_weights || {})) {
    const a = $('#wv-' + k);
    const b = $('#wb-' + k);
    if (a) a.textContent = pct(v);
    if (b) b.style.width = `${v * 100}%`;
  }
  updateFooter();
  dirty = true;
}

const runCost = deb(() => {
  api('cost/calculate', { target_area_km2: cfg.area, unit_cost_inr: cfg.unit })
    .then((r) => {
      const el = $('#cr');
      if (!el) return;
      el.innerHTML = `
        <div class="kpi">
          <div><b>${r.probe_count}</b><span>Sensor pods</span></div>
          <div><b>${r.gateway_count}</b><span>LoRa gateways</span></div>
        </div>
        <div class="row"><span>Upfront hardware CAPEX</span><b>${inr(r.total_capex_inr)}</b></div>
        <div class="row"><span>3-year TCO estimate</span><b>${inr(r.three_year_tco_inr)}</b></div>
        <div class="row"><span>Cost per acre</span><b>${inr(r.cost_per_acre_inr)}</b></div>
        <p class="m" style="margin-top:8px;line-height:1.5">${esc(r.tdoa_note || '')}</p>
      `;
    })
    .catch(() => {});
}, 100);

const refreshModules = () => api('modules').then((m) => { M = m; }).catch(() => {});

function render() {
  const detailsOpen = $('details.advanced', body)?.open;
  body.innerHTML = S ? VIEW[tab]() : '';
  if (detailsOpen) {
    const adv = $('details.advanced', body);
    if (adv) adv.open = true;
  }
  const p = $('#presets');
  if (p && S) {
    const e = S.environment;
    const key = e.fog_mode_active || e.visibility_m < 200
      ? 'fog_descends'
      : e.ambient_temp_c > 22
        ? 'dry_fire_afternoon'
        : 'clear_morning';
    glide(p, $(`[data-p="${key}"]`, p), true);
  }
  if (tab === 'cost') runCost();
  if (S) {
    updateFooter();
    showCard();
  }
}

function focusTab() {
  if (!S) return;
  const targetId = tab === 'pyro' ? M.pyro[0]?.node_id : tab === 'corr' ? M.corridor[0]?.node_id : null;
  const node = S.nodes.find((n) => n.node_id === targetId);
  if (node) flyTo(node.lat, node.lon, tab === 'pyro' ? 11.9 : 12.1);
}

async function switchTab(nextTab) {
  sheet.classList.remove('ready');
  tab = nextTab;
  dirty = true;
  if (nextTab === 'pyro' || nextTab === 'corr') {
    await Promise.all([refreshModules(), wait(220)]);
  } else {
    await wait(160);
  }
  render();
  sheet.classList.add('ready');
  focusTab();
}

const goTab = (nextTab) => {
  const btn = $(`#tabs [data-t="${nextTab}"]`);
  if (!btn || nextTab === tab) return;
  glide($('#tabs'), btn);
  return switchTab(nextTab);
};

/* ---------- Top Navigation & Basemap Pill Glides ---------- */
$('#tabs').onclick = (e) => {
  const btn = e.target.closest('button[data-t]');
  if (btn) goTab(btn.dataset.t);
};

$('#basemaps').onclick = (e) => {
  const btn = e.target.closest('button[data-bm]');
  if (!btn || btn.dataset.bm === bm) return;
  bm = btn.dataset.bm;
  glide($('#basemaps'), btn);
  updateFooter();
  dirty = true;
};

/* ---------- Progress Button Helper ---------- */
async function withProgress(btn, runningLabel, doneLabel, workFn) {
  if (!btn || btn.classList.contains('run')) return;
  const txt = $('.pbtn-text', btn);
  const orig = txt ? txt.innerHTML : '';
  btn.classList.add('run');
  if (txt) txt.innerHTML = `<i class="spin" aria-hidden="true"></i> ${esc(runningLabel)}`;
  try {
    await Promise.all([workFn(), wait(620)]);
    btn.classList.remove('run');
    btn.classList.add('done');
    if (txt) txt.innerHTML = `✓ &nbsp; ${esc(doneLabel)}`;
    await wait(420);
  } finally {
    btn.classList.remove('run', 'done');
    if (txt && btn.isConnected) txt.innerHTML = orig;
  }
}

/* ---------- Panel Interactions & Diagnostics ---------- */
const setEnv = deb(() => {
  const vr = $('#vr');
  const fog = $('#fog');
  if (!S || !vr || !fog) return;
  api('environment', {
    ...S.environment,
    visibility_m: Number(vr.value),
    fog_mode_active: fog.checked,
  })
    .then((s) => { S = s; liteWeights(); })
    .catch((err) => toast(err.message));
}, 100);

body.addEventListener('input', (e) => {
  const id = e.target.id;
  if (id === 'vr') {
    const vis = $('#vis');
    if (vis) vis.textContent = `${e.target.value} m`;
    setEnv();
  }
  if (id === 'area' || id === 'unit') {
    cfg[id] = Number(e.target.value);
    const ca = $('#ca');
    const cu = $('#cu');
    if (ca) ca.textContent = `${cfg.area} km²`;
    if (cu) cu.textContent = inr(cfg.unit);
    runCost();
  }
});

body.addEventListener('change', (e) => {
  if (e.target.id === 'fog') setEnv();
  if (e.target.id === 'autotick') {
    clearInterval(autoTimer);
    if (e.target.checked) {
      autoTimer = setInterval(() => {
        api('tick', { minutes: 15 }).then((s) => {
          S = s;
          lastSyncStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
          render();
          dirty = true;
        }).catch(() => {});
      }, 2200);
    } else {
      autoTimer = null;
    }
  }
});

body.addEventListener('click', async (e) => {
  const replayBtn = e.target.closest('#replay');
  if (replayBtn) {
    await withProgress(replayBtn, 'Running field sweep…', 'Field sweep complete', async () => {
      S = await api('replay', { scenario: 'subcanopy_and_corridor' });
      lastSyncStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      await refreshModules();
    });
    render();
    dirty = true;
    return;
  }

  const modBtn = e.target.closest('[data-module-sim]');
  if (modBtn) {
    const trigger = modBtn.dataset.moduleSim === 'fire' ? 'heat_fire_anomaly' : 'wildlife_anomaly';
    await withProgress(modBtn, 'Injecting telemetry…', 'Scenario active', async () => {
      const r = await api('events/inject', { trigger_type: trigger });
      S = r.state;
      lastSyncStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      await refreshModules();
      if (r.alert) flyTo(r.alert.lat, r.alert.lon, 12.1);
    });
    render();
    dirty = true;
    return;
  }

  const allBtn = e.target.closest('#all-signals');
  if (allBtn) {
    showAllSignals = !showAllSignals;
    render();
    return;
  }

  const presetBtn = e.target.closest('[data-p]');
  if (presetBtn) {
    glide($('#presets'), presetBtn);
    try {
      S = await api('environment/preset', { preset: presetBtn.dataset.p });
      render();
      dirty = true;
    } catch (err) {
      toast(err.message);
    }
    return;
  }

  const cardNode = e.target.closest('[data-n]');
  if (cardNode && S) {
    const node = S.nodes.find((n) => n.node_id === cardNode.dataset.n);
    if (node) {
      sel = node.node_id;
      flyTo(node.lat, node.lon, 12.4);
      showCard();
      dirty = true;
    }
  }
});

/* ---------- 2. Hold to Confirm ---------- */
let holdTimer = null;
let holdDownAt = 0;

body.addEventListener('pointerdown', (e) => {
  const h = e.target.closest('#reset');
  if (!h) return;
  holdDownAt = performance.now();
  h.classList.remove('nudge');
  h.classList.add('go');
  const sp = $('span', h);
  if (sp) sp.textContent = 'Keep holding…';
  holdTimer = setTimeout(async () => {
    holdTimer = null;
    try {
      S = await api('reset', {});
      M = { pyro: [], corridor: [] };
      sel = null;
      showAllSignals = false;
      lastSyncStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      render();
      dirty = true;
      toast('Simulation fleet reset cleanly');
    } catch (err) {
      toast(err.message);
    }
  }, 800);
});

window.addEventListener('pointerup', () => {
  if (!holdTimer) return;
  clearTimeout(holdTimer);
  holdTimer = null;
  const h = $('#reset');
  if (!h) return;
  h.classList.remove('go');
  const elapsed = performance.now() - holdDownAt;
  const sp = $('span', h);
  if (elapsed < 720) {
    h.classList.remove('nudge');
    h.offsetWidth;
    h.classList.add('nudge');
    if (sp) sp.textContent = 'Hold 0.8s ↓ to confirm';
    setTimeout(() => { if ($('#reset')) $('span', $('#reset')).textContent = 'Hold 0.8s to reset fleet'; }, 1200);
  } else if (sp) {
    sp.textContent = 'Hold 0.8s to reset fleet';
  }
});

/* ---------- 9. Velocity Tilt ---------- */
let lastPtr = null;
body.addEventListener('pointermove', (e) => {
  const t = performance.now();
  const card = e.target.closest('[data-tilt]');
  if (lastPtr && card) {
    const dt = Math.max(4, t - lastPtr.t);
    const vx = (e.clientX - lastPtr.x) / dt;
    const vy = (e.clientY - lastPtr.y) / dt;
    const clamp = (v) => Math.max(-7.5, Math.min(7.5, v * 5.2));
    card.style.setProperty('--ry', clamp(vx).toFixed(2) + 'deg');
    card.style.setProperty('--rx', clamp(-vy).toFixed(2) + 'deg');
    card.style.setProperty('--ts', '1.012');
    clearTimeout(card._tiltTimer);
    card._tiltTimer = setTimeout(() => {
      card.style.setProperty('--ry', '0deg');
      card.style.setProperty('--rx', '0deg');
      card.style.setProperty('--ts', '1');
    }, 110);
  }
  lastPtr = { x: e.clientX, y: e.clientY, t };
});
body.addEventListener('pointerleave', () => { lastPtr = null; });

/* ---------- 7. Origin-Aware Menus (Simulate + Layers) ---------- */
function setupOriginMenu(triggerSel, menuSel) {
  const trigger = $(triggerSel);
  const menu = $(menuSel);
  if (!trigger || !menu) return () => {};
  const close = () => {
    menu.classList.remove('open');
    trigger.setAttribute('aria-expanded', 'false');
  };
  trigger.onclick = (e) => {
    e.stopPropagation();
    const opening = !menu.classList.contains('open');
    $$('.origin-menu.open').forEach((m) => { if (m !== menu) m.classList.remove('open'); });
    if (opening) {
      const m = menu.getBoundingClientRect();
      const b = trigger.getBoundingClientRect();
      const ox = (((b.left + b.width / 2) - m.left) / (menu.offsetWidth || 220)) * 100;
      menu.style.setProperty('--ox', `${Math.max(8, Math.min(92, ox)).toFixed(1)}%`);
      menu.style.setProperty('--oy', '0%');
      menu.classList.add('open');
      trigger.setAttribute('aria-expanded', 'true');
    } else {
      close();
    }
  };
  return close;
}

const closeSimMenu = setupOriginMenu('#mbtn', '#menu');
const closeLayerMenu = setupOriginMenu('#lbtn', '#lmenu');

window.addEventListener('click', (e) => {
  if (!e.target.closest('.menuwrap')) { closeSimMenu(); closeLayerMenu(); }
  if (!e.target.closest('#search-wrap')) $('#search-results').classList.add('hidden');
});

$('#lmenu').addEventListener('change', (e) => {
  const id = e.target.id;
  if (id === 'lyr-res') layers.res = e.target.checked;
  if (id === 'lyr-road') layers.road = e.target.checked;
  if (id === 'lyr-link') layers.link = e.target.checked;
  if (id === 'lyr-rad') layers.rad = e.target.checked;
  if (id === 'lyr-fire') layers.fire = e.target.checked;
  dirty = true;
});

$('#menu').onclick = async (e) => {
  const b = e.target.closest('button[data-ev]');
  if (!b) return;
  closeSimMenu();
  const ev = b.dataset.ev;
  try {
    if (ev === 'step') {
      S = await api('tick', { minutes: 15 });
    } else if (ev === 'fog_descends') {
      S = await api('environment/preset', { preset: 'fog_descends' });
      toast('Hour 12 Fog Descends active — relying on Acoustic + Thermal');
    } else {
      const r = await api('events/inject', { trigger_type: ev });
      S = r.state;
      if (r.alert) {
        sel = r.alert.node_id;
        flyTo(r.alert.lat, r.alert.lon, 12.1);
      }
      await refreshModules();
      const targetTab = ev === 'heat_fire_anomaly' ? 'pyro' : ev === 'wildlife_anomaly' ? 'corr' : null;
      if (targetTab && targetTab !== tab) {
        lastSyncStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        goTab(targetTab);
        return;
      }
    }
    lastSyncStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    if (tab === 'pyro' || tab === 'corr') await refreshModules();
    render();
    dirty = true;
  } catch (err) {
    toast(err.message);
  }
};

/* ---------- 3. Magnetic Buttons ---------- */
document.addEventListener('pointermove', (e) => {
  for (const b of $$('.mag')) {
    const r = b.getBoundingClientRect();
    const dx = e.clientX - (r.left + r.width / 2);
    const dy = e.clientY - (r.top + r.height / 2);
    const dist = Math.hypot(dx, dy);
    const inner = $('.mag-inner, .pbtn-text', b);
    if (dist < Math.max(r.width * 0.65, 80)) {
      const tx = Math.max(-7, Math.min(7, dx * 0.16));
      const ty = Math.max(-5, Math.min(5, dy * 0.24));
      b.style.transform = `translate3d(${tx.toFixed(1)}px, ${ty.toFixed(1)}px, 0)`;
      if (inner) inner.style.transform = `translate3d(${(tx * 0.35).toFixed(1)}px, ${(ty * 0.35).toFixed(1)}px, 0)`;
    } else if (b.style.transform) {
      b.style.transform = '';
      if (inner) inner.style.transform = '';
    }
  }
});

/* ---------- 8. Search Expand + Autocomplete ---------- */
const sf = $('#search');
const sq = $('#sq');
const sres = $('#search-results');

function getSearchCandidates(q) {
  const query = q.trim().toLowerCase();
  const items = [];
  if (S) {
    for (const n of S.nodes || []) {
      items.push({ label: `${n.node_id} · ${n.name}`, sub: n.zone, tag: n.is_gateway ? 'Gateway' : 'Pod', lat: n.lat, lon: n.lon, nodeId: n.node_id });
    }
    for (const h of S.hotspots || []) {
      items.push({ label: `FIRMS ${h.frp || ''} MW`, sub: `${h.latitude.toFixed(3)}, ${h.longitude.toFixed(3)}`, tag: 'Hotspot', lat: h.latitude, lon: h.longitude });
    }
  }
  if (X) {
    for (const r of X.resLabels || []) {
      items.push({ label: r.name, sub: 'Protected Reserve', tag: 'Reserve', lat: r.lat, lon: r.lon });
    }
    for (const p of X.peaks || []) {
      items.push({ label: p.name, sub: p.ele ? `${p.ele} m peak` : 'Nilgiri Peak', tag: 'Peak', lat: p.lat, lon: p.lon });
    }
    for (const s of X.settlements || []) {
      items.push({ label: s.name, sub: s.place || 'Settlement', tag: 'Place', lat: s.lat, lon: s.lon });
    }
  }
  if (!query) return items.slice(0, 7);
  return items.filter((it) => `${it.label} ${it.sub} ${it.tag}`.toLowerCase().includes(query)).slice(0, 8);
}

function renderSearchDropdown(q) {
  const list = getSearchCandidates(q);
  if (!list.length) { sres.classList.add('hidden'); return; }
  sres.innerHTML = list.map((it, idx) => `
    <button type="button" class="search-item" data-idx="${idx}">
      <div><b>${esc(it.label)}</b><small>${esc(it.sub)}</small></div>
      <span class="search-tag">${esc(it.tag)}</span>
    </button>
  `).join('');
  sres._items = list;
  sres.classList.remove('hidden');
}

function toggleSearch(openState) {
  const open = openState !== undefined ? openState : !sf.classList.contains('open');
  sf.classList.toggle('open', open);
  $('#sbtn').setAttribute('aria-expanded', String(open));
  if (open) {
    setTimeout(() => { sq.focus(); renderSearchDropdown(sq.value); }, 130);
  } else {
    sq.blur();
    sres.classList.add('hidden');
  }
}

$('#sbtn').onclick = () => toggleSearch();
$('#sfocus').onclick = () => $('#recenter').click();
sq.oninput = () => renderSearchDropdown(sq.value);
sres.onclick = (e) => {
  const btn = e.target.closest('.search-item');
  if (!btn || !sres._items) return;
  const pick = sres._items[Number(btn.dataset.idx)];
  if (!pick) return;
  if (pick.nodeId) { sel = pick.nodeId; showCard(); }
  flyTo(pick.lat, pick.lon, 12.6);
  sres.classList.add('hidden');
  dirty = true;
};

sf.onsubmit = (e) => {
  e.preventDefault();
  const q = sq.value.trim();
  const coordMatch = q.match(/^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/);
  if (coordMatch) {
    flyTo(Number(coordMatch[1]), Number(coordMatch[2]), 12.6);
    sres.classList.add('hidden');
    return;
  }
  const list = getSearchCandidates(q);
  if (list.length) {
    const pick = list[0];
    if (pick.nodeId) { sel = pick.nodeId; showCard(); }
    flyTo(pick.lat, pick.lon, 12.5);
    sres.classList.add('hidden');
  } else {
    toast(`No match for "${q}"`);
  }
};

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    closeSimMenu();
    closeLayerMenu();
    toggleSearch(false);
    return;
  }
  if (e.target.matches('input, textarea')) return;
  if (e.key === '/') { e.preventDefault(); toggleSearch(true); }
  if (e.key === '+' || e.key === '=') $('#zoom-in').click();
  if (e.key === '-') $('#zoom-out').click();
});

/* ---------- Boot & Skeleton Handoff ---------- */
window.addEventListener('resize', size);
size();

(async () => {
  try {
    const [stateRes] = await Promise.all([api('state'), refreshModules(), wait(260)]);
    S = stateRes;
    lastSyncStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    if (S.nodes && S.nodes.length) {
      const la = S.nodes.reduce((a, n) => a + n.lat, 0) / S.nodes.length;
      const lo = S.nodes.reduce((a, n) => a + n.lon, 0) / S.nodes.length;
      V.lat = la;
      V.lon = lo + (window.innerWidth > 780 ? 0.04 : 0);
      V.z = 10.65;
    }
    updateCoordLabel(V.lat, V.lon);
    glide($('#tabs'), $('#tabs .on'), true);
    glide($('#basemaps'), $('#basemaps .on'), true);
    render();
    document.body.classList.remove('booting');
    sheet.classList.add('ready');
    dirty = true;
  } catch (err) {
    toast('Cannot reach server: ' + err.message);
  }
})();
