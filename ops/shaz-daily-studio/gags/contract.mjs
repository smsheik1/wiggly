// The gag sheet: one JSON object that says what is drawn and when. This file checks it and turns a frame of it into a picture.
import { GRAY, INK, flat, inside, limb, line, oval, place, shape, text } from "./ink.mjs";
import { LIBRARY } from "./library.mjs";
import { parsePose } from "./shaz-poses.mjs";

export const GAG_SCHEMA = "shaz-gag-v1";
export const W = 1080;
export const H = 1920;
export const CAPTION_BOTTOM = 270; // the captions sit above this line
export const MIN_FRAMES = 72;
export const MAX_FRAMES = 200;
const MAX_FROZEN = 44; // longest stretch without any change
const PLACE = { x: "number", y: "number", s: "number", sy: "number", r: "number", hide: "number" };
const LIMITS = { x: [-1500, 2600], y: [-1500, 3600], s: [0.05, 4], sy: [0.05, 4], r: [-3600, 3600] };
const GRAYS = /^#([0-9a-f])\1{2}$|^#([0-9a-f]{2})\2{2}$/i;
const COLOR = /^(none|#[0-9a-f]{3}|#[0-9a-f]{6})$/i;

export class GagError extends Error {
  constructor(problems) {
    super(`The gag sheet broke ${problems.length} rule(s):\n- ${problems.join("\n- ")}`);
    this.name = "GagError";
    this.problems = problems;
  }
}

const num = (v, name, lo = -4000, hi = 4000) => {
  if (typeof v !== "number" || !Number.isFinite(v) || v < lo || v > hi) throw new Error(`${name} must be a number from ${lo} to ${hi}, not ${JSON.stringify(v)}`);
  return v;
};
const color = (v) => { if (!COLOR.test(String(v)) && v !== undefined) throw new Error(`"${v}" is not a color; use #rrggbb or none`); return v; };
const words = (v) => { if (typeof v !== "string" || v.length > 28) throw new Error(`text ${JSON.stringify(v)} must be at most 28 characters`); return v; };

/** The strokes a drawing may use, back to front. */
const STROKES = {
  shape: ([pts, fill, w]) => shape(pts, color(fill), w === undefined ? undefined : num(w, "line width", 0, 60)),
  flat: ([pts, fill]) => flat(pts, color(fill)),
  line: ([pts, w, t0, t1]) => line(pts, w === undefined ? undefined : num(w, "line width", 1, 60), t0 === undefined ? undefined : num(t0, "taper", 0, 1), t1 === undefined ? undefined : num(t1, "taper", 0, 1)),
  limb: ([pts, w, fill]) => limb(pts, w === undefined ? undefined : num(w, "limb width", 25, 400), color(fill)),
  oval: ([x, y, rx, ry, fill, w, r]) => oval(num(x, "x"), num(y, "y"), num(rx, "rx", 0), num(ry, "ry", 0), color(fill), w === undefined ? undefined : num(w, "line width", 0, 60), r === undefined ? undefined : num(r, "rotation")),
  text: ([t, x, y, size, fill, r]) => text(words(t), num(x, "x"), num(y, "y"), num(size, "size", 10, 400), color(fill) ?? INK, r === undefined ? 0 : num(r, "rotation")),
};
export function drawStrokes(strokes, drawings, depth = 0) {
  if (!Array.isArray(strokes) || !strokes.length) throw new Error("a drawing is a list of strokes");
  if (depth > 4) throw new Error("drawings are nested too deep");
  return strokes.map((stroke, i) => {
    const [kind, ...args] = Array.isArray(stroke) ? stroke : [];
    try {
      if (kind === "inside") return inside(args[0], drawStrokes(args[1], drawings, depth + 1));
      if (kind === "use") {
        if (!Object.hasOwn(drawings, args[0])) throw new Error(`there is no drawing called "${args[0]}"`);
        const [x = 0, y = 0, s = 1, r = 0] = args.slice(1);
        return place(drawStrokes(drawings[args[0]], drawings, depth + 1), { x: num(x, "x"), y: num(y, "y"), s: num(s, "scale", -4, 4), sy: Math.abs(s), r: num(r, "rotation") });
      }
      if (!Object.hasOwn(STROKES, kind)) throw new Error(`unknown stroke ${JSON.stringify(kind)}; use ${[...Object.keys(STROKES), "inside", "use"].join(", ")}`);
      return STROKES[kind](args);
    } catch (err) {
      throw new Error(`stroke ${i + 1} (${kind}): ${err.message}`);
    }
  }).join("");
}

const layerName = (l) => (l.shaz ? "shaz" : l.lib ?? l.draw);
/** What a layer looks like at a frame: every key so far, later ones on top. Nothing is blended: drawings hold, then change. */
export function layerAt(layer, frame) {
  const state = { x: 540, y: H, s: 1, r: 0, ...(LIBRARY[layer.lib]?.at ?? {}), ...(layer.shaz ? { s: 0.84 } : {}), ...(layer.draw ? { draw: layer.draw } : {}) };
  for (const [at, change] of layer.keys) {
    if (at > frame) break;
    if (change.s !== undefined && change.sy === undefined) delete state.sy;
    Object.assign(state, change);
  }
  state.sy ??= state.s;
  return state;
}
const shotAt = (gag, frame) => gag.shots.find((s) => frame >= s.from && frame < s.to);

/** The picture of one frame, as SVG. `poses` = { "hips/grin": "<image .../>" } from shaz-poses.mjs. */
export function drawFrame(gag, frame, poses) {
  const shaz = (pose) => place(poses[pose] ?? "", { x: -1010, y: -1080 });
  const cache = (gag.drawn ??= {});
  const body = shotAt(gag, frame).layers.map((layer) => {
    const at = layerAt(layer, frame);
    if (at.hide) return "";
    if (layer.shaz) return place(shaz(at.pose), at);
    if (layer.lib) return place(LIBRARY[layer.lib].draw(at, at, { shaz }), at);
    return place(cache[at.draw] ??= drawStrokes(gag.drawings[at.draw], gag.drawings), at);
  }).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><rect width="${W}" height="${H}" fill="#fbfbfb"/>${body}</svg>`;
}

/** Every Shaz pose the sheet uses. */
export const posesIn = (gag) => [...new Set(gag.shots.flatMap((s) => s.layers.flatMap((l) => l.keys.map(([, k]) => k.pose).filter(Boolean))))];

const check = (type, v, name) => {
  if (Array.isArray(type)) { if (!type.includes(v)) throw new Error(`${name} must be one of ${type.join(", ")}`); return; }
  if (type === "number") { num(v, name, ...(LIMITS[name] ?? [])); return; }
  if (type === "text") { words(v); return; }
  if (type === "color") { color(v); return; }
  if (type === "pose") { parsePose(v); return; }
  if (type === "point" && v !== null) { if (!Array.isArray(v) || v.length !== 2) throw new Error(`${name} must be [x, y] or null`); v.forEach((n) => num(n, name)); }
};

/** Checks a gag sheet against the video it goes into. Returns it, or throws GagError listing everything wrong. */
export function validateGag(raw, { allowedFrom, allowedTo, cuts = null }) {
  const problems = [];
  const gag = structuredClone(raw);
  delete gag.drawn;
  const fail = (m) => { if (problems.length < 30) problems.push(m); };
  if (gag?.schemaVersion !== GAG_SCHEMA) fail(`schemaVersion must be "${GAG_SCHEMA}"`);
  for (const k of ["line", "joke", "soundOff"]) if (typeof gag?.[k] !== "string" || !gag[k].trim()) fail(`"${k}" is missing`);
  if (!Number.isInteger(gag?.from) || !Number.isInteger(gag?.to)) throw new GagError([...problems, "from and to must be whole frame numbers"]);
  const { from, to } = gag;
  if (from < allowedFrom || to > allowedTo) fail(`the gag must stay inside frames ${allowedFrom}-${allowedTo}; it is ${from}-${to}`);
  if (to - from < MIN_FRAMES || to - from > MAX_FRAMES) fail(`the gag must last ${MIN_FRAMES}-${MAX_FRAMES} frames; it lasts ${to - from}`);
  for (const [k, f] of [["from", from], ["to", to]]) if (cuts && !cuts.includes(f)) fail(`"${k}" must be one of the video's own cuts (${cuts.join(", ")}); ${f} is not`);
  gag.drawings ??= {};
  for (const [name, strokes] of Object.entries(gag.drawings)) {
    try {
      const svg = drawStrokes(strokes, gag.drawings);
      if (svg.length > 400_000) throw new Error("it is far too detailed");
      if (!name.startsWith("prop") && [...svg.matchAll(/fill="(#[0-9a-f]{3,6})"/gi)].some(([, c]) => !GRAYS.test(c) && c.toLowerCase() !== "#fbfbfb")) throw new Error("it uses color. Characters and places are black, white and gray; only a drawing whose name starts with \"prop\" may use color");
    } catch (err) { fail(`drawing "${name}": ${err.message}`); }
  }
  if (!Array.isArray(gag.shots) || !gag.shots.length || gag.shots.length > 6) throw new GagError([...problems, "shots must be a list of 1-6 shots"]);
  let next = from, seesShaz = false;
  gag.shots.forEach((shot, i) => {
    const where = `shot ${i + 1}`;
    if (shot.from !== next) fail(`${where} must start at frame ${next}, where the one before it ends`);
    if (!(shot.to - shot.from >= 12)) fail(`${where} must last at least 12 frames`);
    next = shot.to;
    if (!Array.isArray(shot.layers) || !shot.layers.length || shot.layers.length > 24) { fail(`${where} needs 1-24 layers`); return; }
    shot.layers.forEach((layer, j) => {
      const me = `${where}, layer ${j + 1} (${layerName(layer) ?? "?"})`;
      const kinds = [layer.shaz === true, typeof layer.lib === "string", typeof layer.draw === "string"].filter(Boolean).length;
      if (kinds !== 1) { fail(`${me}: give exactly one of "shaz": true, "lib": name, "draw": name`); return; }
      if (layer.lib && !Object.hasOwn(LIBRARY, layer.lib)) { fail(`${me}: not in the library; use ${Object.keys(LIBRARY).join(", ")}, or draw it yourself`); return; }
      if (!Array.isArray(layer.keys) || !layer.keys.length || layer.keys[0]?.[0] !== shot.from) { fail(`${me}: keys must be a list whose first key is at frame ${shot.from}`); return; }
      const settings = { ...PLACE, ...(layer.shaz ? { pose: "pose" } : layer.lib ? LIBRARY[layer.lib].settings : { draw: "drawing" }) };
      let before = -1;
      for (const [at, change] of layer.keys) {
        if (!Number.isInteger(at) || at <= before || at >= shot.to) fail(`${me}: key at ${at} is out of order or outside the shot`);
        before = at;
        if (!change || typeof change !== "object") { fail(`${me}: key at ${at} has no settings`); return; }
        for (const [k, v] of Object.entries(change)) {
          try {
            if (!Object.hasOwn(settings, k)) throw new Error(`"${k}" is not a setting here; use ${Object.keys(settings).join(", ")}`);
            if (settings[k] === "drawing") { if (!Object.hasOwn(gag.drawings, v)) throw new Error(`there is no drawing called "${v}"`); } else check(settings[k], v, k);
          } catch (err) { fail(`${me}, key ${at}: ${err.message}`); }
        }
      }
      if (layer.draw && !Object.hasOwn(gag.drawings, layer.draw)) fail(`${me}: there is no drawing called "${layer.draw}"`);
      if ((layer.shaz || layer.lib === "car") && !layer.keys[0][1]?.pose) fail(`${me}: the first key needs a pose`);
      if (layer.shaz || layer.lib === "car") seesShaz = true;
    });
  });
  if (next !== to) fail(`the last shot must end at frame ${to}`);
  if (!seesShaz) fail("Shaz must be in it: use a shaz layer or his car");
  if (problems.length) throw new GagError(problems);

  const said = new Set(); // one report per problem, not one per frame
  const failOnce = (f, m) => { if (!said.has(m)) { said.add(m); fail(`frame ${f}, ${m}`); } };
  const offside = new Map();
  let frozen = from, last = null;
  const poses = Object.fromEntries(posesIn(gag).map((p) => [p, `<!--${p}-->`]));
  for (let f = from; f < to; f += 1) {
    const { layers } = shotAt(gag, f);
    layers.forEach((layer, j) => {
      const at = layerAt(layer, f), me = layerName(layer);
      if (at.hide) return;
      if (layer.shaz) {
        if (at.s < 0.6 || at.s > 1.3 || Math.abs(at.sy / at.s - 1) > 0.12 || Math.abs(at.r) > 8) failOnce(f, `${me}: keep Shaz's size 0.6-1.3, squash within 12% and tilt within 8 degrees`);
        const hidden = at.y >= H || layers.slice(j + 1).some((l) => l.lib === "counter" && !(layerAt(l, f).left > 0) && layerAt(l, f).y <= at.y);
        if (!hidden) failOnce(f, `${me}: Shaz is cut at the waist and it shows. Put a full-width counter in front of him (its y at or above his y), or put his y at ${H} or lower`);
      }
      const t = layer.lib && at.text;
      if (t) {
        const long = Math.max(...String(t).split("|").map((q) => q.length)), size = at.size * at.s, half = Math.max(long * size * 0.3, layer.lib === "word" ? 0 : at.w * at.s / 2);
        // It may slide in or out, but it has to be fully in the picture at some point of its shot.
        const key = `${gag.shots.findIndex((s) => f < s.to)}.${j}.${t}`, off = at.x - half < -10 || at.x + half > W + 10;
        if (!off) offside.set(key, null); else if (!offside.has(key)) offside.set(key, `frame ${f}, ${me}: "${t}" runs off the side of the picture`);
        if (at.y - (layer.lib === "word" ? size * 0.75 : at.h * at.s / 2) < CAPTION_BOTTOM) failOnce(f, `${me}: "${t}" covers the captions; keep it below y=${CAPTION_BOTTOM}`);
      }
    });
    const picture = drawFrame(gag, f, poses).replace(/(in|ws)[\d_-]+/g, "");
    if (picture !== last) { last = picture; frozen = f; } else if (f - frozen === MAX_FROZEN) fail(`nothing moves for more than ${MAX_FROZEN} frames after frame ${frozen}; add a blink, a look or a small shift`);
    if (problems.length > 8) break;
  }
  for (const m of offside.values()) if (m) fail(m);
  if (problems.length) throw new GagError([...new Set(problems)]);
  delete gag.drawn;
  return gag;
}
export { GRAY, INK };
