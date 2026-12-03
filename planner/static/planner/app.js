(function () {
  'use strict';

  // ---- Configuration & Presets ----------------------------------------
  const HOVER_SIM_S = 75;
  const MAP_CENTER = [20.2800, 85.8200];
  const DEFAULT_START = { lat: 20.2965, lng: 85.8425, name: 'Vani Vihar, Bhubaneswar' };
  const DEFAULT_END = { lat: 20.2312, lng: 85.7755, name: 'AIIMS Bhubaneswar, Sijua' };

  const PRESETS = {
    airport_bypass: {
      start: { lat: 20.2965, lng: 85.8425, name: 'Vani Vihar, Bhubaneswar' },
      end: { lat: 20.2312, lng: 85.7755, name: 'AIIMS Bhubaneswar, Sijua' },
      via: [],
      alt: 60, payload: 0.5, mode: 'normal',
    },
    patia_survey: {
      start: { lat: 20.2908, lng: 85.8244, name: 'Kalinga Stadium, Bhubaneswar' },
      end: { lat: 20.3489, lng: 85.8075, name: 'Infocity IT Park, Patia' },
      via: [{ lat: 20.3533, lng: 85.8194, name: 'KIIT Campus, Patia' }],
      alt: 85, payload: 1.0, mode: 'eco',
    },
    multi_corridor: {
      start: { lat: 20.2915, lng: 85.8645, name: 'Rasulgarh Square, Bhubaneswar' },
      end: { lat: 20.2312, lng: 85.7755, name: 'AIIMS Bhubaneswar, Sijua' },
      via: [
        { lat: 20.2986, lng: 85.8249, name: 'Jayadev Vihar' },
        { lat: 20.2569, lng: 85.7792, name: 'Khandagiri Caves' },
      ],
      alt: 70, payload: 1.5, mode: 'normal',
    },
    long_range: {
      start: { lat: 20.2684, lng: 85.8436, name: 'Master Canteen Square' },
      end: { lat: 20.3958, lng: 85.8260, name: 'Nandankanan Zoological Park' },
      via: [],
      alt: 100, payload: 2.0, mode: 'sport',
    },
  };

  const TILE_LAYERS = {
    dark: L.layerGroup([
      L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}', {
        maxZoom: 16, attribution: 'Tiles &copy; Esri',
      }),
      L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}', {
        maxZoom: 16,
      }),
    ]),
    street: L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}', {
      maxZoom: 19, attribution: 'Tiles &copy; Esri',
    }),
    sat: L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
      maxZoom: 19, attribution: 'Tiles &copy; Esri',
    }),
  };

  const $ = (id) => document.getElementById(id);

  // ---- Map Setup ------------------------------------------------------
  const map = L.map('map', { zoomControl: false }).setView(MAP_CENTER, 12);
  L.control.zoom({ position: 'bottomright' }).addTo(map);
  let activeTileLayer = TILE_LAYERS.dark.addTo(map);

  const S = {
    drones: [], zones: [], landings: [],
    zoneLayers: new Map(),
    landingLayerGroup: L.layerGroup().addTo(map),
    start: null, end: null, via: [],
    startMarker: null, endMarker: null, viaMarkers: [],
    mode: null,
    speedMode: 'normal',
    route: null, routeKind: null, routeLayer: null,
    measurePts: [], measureLayer: null, measureDots: [],
    flight: null, frameId: null, paused: false,
    dronePos: null, droneMarker: null, trail: null,
    obstacleMarkers: [],
    gpsAccuracyLayer: null,
    planDebounce: null,
  };

  // ---- Helpers --------------------------------------------------------
  function escapeHtml(text) {
    return String(text ?? '').replace(/[&<>"']/g, (c) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    ));
  }
  const fmt = (n, d = 1) => Number(n).toFixed(d);
  const toLatLng = (p) => [p.lat, p.lng];

  function haversineKm(a, b) {
    const R = 6371, rad = (d) => d * Math.PI / 180;
    const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
    const h = Math.sin(dLat / 2) ** 2 +
      Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }

  function bearingDeg(lat1, lng1, lat2, lng2) {
    const rad = (d) => d * Math.PI / 180;
    const dl = rad(lng2 - lng1);
    const y = Math.sin(dl) * Math.cos(rad(lat2));
    const x = Math.cos(rad(lat1)) * Math.sin(rad(lat2)) -
      Math.sin(rad(lat1)) * Math.cos(rad(lat2)) * Math.cos(dl);
    return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
  }

  function fmtTime(seconds) {
    const s = Math.max(0, Math.round(seconds));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }

  function compassDir(deg) {
    const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
    return dirs[Math.round(((deg % 360) / 45)) % 8];
  }

  let toastTimer = null;
  function toast(text, kind = 'info') {
    const t = $('toast');
    t.textContent = text;
    t.className = 'toast show ' + kind;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 4200);
  }

  function logEvent(text, kind = 'info') {
    const box = $('event-log');
    const now = new Date();
    const ts = now.toTimeString().slice(0, 8);
    const div = document.createElement('div');
    div.className = `ev ${kind}`;
    div.innerHTML = `<time>${ts}</time>${escapeHtml(text)}`;
    box.prepend(div);
    while (box.children.length > 40) box.removeChild(box.lastChild);
  }

  function setStatus(text, kind = '') {
    const chip = $('chip-status');
    chip.textContent = text;
    chip.className = 'chip ' + kind;
  }

  function switchTab(tabId) {
    document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === tabId));
    document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${tabId}`));
  }

  function selectedDrone() {
    const id = Number($('drone').value);
    return S.drones.find((d) => d.id === id) || S.drones[0] || null;
  }

  function missionParams() {
    const params = {
      drone_id: selectedDrone()?.id || null,
      altitude_m: Number($('inp-alt').value),
      payload_kg: Number($('inp-payload').value),
      speed_mode: S.speedMode,
      via: S.via.map((v) => ({ lat: v.lat, lng: v.lng })),
      start_name: S.start?.name || '',
      end_name: S.end?.name || '',
    };
    if ($('wind-sim-toggle').checked) {
      params.wind_override = {
        speed_kmh: Number($('inp-wind-spd').value),
        from_deg: Number($('inp-wind-deg').value),
      };
    }
    return params;
  }

  async function apiJson(url, method = 'GET', body = null) {
    const opts = { method, headers: {} };
    if (body !== null) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    const res = await fetch(url, opts);
    const data = await res.json().catch(() => ({ ok: false, error: 'Invalid server response.' }));
    if (!res.ok || !data.ok) throw new Error(data.error || 'Request failed.');
    return data;
  }

  // ---- Modes & Map Interaction ----------------------------------------
  const HINTS = {
    start: 'Click map to place Launch (From) point',
    end: 'Click map to place Destination (To) point',
    via: 'Click map to insert an intermediate waypoint stop',
    nfz: 'Click map to place a new No-Fly Zone geofence',
    measure: 'Click points along the map to measure distance',
  };

  function setMode(mode) {
    S.mode = mode;
    $('btn-set-start').classList.toggle('active', mode === 'start');
    $('btn-set-end').classList.toggle('active', mode === 'end');
    $('btn-set-via').classList.toggle('active', mode === 'via');
    $('btn-set-nfz').classList.toggle('active', mode === 'nfz');
    $('btn-measure').classList.toggle('active', mode === 'measure');
    $('nfz-builder').hidden = mode !== 'nfz';
    const hint = $('mode-hint');
    hint.textContent = HINTS[mode] || '';
    hint.classList.toggle('show', !!mode);
  }

  async function resolvePlaceName(kind, p) {
    if (p.name) return;
    try {
      const data = await apiJson(`/api/reverse-geocode/?lat=${p.lat}&lng=${p.lng}`);
      if (S[kind] && Math.abs(S[kind].lat - p.lat) < 1e-5 && Math.abs(S[kind].lng - p.lng) < 1e-5) {
        S[kind].name = data.name;
        $(kind === 'start' ? 'start-name' : 'end-name').textContent = data.name;
        updateRoutePillNames();
      }
    } catch (_) {
      // keep coordinate label fallback
    }
  }

  function makePinIcon(color, label) {
    return L.divIcon({
      className: '',
      iconSize: [28, 28],
      iconAnchor: [14, 14],
      html: `<div style="width:28px;height:28px;border-radius:50%;background:${color};border:2.5px solid #fff;
        color:#fff;font-weight:700;font-size:11px;display:grid;place-items:center;
        box-shadow:0 3px 10px rgba(0,0,0,0.45);cursor:grab;">${label}</div>`,
    });
  }

  function setPoint(kind, p, triggerPlan = true) {
    const pt = { lat: p.lat, lng: p.lng, name: p.name || '' };
    S[kind] = pt;
    const key = kind === 'start' ? 'startMarker' : 'endMarker';
    const color = kind === 'start' ? '#16a34a' : '#2563eb';
    const badge = kind === 'start' ? 'A' : 'B';

    if (S[key]) {
      S[key].setLatLng(toLatLng(pt));
    } else {
      S[key] = L.marker(toLatLng(pt), {
        icon: makePinIcon(color, badge),
        draggable: true,
        zIndexOffset: 600,
      }).addTo(map).bindTooltip(kind === 'start' ? 'Launch (From) — drag to move' : 'Destination (To) — drag to move');

      S[key].on('dragend', (ev) => {
        const ll = ev.target.getLatLng();
        setPoint(kind, { lat: ll.lat, lng: ll.lng }, true);
      });
    }

    const nameEl = $(kind === 'start' ? 'start-name' : 'end-name');
    const coordEl = $(kind === 'start' ? 'start-text' : 'end-text');
    nameEl.textContent = pt.name || `Location (${fmt(pt.lat, 4)}, ${fmt(pt.lng, 4)})`;
    coordEl.textContent = `${fmt(pt.lat, 5)}, ${fmt(pt.lng, 5)}`;

    if (!pt.name) resolvePlaceName(kind, pt);
    clearRouteLayers();
    if (triggerPlan && $('auto-plan').checked && S.start && S.end) {
      scheduleAutoPlan();
    }
  }

  function addViaPoint(p, triggerPlan = true) {
    const pt = { lat: p.lat, lng: p.lng, name: p.name || `Stop ${S.via.length + 1}` };
    S.via.push(pt);
    renderViaList();
    if (triggerPlan && $('auto-plan').checked && S.start && S.end) {
      scheduleAutoPlan();
    }
  }

  function renderViaList() {
    S.viaMarkers.forEach((m) => map.removeLayer(m));
    S.viaMarkers = [];
    const list = $('via-list');
    list.innerHTML = '';

    S.via.forEach((v, idx) => {
      const m = L.marker([v.lat, v.lng], {
        icon: makePinIcon('#9333ea', String(idx + 1)),
        draggable: true,
        zIndexOffset: 550,
      }).addTo(map).bindTooltip(`Stop ${idx + 1}: ${v.name}`);
      m.on('dragend', (ev) => {
        const ll = ev.target.getLatLng();
        S.via[idx].lat = ll.lat;
        S.via[idx].lng = ll.lng;
        renderViaList();
        if ($('auto-plan').checked && S.start && S.end) scheduleAutoPlan();
      });
      S.viaMarkers.push(m);

      const row = document.createElement('div');
      row.className = 'via-item';
      row.innerHTML = `<span><b>#${idx + 1}</b> ${escapeHtml(v.name)} <small class="muted">(${fmt(v.lat, 3)}, ${fmt(v.lng, 3)})</small></span>
        <button title="Remove stop">&times;</button>`;
      row.querySelector('button').onclick = () => {
        S.via.splice(idx, 1);
        renderViaList();
        if ($('auto-plan').checked && S.start && S.end) scheduleAutoPlan();
      };
      list.appendChild(row);
    });
  }

  function scheduleAutoPlan() {
    clearTimeout(S.planDebounce);
    S.planDebounce = setTimeout(() => {
      if (S.start && S.end) planRoute(true);
    }, 180);
  }

  function clearRouteLayers() {
    if (S.routeLayer) { map.removeLayer(S.routeLayer); S.routeLayer = null; }
  }

  // ---- Drone Marker & Rotating Icon -----------------------------------
  function droneSvg(headingDeg = 0) {
    return `
      <svg viewBox="0 0 48 48" width="44" height="44" style="transform:rotate(${headingDeg}deg);transition:transform 0.1s linear;" xmlns="http://www.w3.org/2000/svg">
        <g stroke="#0f172a" stroke-width="3" stroke-linecap="round">
          <line x1="12" y1="12" x2="36" y2="36"/>
          <line x1="36" y1="12" x2="12" y2="36"/>
        </g>
        <g fill="#f97316" stroke="#0f172a" stroke-width="2">
          <circle cx="12" cy="12" r="6"/>
          <circle cx="36" cy="12" r="6"/>
          <circle cx="12" cy="36" r="6"/>
          <circle cx="36" cy="36" r="6"/>
        </g>
        <polygon points="24,6 19,16 29,16" fill="#38bdf8" stroke="#0f172a" stroke-width="1.5"/>
        <rect x="17" y="17" width="14" height="14" rx="4" fill="#0f172a"/>
        <circle cx="24" cy="24" r="3" fill="#38bdf8"/>
      </svg>`;
  }

  function ensureDrone(p, headingDeg = 0) {
    const icon = L.divIcon({
      className: 'drone-icon', iconSize: [44, 44], iconAnchor: [22, 22],
      html: droneSvg(headingDeg),
    });
    if (!S.droneMarker) {
      S.droneMarker = L.marker(p, { icon, zIndexOffset: 1000 })
        .addTo(map)
        .bindTooltip('Simulated Drone');
    } else {
      S.droneMarker.setLatLng(p);
      S.droneMarker.setIcon(icon);
    }
  }

  function removeDrone() {
    if (S.droneMarker) { map.removeLayer(S.droneMarker); S.droneMarker = null; }
    if (S.trail) { map.removeLayer(S.trail); S.trail = null; }
    S.obstacleMarkers.forEach((m) => map.removeLayer(m));
    S.obstacleMarkers = [];
  }

  map.on('click', async (e) => {
    const p = { lat: e.latlng.lat, lng: e.latlng.lng };
    if (S.mode === 'start') { setPoint('start', p); setMode(null); }
    else if (S.mode === 'end') { setPoint('end', p); setMode(null); }
    else if (S.mode === 'via') { addViaPoint(p); setMode(null); }
    else if (S.mode === 'measure') { addMeasurePoint(p); }
    else if (S.mode === 'nfz') { await createZoneAt(p); setMode(null); }
  });

  // ---- Distance Measure -----------------------------------------------
  function addMeasurePoint(p) {
    S.measurePts.push(p);
    S.measureDots.push(L.circleMarker(toLatLng(p), {
      radius: 4, color: '#a855f7', fillColor: '#a855f7', fillOpacity: 1,
    }).addTo(map));
    if (S.measureLayer) map.removeLayer(S.measureLayer);
    S.measureLayer = L.polyline(S.measurePts.map(toLatLng), {
      color: '#a855f7', weight: 3, dashArray: '6 6',
    }).addTo(map);

    let total = 0;
    for (let i = 1; i < S.measurePts.length; i++) total += haversineKm(S.measurePts[i - 1], S.measurePts[i]);
    toast(`Measured path: ${fmt(total, 2)} km (${fmt(total * 1000, 0)} m)`, 'info');
  }

  function clearMeasure() {
    if (S.measureLayer) { map.removeLayer(S.measureLayer); S.measureLayer = null; }
    S.measureDots.forEach((d) => map.removeLayer(d));
    S.measureDots = [];
    S.measurePts = [];
  }

  // ---- Zones Management -----------------------------------------------
  function renderZones() {
    S.zoneLayers.forEach((layer) => map.removeLayer(layer));
    S.zoneLayers.clear();
    const list = $('zones-list');
    list.innerHTML = '';

    if (!S.zones.length) {
      list.innerHTML = '<p class="note">No restricted zones configured.</p>';
      return;
    }

    S.zones.forEach((z) => {
      if (z.active) {
        const circle = L.circle([z.lat, z.lng], {
          radius: z.radius_m,
          color: '#ef4444',
          fillColor: '#ef4444',
          fillOpacity: 0.16,
          weight: 2,
        }).addTo(map).bindPopup(`<b>No-Fly Zone</b><br>${escapeHtml(z.name)}<br>Radius: ${z.radius_m} m`);
        S.zoneLayers.set(z.id, circle);
      }

      const row = document.createElement('div');
      row.className = 'zone-row';
      row.innerHTML = `
        <div>
          <b>${escapeHtml(z.name)}</b>
          <small>${escapeHtml(z.zone_type || 'Restricted')} &bull; ${Math.round(z.radius_m)} m radius</small>
        </div>
        <div class="zone-actions">
          <button class="chip-btn">${z.active ? 'Active' : 'Disabled'}</button>
          <button class="chip-btn danger-text" title="Delete zone">&times;</button>
        </div>`;

      const [toggleBtn, delBtn] = row.querySelectorAll('button');
      toggleBtn.onclick = async () => {
        try {
          const res = await apiJson(`/api/zones/${z.id}/toggle/`, 'POST', {});
          z.active = res.active;
          renderZones();
          if (S.start && S.end) planRoute(true);
        } catch (err) { toast(err.message, 'error'); }
      };
      delBtn.onclick = async () => {
        try {
          await apiJson(`/api/zones/${z.id}/delete/`, 'POST', {});
          S.zones = S.zones.filter((item) => item.id !== z.id);
          renderZones();
          if (S.start && S.end) planRoute(true);
        } catch (err) { toast(err.message, 'error'); }
      };
      list.appendChild(row);
    });
  }

  async function createZoneAt(p) {
    const name = ($('nfz-name').value || '').trim() || `Temp Geofence (${fmt(p.lat, 3)}, ${fmt(p.lng, 3)})`;
    const radius_m = Number($('inp-nfz-rad').value) || 500;
    try {
      const res = await apiJson('/api/zones/', 'POST', {
        name, lat: p.lat, lng: p.lng, radius_m, zone_type: 'Custom',
      });
      S.zones.push(res.zone);
      $('nfz-name').value = '';
      renderZones();
      logEvent(`Added No-Fly Zone "${res.zone.name}" (${radius_m} m).`, 'warn');
      toast(`Added NFZ "${res.zone.name}". Re-routing...`, 'ok');
      if (S.start && S.end) planRoute(true);
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  // ---- Route Planning -------------------------------------------------
  async function planRoute(silent = false) {
    if (!S.start || !S.end) {
      if (!silent) toast('Set both a launch point and a destination first.', 'error');
      return;
    }
    stopFlight();
    removeDrone();
    setStatus('Planning...', 'live');
    try {
      const data = await apiJson('/api/plan/', 'POST', {
        start: { lat: S.start.lat, lng: S.start.lng },
        end: { lat: S.end.lat, lng: S.end.lng },
        ...missionParams(),
      });
      showRoute(data, 'plan');
      setStatus('Route Ready', 'ok');
      logEvent(
        `Planned ${fmt(data.distance_km, 2)} km route (${data.start_name} → ${data.end_name}), ` +
        `Battery: ${fmt(data.battery_used_percent, 1)}% (${fmt(data.energy_wh, 0)} Wh).`,
        data.feasible ? 'ok' : 'warn'
      );
      if (!silent) toast('Safe A* route calculated. Ready for live simulation.', 'ok');
    } catch (err) {
      setStatus('Route Blocked', 'error');
      logEvent(`Planning failed: ${err.message}`, 'error');
      toast(err.message, 'error');
    }
  }

  function updateRoutePillNames() {
    if (!S.route) return;
    $('pill-from').textContent = S.start?.name || S.route.start_name || '-';
    $('pill-to').textContent = S.end?.name || S.route.end_name || '-';
  }

  function showRoute(d, kind) {
    clearRouteLayers();
    S.route = d;
    S.routeKind = kind;
    S.routeLayer = L.layerGroup().addTo(map);

    const color = kind === 'rtl' ? '#f97316' : '#0ea5e9';
    const line = L.polyline(d.waypoints, {
      color, weight: 5, opacity: 0.92, dashArray: kind === 'rtl' ? '8 6' : null,
    });
    S.routeLayer.addLayer(line);

    d.waypoints.slice(1, -1).forEach((w, i) => {
      S.routeLayer.addLayer(L.circleMarker(w, {
        radius: 4, color, fillColor: '#fff', fillOpacity: 1, weight: 2,
      }).bindTooltip(`Waypoint ${i + 1}`));
    });

    if (d.nearest_landing) {
      S.routeLayer.addLayer(L.circleMarker([d.nearest_landing.lat, d.nearest_landing.lng], {
        radius: 9, color: '#065f46', fillColor: '#10b981', fillOpacity: 1, weight: 2,
      }).bindTooltip('Nearest Emergency Pad: ' + d.nearest_landing.name));
    }

    if (kind === 'plan') {
      const hdg = d.legs.length ? d.legs[0].bearing_deg : 0;
      ensureDrone(d.waypoints[0], hdg);
    }

    map.fitBounds(line.getBounds(), { padding: [70, 70] });
    updateWindWidget(d.wind);
    renderReport(d);
    renderElevationChart(d.elevation, 0);
  }

  function updateWindWidget(wind) {
    if (!wind) return;
    $('chip-wind').textContent = `Wind: ${fmt(wind.speed_kmh, 1)} km/h ${compassDir(wind.from_deg)}`;
    $('st-wind').textContent = `${fmt(wind.speed_kmh, 1)} km/h from ${Math.round(wind.from_deg)}° (${compassDir(wind.from_deg)})`;
    $('st-wind-src').textContent = wind.source || 'Open-Meteo';
    const temp = wind.temperature_c != null ? `${fmt(wind.temperature_c, 1)}°C` : '-';
    const gust = wind.gusts_kmh != null ? `Gusts ${fmt(wind.gusts_kmh, 0)} km/h` : '';
    const eff = wind.effective_speed_kmh != null ? `At Alt: ${fmt(wind.effective_speed_kmh, 1)} km/h` : '';
    $('st-wind-extra').textContent = [temp, gust, eff].filter(Boolean).join(' • ');
    $('wind-arrow').setAttribute('transform', `rotate(${wind.from_deg} 32 32)`);
  }

  function renderReport(d) {
    $('report-empty').hidden = true;
    $('report-body').hidden = false;
    $('map-route-pill').hidden = false;

    updateRoutePillNames();
    $('pill-dist').textContent = `${fmt(d.distance_km, 2)} km`;
    $('pill-bat').textContent = `${fmt(d.battery_used_percent, 1)}% (${fmt(d.energy_wh, 0)} Wh)`;
    $('pill-time').textContent = `${fmt(d.flight_minutes, 1)} min`;

    const verdict = $('verdict');
    verdict.className = 'verdict ' + (d.feasible ? 'good' : 'bad');
    verdict.textContent = d.feasible
      ? `GO FOR FLIGHT — Keeps ${fmt(d.reserve_percent, 0)}% emergency reserve`
      : 'NO-GO — Battery or safety envelope exceeded. Divert or upgrade drone.';

    const warnBox = $('warnings-box');
    if (d.warnings && d.warnings.length) {
      warnBox.hidden = false;
      warnBox.innerHTML = d.warnings.map((w) => `&bull; ${escapeHtml(w)}`).join('<br>');
    } else {
      warnBox.hidden = true;
    }

    $('st-dist').textContent = `${fmt(d.distance_km, 2)} km`;
    $('st-detour-sub').textContent = `+${fmt(d.detour_percent, 1)}% NFZ detour`;
    $('st-battery').textContent = `${fmt(d.battery_used_percent, 1)}%`;
    $('st-wh-sub').textContent = `${fmt(d.energy_wh, 0)} / ${fmt(d.battery_capacity_wh, 0)} Wh`;
    $('st-rem').textContent = `${fmt(d.battery_remaining_percent, 1)}%`;
    $('st-roundtrip-sub').textContent = d.round_trip_feasible ? 'Round-trip OK' : 'One-way only';
    $('st-time').textContent = `${fmt(d.flight_minutes, 1)} min`;
    $('st-range-sub').textContent = `Max range ~${fmt(d.max_range_km, 1)} km`;

    $('st-straight').textContent = `${fmt(d.straight_line_km, 2)} km`;
    $('st-power').textContent = `${fmt(d.avg_power_w, 0)} W`;
    $('st-wps').textContent = d.waypoints.length;
    $('st-grid').textContent = d.grid_cells.toLocaleString();

    $('landing').innerHTML = d.nearest_landing
      ? `<b>Nearest Emergency Landing:</b> ${escapeHtml(d.nearest_landing.name)} ` +
        `(${fmt(d.nearest_landing.distance_m / 1000, 2)} km from mid-route)`
      : 'No emergency landing pad configured.';

    // Landings list in Tab 3
    const landingsBox = $('landings-list');
    const rec = d.recommended_landings || (d.nearest_landing ? [d.nearest_landing] : []);
    landingsBox.innerHTML = rec.length
      ? rec.map((p, idx) => `
          <div class="landing-row">
            <div>
              <b>#${idx + 1} ${escapeHtml(p.name)}</b>
              <small>${fmt(p.distance_m / 1000, 2)} km from route midpoint</small>
            </div>
            <button class="chip-btn" data-divert="${p.id}">Divert</button>
          </div>`).join('')
      : '<p class="note">No emergency landing pads configured.</p>';

    landingsBox.querySelectorAll('[data-divert]').forEach((btn) => {
      btn.onclick = () => {
        const pad = rec.find((p) => p.id === Number(btn.dataset.divert));
        if (pad) {
          setPoint('end', { lat: pad.lat, lng: pad.lng, name: `Emergency: ${pad.name}` }, true);
          toast(`Diverting destination to ${pad.name}.`, 'warn');
        }
      };
    });

    $('legs-body').innerHTML = d.legs.map((l, i) => `
      <tr>
        <td>${i + 1}</td>
        <td>${fmt(l.distance_m, 0)}m</td>
        <td>${l.bearing_deg}&deg;</td>
        <td>${fmt(l.headwind_kmh, 1)}</td>
        <td>${fmt(l.ground_speed_kmh, 1)}</td>
        <td>${fmt(l.energy_wh, 1)}</td>
        <td>${fmt(l.battery_remaining_percent, 0)}%</td>
      </tr>`).join('');
  }

  // ---- Elevation & Battery SVG Chart ----------------------------------
  function renderElevationChart(elev, progressFrac = 0) {
    const box = $('elev-chart');
    if (!elev || !elev.points || elev.points.length < 2) {
      box.innerHTML = '<p class="note">Elevation data unavailable.</p>';
      $('elev-src').textContent = '-';
      return;
    }
    $('elev-src').textContent = elev.source || '-';
    const pts = elev.points;
    const W = 330, H = 138, padL = 32, padR = 12, padT = 14, padB = 20;
    const pw = W - padL - padR, ph = H - padT - padB;

    const minAlt = Math.min(...pts.map((p) => p.ground_m)) - 15;
    const maxAlt = Math.max(...pts.map((p) => p.drone_asl_m)) + 20;
    const maxDist = Math.max(0.01, pts[pts.length - 1].dist_km);

    const xOf = (d) => padL + (d / maxDist) * pw;
    const yOf = (a) => padT + ph - ((a - minAlt) / Math.max(1, maxAlt - minAlt)) * ph;

    const groundLine = pts.map((p) => `${xOf(p.dist_km).toFixed(1)},${yOf(p.ground_m).toFixed(1)}`).join(' ');
    const groundArea = `${padL},${padT + ph} ${groundLine} ${(padL + pw).toFixed(1)},${padT + ph}`;
    const droneLine = pts.map((p) => `${xOf(p.dist_km).toFixed(1)},${yOf(p.drone_asl_m).toFixed(1)}`).join(' ');

    // Live cursor position
    const f = Math.max(0, Math.min(1, progressFrac));
    const idx = Math.min(pts.length - 1, Math.round(f * (pts.length - 1)));
    const curPt = pts[idx];
    const cx = xOf(curPt.dist_km).toFixed(1);
    const cy = yOf(curPt.drone_asl_m).toFixed(1);

    box.innerHTML = `
      <svg viewBox="0 0 ${W} ${H}">
        <defs>
          <linearGradient id="terrGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#10b981" stop-opacity="0.45"/>
            <stop offset="100%" stop-color="#10b981" stop-opacity="0.06"/>
          </linearGradient>
        </defs>
        <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + ph}" stroke="currentColor" stroke-opacity="0.2"/>
        <line x1="${padL}" y1="${padT + ph}" x2="${padL + pw}" y2="${padT + ph}" stroke="currentColor" stroke-opacity="0.2"/>
        <polygon points="${groundArea}" fill="url(#terrGrad)"/>
        <polyline points="${groundLine}" fill="none" stroke="#10b981" stroke-width="1.6"/>
        <polyline points="${droneLine}" fill="none" stroke="#38bdf8" stroke-width="2.2" stroke-dasharray="4 2"/>
        <circle id="elev-cursor" cx="${cx}" cy="${cy}" r="4.5" fill="#f97316" stroke="#fff" stroke-width="1.5"/>
        <text x="2" y="${padT + 8}" font-size="9" fill="currentColor" opacity="0.65">${Math.round(maxAlt)}m</text>
        <text x="2" y="${padT + ph}" font-size="9" fill="currentColor" opacity="0.65">${Math.round(minAlt)}m</text>
        <text x="${padL}" y="${H - 4}" font-size="9" fill="currentColor" opacity="0.65">0 km</text>
        <text x="${W - 42}" y="${H - 4}" font-size="9" fill="currentColor" opacity="0.65">${fmt(maxDist, 1)} km</text>
      </svg>`;
  }

  // ---- Live Flight Simulation -----------------------------------------
  function stateAt(route, pos) {
    const wp = route.waypoints, legs = route.legs;
    let energy = route.climb_energy_wh || 0, dist = 0;
    for (let i = 0; i < legs.length; i++) {
      const l = legs[i];
      const end = l.start_s + l.time_s;
      if (pos >= end) {
        energy += l.energy_wh;
        dist += l.distance_m;
        continue;
      }
      const f = l.time_s > 0 ? Math.max(0, (pos - l.start_s) / l.time_s) : 0;
      const a = wp[l.from], b = wp[l.to];
      return {
        lat: a[0] + (b[0] - a[0]) * f,
        lng: a[1] + (b[1] - a[1]) * f,
        leg: l,
        legIndex: i + 1,
        energyWh: energy + l.energy_wh * f,
        distM: dist + l.distance_m * f,
      };
    }
    const last = wp[wp.length - 1];
    return { lat: last[0], lng: last[1], leg: null, legIndex: legs.length, energyWh: energy, distM: dist };
  }

  function remainingPct(F, st) {
    return F.base - (st.energyWh / F.route.battery_capacity_wh) * 100;
  }

  function startFlight(route) {
    stopFlight();
    removeDrone();
    const legs = route.legs;
    const last = legs[legs.length - 1];
    const totalS = last ? last.start_s + last.time_s : 0;

    const obstacles = [];
    if ($('obstacles').checked) {
      legs.forEach((l) => {
        if (Math.random() < 0.35) {
          obstacles.push({ pos: l.start_s + l.time_s * (0.25 + 0.5 * Math.random()), done: false });
        }
      });
    }

    S.paused = false;
    $('btn-pause').disabled = false;
    $('btn-pause').textContent = 'Pause';

    S.flight = {
      route, totalS, pos: 0, hoverLeft: 0, obstacles, obstacleCount: 0,
      base: route.battery_base ?? 100, running: true, lastTs: null,
      lowWarned: false, autoRtlDone: false,
    };

    const first = route.waypoints[0];
    const initHdg = legs.length ? legs[0].bearing_deg : 0;
    S.dronePos = { lat: first[0], lng: first[1] };
    ensureDrone(first, initHdg);
    S.trail = L.polyline([first], { color: '#f97316', weight: 3 }).addTo(map);

    switchTab('telemetry');
    setStatus(S.routeKind === 'rtl' ? 'RTL Flying' : 'Simulating', 'live');
    logEvent(`Takeoff! ${route.drone} flying ${S.routeKind === 'rtl' ? 'RTL' : 'mission'} at ${route.altitude_m || 60}m AGL.`, 'ok');
    toast(`Flight simulation started (${$('sim-speed').value}x speed).`, 'ok');
    S.frameId = requestAnimationFrame(frame);
  }

  function frame(ts) {
    const F = S.flight;
    if (!F || !F.running) return;
    if (S.paused) {
      F.lastTs = ts;
      S.frameId = requestAnimationFrame(frame);
      return;
    }
    if (F.lastTs === null) F.lastTs = ts;
    const simSpeed = Number($('sim-speed').value) || 60;
    const dtSim = Math.min((ts - F.lastTs) / 1000, 0.25) * simSpeed;
    F.lastTs = ts;

    if (F.hoverLeft > 0) {
      F.hoverLeft = Math.max(0, F.hoverLeft - dtSim);
    } else {
      const next = F.obstacles.find((o) => !o.done);
      if (next && F.pos >= next.pos) {
        next.done = true;
        F.obstacleCount++;
        F.hoverLeft = HOVER_SIM_S;
        const at = stateAt(F.route, F.pos);
        const obsMark = L.circleMarker([at.lat, at.lng], {
          radius: 7, color: '#f59e0b', fillColor: '#fbbf24', fillOpacity: 0.9, weight: 2,
        }).addTo(map).bindTooltip(`Simulated obstacle #${F.obstacleCount}`);
        S.obstacleMarkers.push(obsMark);
        logEvent(`Obstacle #${F.obstacleCount} detected at ${Math.round(at.distM)}m. Hovering & avoiding.`, 'warn');
        toast(`Obstacle detected at ${Math.round(at.distM)}m — hovering to clear.`, 'warn');
      } else {
        F.pos = Math.min(F.totalS, F.pos + dtSim);
      }
    }

    const st = stateAt(F.route, F.pos);
    const hdg = st.leg ? st.leg.bearing_deg : 0;
    S.dronePos = { lat: st.lat, lng: st.lng };
    ensureDrone(toLatLng(S.dronePos), hdg);
    S.trail.addLatLng(toLatLng(S.dronePos));

    const landed = F.pos >= F.totalS;
    const remaining = remainingPct(F, st);

    if (!F.lowWarned && remaining < F.route.reserve_percent) {
      F.lowWarned = true;
      logEvent(`Battery hit safety reserve (${fmt(remaining, 1)}%).`, 'error');
      if ($('auto-rtl').checked && S.routeKind !== 'rtl' && !F.autoRtlDone) {
        F.autoRtlDone = true;
        toast('Low battery reserve reached! Auto-triggering RTL.', 'error');
        returnToLaunch();
        return;
      }
      toast('Battery below reserve! Press RTL to return safely.', 'error');
    }

    let status = 'Flying';
    if (landed) status = 'Landed';
    else if (F.hoverLeft > 0) status = 'Hovering';
    updateTelemetry(F, st, status, remaining, hdg);

    if (landed) {
      F.running = false;
      S.frameId = null;
      $('btn-pause').disabled = true;
      setStatus('Landed', 'ok');
      logEvent(
        S.routeKind === 'rtl'
          ? `RTL landed safely at home (${fmt(remaining, 1)}% battery left).`
          : `Mission complete! Landed at destination (${fmt(remaining, 1)}% battery left).`,
        'ok'
      );
      toast(S.routeKind === 'rtl' ? 'RTL complete: landed at launch.' : 'Flight complete: landed at destination.', 'ok');
      return;
    }
    S.frameId = requestAnimationFrame(frame);
  }

  function updateTelemetry(F, st, status, remaining, hdg) {
    const total = F.totalS;
    const targetAlt = F.route.altitude_m || 60;
    const ramp = total > 0 ? Math.min(F.pos / (0.1 * total), (total - F.pos) / (0.1 * total), 1) : 0;
    const alt = status === 'Landed' ? 0 : Math.max(0, targetAlt * ramp);
    const speed = st.leg && status === 'Flying' ? st.leg.ground_speed_kmh : 0;
    const pct = total > 0 ? Math.min(100, (F.pos / total) * 100) : 100;
    const bat = Math.max(0, Math.min(100, remaining));
    const volts = (F.route.battery_voltage || 22.2) * (0.86 + 0.14 * (bat / 100));
    const powerW = status === 'Flying' ? (F.route.avg_power_w || 350) : (status === 'Hovering' ? 280 : 0);

    $('tm-status').textContent = S.paused ? 'Paused' : status;
    $('tm-alt').textContent = `${fmt(alt, 0)} m`;
    $('tm-speed').textContent = `${fmt(speed, 1)} km/h`;
    $('tm-power').textContent = `${Math.round(powerW)}W / ${fmt(volts, 1)}V`;
    $('tm-dist').textContent = `${fmt(st.distM / 1000, 2)} km`;
    $('tm-eta').textContent = fmtTime(total - F.pos);
    $('tm-obst').textContent = F.obstacleCount;
    $('tm-wp').textContent = `${st.legIndex} / ${F.route.legs.length}`;
    $('tm-hdg').textContent = `HDG ${Math.round(hdg)}°`;
    $('hud-heading-arrow').setAttribute('transform', `rotate(${hdg} 40 40)`);

    $('progress-fill').style.width = pct + '%';
    $('battery-text').textContent = `${fmt(bat, 1)}%`;
    const fill = $('battery-fill');
    fill.style.width = bat + '%';
    fill.className = 'fill ' + (remaining < F.route.reserve_percent ? 'low' : 'ok');

    if (F.route.elevation) renderElevationChart(F.route.elevation, pct / 100);
  }

  function resetTelemetry() {
    ['tm-alt', 'tm-speed', 'tm-power', 'tm-dist', 'tm-eta', 'tm-wp'].forEach((id) => { $(id).textContent = '-'; });
    $('tm-status').textContent = 'Idle';
    $('tm-obst').textContent = '0';
    $('tm-hdg').textContent = 'HDG 0°';
    $('hud-heading-arrow').setAttribute('transform', 'rotate(0 40 40)');
    $('progress-fill').style.width = '0%';
    $('battery-text').textContent = '-';
    $('battery-fill').style.width = '100%';
    $('battery-fill').className = 'fill ok';
    $('btn-pause').disabled = true;
    $('btn-pause').textContent = 'Pause';
  }

  function stopFlight() {
    if (S.frameId) { cancelAnimationFrame(S.frameId); S.frameId = null; }
    if (S.flight) S.flight.running = false;
    S.paused = false;
  }

  function startLiveFlight() {
    if (!S.route) { toast('Plan a route first.', 'error'); return; }
    startFlight(S.route);
  }

  async function returnToLaunch() {
    if (!S.start) { toast('No launch point set.', 'error'); return; }
    let current, base;
    const F = S.flight;
    if (F && S.dronePos) {
      current = S.dronePos;
      base = remainingPct(F, stateAt(F.route, F.pos));
    } else if (S.end) {
      current = S.end;
      base = 100;
    } else {
      toast('Start a flight or set a destination before RTL.', 'error');
      return;
    }

    stopFlight();
    setStatus('RTL Planning...', 'warn');
    try {
      const params = missionParams();
      delete params.via;
      const d = await apiJson('/api/rtl/', 'POST', {
        current: { lat: current.lat, lng: current.lng },
        home: { lat: S.start.lat, lng: S.start.lng },
        ...params,
        start_name: 'In-Flight Position',
        end_name: S.start.name || 'Launch Home',
      });
      d.battery_base = base;
      d.feasible = d.battery_used_percent <= base - d.reserve_percent;
      showRoute(d, 'rtl');
      startFlight(d);
      if (!d.feasible) toast('Low battery for full RTL! Nearest emergency pad highlighted.', 'warn');
    } catch (err) {
      setStatus('Error', 'error');
      toast(err.message, 'error');
    }
  }

  // ---- Modals: Fleet Compare, Logs, Export ----------------------------
  function openModal(id) { $(id).hidden = false; }
  function closeModal(id) { $(id).hidden = true; }

  async function openCompareModal() {
    if (!S.start || !S.end) { toast('Select From & To locations first.', 'error'); return; }
    openModal('modal-compare');
    $('compare-body').innerHTML = '<p class="note">Running physics simulation across all drones...</p>';
    try {
      const res = await apiJson('/api/compare/', 'POST', {
        start: { lat: S.start.lat, lng: S.start.lng },
        end: { lat: S.end.lat, lng: S.end.lng },
        ...missionParams(),
      });
      $('compare-subtitle').textContent = `Route: ${fmt(res.distance_km, 2)} km • Wind: ${fmt(res.wind.speed_kmh, 1)} km/h • Payload: ${$('inp-payload').value} kg`;
      $('compare-body').innerHTML = `<div class="compare-grid">` + res.comparisons.map((c) => {
        const best = c.id === res.recommended_id;
        return `
          <div class="compare-card ${best ? 'best' : ''}">
            <h4>
              <span>${escapeHtml(c.name)}</span>
              <span class="tag ${c.feasible ? '' : 'bad'}">${best ? 'BEST PICK' : (c.feasible ? 'FEASIBLE' : 'NO-GO')}</span>
            </h4>
            <small class="muted">${escapeHtml(c.type)} &bull; ${c.cruise_speed_kmh} km/h &bull; Max ${c.max_payload_kg} kg</small>
            <div class="compare-kv"><span>Battery Used</span><b>${fmt(c.battery_used_percent, 1)}% (${fmt(c.energy_wh, 0)} Wh)</b></div>
            <div class="compare-kv"><span>Remaining</span><b>${fmt(c.battery_remaining_percent, 1)}%</b></div>
            <div class="compare-kv"><span>Flight Time</span><b>${fmt(c.flight_minutes, 1)} min</b></div>
            <div class="compare-kv"><span>Round-Trip</span><b>${c.round_trip_feasible ? 'Yes' : 'No'}</b></div>
            <div class="compare-kv"><span>Max Est. Range</span><b>${fmt(c.max_range_km, 1)} km</b></div>
            <button class="btn primary" style="margin-top:8px" data-pick-drone="${c.id}">Select ${escapeHtml(c.name)}</button>
          </div>`;
      }).join('') + `</div>`;

      $('compare-body').querySelectorAll('[data-pick-drone]').forEach((btn) => {
        btn.onclick = () => {
          $('drone').value = btn.dataset.pickDrone;
          updateDroneSpecs();
          closeModal('modal-compare');
          planRoute(true);
        };
      });
    } catch (err) {
      $('compare-body').innerHTML = `<p class="note">${escapeHtml(err.message)}</p>`;
    }
  }

  async function openLogsModal() {
    openModal('modal-logs');
    $('logs-body').innerHTML = '<p class="note">Loading mission history...</p>';
    try {
      const res = await apiJson('/api/logs/');
      const s = res.summary;
      $('logs-summary').innerHTML = `
        <div class="tile"><small>Total Missions</small><b>${s.total_missions}</b></div>
        <div class="tile"><small>Feasible Rate</small><b>${s.feasible_rate}%</b></div>
        <div class="tile"><small>Total Distance</small><b>${s.total_distance_km} km</b></div>
        <div class="tile"><small>Avg Battery</small><b>${s.avg_battery_percent}%</b></div>`;

      if (!res.logs.length) {
        $('logs-body').innerHTML = '<p class="note">No missions logged yet.</p>';
        return;
      }
      $('logs-body').innerHTML = `
        <table>
          <thead><tr><th>Time</th><th>Type</th><th>From &rarr; To</th><th>Drone</th><th>Dist</th><th>Bat%</th><th>Status</th><th></th></tr></thead>
          <tbody>${res.logs.map((l) => `
            <tr>
              <td style="text-align:left">${escapeHtml(l.created_at)}</td>
              <td>${escapeHtml(l.mission_type)}</td>
              <td style="text-align:left">${escapeHtml(l.start_name)} &rarr; ${escapeHtml(l.end_name)}</td>
              <td>${escapeHtml(l.drone_name)}</td>
              <td>${fmt(l.distance_km, 2)} km</td>
              <td>${fmt(l.battery_used_percent, 1)}%</td>
              <td>${l.feasible ? '<span class="tag">OK</span>' : '<span class="tag bad">LOW</span>'}</td>
              <td><button class="chip-btn" data-reload='${JSON.stringify(l).replace(/'/g, '&#39;')}'>Load</button></td>
            </tr>`).join('')}
          </tbody>
        </table>`;

      $('logs-body').querySelectorAll('[data-reload]').forEach((btn) => {
        btn.onclick = () => {
          const l = JSON.parse(btn.dataset.reload);
          if (l.drone_id) $('drone').value = String(l.drone_id);
          $('inp-alt').value = l.altitude_m || 60;
          $('lbl-alt').textContent = `${$('inp-alt').value} m`;
          $('inp-payload').value = l.payload_kg || 0;
          $('lbl-payload').textContent = `${fmt($('inp-payload').value, 1)} kg`;
          S.via = [];
          renderViaList();
          setPoint('start', { lat: l.start_lat, lng: l.start_lng, name: l.start_name }, false);
          setPoint('end', { lat: l.end_lat, lng: l.end_lng, name: l.end_name }, false);
          updateDroneSpecs();
          closeModal('modal-logs');
          planRoute(true);
        };
      });
    } catch (err) {
      $('logs-body').innerHTML = `<p class="note">${escapeHtml(err.message)}</p>`;
    }
  }

  function downloadFile(filename, content, mime) {
    const blob = new Blob([content], { type: mime });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  function exportWaypoints() {
    if (!S.route) { toast('Plan a route first.', 'error'); return; }
    const alt = S.route.altitude_m || 60;
    const lines = ['QGC WPL 110'];
    S.route.waypoints.forEach(([lat, lng], i) => {
      const cmd = i === 0 ? 16 : (i === S.route.waypoints.length - 1 ? 21 : 16);
      lines.push(`${i}\t${i === 0 ? 1 : 0}\t3\t${cmd}\t0\t0\t0\t0\t${lat}\t${lng}\t${alt}\t1`);
    });
    downloadFile('skyroute_mission.waypoints', lines.join('\n'), 'text/plain');
    toast('Downloaded QGroundControl / MAVLink .waypoints file.', 'ok');
  }

  function exportGeoJson() {
    if (!S.route) { toast('Plan a route first.', 'error'); return; }
    const geo = {
      type: 'FeatureCollection',
      features: [{
        type: 'Feature',
        properties: {
          drone: S.route.drone,
          from: S.route.start_name,
          to: S.route.end_name,
          distance_km: S.route.distance_km,
          battery_used_percent: S.route.battery_used_percent,
          energy_wh: S.route.energy_wh,
        },
        geometry: {
          type: 'LineString',
          coordinates: S.route.waypoints.map(([lat, lng]) => [lng, lat, S.route.altitude_m || 60]),
        },
      }],
    };
    downloadFile('skyroute_mission.geojson', JSON.stringify(geo, null, 2), 'application/geo+json');
    toast('Downloaded Route GeoJSON.', 'ok');
  }

  function exportCsv() {
    if (!S.route) { toast('Plan a route first.', 'error'); return; }
    const header = 'Leg,Distance_m,Bearing_deg,Headwind_kmh,GroundSpeed_kmh,Time_s,Energy_Wh,Remaining_Pct';
    const rows = S.route.legs.map((l, i) => (
      `${i + 1},${l.distance_m},${l.bearing_deg},${l.headwind_kmh},${l.ground_speed_kmh},${l.time_s},${l.energy_wh},${l.battery_remaining_percent}`
    ));
    downloadFile('skyroute_legs.csv', [header, ...rows].join('\n'), 'text/csv');
    toast('Downloaded Flight Leg CSV.', 'ok');
  }

  // ---- Live Browser GPS & Search Place Autocomplete -------------------
  function useLiveLocation() {
    if (!navigator.geolocation) {
      toast('Geolocation is not supported by your browser.', 'error');
      return;
    }
    const btn = $('btn-live-gps');
    const tbBtn = $('btn-toolbar-gps');
    btn.textContent = 'Locating...';
    tbBtn.textContent = 'Locating...';
    toast('Fetching your live GPS location...', 'info');

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        btn.textContent = 'Use Live GPS';
        tbBtn.textContent = 'Live GPS';
        const lat = pos.coords.latitude;
        const lng = pos.coords.longitude;
        const acc = Math.round(pos.coords.accuracy || 50);

        if (S.gpsAccuracyLayer) map.removeLayer(S.gpsAccuracyLayer);
        S.gpsAccuracyLayer = L.circle([lat, lng], {
          radius: Math.min(acc, 500),
          color: '#22c55e',
          fillColor: '#22c55e',
          fillOpacity: 0.14,
          weight: 1.5,
          dashArray: '4 4',
        }).addTo(map).bindTooltip(`Live GPS (~${acc}m accuracy)`);

        setPoint('start', { lat, lng, name: '' }, true);
        map.setView([lat, lng], Math.max(map.getZoom(), 13));
        logEvent(`Live GPS locked: ${fmt(lat, 5)}, ${fmt(lng, 5)} (±${acc}m).`, 'ok');
        toast(`Live GPS set as Launch (±${acc}m). Now search or pick Destination!`, 'ok');
      },
      (err) => {
        btn.textContent = 'Use Live GPS';
        tbBtn.textContent = 'Live GPS';
        const msg = err.code === 1
          ? 'Location permission denied. Allow location access in browser or pick on map.'
          : 'Could not get GPS fix on this device. Pick or search your location instead.';
        toast(msg, 'error');
      },
      { enableHighAccuracy: true, timeout: 9000, maximumAge: 15000 }
    );
  }

  let searchTimer = null;
  let lastSearchResults = [];

  function applySearchResult(hit) {
    const target = $('search-target').value;
    if (target === 'via') addViaPoint(hit);
    else setPoint(target, hit);
    $('search-results').hidden = true;
    $('place-search').value = '';
  }

  async function runPlaceSearch(autoPickFirst = false) {
    const q = $('place-search').value.trim();
    if (q.length < 2) {
      $('search-results').hidden = true;
      return;
    }
    try {
      const near = S.start ? `&lat=${S.start.lat}&lng=${S.start.lng}` : '';
      const res = await apiJson(`/api/geocode/?q=${encodeURIComponent(q)}${near}`);
      lastSearchResults = res.results || [];
      const box = $('search-results');

      if (!lastSearchResults.length) {
        box.innerHTML = '<div class="search-item"><span>No matches found</span></div>';
        box.hidden = false;
        if (autoPickFirst) toast(`No destination found for "${q}". Try another landmark.`, 'warn');
        return;
      }

      if (autoPickFirst) {
        applySearchResult(lastSearchResults[0]);
        toast(`Selected: ${lastSearchResults[0].name}`, 'ok');
        return;
      }

      box.innerHTML = lastSearchResults.map((r, idx) => {
        const meta = r.distance_km != null ? `${fmt(r.distance_km, 1)} km • ${r.source}` : r.source;
        return `
          <div class="search-item" data-idx="${idx}">
            <span>${escapeHtml(r.name)}</span>
            <small>${escapeHtml(meta)}</small>
          </div>`;
      }).join('');
      box.hidden = false;
      box.querySelectorAll('.search-item[data-idx]').forEach((el) => {
        el.onclick = () => applySearchResult(lastSearchResults[Number(el.dataset.idx)]);
      });
    } catch (_) {}
  }

  $('place-search').oninput = () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => runPlaceSearch(false), 280);
  };
  $('place-search').onkeydown = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      clearTimeout(searchTimer);
      runPlaceSearch(true);
    }
  };
  $('btn-find-place').onclick = () => runPlaceSearch(true);

  // ---- Drone Specs & Clear --------------------------------------------
  function updateDroneSpecs() {
    const d = selectedDrone();
    if (!d) return;
    $('chip-drone').textContent = `Drone: ${d.name}`;
    $('drone-specs').innerHTML = `
      <span class="spec-pill">${escapeHtml(d.type)}</span>
      <span class="spec-pill">${d.battery_capacity_wh} Wh (${d.battery_voltage || 22.2}V)</span>
      <span class="spec-pill">Max ${d.max_payload_kg || 2} kg</span>
      <span class="spec-pill">Wind &le; ${d.max_wind_kmh || 45} km/h</span>`;
  }

  function clearAll() {
    stopFlight();
    removeDrone();
    clearRouteLayers();
    clearMeasure();
    if (S.gpsAccuracyLayer) { map.removeLayer(S.gpsAccuracyLayer); S.gpsAccuracyLayer = null; }
    S.route = null;
    S.flight = null;
    S.dronePos = null;
    S.via = [];
    renderViaList();
    ['startMarker', 'endMarker'].forEach((k) => {
      if (S[k]) { map.removeLayer(S[k]); S[k] = null; }
    });
    S.start = null;
    S.end = null;
    $('start-name').textContent = 'Not selected';
    $('end-name').textContent = 'Not selected';
    $('start-text').textContent = '-';
    $('end-text').textContent = '-';
    $('report-body').hidden = true;
    $('report-empty').hidden = false;
    $('map-route-pill').hidden = true;
    $('chip-wind').textContent = 'Wind: -';
    resetTelemetry();
    setMode(null);
    setStatus('Idle');
    toast('Cleared. Select Launch and Destination to begin.', 'info');
  }

  // ---- Event Wiring ---------------------------------------------------
  document.querySelectorAll('.tab').forEach((btn) => {
    btn.onclick = () => switchTab(btn.dataset.tab);
  });

  document.querySelectorAll('.layer-btn').forEach((btn) => {
    btn.onclick = () => {
      document.querySelectorAll('.layer-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      map.removeLayer(activeTileLayer);
      activeTileLayer = TILE_LAYERS[btn.dataset.layer].addTo(map);
    };
  });

  $('btn-live-gps').onclick = useLiveLocation;
  $('btn-toolbar-gps').onclick = useLiveLocation;
  $('btn-set-start').onclick = () => setMode(S.mode === 'start' ? null : 'start');
  $('pick-start-btn').onclick = () => setMode('start');
  $('btn-set-end').onclick = () => setMode(S.mode === 'end' ? null : 'end');
  $('pick-end-btn').onclick = () => setMode('end');
  $('btn-set-via').onclick = () => setMode(S.mode === 'via' ? null : 'via');
  $('btn-add-via').onclick = () => setMode('via');
  $('btn-set-nfz').onclick = () => setMode(S.mode === 'nfz' ? null : 'nfz');
  $('btn-add-nfz-panel').onclick = () => setMode(S.mode === 'nfz' ? null : 'nfz');
  $('btn-measure').onclick = () => setMode(S.mode === 'measure' ? null : 'measure');

  $('btn-swap').onclick = () => {
    if (!S.start || !S.end) return;
    const oldStart = { ...S.start };
    const oldEnd = { ...S.end };
    S.via.reverse();
    renderViaList();
    setPoint('start', oldEnd, false);
    setPoint('end', oldStart, true);
  };

  $('drone').onchange = () => { updateDroneSpecs(); if ($('auto-plan').checked && S.start && S.end) scheduleAutoPlan(); };
  $('inp-alt').oninput = () => { $('lbl-alt').textContent = `${$('inp-alt').value} m`; };
  $('inp-alt').onchange = () => { if ($('auto-plan').checked && S.start && S.end) scheduleAutoPlan(); };
  $('inp-payload').oninput = () => { $('lbl-payload').textContent = `${fmt($('inp-payload').value, 1)} kg`; };
  $('inp-payload').onchange = () => { if ($('auto-plan').checked && S.start && S.end) scheduleAutoPlan(); };
  $('inp-nfz-rad').oninput = () => { $('lbl-nfz-rad').textContent = `${$('inp-nfz-rad').value} m`; };

  document.querySelectorAll('#speed-mode-group .seg').forEach((btn) => {
    btn.onclick = () => {
      document.querySelectorAll('#speed-mode-group .seg').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      S.speedMode = btn.dataset.mode;
      if ($('auto-plan').checked && S.start && S.end) scheduleAutoPlan();
    };
  });

  $('wind-sim-toggle').onchange = () => {
    $('wind-sim-controls').hidden = !$('wind-sim-toggle').checked;
    if ($('auto-plan').checked && S.start && S.end) scheduleAutoPlan();
  };
  $('inp-wind-spd').oninput = () => { $('lbl-wind-spd').textContent = `${$('inp-wind-spd').value} km/h`; };
  $('inp-wind-spd').onchange = () => { if ($('auto-plan').checked && S.start && S.end) scheduleAutoPlan(); };
  $('inp-wind-deg').oninput = () => {
    const d = Number($('inp-wind-deg').value);
    $('lbl-wind-deg').textContent = `${d}° (${compassDir(d)})`;
  };
  $('inp-wind-deg').onchange = () => { if ($('auto-plan').checked && S.start && S.end) scheduleAutoPlan(); };

  $('preset-select').onchange = () => {
    const key = $('preset-select').value;
    if (!key || !PRESETS[key]) return;
    const pr = PRESETS[key];
    $('inp-alt').value = pr.alt; $('lbl-alt').textContent = `${pr.alt} m`;
    $('inp-payload').value = pr.payload; $('lbl-payload').textContent = `${fmt(pr.payload, 1)} kg`;
    S.speedMode = pr.mode;
    document.querySelectorAll('#speed-mode-group .seg').forEach((b) => b.classList.toggle('active', b.dataset.mode === pr.mode));
    S.via = (pr.via || []).map((v) => ({ ...v }));
    renderViaList();
    setPoint('start', pr.start, false);
    setPoint('end', pr.end, false);
    planRoute(false);
    $('preset-select').value = '';
  };

  $('btn-plan').onclick = () => planRoute(false);
  $('btn-fly').onclick = startLiveFlight;
  $('btn-pause').onclick = () => {
    if (!S.flight || !S.flight.running) return;
    S.paused = !S.paused;
    $('btn-pause').textContent = S.paused ? 'Resume' : 'Pause';
    logEvent(S.paused ? 'Simulation paused.' : 'Simulation resumed.', 'info');
  };
  $('btn-rtl').onclick = returnToLaunch;
  $('btn-clear').onclick = clearAll;
  $('btn-clear-events').onclick = () => { $('event-log').innerHTML = ''; };

  $('btn-compare').onclick = openCompareModal;
  $('btn-logs').onclick = openLogsModal;
  $('btn-export').onclick = () => openModal('modal-export');
  $('btn-clear-db-logs').onclick = async () => {
    await apiJson('/api/logs/', 'DELETE');
    openLogsModal();
    toast('Mission history cleared.', 'info');
  };

  $('exp-waypoints').onclick = exportWaypoints;
  $('exp-geojson').onclick = exportGeoJson;
  $('exp-csv').onclick = exportCsv;
  $('exp-print').onclick = () => { closeModal('modal-export'); window.print(); };

  document.querySelectorAll('[data-close]').forEach((b) => {
    b.onclick = () => closeModal(b.dataset.close);
  });
  document.querySelectorAll('.modal-backdrop').forEach((m) => {
    m.onclick = (e) => { if (e.target === m) m.hidden = true; };
  });

  $('btn-theme').onclick = () => {
    const html = document.documentElement;
    const next = html.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    html.setAttribute('data-theme', next);
  };

  // ---- Init -----------------------------------------------------------
  async function init() {
    try {
      const res = await fetch('/api/map-data/');
      const data = await res.json();
      S.drones = data.drones;
      S.zones = data.zones;
      S.landings = data.landings;
    } catch (_) {
      toast('Could not load map data from server.', 'error');
      return;
    }

    $('drone').innerHTML = S.drones
      .map((d) => `<option value="${d.id}">${escapeHtml(d.name)} (${d.cruise_speed_kmh} km/h, ${d.battery_capacity_wh} Wh)</option>`)
      .join('');
    updateDroneSpecs();
    renderZones();

    S.landings.forEach((l) => {
      L.circleMarker([l.lat, l.lng], {
        radius: 6, color: '#065f46', fillColor: '#10b981', fillOpacity: 0.95, weight: 2,
      }).addTo(S.landingLayerGroup).bindPopup(`<b>Emergency Landing Pad</b><br>${escapeHtml(l.name)}`);
    });

    $('start-name').textContent = 'Not selected — click Use Live GPS or Pick';
    $('end-name').textContent = 'Not selected — search or Pick on map';
    setStatus('Idle');
    toast("Map ready! Click 'Use Live GPS' or pick Launch & Destination.", 'info');
  }

  init();
})();
