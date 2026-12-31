// Ink tools for the drawn gags: a drawing is a list of strokes typed as points, the way an artist inks and fills.
// "x,y" is a smooth point, "x,y!" a corner. Everything here is data in, SVG text out; nothing a gag sheet says is ever run as code.
export const INK = "#141414";
export const GRAY = "#b4b4b4";
export const BROWN = "#4b1002"; // Shaz's own outline color: used on his props
const f1 = (v) => v.toFixed(1);
const sub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y });
const len = (v) => Math.hypot(v.x, v.y) || 1e-6;

export function points(text) {
  const list = String(text).trim().split(/\s+/).map((t) => {
    const m = /^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)(!?)$/.exec(t);
    if (!m) throw new Error(`"${t}" is not a point; write points as "x,y" (smooth) or "x,y!" (corner)`);
    return { x: Number(m[1]), y: Number(m[2]), c: m[3] === "!" };
  });
  if (list.length < 2) throw new Error(`"${text}" needs at least 2 points`);
  return list;
}

/** Smooth curve segments through the points; a corner end mirrors the other end, so arcs stay round into the corner. */
function segments(p, closed) {
  const n = p.length;
  const tangent = (i) => {
    if (p[i].c || (!closed && (i === 0 || i === n - 1))) return null;
    const v = sub(p[(i + 1) % n], p[(i - 1 + n) % n]);
    return { x: v.x / len(v), y: v.y / len(v) };
  };
  const out = [];
  for (let i = 0; i < (closed ? n : n - 1); i += 1) {
    const a = p[i], b = p[(i + 1) % n], v = sub(b, a), L = len(v) * 0.36, u = { x: v.x / len(v), y: v.y / len(v) };
    let ta = tangent(i), tb = tangent((i + 1) % n);
    const mirror = (t) => { const k = 2 * (t.x * u.x + t.y * u.y); return { x: k * u.x - t.x, y: k * u.y - t.y }; };
    if (!ta && !tb) { ta = u; tb = u; } else if (!ta) ta = mirror(tb); else if (!tb) tb = mirror(ta);
    out.push([a, { x: a.x + ta.x * L, y: a.y + ta.y * L }, { x: b.x - tb.x * L, y: b.y - tb.y * L }, b]);
  }
  return out;
}

export function outline(p, closed = true) {
  const s = segments(p, closed);
  return `M${f1(s[0][0].x)} ${f1(s[0][0].y)}` + s.map((q) => `C${q.slice(1).map((v) => `${f1(v.x)} ${f1(v.y)}`).join(" ")}`).join("") + (closed ? "Z" : "");
}

/** Filled shape with an ink outline. */
export const shape = (pts, fill = "#fff", w = 13, ink = INK) => `<path d="${outline(points(pts))}" fill="${fill}" stroke="${ink}" stroke-width="${w}" stroke-linejoin="round"/>`;
/** Flat color, no outline: patches, shadows, solid black. */
export const flat = (pts, fill = INK) => `<path d="${outline(points(pts))}" fill="${fill}"/>`;
export const oval = (x, y, rx, ry, fill = "#fff", w = 11, r = 0, ink = INK) => `<ellipse cx="${x}" cy="${y}" rx="${rx}" ry="${ry}" fill="${fill}" stroke="${ink}" stroke-width="${w}" transform="rotate(${r} ${x} ${y})"/>`;

/** A brush line that thins at both ends (t0/t1 = how much of the line tapers). */
export function line(pts, w = 9, t0 = 0.25, t1 = 0.25, ink = INK) {
  const dots = [];
  const p = points(pts);
  for (const q of segments(p, false)) {
    for (let i = 0; i < 14; i += 1) {
      const t = i / 14, u = 1 - t, k = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
      dots.push({ x: q.reduce((s, v, j) => s + v.x * k[j], 0), y: q.reduce((s, v, j) => s + v.y * k[j], 0) });
    }
  }
  dots.push(p.at(-1));
  const n = dots.length, A = [], B = [];
  dots.forEach((q, i) => {
    const v = sub(dots[Math.min(n - 1, i + 1)], dots[Math.max(0, i - 1)]), l = len(v), s = i / (n - 1);
    const k = Math.min(1, t0 ? 0.3 + 0.7 * s / t0 : 1, t1 ? 0.3 + 0.7 * (1 - s) / t1 : 1) * w / 2;
    A.push([q.x - v.y / l * k, q.y + v.x / l * k]);
    B.push([q.x + v.y / l * k, q.y - v.x / l * k]);
  });
  return `<path d="M${[...A, ...B.reverse()].map((q) => q.map(f1).join(" ")).join("L")}Z" fill="${ink}" stroke="${ink}" stroke-width="2" stroke-linejoin="round"/>`;
}

/** An arm, leg or tail: a soft tube along the points. */
export function limb(pts, w = 82, fill = "#fff", ink = INK) {
  const d = outline(points(pts), false);
  return `<path d="${d}" fill="none" stroke="${ink}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/><path d="${d}" fill="none" stroke="${fill}" stroke-width="${Math.max(1, w - 24)}" stroke-linecap="round" stroke-linejoin="round"/>`;
}

let ids = 0;
/** Draws `inner` only inside the shape (stripes on a shirt, a patch on a face). */
export function inside(pts, inner) {
  const id = `in${(ids += 1)}`;
  return `<clipPath id="${id}"><path d="${outline(points(pts))}"/></clipPath><g clip-path="url(#${id})">${inner}</g>`;
}

const escapeXml = (t) => String(t).replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&#39;" })[c]);
export const text = (t, x, y, size, fill = INK, r = 0, halo = 0) => `<text x="${x}" y="${y}" font-family="Marker Felt" font-weight="700" font-size="${size}" fill="${fill}"${halo ? ` stroke="#fff" stroke-width="${halo}" paint-order="stroke"` : ""} text-anchor="middle" transform="rotate(${r} ${x} ${y})">${escapeXml(t)}</text>`;
export const place = (inner, { x = 0, y = 0, s = 1, sy = s, r = 0 } = {}) => `<g transform="translate(${x} ${y}) rotate(${r}) scale(${s} ${sy})">${inner}</g>`;
