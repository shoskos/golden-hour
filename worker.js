/* Loads building tiles, builds 3D meshes, and answers "when does this spot get direct sun?" */
/* Started from a blob, because browsers refuse worker files when the page is opened from a folder. */
function sunWorker() {
let template = '';
const cache = new Map();          // "x/y" -> Promise<building[]>
const LIMIT = 90;

function area(r) {
  let a = 0;
  for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) a += r[j] * r[i + 1] - r[i] * r[j + 1];
  return a / 2;
}

/* Street centre lines, used to tell the front of a building from the back */
function roadsOf(layer, x, y) {
  const out = [], ok = new Set(['minor', 'tertiary', 'secondary', 'primary', 'trunk', 'pedestrian']);
  if (layer) for (let i = 0; i < layer.length; i++) {
    const f = layer.feature(i), p = f.properties;
    if (f.type !== 2 || p.brunnel || !(ok.has(p.class) || p.subclass === 'pedestrian')) continue;
    for (const g of f.loadGeometry()) out.push(Float32Array.from(g.flatMap(q => [((x + q.x / layer.extent) / 16384 - NYC.ox) / NYC.u, ((y + q.y / layer.extent) / 16384 - NYC.oy) / NYC.u])));
  }
  return out;
}

async function load(x, y) {
  const res = await fetch(template.replace('{z}', 14).replace('{x}', x).replace('{y}', y));
  if (res.status === 404 || res.status === 204) return Object.assign([], { roads: [] });
  if (!res.ok) throw new Error('tile ' + res.status);
  const layers = new Geo.VectorTile(new Geo.Pbf(await res.arrayBuffer())).layers, layer = layers.building;
  const out = [];
  out.roads = roadsOf(layers.transportation, x, y);
  if (!layer) return out;
  const n = 16384, ext = layer.extent;
  for (let i = 0; i < layer.length; i++) {
    const f = layer.feature(i), p = f.properties;
    if (f.type !== 3 || p.hide_3d) continue;
    const top = p.render_height || 5, base = p.render_min_height || 0;
    if (top <= base) continue;
    let cur = null, sign = 0;
    for (const g of f.loadGeometry()) {
      const m = g.length - 1;                      // last point repeats the first
      if (m < 3) continue;
      const r = new Float32Array(m * 2);
      for (let k = 0; k < m; k++) {
        r[k * 2] = ((x + g[k].x / ext) / n - NYC.ox) / NYC.u;
        r[k * 2 + 1] = ((y + g[k].y / ext) / n - NYC.oy) / NYC.u;
      }
      const a = area(r);
      if (!a) continue;
      if (!sign) sign = Math.sign(a);              // first ring is always an outer ring
      if (Math.sign(a) === sign) {
        let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
        for (let k = 0; k < r.length; k += 2) {
          x0 = Math.min(x0, r[k]); x1 = Math.max(x1, r[k]);
          y0 = Math.min(y0, r[k + 1]); y1 = Math.max(y1, r[k + 1]);
        }
        cur = { rings: [r], top, base, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, rad: Math.hypot(x1 - x0, y1 - y0) / 2 };
        out.push(cur);
      } else if (cur) cur.rings.push(r);
    }
  }
  return out;
}

function tile(x, y) {
  const key = x + '/' + y;
  let p = cache.get(key);
  if (p) cache.delete(key);
  else p = load(x, y).catch(e => { cache.delete(key); throw e; });
  cache.set(key, p);                               // re-insert: newest last
  if (cache.size > LIMIT) cache.delete(cache.keys().next().value);
  return p;
}

/* Vertex: x, y, z as float32, then the normal as int8 x4. 16 bytes. */
function mesh(list) {
  let nv = 0, ni = 0;
  const roofs = list.map(b => {
    const flat = [], holes = [];
    b.rings.forEach((r, i) => { if (i) holes.push(flat.length / 2); for (const v of r) flat.push(v); nv += r.length / 2 * 5; ni += r.length / 2 * 6; });
    const tri = Geo.earcut(flat, holes);
    ni += tri.length;
    return tri;
  });
  const buf = new ArrayBuffer(nv * 16), F = new Float32Array(buf), B = new Int8Array(buf), I = new Uint32Array(ni);
  let v = 0, q = 0;
  const put = (x, y, z, nx, ny, nz) => {
    F[v * 4] = x; F[v * 4 + 1] = y; F[v * 4 + 2] = z;
    B[v * 16 + 12] = nx * 127; B[v * 16 + 13] = ny * 127; B[v * 16 + 14] = nz * 127;
    return v++;
  };
  list.forEach((b, bi) => {
    const start = v;
    for (const r of b.rings) for (let k = 0; k < r.length; k += 2) put(r[k], r[k + 1], b.top, 0, 0, 1);
    for (const t of roofs[bi]) I[q++] = start + t;
    const outer = Math.sign(area(b.rings[0]));
    for (const r of b.rings) for (let k = 0; k < r.length; k += 2) {
      const j = (k + 2) % r.length, ax = r[k], ay = r[k + 1], bx = r[j], by = r[j + 1];
      const len = Math.hypot(bx - ax, by - ay) || 1;
      const nx = (by - ay) / len * outer, ny = -(bx - ax) / len * outer;
      const a = put(ax, ay, b.base, nx, ny, 0); put(bx, by, b.base, nx, ny, 0);
      put(bx, by, b.top, nx, ny, 0); put(ax, ay, b.top, nx, ny, 0);
      I[q++] = a; I[q++] = a + 1; I[q++] = a + 2; I[q++] = a; I[q++] = a + 2; I[q++] = a + 3;
    }
  });
  return { buf, idx: I.subarray(0, q).slice().buffer, count: q };
}

/* Distances where a ray from (px,py) along (dx,dy) enters and leaves a footprint. */
function crossings(b, px, py, dx, dy) {
  let t0 = Infinity, t1 = -Infinity, odd = 0;
  for (const r of b.rings) for (let k = 0, j = r.length - 2; k < r.length; j = k, k += 2) {
    const ax = r[j] - px, ay = r[j + 1] - py, bx = r[k] - px, by = r[k + 1] - py;
    const ca = dx * ay - dy * ax, cb = dx * by - dy * bx;
    if ((ca > 0) === (cb > 0)) continue;
    const s = ca / (ca - cb), t = dx * (ax + s * (bx - ax)) + dy * (ay + s * (by - ay));
    if (t > 0) { odd ^= 1; if (t < t0) t0 = t; if (t > t1) t1 = t; }
  }
  return t1 < 0 ? null : [odd ? 0 : t0, t1];
}

/* What did the tap land on? Follow the line of sight back from the ground point to the camera. */
function tapped(list, x, y, cam) {
  const ex = cam[0] - x, ey = cam[1] - y, len = Math.hypot(ex, ey);
  if (len < 1) return [x, y];
  const dx = ex / len, dy = ey / len, rise = cam[2] / len;
  let best = 0, out = [x, y];
  for (const b of list) {
    const rx = b.cx - x, ry = b.cy - y, along = rx * dx + ry * dy;
    if (along < -b.rad || along - b.rad > len || Math.abs(rx * dy - ry * dx) > b.rad || Math.max(0, along - b.rad) * rise > b.top) continue;
    const c = crossings(b, x, y, dx, dy);
    if (!c || c[0] * rise >= b.top || c[1] * rise <= b.base) continue;
    const wall = c[1] * rise < b.top, t = wall ? c[1] + 1 : b.top / rise;   // a wall means the street in front of it
    if (t > best) { best = t; out = [x + dx * t, y + dy * t]; }
  }
  return out;
}

/* Metres to the first wall when standing inside a footprint, or 0 when outside it */
function wall(b, x, y, dx, dy) {
  let near = Infinity, odd = 0;
  for (const r of b.rings) for (let k = 0, j = r.length - 2; k < r.length; j = k, k += 2) {
    const ax = r[j] - x, ay = r[j + 1] - y, bx = r[k] - x, by = r[k + 1] - y, ca = dx * ay - dy * ax, cb = dx * by - dy * bx;
    if ((ca > 0) === (cb > 0)) continue;
    const s = ca / (ca - cb), t = dx * (ax + s * (bx - ax)) + dy * (ay + s * (by - ay));
    if (t > 0) { odd ^= 1; near = Math.min(near, t); }
  }
  return odd ? near : 0;
}
/* Map pins sit inside the bar. Move to where the seats are: the pavement or street in front, the garden behind, or the roof. */
function seat(list, roads, x, y, kind) {
  if (kind.includes('r')) return [x, y];
  let best = 90, dx = 0, dy = 0;
  for (const r of roads) for (let k = 0; k + 3 < r.length; k += 2) {
    const ex = r[k + 2] - r[k], ey = r[k + 3] - r[k + 1], t = Math.min(1, Math.max(0, ((x - r[k]) * ex + (y - r[k + 1]) * ey) / (ex * ex + ey * ey || 1)));
    const qx = r[k] + ex * t - x, qy = r[k + 1] + ey * t - y, d = Math.hypot(qx, qy);
    if (d < best && d > .01) { best = d; dx = qx / d; dy = qy / d; }
  }
  if (!dx && !dy) return [x, y];
  const near = list.filter(b => Math.hypot(b.cx - x, b.cy - y) < b.rad + 90);
  const walk = (sx, sy, gap) => {
    let d = 0;
    for (let i = 0; i < 8; i++) {
      const hit = near.map(b => wall(b, x + sx * d, y + sy * d, sx, sy)).filter(Boolean);
      if (!hit.length) return i ? d + gap : 0;
      d += Math.max(...hit) + .1;
      if (d > 80) break;
    }
    return -1;
  };
  const back = /^g$/.test(kind), out = back ? walk(-dx, -dy, 3) : walk(dx, dy, kind === 't' ? 5 : 2);
  if (out < 0) return back ? seat(list, roads, x, y, 's') : [x, y];
  const s = back ? -out : out;
  return [x + dx * s, y + dy * s];
}
/* Height to measure from: the roof when a point is on a building, else the ground */
function floor(list, x, y) {
  let z = 0;
  for (const b of list) if (Math.hypot(b.cx - x, b.cy - y) <= b.rad) { const c = crossings(b, x, y, 1, 0); if (c && c[0] === 0) z = Math.max(z, b.top); }
  return z;
}
function sunny(list, x, y, z, dx, dy, tan) {
  if (tan <= 0) return 0;
  for (const b of list) {
    if (b.top <= z) continue;
    const rx = b.cx - x, ry = b.cy - y, along = rx * dx + ry * dy;
    if (along < -b.rad || Math.abs(rx * dy - ry * dx) > b.rad) continue;
    if (z + Math.max(0, along - b.rad) * tan > b.top) continue;
    const c = crossings(b, x, y, dx, dy);
    if (c && z + c[0] * tan < b.top && z + c[1] * tan > b.base) return 0;
  }
  return 1;
}
const seats = new Map();
async function place(i, x, y, kind) {
  if (!seats.has(i)) { const t = await tile(...tileAt(x, y)); const [sx, sy] = seat(t, t.roads, x, y, kind); seats.set(i, [sx, sy, floor(t, sx, sy)]); }
  return seats.get(i);
}
async function bars({ id, bars, tiles, sun }) {
  const got = await Promise.allSettled(tiles.map(([a, b]) => tile(a, b))), list = got.flatMap(g => g.status === 'fulfilled' ? g.value : []), out = [];
  for (const [i, x, y, kind] of bars) {
    try { const [sx, sy, z] = await place(i, x, y, kind); out.push([i, sunny(list, sx, sy, z, ...sun), sx, sy]); } catch { /* tile missing: leave it uncoloured */ }
  }
  postMessage({ type: 'bars', id, out });
}

async function spot({ id, x, y, tiles, sun, cam, bar }) {
  const got = await Promise.allSettled(tiles.map(([a, b]) => tile(a, b)));
  const list = got.flatMap(g => g.status === 'fulfilled' ? g.value : []);
  if (cam) [x, y] = tapped(list, x, y, cam);
  if (bar) { try { [x, y] = await place(...bar); } catch { /* keep the map position */ } }
  const z = floor(list, x, y), tall = list.filter(b => b.top > z), lit = new Uint8Array(sun.length / 3);
  for (let i = 0; i < lit.length; i++) lit[i] = sunny(tall, x, y, z, sun[i * 3], sun[i * 3 + 1], sun[i * 3 + 2]);
  postMessage({ type: 'spot', id, x, y, lit, roof: z, partial: got.some(g => g.status === 'rejected') });
}

self.onmessage = async ({ data: m }) => {
  if (m.type === 'init') template = m.template;
  if (m.type === 'spot') spot(m);
  if (m.type === 'bars') bars(m);
  if (m.type === 'tile') {
    try {
      const out = mesh(await tile(m.x, m.y));
      postMessage({ type: 'tile', key: m.x + '/' + m.y, ...out }, [out.buf, out.idx]);
    } catch (e) { postMessage({ type: 'fail', key: m.x + '/' + m.y }); }
  }
};
}
function startSunWorker() {
  const src = [geoLib, nycFrame, toLocal, toLngLat, tileAt, sunWorker].map(String).join('\n') + '\nconst Geo = geoLib(), NYC = nycFrame(); sunWorker();';
  return new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
}
