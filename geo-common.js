/* Shared coordinates: metres east (x) and south (y) of a fixed point in Brooklyn. */
function nycFrame() {
  const lng = -73.96, lat = 40.73, s = Math.sin(lat * Math.PI / 180);
  return { ox: (lng + 180) / 360, oy: 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI), u: 1 / (40075016.7 * Math.cos(lat * Math.PI / 180)) };
}
const NYC = nycFrame();
function toLocal(lng, lat) {
  const s = Math.sin(lat * Math.PI / 180);
  return [((lng + 180) / 360 - NYC.ox) / NYC.u, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI) - NYC.oy) / NYC.u];
}
function toLngLat(x, y) {
  const mx = NYC.ox + x * NYC.u, my = NYC.oy + y * NYC.u;
  return [mx * 360 - 180, Math.atan(Math.sinh(Math.PI * (1 - 2 * my))) * 180 / Math.PI];
}
/* z14 tile that holds a local point */
function tileAt(x, y) { return [Math.floor((NYC.ox + x * NYC.u) * 16384), Math.floor((NYC.oy + y * NYC.u) * 16384)]; }
