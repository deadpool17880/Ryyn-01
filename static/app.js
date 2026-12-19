const $=(s,r=document)=>r.querySelector(s),$$=(s,r=document)=>[...r.querySelectorAll(s)];
const api=(p,b)=>fetch('/api/'+p,b===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b)}).then(async r=>{if(!r.ok){let d='';try{d=(await r.json()).detail}catch{}throw new Error(d||r.status)}return r.json()});
/* world units: 100 = 1 deg latitude; x is corrected for longitude */
const K=Math.cos(11.5*Math.PI/180),L0=76.45,A0=11.66,P=(a,o)=>[(o-L0)*K*100,(A0-a)*100];
const cv=$('#map'),c=cv.getContext('2d'),sheet=$('#sheet'),body=$('#body'),img=new Image;
let S,M={pyro:[],corridor:[]},X=null,V={x:20,y:16,z:20},dirty=1,tab='mesh',sel=null,W=0,H=0,cfg={area:12,unit:15000},drag=null,vel=[0,0],moving=0,flyId=0;
const inr=v=>'₹'+Math.round(v).toLocaleString('en-IN'),pct=v=>Math.round(v*100)+'%',nice=s=>s.replace(/_/g,' ').toLowerCase(),wait=ms=>new Promise(r=>setTimeout(r,ms));
const deb=(f,ms)=>{let t;return(...a)=>{clearTimeout(t);t=setTimeout(()=>f(...a),ms)}};
const calm=deb(()=>{moving=0;dirty=1},140),touch=()=>{moving=1;dirty=1;calm()};
const esc=s=>String(s).replace(/[&<>"]/g,m=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[m]));
const toast=m=>{const f=$('#stat');f.textContent=m;setTimeout(()=>S&&stat(),2600)};
img.src='/api/map/terrain.png';img.onload=()=>dirty=1;

/* ---------- map data ---------- */
const path=(rings,close)=>{const p=new Path2D;for(const r of rings){r.forEach(([a,o],i)=>{const[x,y]=P(a,o);i?p.lineTo(x,y):p.moveTo(x,y)});close&&p.closePath()}return p};
api('map/context').then(m=>{const b=m.terrain_bounds,maj=r=>/trunk|primary/.test(r.highway);
 X={tl:P(b.lat_north,b.lon_west),br:P(b.lat_south,b.lon_east),res:path(m.reserves.flatMap(r=>r.rings),1),wat:path(m.waterbodies.flatMap(r=>r.rings),1),ww:path(m.waterways.flatMap(r=>r.lines)),
 maj:path(m.roads.filter(maj).map(r=>r.pts)),min:path(m.roads.filter(r=>!maj(r)).map(r=>r.pts)),towns:m.settlements.filter(s=>/town|city/.test(s.place)),vill:m.settlements,peaks:m.peaks,resL:m.reserves.map(r=>({n:r.name,p:P(...r.rings[0][Math.floor(r.rings[0].length/2)])}))};
 $('#places').innerHTML=m.settlements.map(s=>`<option value="${esc(s.name)}">`).join('');dirty=1}).catch(()=>{});
function size(){const d=devicePixelRatio||1;W=innerWidth;H=innerHeight;cv.width=W*d;cv.height=H*d;dirty=1;const t=$('#tabs'),b=$('button.on',t);b&&glide(t,b,1)}

/* ---------- drawing ---------- */
const nodeCol=n=>n.power_state=='OFFLINE'?'#aab3b6':/TAMPER|ACTIVE/.test(n.power_state)?'#d66a3a':'#176b4b';
function label(t,x,y,z,s=11,col='#2a3336'){c.font=`600 ${s/z}px ui-sans-serif,system-ui`;c.lineWidth=3/z;c.strokeStyle='#f3f5f1e8';c.strokeText(t,x+6/z,y+3/z);c.fillStyle=col;c.fillText(t,x+6/z,y+3/z)}
function dot(x,y,r,col){c.beginPath();c.arc(x,y,r,0,7);c.fillStyle=col;c.fill()}
function draw(){dirty=0;const d=devicePixelRatio||1,z=V.z,mv=moving;
 c.setTransform(1,0,0,1,0,0);c.clearRect(0,0,cv.width,cv.height);c.setTransform(z*d,0,0,z*d,(W/2-V.x*z)*d,(H/2-V.y*z)*d);
 if(X){const[l,t]=X.tl,[r,b]=X.br;
  if(img.complete&&img.naturalWidth){c.globalAlpha=.6;c.drawImage(img,l,t,r-l,b-t);c.globalAlpha=1}
  c.fillStyle='#dcebdd88';c.fill(X.res);c.strokeStyle='#176b4b66';c.lineWidth=1.2/z;c.setLineDash([5/z,4/z]);c.stroke(X.res);c.setLineDash([]);
  c.fillStyle='#b9d6e8';c.fill(X.wat);c.strokeStyle='#9cc3da';c.lineWidth=1/z;c.stroke(X.ww);
  if(!mv||z>30){c.strokeStyle='#ffffffcc';c.lineWidth=1/z;c.stroke(X.min)}
  c.strokeStyle='#8f9b9f';c.lineWidth=3.4/z;c.stroke(X.maj);c.strokeStyle='#fff';c.lineWidth=2.2/z;c.stroke(X.maj);
  for(const p of X.peaks){const[x,y]=P(p.lat,p.lon);c.beginPath();c.moveTo(x,y-4/z);c.lineTo(x+3.5/z,y+3/z);c.lineTo(x-3.5/z,y+3/z);c.fillStyle='#5b676b';c.fill();!mv&&z>25&&label(p.name,x,y,z,10,'#5b676b')}
  if(!mv)for(const s of z>45?X.vill:X.towns){const[x,y]=P(s.lat,s.lon);dot(x,y,2/z,'#8a969a');label(s.name,x,y,z,10)}
  if(z<30&&!mv)for(const r of X.resL)label(r.n,r.p[0],r.p[1],z,10,'#0e6b5c')}
 if(!S)return;
 for(const h of S.hotspots){const[x,y]=P(h.latitude,h.longitude);c.save();c.translate(x,y);c.rotate(.785);c.fillStyle='#e0541e';c.fillRect(-3.5/z,-3.5/z,7/z,7/z);c.restore()}
 const o=tab=='pyro'?M.pyro[0]:null;
 if(o){const[x,y]=P(...o.origin),e=P(...o.spread[2].point),a=P(...o.approach),dx=e[0]-x,dy=e[1]-y;
  c.beginPath();c.moveTo(x,y);c.lineTo(e[0]-dy*.35,e[1]+dx*.35);c.lineTo(e[0]+dy*.35,e[1]-dx*.35);c.closePath();c.fillStyle='#e0541e22';c.fill();c.strokeStyle='#e0541e';c.lineWidth=1.4/z;c.setLineDash([5/z,4/z]);c.stroke();c.setLineDash([]);
  for(const s of o.spread){const[sx,sy]=P(...s.point);dot(sx,sy,3/z,'#e0541e');label(s.hours+' h',sx,sy,z,10,'#a23610')}
  c.beginPath();c.moveTo(a[0],a[1]);c.lineTo(x,y);c.strokeStyle='#0e6b5c';c.lineWidth=1.4/z;c.stroke();dot(a[0],a[1],5/z,'#0e6b5c');label('Approach',a[0],a[1],z,10,'#0e6b5c')}
 if(tab=='corr')for(const t of M.corridor.slice(0,5)){const[x,y]=P(...t.from),[e,f]=P(...t.to),[vx,vy]=P(...t.village_pos),col=t.alert?'#e0541e':'#0e6b5c';
  c.beginPath();c.moveTo(x,y);c.lineTo(e,f);c.strokeStyle=col;c.lineWidth=2.2/z;c.stroke();dot(e,f,3.5/z,col);
  c.beginPath();c.arc(vx,vy,7/z,0,7);c.strokeStyle=col;c.lineWidth=1.2/z;c.stroke();label(t.village,vx,vy,z,10,'#5b676b')}
 for(const n of S.nodes){const[x,y]=P(n.lat,n.lon),col=nodeCol(n);
  if(n.is_gateway){c.fillStyle='#161a1b';c.fillRect(x-4/z,y-4/z,8/z,8/z)}
  else{if(z>14){c.beginPath();c.arc(x,y,1.2,0,7);c.fillStyle='#0e6b5c10';c.fill();c.strokeStyle='#0e6b5c44';c.lineWidth=1/z;c.stroke()}dot(x,y,4.5/z,col)}
  if(sel==n.node_id){c.beginPath();c.arc(x,y,9/z,0,7);c.strokeStyle='#161a1b';c.lineWidth=1.5/z;c.stroke()}
  !mv&&z>28&&label(n.node_id,x,y,z,10)}}
(function loop(){dirty&&draw();requestAnimationFrame(loop)})();

/* ---------- camera ---------- */
function fly(x,y,z){const id=++flyId,a={...V},t0=performance.now();(function s(t){if(id!=flyId)return;const k=Math.min(1,(t-t0)/600),e=1-(1-k)**3;V.x=a.x+(x-a.x)*e;V.y=a.y+(y-a.y)*e;V.z=a.z+(z-a.z)*e;dirty=1;k<1&&requestAnimationFrame(s)})(t0)}
const flyTo=(la,lo,z=70)=>{const[x,y]=P(la,lo);fly(x+(innerWidth>760?90/z:0),y,Math.max(V.z,z))};
$('#zoom-in').onclick=()=>fly(V.x,V.y,Math.min(400,V.z*1.35));$('#zoom-out').onclick=()=>fly(V.x,V.y,Math.max(12,V.z/1.35));$('#recenter').onclick=()=>{if(S&&S.nodes.length){const a=S.nodes.map(n=>P(n.lat,n.lon));fly(a.reduce((q,p)=>q+p[0],0)/a.length,a.reduce((q,p)=>q+p[1],0)/a.length,V.z)}};
cv.onpointerdown=e=>{cv.setPointerCapture(e.pointerId);vel=[0,0];flyId++;drag={x:e.clientX,y:e.clientY,t:performance.now(),m:0}};
cv.onpointermove=e=>{if(!drag)return;const dx=e.clientX-drag.x,dy=e.clientY-drag.y,t=performance.now(),dt=Math.max(1,t-drag.t);V.x-=dx/V.z;V.y-=dy/V.z;vel=[dx/dt,dy/dt];drag.m+=Math.abs(dx)+Math.abs(dy);drag.x=e.clientX;drag.y=e.clientY;drag.t=t;touch()};
cv.onpointerup=e=>{if(!drag)return;const mv=drag.m>4;drag=null;mv?coast():pick(e)};
cv.onpointercancel=()=>drag=null;
function coast(){if(drag)return;vel=vel.map(v=>v*.93);if(Math.hypot(...vel)<.02)return;V.x-=vel[0]*16/V.z;V.y-=vel[1]*16/V.z;touch();requestAnimationFrame(coast)}
cv.addEventListener('wheel',e=>{e.preventDefault();flyId++;const z0=V.z,z1=Math.min(400,Math.max(12,z0*Math.exp(-e.deltaY*.0015))),wx=V.x+(e.clientX-W/2)/z0,wy=V.y+(e.clientY-H/2)/z0;V.z=z1;V.x=wx-(e.clientX-W/2)/z1;V.y=wy-(e.clientY-H/2)/z1;touch()},{passive:false});
function pick(e){if(!S)return;const wx=V.x+(e.clientX-W/2)/V.z,wy=V.y+(e.clientY-H/2)/V.z;let best=null,bd=16/V.z;
 for(const n of S.nodes){const[x,y]=P(n.lat,n.lon),d=Math.hypot(x-wx,y-wy);d<bd&&(bd=d,best=n)}sel=best&&best.node_id;showCard();dirty=1}
function showCard(){const n=S&&S.nodes.find(n=>n.node_id==sel),k=$('#card');k.classList.toggle('on',!!n);
 if(n)k.innerHTML=`<b>${esc(n.name)}</b><div class=m>${esc(n.zone)} · ${Math.round(n.altitude_m)} m</div><div class=row><span>Battery</span><b>${n.battery_pct}%</b></div><div class=row><span>State</span><span>${nice(n.power_state)}</span></div><div class=row><span>Wakes</span><span>${n.wake_count}</span></div>`}

/* ---------- sheet ---------- */
const empty=t=>`<p class=m style="margin-top:6px">${t}</p>`;
const VIEW={
mesh(){const f=S.fleet_summary,e=S.environment,w=S.modality_weights,nodes=S.nodes||[],gateways=nodes.filter(n=>n.is_gateway).length,alerts=S.alerts||[];
 const wind=Number(e.wind_speed_kmh||0),temp=Number(e.ambient_temp_c||0),rain=Number(e.rain_mist_pct||0);
 return`<div class=ops-kpis>
 <div class=ops-kpi><span class=ops-icon>♣</span><small>ACTIVE PODS</small><b>${f.online_pods}</b><em>of ${f.total_pods} deployed</em></div>
 <div class=ops-kpi><span class=ops-icon>⌁</span><small>GATEWAYS</small><b>${String(gateways).padStart(2,'0')}</b><em>mesh relays</em></div>
 <div class=ops-kpi><span class="ops-icon warn">!</span><small>ALERTS</small><b>${String(alerts.length).padStart(2,'0')}</b><em>requiring review</em></div></div>
 <section class=ops-section><div class=section-title><span class=section-symbol>⌁</span> NETWORK HEALTH <span class=health-tag><i></i> ${f.online_pods===f.total_pods?'Optimal':'Monitoring'}</span></div><div class=health-value>${Math.round(f.total_pods?f.online_pods/f.total_pods*100:0)}<small>%</small></div><div class=health-track><i style="width:${f.total_pods?f.online_pods/f.total_pods*100:0}%"></i></div><div class=health-caption><span>${f.online_pods} pods connected</span><span>${f.avg_battery_pct}% avg. battery</span></div></section>
 <section class=ops-section><div class=section-title><span class=section-symbol>◷</span> RECENT SIGNALS <button class=quiet-btn id=all-signals>View all →</button></div>
 ${alerts.slice(0,3).map(a=>`<div class=signal data-tilt data-n="${a.node_id}"><i class="signal-mark ${/fire|heat|thermal/i.test(a.title)?'hot':''}"></i><div><b>${esc(a.title)}</b><small>${esc(a.summary.length>66?a.summary.slice(0,66)+'…':a.summary)}</small></div><time>${esc(String(a.severity||'').toUpperCase())}</time></div>`).join('')||`<div class=signal-empty><i></i><span>All quiet across the reserve</span><small>New field signals will appear here</small></div>`}</section>
 <section class=ops-section environment><div class=section-title><span class=section-symbol>♧</span> ENVIRONMENT</div><div class=env-grid><div><span>♧</span><b>${temp.toFixed(1)}°C</b><small>Temperature</small></div><div><span>◌</span><b>${Math.round(rain)}%</b><small>Mist / rain</small></div><div><span>≋</span><b>${wind.toFixed(0)} km/h</b><small>Wind speed</small></div></div></section>
 <button class="pbtn mag" id=replay><i></i><span>▶ &nbsp; Run field simulation →</span></button>
 <details class=advanced><summary>Sensor diagnostics & environment controls</summary>
 <h3>Conditions</h3><nav class=seg id=presets><i class=pill></i><button data-p=clear_morning>Clear</button><button data-p=dry_fire_afternoon>Dry</button><button data-p=fog_descends>Fog</button></nav>
 <div class=row><span>Visibility</span><span class=m id=vis>${Math.round(e.visibility_m)} m</span></div><input type=range id=vr min=30 max=2500 value=${Math.min(2500,e.visibility_m)}>
 <div class=row><span>Fog mode</span><label class=sw><input type=checkbox id=fog ${e.fog_mode_active?'checked':''}><u></u></label></div>
 <h3>Sensor trust</h3>${[['vision_cv','Vision'],['acoustic_ml','Acoustic'],['thermal_ir','Thermal'],['deadzone_index','Dead-zone']].map(([k,n])=>`<div class=row style="padding-bottom:0"><span>${n}</span><span class=m id=wv-${k}>${pct(w[k])}</span></div><div class=bar><i id=wb-${k} style="width:${w[k]*100}%"></i></div>`).join('')}
 <button class=hold id=reset><i></i><span>Hold to reset</span></button></details>`},
pyro(){const L=M.pyro;if(!L.length)return`<div class=module-banner><span class=module-glyph>↗</span><div><b>Pyro-Guard</b><small>Wildfire intelligence · spread forecasting</small></div><span class=module-state>STANDBY</span></div><section class=module-empty><span class=module-empty-icon>⌁</span><b>No active fire incidents</b><p>Forecast fire spread using local wind, terrain and sensor observations. Trigger a fire anomaly to generate a forecast.</p></section><button class=module-action data-module-sim=fire>Run fire scenario →</button>`;const p=L[0];
 return`<div class=module-banner><span class=module-glyph fire-glyph>↗</span><div><b>Pyro-Guard</b><small>Wildfire intelligence · spread forecasting</small></div><span class=module-state alert-state>ACTIVE</span></div><h3>Latest fire incident</h3><div class=kpi><div><b>${p.heading_deg}°</b><span>spread heading</span></div><div><b>${p.ros_kmh}</b><span>km/h</span></div><div><b>${pct(p.confidence)}</b><span>confidence</span></div></div>
<h3>Forecast</h3>${p.spread.map(s=>`<div class=row><span>${s.hours} h</span><b>${s.km} km</b></div>`).join('')}
<h3>Crew approach</h3><p>${esc(p.advice)}</p><div class=row><span>${esc(p.node_id)}</span><span class=m>wind ${p.wind_kmh} km/h</span></div>
${L.length>1?`<h3>Earlier</h3>${L.slice(1,4).map(x=>`<div class=al data-tilt data-n="${x.node_id}"><b>${esc(x.node_id)}</b><small>${x.heading_deg}° at ${x.ros_kmh} km/h</small></div>`).join('')}`:''}`},
corr(){const t=M.corridor;return`<div class=module-banner><span class=module-glyph corridor-glyph>⌁</span><div><b>CorridorPulse</b><small>Wildlife movement · community proximity</small></div><span class=module-state>${t.length?'TRACKING':'STANDBY'}</span></div><h3>Movement tracks</h3>${t.slice(0,5).map(x=>`<div class=al data-tilt data-n="${x.node_id}"><b><span class="dot ${x.alert?'high':''}"></span>${esc(x.species)}</b><small>Heading ${x.heading_deg}° toward ${esc(x.village)}, ${x.km_to_village} km left in 30 min</small>${x.alert?`<span class=badge>Village proximity · ${x.eta_min} min</span>`:''}</div>`).join('')||`<section class=module-empty><span class=module-empty-icon>⌁</span><b>No active movement tracks</b><p>CorridorPulse estimates near-term wildlife movement and flags routes approaching settlements.</p></section><button class=module-action data-module-sim=wildlife>Run wildlife scenario →</button>`}`},
cost(){return`<h3>Deployment</h3><div class=row><span>Area</span><b id=ca>${cfg.area} km²</b></div><input type=range id=area min=1 max=200 value=${cfg.area}><div class=row><span>Cost per pod</span><b id=cu>${inr(cfg.unit)}</b></div><input type=range id=unit min=5000 max=40000 step=500 value=${cfg.unit}><div id=cr></div>`}};
function render(){body.innerHTML=S?VIEW[tab]():'';const p=$('#presets');
 if(p&&S){const e=S.environment;glide(p,$(`[data-p=${e.visibility_m<200?'fog_descends':e.ambient_temp_c>22?'dry_fire_afternoon':'clear_morning'}]`,p))}
 tab=='cost'&&runCost();S&&(stat(),showCard())}
function stat(){const f=S.fleet_summary;$('#stat').textContent=`${f.online_pods}/${f.total_pods} pods online · ${S.hotspots.length} satellite hotspots · ${S.environment.hour_of_day.toFixed(1)} h`}
function lite(){for(const[k,v]of Object.entries(S.modality_weights)){const a=$('#wv-'+k),b=$('#wb-'+k);a&&(a.textContent=pct(v));b&&(b.style.width=v*100+'%')}stat();dirty=1}
const runCost=deb(()=>api('cost/calculate',{target_area_km2:cfg.area,unit_cost_inr:cfg.unit}).then(r=>{const o=$('#cr');o&&(o.innerHTML=`<div class=kpi style="margin-top:12px"><div><b>${r.probe_count}</b><span>pods</span></div><div><b>${r.gateway_count}</b><span>gateways</span></div></div><div class=row><span>Upfront</span><b>${inr(r.total_capex_inr)}</b></div><div class=row><span>3-year total</span><b>${inr(r.three_year_tco_inr)}</b></div><div class=row><span>Per acre</span><b>${inr(r.cost_per_acre_inr)}</b></div><p class=m>${esc(r.tdoa_note||'')}</p>`)}).catch(()=>{}),120);
const refreshM=()=>api('modules').then(m=>M=m).catch(()=>{});
function focusTab(){const n=S&&S.nodes.find(n=>n.node_id==(tab=='pyro'?M.pyro[0]?.node_id:tab=='corr'?M.corridor[0]?.node_id:null));n&&flyTo(n.lat,n.lon,tab=='pyro'?45:60)}
async function show(t){sheet.classList.remove('ready');tab=t;dirty=1;if(t=='pyro'||t=='corr')await Promise.all([refreshM(),wait(260)]);else await wait(140);render();sheet.classList.add('ready');focusTab()}
function glide(nav,b,now){if(!b)return;const p=$('.pill',nav);if(now){p.style.transition='none'}p.style.width=b.offsetWidth+'px';p.style.transform=`translateX(${b.offsetLeft}px)`;if(now){p.offsetWidth;p.style.transition=''}$$('button',nav).forEach(x=>x.classList.toggle('on',x==b))}
const go=t=>{const b=$(`[data-t=${t}]`);if(b&&t!=tab){glide($('#tabs'),b);return show(t)}};

/* ---------- interactions ---------- */
$('#tabs').onclick=e=>{const b=e.target.closest('button');b&&go(b.dataset.t)};
const setEnv=deb(()=>api('environment',{...S.environment,visibility_m:+$('#vr').value,fog_mode_active:$('#fog').checked}).then(s=>{S=s;lite()}).catch(e=>toast(e.message)),120);
body.addEventListener('input',e=>{const i=e.target.id;if(i=='vr'){$('#vis').textContent=e.target.value+' m';setEnv()}if(i=='area'||i=='unit'){cfg[i]=+e.target.value;$('#ca').textContent=cfg.area+' km²';$('#cu').textContent=inr(cfg.unit);runCost()}});
body.addEventListener('change',e=>{if(e.target.id=='fog')setEnv()});
body.addEventListener('click',async e=>{
 const mod=e.target.closest('[data-module-sim]');if(mod){const trigger=mod.dataset.moduleSim==='fire'?'heat_fire_anomaly':'wildlife_anomaly';try{const r=await api('events/inject',{trigger_type:trigger});S=r.state;await refreshM();render();}catch(x){toast(x.message)}return}
 const all=e.target.closest('#all-signals');if(all){const box=all.closest('.ops-section');box.classList.toggle('expanded');all.textContent=box.classList.contains('expanded')?'Show less ↑':'View all →';return}
 const p=e.target.closest('[data-p]');if(p){glide($('#presets'),p);try{S=await api('environment/preset',{preset:p.dataset.p});render()}catch(x){toast(x.message)}return}
 const r=e.target.closest('#replay');if(r){r.classList.add('run');$('span',r).textContent='Running';try{const[s]=await Promise.all([api('replay',{scenario:'subcanopy_and_corridor'}),wait(1000)]);S=s;await refreshM();$('span',r).textContent='Done';await wait(600);render()}catch(x){toast(x.message);render()}return}
 const a=e.target.closest('[data-n]');if(a){const n=S.nodes.find(n=>n.node_id==a.dataset.n);if(n){sel=n.node_id;flyTo(n.lat,n.lon,70);showCard()}}});
/* hold to confirm */
let hd;body.addEventListener('pointerdown',e=>{const h=e.target.closest('.hold');if(!h)return;h.classList.add('go');$('span',h).textContent='Keep holding';
 hd=setTimeout(async()=>{try{S=await api('reset',{});M={pyro:[],corridor:[]};sel=null;render()}catch(x){toast(x.message)}},800)});
addEventListener('pointerup',()=>{clearTimeout(hd);const h=$('.hold');h&&(h.classList.remove('go'),$('span',h).textContent='Hold to reset')});
/* velocity tilt */
let lp=null;body.addEventListener('pointermove',e=>{const t=performance.now(),el=e.target.closest('[data-tilt]');
 if(lp&&el){const dt=Math.max(1,t-lp.t),vx=(e.clientX-lp.x)/dt,vy=(e.clientY-lp.y)/dt,cl=v=>Math.max(-8,Math.min(8,v*6));el.style.setProperty('--ry',cl(vx)+'deg');el.style.setProperty('--rx',cl(-vy)+'deg');clearTimeout(el._t);el._t=setTimeout(()=>{el.style.setProperty('--ry','0deg');el.style.setProperty('--rx','0deg')},90)}
 lp={x:e.clientX,y:e.clientY,t}});
body.addEventListener('pointerleave',()=>lp=null);
/* origin-aware menu */
const menu=$('#menu'),mb=$('#mbtn'),closeMenu=()=>menu.classList.remove('open');
mb.onclick=e=>{e.stopPropagation();if(menu.classList.toggle('open')){const m=menu.getBoundingClientRect(),b=mb.getBoundingClientRect();menu.style.setProperty('--ox',(b.left+b.width/2-m.left)/ (menu.offsetWidth||170)*100+'%')}};
addEventListener('click',e=>{if(!e.target.closest('.menuwrap'))closeMenu()});
addEventListener('keydown',e=>{if(e.key=='Escape'){closeMenu();$('#search').classList.remove('open')}});
menu.onclick=async e=>{const b=e.target.closest('button');if(!b)return;closeMenu();const ev=b.dataset.ev;
 try{if(ev=='step'){S=await api('tick',{minutes:15})}
  else{const r=await api('events/inject',{trigger_type:ev});S=r.state;sel=r.alert.node_id;await refreshM();flyTo(r.alert.lat,r.alert.lon,60);
   const t=ev=='heat_fire_anomaly'?'pyro':ev=='wildlife_anomaly'?'corr':null;if(t&&t!=tab){go(t);return}}
  tab=='pyro'||tab=='corr'?await refreshM():0;render()}catch(x){toast(x.message)}};
/* magnetic button */
document.addEventListener('pointermove',e=>{for(const b of $$('.mag')){const r=b.getBoundingClientRect(),dx=e.clientX-(r.left+r.width/2),dy=e.clientY-(r.top+r.height/2);
 if(Math.hypot(dx,dy)<r.width*.9)b.style.transform=`translate(${dx*.25}px,${dy*.35}px)`;else if(b.style.transform)b.style.transform=''}});
/* search expand */
const sf=$('#search'),sq=$('#sq');
$('#sbtn').onclick=()=>{const o=sf.classList.toggle('open');o?setTimeout(()=>sq.focus(),150):sq.blur()};
sf.onsubmit=e=>{e.preventDefault();const q=sq.value.trim().toLowerCase();if(!q||!S)return;
 const n=S.nodes.find(n=>(n.node_id+' '+n.name).toLowerCase().includes(q));
 if(n){sel=n.node_id;flyTo(n.lat,n.lon,80);showCard();return}
 const s=X&&X.vill.find(s=>s.name.toLowerCase().includes(q));s?flyTo(s.lat,s.lon,80):toast('No match for "'+sq.value+'"')};

/* ---------- boot ---------- */
addEventListener('resize',size);addEventListener('keydown',e=>{if(e.target.matches('input'))return;if(e.key==='+'||e.key==='=')$('#zoom-in').click();if(e.key==='-')$('#zoom-out').click()});size();
(async()=>{try{[S]=await Promise.all([api('state'),refreshM()]);
 const ns=S.nodes;if(ns.length){const a=ns.map(n=>P(n.lat,n.lon));V.x=a.reduce((s,p)=>s+p[0],0)/a.length;V.y=a.reduce((s,p)=>s+p[1],0)/a.length;
  const sp=Math.max(...a.map(p=>p[0]))-Math.min(...a.map(p=>p[0]));V.z=Math.max(12,Math.min(60,(innerWidth*.6)/Math.max(sp,6)))}
 glide($('#tabs'),$('#tabs .on'),1);render();sheet.classList.add('ready');dirty=1}catch(x){toast('Cannot reach server: '+x.message)}})();
