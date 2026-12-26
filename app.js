'use strict';
const Geo = geoLib();
const $ = id => document.getElementById(id);
const TILES = 'https://tiles.openfreemap.org';
const PLACES = [
  ['Domino Park', 'Williamsburg, Brooklyn', -73.9680, 40.7147], ['Transmitter Park', 'Greenpoint, Brooklyn', -73.9614, 40.7297],
  ['Washington Square Park', 'Greenwich Village', -73.9973, 40.7308], ['Bryant Park', 'Midtown', -73.9832, 40.7536],
  ['Sheep Meadow', 'Central Park', -73.9754, 40.7717], ['Little Island', 'Chelsea', -74.0102, 40.7420],
  ['Main Street Park', 'Dumbo, Brooklyn', -73.9905, 40.7043], ['Fort Greene Park', 'Fort Greene, Brooklyn', -73.9754, 40.6916],
  ['Gantry Plaza State Park', 'Long Island City, Queens', -73.9585, 40.7461], ['Sunset Park', 'Sunset Park, Brooklyn', -74.0038, 40.6484]
];

/* ---------- Time, always on New York's clock ---------- */
const small = matchMedia('(max-width:760px)').matches;
const NY = 'America/New_York';
const parts = d => Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: NY, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(d).map(p => [p.type, p.value]));
const nyDay = d => { const p = parts(d); return `${p.year}-${p.month}-${p.day}`; };
const nyMin = d => { const p = parts(d); return +p.hour * 60 + +p.minute; };
function midnight(day) {
  const [y, m, d] = day.split('-').map(Number), noon = Date.UTC(y, m - 1, d, 12);
  return Date.UTC(y, m - 1, d) - (nyMin(new Date(noon)) - 720) * 60000;
}
const clock = m => { m = Math.round(m); const h = Math.floor(m / 60) % 24; return `${h % 12 || 12}:${String(m % 60).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };
const span = m => { m = Math.round(m); const h = Math.floor(m / 60), r = m % 60; return [h && `${h} hr`, (r || !h) && `${r} min`].filter(Boolean).join(' '); };

const state = { day: nyDay(new Date()), min: 0, spot: null };
let day0 = 0, times = {};
function setDay(day) {
  state.day = day; day0 = midnight(day);
  const t = Geo.SunCalc.getTimes(new Date(day0 + 12 * 36e5), 40.73, -73.96), m = d => (d - day0) / 60000;
  times = { rise: m(t.sunrise), set: m(t.sunset), goldAm: m(t.goldenHourEnd), goldPm: m(t.goldenHour) };
  times.from = Math.floor(times.rise) - 25; times.to = Math.ceil(times.set) + 25;
  $('time').min = times.from; $('time').max = times.to;
  $('date').value = day;
  $('rise').textContent = small ? `Up ${clock(times.rise)}` : `Sunrise ${clock(times.rise)}`; $('set').textContent = small ? `Down ${clock(times.set)}` : `Sunset ${clock(times.set)}`;
  $('gold').textContent = small ? `Golden from ${clock(times.goldPm)}` : `Golden hour ${clock(times.goldPm)} to ${clock(times.set)}`;
}
function sunAt(min) {
  const p = Geo.SunCalc.getPosition(new Date(day0 + min * 60000), 40.73, -73.96);
  const az = p.azimuth + Math.PI, c = Math.cos(p.altitude);      // clockwise from north
  return { alt: p.altitude, az, dir: [Math.sin(az) * c, -Math.cos(az) * c, Math.sin(p.altitude)], flat: [Math.sin(az), -Math.cos(az)] };
}

/* ---------- Colour of the light by sun height (degrees) ---------- */
const TINT = [
  [-8, [.34, .38, .62], [.34, .38, .62]], [-1, [.95, .60, .50], [.50, .48, .72]], [2, [1, .68, .36], [.52, .50, .74]],
  [6, [1, .80, .47], [.56, .55, .76]], [14, [1, .92, .70], [.62, .64, .80]], [35, [1, .985, .93], [.67, .71, .83]], [90, [1, 1, .97], [.70, .74, .84]]
];
function tint(deg) {
  let i = 1; while (i < TINT.length - 1 && deg > TINT[i][0]) i++;
  const a = TINT[i - 1], b = TINT[i], t = Math.min(1, Math.max(0, (deg - a[0]) / (b[0] - a[0])));
  const mix = k => a[k].map((v, j) => v + (b[k][j] - v) * t);
  return [mix(1), mix(2)];
}

/* ---------- Map ---------- */
const boot = readHash();
const say = (msg) => { $('status').textContent = msg || ''; $('status').hidden = !msg; };
let map, water = '', night = null, worker, ready = false;
const pending = new Set(), failed = new Map();
const KEEP = small ? 30 : 60;

function style(tileJson) {
  const src = { source: 'omt' }, road = (id, cls, w) => ({
    id, ...src, 'source-layer': 'transportation', type: 'line', filter: ['all', ['in', ['get', 'class'], ['literal', cls]], ['!=', ['get', 'brunnel'], 'tunnel']],
    layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#fffaf0', 'line-width': ['interpolate', ['exponential', 1.6], ['zoom'], 11, w * .12, 14, w * .6, 18, w * 7] }
  });
  const label = (id, layer, filter, size, extra = {}) => ({
    id, ...src, 'source-layer': layer, type: 'symbol', filter,
    layout: { 'text-field': ['coalesce', ['get', 'name:en'], ['get', 'name']], 'text-font': ['Noto Sans Regular'], 'text-size': size, 'text-max-width': 8, ...extra },
    paint: { 'text-color': '#33264f', 'text-halo-color': '#fff6e3', 'text-halo-width': 1.6 }
  });
  return {
    version: 8, glyphs: TILES + '/fonts/{fontstack}/{range}.pbf',
    sources: { omt: { type: 'vector', tiles: tileJson.tiles, minzoom: 0, maxzoom: 14, attribution: tileJson.attribution + ' · Search by NYC Planning · Bars: OpenStreetMap, NYC DOT' } },
    layers: [
      { id: 'bg', type: 'background', paint: { 'background-color': '#efe5d3' } },
      { id: 'green', ...src, 'source-layer': 'landcover', type: 'fill', filter: ['in', ['get', 'class'], ['literal', ['grass', 'wood']]], paint: { 'fill-color': '#cfd9a6' } },
      { id: 'park', ...src, 'source-layer': 'park', type: 'fill', paint: { 'fill-color': '#cfd9a6' } },
      { id: 'sand', ...src, 'source-layer': 'landcover', type: 'fill', filter: ['==', ['get', 'class'], 'sand'], paint: { 'fill-color': '#f5e2b4' } },
      { id: 'water', ...src, 'source-layer': 'water', type: 'fill', filter: ['!=', ['get', 'brunnel'], 'tunnel'], paint: { 'fill-color': '#a9cdd8' } },
      road('path', ['path'], .8), road('minor', ['minor', 'service', 'track'], 2.2), road('major', ['tertiary', 'secondary', 'primary'], 3.6), road('fast', ['trunk', 'motorway'], 4.2),
      { id: 'flat', ...src, 'source-layer': 'building', type: 'fill', maxzoom: 13.2, paint: { 'fill-color': '#dccdb8' } },
      label('street', 'transportation_name', ['in', ['get', 'class'], ['literal', ['minor', 'tertiary', 'secondary', 'primary']]], ['interpolate', ['linear'], ['zoom'], 14, 11, 18, 15], { 'symbol-placement': 'line' }),
      label('parks', 'poi', ['all', ['==', ['get', 'class'], 'park'], ['<', ['get', 'rank'], 40]], 13),
      label('hood', 'place', ['in', ['get', 'class'], ['literal', ['suburb', 'neighbourhood', 'quarter']]], ['interpolate', ['linear'], ['zoom'], 11, 12, 15, 16]),
      label('boro', 'place', ['in', ['get', 'class'], ['literal', ['city', 'town', 'borough']]], 18, {})
    ]
  };
}

/* Tiles on screen, plus the ones towards the sun whose towers can throw shadows into view. */
function wanted() {
  const c = map.getCenter(), [cx, cy] = toLocal(c.lng, c.lat), b = map.getBounds(), base = new Map(), out = new Map();
  const [x0, y0] = toLocal(b.getWest(), b.getNorth()), [x1, y1] = toLocal(b.getEast(), b.getSouth());
  const cap = small ? 1900 : 3000, clampX = v => Math.min(cx + cap, Math.max(cx - cap, v)), clampY = v => Math.min(cy + cap, Math.max(cy - cap, v));
  const [ax, ay] = tileAt(clampX(x0), clampY(y0)), [bx, by] = tileAt(clampX(x1), clampY(y1));
  for (let x = ax; x <= bx; x++) for (let y = ay; y <= by; y++) base.set(x + '/' + y, [x, y]);
  const s = sunAt(state.min), reach = s.alt > .01 ? Math.min(6000, 380 / Math.tan(s.alt)) : 0, size = 1 / 16384 / NYC.u;
  base.forEach((t, k) => out.set(k, t));
  for (let d = Math.min(size * .6, reach); reach && d <= reach; d += size * .6)
    base.forEach(([x, y]) => { const t = [Math.floor(x + .5 + s.flat[0] * d / size), Math.floor(y + .5 + s.flat[1] * d / size)]; out.set(t.join('/'), t); });
  const [mx, my] = tileAt(cx, cy);
  return [...out.entries()].map(([k, t]) => [k, t, Math.hypot(t[0] - mx, t[1] - my) + (base.has(k) ? 0 : 1)]).sort((p, q) => p[2] - q[2]).slice(0, KEEP - 6);
}
let list = [];
function refresh() {
  if (!ready) return;
  if (map.getZoom() < 13.2) { Light.show([]); list = []; shineBars(); say('Zoom in to see sun and shadow'); map.triggerRepaint(); return; }
  list = wanted();
  Light.show(list.map(t => t[0]));
  for (const [k, [x, y]] of list) if (!Light.meshes.has(k) && !pending.has(k) && (failed.get(k) || 0) < Date.now() - 8000) { pending.add(k); worker.postMessage({ type: 'tile', x, y }); }
  if (Light.meshes.size > KEEP) { const need = new Set(list.map(t => t[0])); for (const k of [...Light.meshes.keys()]) if (Light.meshes.size > KEEP && !need.has(k)) Light.drop(k); }
  progress(); shineBars(); map.triggerRepaint();
}
function progress() {
  const left = list.filter(t => pending.has(t[0])).length, bad = list.some(t => failed.has(t[0]));
  say(left ? `Loading buildings, ${list.length - left} of ${list.length}` : bad ? 'Some buildings did not load. Move the map to try again.' : '');
}

/* ---------- Moving through the day ---------- */
let refreshTimer;
function setMin(min, keepPlay) {
  if (!keepPlay) stop();
  state.min = Math.min(times.to, Math.max(times.from, Math.round(min)));
  const s = sunAt(state.min), deg = s.alt * 180 / Math.PI, [light, shade] = tint(deg);
  Object.assign(Light.sun, { alt: s.alt, dir: s.dir, on: Math.min(1, Math.max(0, (deg + .83) / .83)), light, shade });
  $('time').value = state.min; $('time').setAttribute('aria-valuetext', clock(state.min));
  $('clock').textContent = clock(state.min);
  const way = ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'][Math.round(s.az / (Math.PI / 4)) % 8];
  $('where').textContent = state.min < times.rise ? 'Before sunrise' : state.min > times.set ? 'After sunset' : `Sun ${Math.max(0, Math.round(deg))}° up, in the ${way}`;
  if (ready) {
    const dark = deg < -2;
    if (dark !== night) { night = dark; for (const l of ['street', 'parks', 'hood', 'boro']) { map.setPaintProperty(l, 'text-color', dark ? '#fff6e3' : '#33264f'); map.setPaintProperty(l, 'text-halo-color', dark ? '#33264f' : '#fff6e3'); } }
    /* The sun tint multiplies the map, so give the water the colour that stays water once lit */
    const sea = `rgb(${[.50, .56, .62].map((v, i) => Math.round(Math.min(.88, v / light[i]) * 255))})`;
    if (sea !== water) map.setPaintProperty('water', 'fill-color', water = sea);
    map.triggerRepaint();
    clearTimeout(refreshTimer); refreshTimer = setTimeout(refresh, 180);
  }
  tellSpot(); saveHash(); shineBars();
}
let raf = 0;
function stop() { cancelAnimationFrame(raf); raf = 0; $('play').textContent = 'Play'; $('play').setAttribute('aria-pressed', 'false'); }
function play() {
  if (raf) return stop();
  let at = state.min >= times.to - 1 ? times.from : state.min, last = performance.now();
  $('play').textContent = 'Pause'; $('play').setAttribute('aria-pressed', 'true');
  const step = t => { at += (t - last) / 1000 * 32; last = t; if (at >= times.to) { setMin(times.to); return; } setMin(at, true); raf = requestAnimationFrame(step); };
  raf = requestAnimationFrame(step);
}

/* ---------- One spot's day ---------- */
let pin, ask = 0;
const STEP = 2;
function pick(lng, lat, name, cam, bar = -1) {
  state.spot = { lng, lat, name: name || 'This spot', runs: null, roof: 0, cam, bar };
  showBar(bar);
  if (!pin) { const el = document.createElement('div'); el.className = 'pin'; $('map').append(el); pin = el; }
  pin.hidden = false; placePin(); map.triggerRepaint();
  $('spot').hidden = false; study();
}
function showBar(i) {
  const el = $('spotbar'), b = BARS[i]; el.hidden = !b; el.replaceChildren(); if (!b) return;
  el.append(seatText(b[3]) + (b[4] ? ', city licensed. ' : ', per OpenStreetMap. '));
  if (b[5]) el.append(document.createElement('br'), 'Hours: ' + hoursText(b[5]));
  if (b[6]) { const a = document.createElement('a'); a.href = 'https://' + b[6]; a.target = '_blank'; a.rel = 'noopener'; a.textContent = 'Website'; el.append(document.createElement('br'), a); }
}
function placePin() {
  const p = state.spot; if (!p || !pin) return;
  const at = Light.project(...toLocal(p.lng, p.lat), p.roof || 0);
  pin.style.visibility = at ? '' : 'hidden';
  if (at) pin.style.transform = `translate(${at[0]}px,${at[1]}px) translate(-50%,-50%)`;
}
/* Camera position in local metres, used to tell which roof or wall a tap landed on */
function camera() {
  const c = map.getCenter(), [x, y] = toLocal(c.lng, c.lat), pitch = map.getPitch() * Math.PI / 180, b = map.getBearing() * Math.PI / 180;
  const D = map.getCanvas().clientHeight / 2 / Math.tan(map.transform.fov * Math.PI / 360) / (512 * 2 ** map.getZoom()) / NYC.u;
  return [x - Math.sin(b) * D * Math.sin(pitch), y + Math.cos(b) * D * Math.sin(pitch), D * Math.cos(pitch)];
}
function clearSpot() { state.spot = null; ask++; if (pin) pin.hidden = true; $('spot').hidden = true; strip(); saveHash(); }
function study() {
  const p = state.spot; if (!p || !worker) return;
  p.runs = null; tellSpot(); strip();
  const [x, y] = p.bar >= 0 ? toLocal(BARS[p.bar][1], BARS[p.bar][2]) : toLocal(p.lng, p.lat), sun = [], tiles = new Map(), add = (a, b) => { const t = tileAt(a, b); tiles.set(t.join('/'), t); };
  for (const i of [-1, 0, 1]) for (const j of [-1, 0, 1]) add(x + i * 900, y + j * 900);
  for (let m = Math.ceil(times.rise); m <= times.set; m += STEP) {
    const s = sunAt(m); sun.push(s.flat[0], s.flat[1], Math.tan(Math.max(0.0005, s.alt)));
    if (m % 10 < STEP) for (let d = 600, r = Math.min(6000, 380 / Math.tan(Math.max(.01, s.alt))); d <= r; d += 600) add(x + s.flat[0] * d, y + s.flat[1] * d);
  }
  worker.postMessage({ type: 'spot', id: ++ask, x, y, tiles: [...tiles.values()], cam: p.cam, bar: p.bar >= 0 ? [p.bar, x, y, BARS[p.bar][3]] : null, sun: new Float32Array(sun) });
}
function answer({ id, x, y, lit, roof, partial }) {
  const p = state.spot; if (!p || id !== ask) return;
  const t0 = Math.ceil(times.rise), runs = [];
  lit.forEach((v, i) => { const m = t0 + i * STEP; if (!v) return; const last = runs[runs.length - 1]; if (last && last[1] === m) last[1] = m + STEP; else runs.push([m, m + STEP]); });
  runs.forEach(r => { r[1] = Math.min(r[1], times.set); });
  if (p.cam || p.bar >= 0) { [p.lng, p.lat] = toLngLat(x, y); p.cam = null; }
  Object.assign(p, { runs, roof, partial }); placePin(); tellSpot(); strip(); saveHash();
}
function tellSpot() {
  const p = state.spot; if (!p) return;
  $('spotname').textContent = p.name + (p.roof && p.bar < 0 ? ' (rooftop)' : '');
  if (!p.runs) { $('spotnow').textContent = 'Checking the sun…'; $('spotday').textContent = ''; return; }
  const m = state.min, cur = p.runs.find(r => m >= r[0] && m < r[1]), next = p.runs.find(r => r[0] > m);
  $('spotnow').textContent = cur ? `Direct sun until ${clock(cur[1])}` : next ? `Shade until ${clock(next[0])}` : p.runs.length ? 'Sun is done for the day' : 'No direct sun this day';
  pin.classList.toggle('dark', !cur);
  const total = p.runs.reduce((s, r) => s + r[1] - r[0], 0), gold = p.runs.reduce((s, r) => s + Math.max(0, r[1] - Math.max(r[0], times.goldPm)), 0);
  $('spotday').textContent = (total ? `${span(total)} of direct sun, last at ${clock(p.runs[p.runs.length - 1][1])}. ` : '') + (gold >= STEP ? `Golden hour: ${span(gold)} of light.` : 'Golden hour: in shade.') + (p.partial ? ' Some buildings did not load, so this may read too sunny.' : '');
}
/* With a spot chosen, the bar shows its sun and shade. Without one, it shows the colour of the day. */
function strip() {
  const el = $('strip'), W = times.to - times.from, pc = m => (m - times.from) / W * 100;
  el.replaceChildren();
  const runs = state.spot && state.spot.runs;
  if (runs) { el.style.background = 'var(--shade)'; for (const [a, b] of runs) { const i = document.createElement('i'); i.style.left = pc(a) + '%'; i.style.width = pc(b) - pc(a) + '%'; el.append(i); } return; }
  el.style.background = `linear-gradient(90deg,#4b4678 0,#ff8f4a ${pc(times.rise)}%,#ffb94d ${pc(times.goldAm)}%,#ffe9b8 ${pc(times.goldAm + 70)}%,#ffe9b8 ${pc(times.goldPm - 70)}%,#ffb94d ${pc(times.goldPm)}%,#ff8f4a ${pc(times.set)}%,#4b4678 100%)`;
}

/* ---------- Bars with outdoor seats ---------- */
const SEATS = { s: 'sidewalk', t: 'street', g: 'garden or patio', r: 'roof', y: 'outdoor' };
const seatText = k => { const w = [...k].map(c => SEATS[c]); const t = w.length > 1 ? w.slice(0, -1).join(', ') + ' and ' + w[w.length - 1] : w[0]; return t[0].toUpperCase() + t.slice(1) + ' seats'; };
const hoursText = h => h.replace(/\b(\d\d):(\d\d)\b/g, (m, a, b) => `${a % 12 || 12}${b === '00' ? '' : ':' + b} ${a % 24 < 12 ? 'AM' : 'PM'}`).replace(/\b(Mo|Tu|We|Th|Fr|Sa|Su)\b/g, d => ({ Mo: 'Mon', Tu: 'Tue', We: 'Wed', Th: 'Thu', Fr: 'Fri', Sa: 'Sat', Su: 'Sun' })[d]).replace(/-/g, ' to ').replace(/;\s*/g, ' · ');
let barsOn = true, barAsk = 0, barBusy = false, barAgain = false, sunnyBars = [], barView = [];
function addBars() {
  map.addSource('bars', { type: 'geojson', data: { type: 'FeatureCollection', features: BARS.map((b, i) => ({ type: 'Feature', id: i, properties: { name: b[0] }, geometry: { type: 'Point', coordinates: [b[1], b[2]] } })) } });
  const size = k => ['interpolate', ['linear'], ['zoom'], 11, 2.5 * k, 14, 5 * k, 17, 9 * k], is = v => ['==', ['feature-state', 'sun'], v];
  map.addLayer({ id: 'bar-shade', type: 'circle', source: 'bars', paint: { 'circle-radius': size(.85), 'circle-color': ['case', is(0), '#6f6a99', '#fffdf7'], 'circle-stroke-width': 1.5, 'circle-stroke-color': ['case', is(0), '#fffdf7', '#33264f'], 'circle-opacity': ['case', is(1), 0, 1], 'circle-stroke-opacity': ['case', is(1), 0, 1] } });
  map.addLayer({ id: 'bar-sun', type: 'circle', source: 'bars', paint: { 'circle-radius': size(1.2), 'circle-color': '#ffb03b', 'circle-stroke-width': 2.5, 'circle-stroke-color': '#33264f', 'circle-opacity': ['case', is(1), 1, 0], 'circle-stroke-opacity': ['case', is(1), 1, 0] } });
  map.addLayer({ id: 'bar-name', type: 'symbol', source: 'bars', minzoom: 15.6, layout: { 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Regular'], 'text-size': 13, 'text-anchor': 'top', 'text-offset': [0, .9], 'text-max-width': 9, 'text-optional': true }, paint: { 'text-color': '#33264f', 'text-halo-color': '#fff6e3', 'text-halo-width': 2 } });
  for (const l of ['bar-shade', 'bar-sun']) { map.on('mouseenter', l, () => { map.getCanvas().style.cursor = 'pointer'; }); map.on('mouseleave', l, () => { map.getCanvas().style.cursor = ''; }); }
}
/* Ask the worker which bars in view have sun on their seats right now. One question at a time, always the latest. */
function shineBars() {
  if (!ready || !barsOn) return;
  if (barBusy) { barAgain = true; return; }
  const b = map.getBounds(); barView = [];
  if (list.length) BARS.forEach((r, i) => { if (b.contains([r[1], r[2]])) barView.push(i); });
  if (!barView.length) { sunnyBars = []; return countBars(); }
  const s = sunAt(state.min); barBusy = true;
  const have = new Set(list.map(t => t[0])), ask = barView.map(i => [i, ...toLocal(BARS[i][1], BARS[i][2]), BARS[i][3]]).filter(a => have.has(tileAt(a[1], a[2]).join('/')));
  worker.postMessage({ type: 'bars', id: ++barAsk, bars: ask, tiles: list.map(t => t[1]), sun: [s.flat[0], s.flat[1], s.alt > -.0145 ? Math.tan(Math.max(.0005, s.alt)) : 0] });
}
function barsBack({ out }) {
  barBusy = false; sunnyBars = [];
  for (const [i, lit] of out) { map.setFeatureState({ source: 'bars', id: i }, { sun: lit }); if (lit) sunnyBars.push(i); }
  countBars();
  if (barAgain) { barAgain = false; shineBars(); }
}
function countBars() {
  const el = $('barlist'), n = sunnyBars.length;
  el.disabled = !n;
  el.textContent = !barsOn ? 'Hidden' : map.getZoom() < 13.2 ? 'Zoom in to see which have sun' : !barView.length ? 'None in view' : n ? `${n} of ${barView.length} in sun. Show list` : `0 of ${barView.length} in sun`;
}
function pickBar(i, fly) {
  const b = BARS[i];
  if (fly) map.flyTo({ center: [b[1], b[2]], zoom: Math.max(16.4, map.getZoom()) });
  pick(b[1], b[2], b[0], null, i);
}
$('barson').onclick = () => {
  barsOn = !barsOn; $('barson').setAttribute('aria-pressed', barsOn);
  if (!ready) return;
  for (const l of ['bar-shade', 'bar-sun', 'bar-name']) map.setLayoutProperty(l, 'visibility', barsOn ? 'visible' : 'none');
  sunnyBars = []; countBars(); shineBars();
};
$('barlist').onclick = () => {
  const c = map.getCenter(), far = i => Math.hypot((BARS[i][1] - c.lng) * .76, BARS[i][2] - c.lat);
  options(sunnyBars.slice().sort((a, b) => far(a) - far(b)).slice(0, 40).map(i => [BARS[i][0], seatText(BARS[i][3]), BARS[i][1], BARS[i][2], i]));
};

/* ---------- Search ---------- */
let typing, asked = 0;
function options(items, note) {
  const ul = $('results'); ul.replaceChildren();
  for (const [name, sub, lng, lat, bar] of items) {
    const li = document.createElement('li'), b = document.createElement('button'), s = document.createElement('small');
    b.type = 'button'; b.textContent = name; s.textContent = sub; b.append(s); li.append(b); ul.append(li);
    b.onclick = () => { $('q').value = name; ul.hidden = true; document.activeElement.blur(); if (bar >= 0) return pickBar(bar, true); map.flyTo({ center: [lng, lat], zoom: Math.max(16, map.getZoom()) }); pick(lng, lat, name); };
  }
  if (note) { const p = document.createElement('p'); p.textContent = note; const li = document.createElement('li'); li.append(p); ul.append(li); }
  ul.hidden = false;
}
const title = s => s === s.toUpperCase() ? s.toLowerCase().replace(/(^|[\s-])([a-z])/g, (m, a, b) => a + b.toUpperCase()) : s;
async function lookup() {
  const q = $('q').value.trim(), n = ++asked;
  if (q.length < 3) return options(PLACES);
  const low = q.toLowerCase(), mine = BARS.map((b, i) => [b[0], 'Bar. ' + seatText(b[3]), b[1], b[2], i]).filter(b => b[0].toLowerCase().includes(low)).slice(0, 4);
  try {
    const r = await fetch('https://geosearch.planninglabs.nyc/v2/autocomplete?size=6&text=' + encodeURIComponent(q));
    if (!r.ok) throw 0;
    const f = (await r.json()).features || []; if (n !== asked) return;
    options([...mine, ...f.map(o => [title(o.properties.name), o.properties.label.split(', ').slice(1).join(', ').replace(/, USA$/, ''), ...o.geometry.coordinates])], f.length || mine.length ? '' : 'No match in New York City. Try a street address.');
  } catch { if (n === asked) options(mine, 'Address search is unavailable. Tap the map to pick a spot.'); }
}

/* ---------- Links that reopen the same view ---------- */
function readHash() {
  const h = location.hash.slice(1).split('/'), n = (h[0] || '').split(',').map(Number), s = (h[3] || '').split(',').map(Number);
  if (n.length < 3 || n.some(v => !Number.isFinite(v))) return null;
  return { center: [n[1], n[0]], zoom: n[2], bearing: n[3] || 0, pitch: n[4] || 0, day: /^\d{4}-\d\d-\d\d$/.test(h[1] || '') ? h[1] : null, min: h[2] ? Number(h[2]) : NaN, spot: s.length === 2 && s.every(Number.isFinite) ? s : null };
}
let hashTimer;
function saveHash() {
  clearTimeout(hashTimer);
  hashTimer = setTimeout(() => { if (!map) return; const c = map.getCenter(), p = state.spot;
    history.replaceState(null, '', `#${c.lat.toFixed(5)},${c.lng.toFixed(5)},${map.getZoom().toFixed(2)},${Math.round(map.getBearing())},${Math.round(map.getPitch())}/${state.day}/${state.min}${p ? `/${p.lat.toFixed(5)},${p.lng.toFixed(5)}` : ''}`); }, 300);
}

/* ---------- Start ---------- */
function goNow() { const d = new Date(); setDay(nyDay(d)); strip(); study(); setMin(nyMin(d)); }
$('time').oninput = e => setMin(+e.target.value);
$('date').onchange = e => { if (!e.target.value) { e.target.value = state.day; return; } const fromSet = state.min - times.set; const late = state.min > 720; setDay(e.target.value); strip(); study(); setMin(late ? times.set + fromSet : state.min); };
$('play').onclick = play; $('now').onclick = goNow; $('close').onclick = clearSpot;
$('golden').onclick = () => setMin(times.set - 30);
$('share').onclick = async () => { saveHash(); setTimeout(async () => { try { await navigator.clipboard.writeText(location.href); $('share').textContent = 'Copied'; } catch { $('share').textContent = 'Copy the address bar'; } setTimeout(() => { $('share').textContent = 'Copy link'; }, 1800); }, 320); };
$('q').onfocus = lookup; $('q').oninput = () => { clearTimeout(typing); typing = setTimeout(lookup, 220); };
$('search').onsubmit = e => { e.preventDefault(); const b = $('results').querySelector('button'); if (b && !$('results').hidden) b.click(); else lookup(); };
addEventListener('pointerdown', e => { if (!e.target.closest('#search,#barlist')) $('results').hidden = true; });
addEventListener('keydown', e => { if (e.key === 'Escape') { if (!$('results').hidden) $('results').hidden = true; else if (state.spot) clearSpot(); } });

setDay(boot && boot.day || state.day);
{
  const n = nyMin(new Date()), up = n > times.rise && n < times.set;
  setMin(boot && Number.isFinite(boot.min) ? boot.min : up ? n : times.set - 30);
  strip();
}
(async () => {
  say('Loading the map');
  let tj;
  try { const r = await fetch(TILES + '/planet'); if (!r.ok) throw 0; tj = await r.json(); }
  catch { return say('The map data did not load. Check your connection and refresh.'); }
  try {
    map = new maplibregl.Map({
      container: 'map', style: style(tj), antialias: true, attributionControl: false, maxPitch: 60, minZoom: 10.5, maxZoom: 18.5,
      maxBounds: [[-74.45, 40.40], [-73.50, 41.02]], center: boot ? boot.center : [-73.9640, 40.7165], zoom: boot ? boot.zoom : small ? 14.9 : 15.4, bearing: boot ? boot.bearing : -18, pitch: boot ? boot.pitch : 48
    });
  } catch { return say('This browser cannot draw the map. Try a recent version of Chrome, Safari, Edge or Firefox.'); }
  map.addControl(new maplibregl.AttributionControl({ compact: small }), 'bottom-right');
  map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right');
  const here = new maplibregl.GeolocateControl({ positionOptions: { enableHighAccuracy: true }, fitBoundsOptions: { maxZoom: 16.5 } });
  map.addControl(here, 'top-right');
  here.on('geolocate', e => pick(e.coords.longitude, e.coords.latitude, 'Where you are'));
  try { worker = startSunWorker(); } catch (e) { console.error(e); return say('This browser blocked the building loader. Try Chrome, Safari, Edge or Firefox.'); }
  worker.onerror = e => { console.error(e.message); say('The building loader stopped. Refresh to try again.'); };
  worker.postMessage({ type: 'init', template: tj.tiles[0] });
  worker.onmessage = ({ data: m }) => {
    if (m.type === 'spot') return answer(m);
    if (m.type === 'bars') return barsBack(m);
    pending.delete(m.key);
    if (m.type === 'tile') { failed.delete(m.key); Light.add(m.key, m.buf, m.idx, m.count); map.triggerRepaint(); } else failed.set(m.key, Date.now());
    progress();
  };
  map.on('load', () => {
    try { map.addLayer(Light.ground, 'street'); map.addLayer(Light.city, 'street'); addBars(); }
    catch (e) { console.error(e); return say('This browser cannot draw the shadows. Try a recent version of Chrome, Safari, Edge or Firefox.'); }
    if (small) document.querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show');
    ready = true; night = null; setMin(state.min); refresh();
    if (boot && boot.spot) pick(boot.spot[1], boot.spot[0]);
  });
  map.on('moveend', () => { refresh(); saveHash(); });
  map.on('click', e => {
    const r = 7, hit = ready && barsOn && map.queryRenderedFeatures([[e.point.x - r, e.point.y - r], [e.point.x + r, e.point.y + r]], { layers: ['bar-sun', 'bar-shade'] });
    if (hit && hit.length) return pickBar(hit[0].id);
    pick(e.lngLat.lng, e.lngLat.lat, '', camera());
  });
  map.on('render', placePin);
})();
