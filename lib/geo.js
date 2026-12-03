// Geometry helpers. Coordinates are [lat, lon] everywhere in this app
// (GeoJSON from OSRM is [lon, lat] and is converted on arrival).

const R = 6371000; // meters
const toRad = (d) => (d * Math.PI) / 180;

export function haversine(a, b) {
  const dLat = toRad(b[0] - a[0]);
  const dLon = toRad(b[1] - a[1]);
  const s =
    Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a[0])) * Math.cos(toRad(b[0])) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

export function lineLength(coords) {
  let total = 0;
  for (let i = 1; i < coords.length; i++) total += haversine(coords[i - 1], coords[i]);
  return total;
}

// Points every `step` meters along a polyline (always includes both ends).
export function samplePolyline(coords, step = 75) {
  if (!coords || coords.length === 0) return [];
  if (coords.length === 1) return [coords[0]];
  const out = [coords[0]];
  let carry = 0;
  for (let i = 1; i < coords.length; i++) {
    const a = coords[i - 1];
    const b = coords[i];
    const seg = haversine(a, b);
    if (seg === 0) continue;
    let d = step - carry;
    while (d <= seg) {
      const t = d / seg;
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      d += step;
    }
    carry = seg - (d - step);
  }
  const last = coords[coords.length - 1];
  const prev = out[out.length - 1];
  if (prev[0] !== last[0] || prev[1] !== last[1]) out.push(last);
  return out;
}

export function bboxOf(points, bufferMeters = 0) {
  let south = Infinity;
  let north = -Infinity;
  let west = Infinity;
  let east = -Infinity;
  for (const [lat, lon] of points) {
    if (lat < south) south = lat;
    if (lat > north) north = lat;
    if (lon < west) west = lon;
    if (lon > east) east = lon;
  }
  const dLat = bufferMeters / 111320;
  const midLat = (south + north) / 2;
  const dLon = bufferMeters / (111320 * Math.cos(toRad(midLat)) || 1);
  return { south: south - dLat, north: north + dLat, west: west - dLon, east: east + dLon };
}

// Distance from point p to segment ab, in meters (equirectangular approximation, fine at city scale).
export function pointToSegment(p, a, b) {
  const kx = Math.cos(toRad(p[0])) * 111320;
  const ky = 111320;
  const ax = (a[1] - p[1]) * kx;
  const ay = (a[0] - p[0]) * ky;
  const bx = (b[1] - p[1]) * kx;
  const by = (b[0] - p[0]) * ky;
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 === 0 ? 0 : -(ax * dx + ay * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  const x = ax + t * dx;
  const y = ay + t * dy;
  return Math.sqrt(x * x + y * y);
}

// Closest position on a polyline: distance off-route and meters travelled along it.
export function projectOnLine(p, coords) {
  let best = { distance: Infinity, along: 0, index: 0 };
  let walked = 0;
  for (let i = 1; i < coords.length; i++) {
    const a = coords[i - 1];
    const b = coords[i];
    const d = pointToSegment(p, a, b);
    const seg = haversine(a, b);
    if (d < best.distance) {
      const toA = haversine(a, p);
      const alongSeg = Math.max(0, Math.min(seg, Math.sqrt(Math.max(0, toA * toA - d * d))));
      best = { distance: d, along: walked + alongSeg, index: i };
    }
    walked += seg;
  }
  if (coords.length === 1) best = { distance: haversine(p, coords[0]), along: 0, index: 0 };
  return best;
}

// Point at a given distance along a polyline (used for simulated movement).
export function pointAlong(coords, meters) {
  if (coords.length === 0) return null;
  let remaining = meters;
  for (let i = 1; i < coords.length; i++) {
    const seg = haversine(coords[i - 1], coords[i]);
    if (remaining <= seg && seg > 0) {
      const t = remaining / seg;
      const a = coords[i - 1];
      const b = coords[i];
      return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    }
    remaining -= seg;
  }
  return coords[coords.length - 1];
}

// Reduce a polyline to at most `max` points, roughly evenly spaced.
export function thin(coords, max = 60) {
  if (coords.length <= max) return coords;
  const step = (coords.length - 1) / (max - 1);
  const out = [];
  for (let i = 0; i < max; i++) out.push(coords[Math.round(i * step)]);
  return out;
}

// Spatial grid index so "how many incidents within r meters" stays fast with thousands of points.
export function buildGrid(items, cellMeters = 150) {
  const cellLat = cellMeters / 111320;
  const cellLon = cellMeters / (111320 * Math.cos(toRad(40.75)));
  const cells = new Map();
  for (const item of items) {
    const key = `${Math.floor(item.lat / cellLat)}:${Math.floor(item.lon / cellLon)}`;
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key).push(item);
  }
  return {
    near(lat, lon, radius) {
      const cy = Math.floor(lat / cellLat);
      const cx = Math.floor(lon / cellLon);
      const span = Math.ceil(radius / cellMeters);
      const found = [];
      for (let dy = -span; dy <= span; dy++) {
        for (let dx = -span; dx <= span; dx++) {
          const bucket = cells.get(`${cy + dy}:${cx + dx}`);
          if (!bucket) continue;
          for (const it of bucket) {
            if (haversine([lat, lon], [it.lat, it.lon]) <= radius) found.push(it);
          }
        }
      }
      return found;
    },
  };
}
