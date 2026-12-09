// The chibi close-up: a "different angle" cut. When a story shot has chibi Shaz (a card shot), the whole
// 1080x1920 frame becomes a close-up of him on a cream, sticker-style background, with the card's headline
// as a big highlighted sticker. Passive: the director's plan picks the shot; this only paints it.
//
// Layout, top to bottom: badge + headline sticker, captions, chibi (on a colour blob), a floor band that
// hides where the chibi art is cut off. Chibi's face stays clear of the YouTube Shorts overlays
// (channel name from y ~1340 down, like/comment column at x > ~930).
//
// Motion copies the hand-animated reference clips (studied frame by frame):
// - animated "on twos": every drawing is held for 2 frames, so pops step instead of gliding;
// - every pop is 3 drawings: about half size, overshoot (~115%), settle at 100%;
// - the sticker bar unrolls first (a thin sliver, then full width), then its words land on it;
// - headline words pop in one by one on the frame Shaz says them, and stay.
import fsSync from "node:fs";
import path from "node:path";

import sharp from "./sharp.mjs";
import { escapeXml, getGroboldBase64 } from "./captions.mjs";

export const CHIBI_CLOSEUP = Object.freeze({
  width: 1080,
  height: 1920,
  ink: "#16130F",
  badgeY: 150, // centre of the badge
  headlineY: 250, // top of the headline sticker
  headlineFontSize: 92,
  headlineMaxLineChars: 14,
  chibiTopY: 760,
  chibiWidth: 960, // the chibi art (about 330px wide) drawn about 3x
  chibiCenterX: 540,
  floorTopY: 1530,
});

/**
 * Close-up layouts the story director can pick per video. classic shows chibi's whole gesture (arms in frame);
 * punch-in fills the frame with his face for a big reaction (his arms go off screen).
 */
export const CLOSEUP_LAYOUTS = Object.freeze({
  classic: Object.freeze({ ...CHIBI_CLOSEUP, id: "classic" }),
  "punch-in": Object.freeze({ ...CHIBI_CLOSEUP, id: "punch-in", chibiWidth: 1320, chibiTopY: 720 }),
});

// The reference clips' timing, in drawings held for HOLD frames each.
export const POP = Object.freeze({
  hold: 2, // on twos
  scales: [0.45, 1.15, 1], // a pop: small, overshoot, settle
  barWidths: [0.06, 1.04, 1], // a sticker bar: sliver, unroll past, settle
  wordGap: 4, // frames between words that are not spoken in the shot
  badgeAt: 2, // the badge pops 1 drawing after the cut
});

/** Scale of a popping element `since` frames after it starts; 0 = not on screen yet. */
export function popScale(since, steps = POP.scales, hold = POP.hold) {
  if (since < 0) return 0;
  return steps[Math.min(steps.length - 1, Math.floor(since / hold))];
}

/** The box that holds every chibi drawing, so all frames share one crop and he never jumps. */
export async function chibiArtBox(chibiDir) {
  let minX = Infinity; let minY = Infinity; let maxX = -1; let maxY = -1; let width = 0; let height = 0;
  for (const file of fsSync.readdirSync(chibiDir).filter((f) => f.endsWith(".png"))) {
    const { data, info } = await sharp(path.join(chibiDir, file)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    width = info.width; height = info.height;
    for (let y = 0; y < info.height; y += 1) {
      for (let x = 0; x < info.width; x += 1) {
        if (data[(y * info.width + x) * 4 + 3] > 20) {
          if (x < minX) minX = x; if (x > maxX) maxX = x;
          if (y < minY) minY = y; if (y > maxY) maxY = y;
        }
      }
    }
  }
  if (maxX < 0) throw new Error(`no chibi art found in ${chibiDir}`);
  return { left: minX, top: minY, width: maxX - minX + 1, height: maxY - minY + 1, sourceWidth: width, sourceHeight: height };
}

/** Where the chibi crop lands on the 1080x1920 frame. */
export function chibiCloseupPlacement(box, layout = CHIBI_CLOSEUP) {
  const scale = layout.chibiWidth / box.width;
  const width = Math.round(box.width * scale);
  const height = Math.round(box.height * scale);
  return { scale, width, height, left: Math.round(layout.chibiCenterX - width / 2), top: layout.chibiTopY };
}

/** Splits a headline into at most two lines of about maxChars, breaking at a space. */
export function headlineLines(text, maxChars = CHIBI_CLOSEUP.headlineMaxLineChars) {
  const words = String(text).trim().split(/\s+/);
  if (words.length <= 1 || words.join(" ").length <= maxChars) return [words.join(" ")];
  const lines = [""];
  for (const w of words) {
    const cur = lines.at(-1);
    if (cur && (cur + " " + w).length > maxChars && lines.length < 2) lines.push(w);
    else lines[lines.length - 1] = cur ? `${cur} ${w}` : w;
  }
  if (lines.length === 2 && lines[1].length <= maxChars) return lines;
  // Greedy split left line 2 too long (e.g. short first word + long tail); pick the most balanced space split.
  let best = lines;
  let bestScore = Infinity;
  for (let k = 1; k < words.length; k += 1) {
    const a = words.slice(0, k).join(" ");
    const b = words.slice(k).join(" ");
    const score = Math.max(a.length, b.length) * 100 + Math.abs(a.length - b.length);
    if (score < bestScore) {
      bestScore = score;
      best = [a, b];
    }
  }
  return best;
}

const norm = (w) => String(w).toLowerCase().replace(/['’]s$/, "").replace(/[^a-z0-9%]/g, "");

/**
 * The frame (counted from the start of the shot) each headline word pops in: on the frame Shaz says it
 * when he says it during the shot, otherwise a beat after the word before. Always in reading order.
 * spoken = caption words [{text, startMs}] (numbers already as digits, "8%").
 */
export function headlinePopFrames(headline, spoken, { shotStartFrame, shotDurationFrames = Infinity, fps, firstAt = POP.badgeAt + POP.hold * 2 }) {
  const words = String(headline).trim().split(/\s+/);
  const heard = spoken.map((w) => ({ key: norm(w.text), frame: Math.round((w.startMs / 1000) * fps) - shotStartFrame }));
  const frames = [];
  let prev = firstAt - POP.wordGap;
  let from = 0;
  for (const word of words) {
    const i = heard.findIndex((h, k) => k >= from && h.key === norm(word) && h.frame >= 0 && h.frame < shotDurationFrames);
    let at = prev + POP.wordGap;
    if (i >= 0) {
      at = Math.max(heard[i].frame, prev + POP.hold);
      from = i + 1;
    }
    frames.push(at);
    prev = at;
  }
  return frames;
}

const fontFace = () => {
  const font = getGroboldBase64();
  return font ? `@font-face { font-family: 'Grobold'; src: url(data:font/truetype;base64,${font}) format('truetype'); }` : "";
};

/**
 * Designed looks, like the variety in the reference clips: background colour, the shape behind chibi,
 * the sticker style, its tilt, which way chibi faces and where he stands. One look per close-up,
 * rotating by day so two days in a row never share a look (no memory needed).
 */
export const CLOSEUP_LOOKS = Object.freeze([
  { id: "sunny-blob", mood: "cheerful, upbeat good news", background: "#F4EFD6", floor: "#E4DCB8", shape: { kind: "blob", color: "#F7CE1B" }, sticker: { kind: "bar", color: "#F7CE1B", tilt: -2.5 }, badge: "#9FA03A", flip: false, shiftX: 0 },
  { id: "olive-burst", mood: "quirky, surprising, odd", background: "#F4EFD6", floor: "#DCD6B4", shape: { kind: "burst", color: "#9FA03A" }, sticker: { kind: "chips", color: "#F7CE1B", tilt: 3 }, badge: "#2E55E8", flip: true, shiftX: -40 },
  { id: "blue-oval", mood: "calm, explainer, matter-of-fact", background: "#DDE6FF", floor: "#C3CFF2", shape: { kind: "oval", color: "#2E55E8" }, sticker: { kind: "ribbon", color: "#F7CE1B", tilt: 2.5 }, badge: "#16130F", flip: false, shiftX: 40 },
  { id: "coral-rays", mood: "exciting, big hype, celebration", background: "#FCE7DD", floor: "#F2D0C2", shape: { kind: "rays", color: "#F48C6B" }, sticker: { kind: "bar", color: "#FFFFFF", tilt: -3.5 }, badge: "#F48C6B", flip: true, shiftX: 20 },
  { id: "mint-burst", mood: "money, growth, fresh start", background: "#E4F3E3", floor: "#CCE6CB", shape: { kind: "burst", color: "#F7CE1B" }, sticker: { kind: "ribbon", color: "#2FA36B", ink: "#FFFFFF", tilt: -2 }, badge: "#2FA36B", flip: false, shiftX: -20 },
  { id: "night-oval", mood: "serious, dark, worrying, late-night drama", background: "#1F2440", floor: "#161A31", shape: { kind: "oval", color: "#F7CE1B" }, sticker: { kind: "chips", color: "#F7CE1B", tilt: -3 }, badge: "#F48C6B", flip: true, shiftX: 30 },
]);

/**
 * The look and layout for one close-up. The story director may choose them in the plan
 * (top.closeup = {look, layout}); a look forced from the command line wins; otherwise the look rotates by date
 * and the layout is classic. Unknown ids throw (story-plan validation should already have caught them).
 */
export function resolveCloseup({ top, runId, closeupIndex = 0, forcedLook = null }) {
  const chosen = top?.closeup ?? {};
  const look = forcedLook ?? (chosen.look ? CLOSEUP_LOOKS.find((l) => l.id === chosen.look) : pickCloseupLook(runId, closeupIndex));
  if (!look) throw new Error(`unknown close-up look '${chosen.look}'; one of ${CLOSEUP_LOOKS.map((l) => l.id).join(", ")}`);
  const layout = CLOSEUP_LAYOUTS[chosen.layout ?? "classic"];
  if (!layout) throw new Error(`unknown close-up layout '${chosen.layout}'; one of ${Object.keys(CLOSEUP_LAYOUTS).join(", ")}`);
  return { look, layout };
}

const DAY_MS = 86400000;
/**
 * The look for one close-up: by the run's date (daily-YYYY-MM-DD-...) so consecutive days differ,
 * stepping on for a second close-up in the same video. Other run ids hash to a look.
 */
export function pickCloseupLook(runId, closeupIndex = 0, looks = CLOSEUP_LOOKS) {
  const m = /(\d{4})-(\d{2})-(\d{2})/.exec(String(runId));
  let n;
  if (m) n = Math.floor(Date.UTC(+m[1], +m[2] - 1, +m[3]) / DAY_MS);
  else n = [...String(runId)].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7);
  return looks[(n + closeupIndex) % looks.length];
}

function shapeSvg(kind, color) {
  const S = 1000; const c = S / 2;
  if (kind === "burst") {
    const pts = [];
    for (let i = 0; i <= 360; i += 2) {
      const a = (i * Math.PI) / 180; const r = 410 + 45 * Math.cos(14 * a);
      pts.push(`${(c + r * Math.cos(a)).toFixed(1)},${(c + r * Math.sin(a)).toFixed(1)}`);
    }
    return { svg: `<svg width="${S}" height="${S}" xmlns="http://www.w3.org/2000/svg"><polygon points="${pts.join(" ")}" fill="${color}"/></svg>`, w: S, h: S };
  }
  if (kind === "oval") {
    return { svg: `<svg width="${S}" height="${S}" xmlns="http://www.w3.org/2000/svg"><ellipse cx="${c}" cy="${c}" rx="480" ry="330" transform="rotate(-28 ${c} ${c})" fill="${color}"/></svg>`, w: S, h: S };
  }
  if (kind === "rays") {
    const R = 1400; const o = R / 2; const n = 18; let wedges = "";
    for (let i = 0; i < n; i += 2) {
      const a1 = (i / n) * 2 * Math.PI; const a2 = ((i + 1) / n) * 2 * Math.PI;
      wedges += `<polygon points="${o},${o} ${o + o * Math.cos(a1)},${o + o * Math.sin(a1)} ${o + o * Math.cos(a2)},${o + o * Math.sin(a2)}" fill="${color}"/>`;
    }
    return { svg: `<svg width="${R}" height="${R}" xmlns="http://www.w3.org/2000/svg">${wedges}<circle cx="${o}" cy="${o}" r="300" fill="${color}"/></svg>`, w: R, h: R };
  }
  return { svg: `<svg width="${S}" height="${S}" xmlns="http://www.w3.org/2000/svg"><path d="M 500 80 C 830 30 1000 340 950 640 C 910 920 680 1020 440 980 C 140 930 0 700 50 380 C 90 120 270 110 500 80 Z" fill="${color}"/></svg>`, w: S, h: S };
}

function stickerSvg(kind, w, h, color) {
  if (kind === "ribbon") {
    const n = 34;
    return `<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg"><polygon points="0,0 ${w},0 ${w - n},${h / 2} ${w},${h} 0,${h} ${n},${h / 2}" fill="${color}"/></svg>`;
  }
  return `<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg"><rect width="${w}" height="${h}" rx="18" fill="${color}"/></svg>`;
}

async function textPiece(text, size, fill, face) {
  const w = Math.ceil(text.length * size * 0.9 + size);
  const h = Math.ceil(size * 1.6);
  const svg = `<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg"><style>${face} .t { font-family: 'Grobold', Impact, sans-serif; font-size: ${size}px; fill: ${fill}; }</style><text x="${size * 0.3}" y="${size * 1.15}" class="t">${escapeXml(text)}</text></svg>`;
  return sharp(Buffer.from(svg)).png().trim({ threshold: 1 }).toBuffer({ resolveWithObject: true });
}

/** Static pieces of one shot's close-up in its look: the elements, each with its centre and pop time. */
async function buildShotPieces(top, wordFrames, placement, layout, look) {
  const { width: W } = layout;
  const face = fontFace();
  const card = top.card;
  const chips = look.sticker.kind === "chips";
  const ink = look.sticker.ink ?? layout.ink;
  const words = String(card.headline).trim().split(/\s+/);
  const lines = headlineLines(card.headline, layout.headlineMaxLineChars);
  const barPadding = look.sticker.kind === "ribbon" ? 150 : 90;
  const maxTextW = chips ? W - 80 : W - 60 - barPadding;

  const layoutHeadline = async (fontSize) => {
    const scaleRatio = fontSize / layout.headlineFontSize;
    const lineH = fontSize * (chips ? 1.3 : 1.12);
    const pad = Math.max(8, Math.round(22 * scaleRatio));
    const space = fontSize * 0.3 + (chips ? pad : 0);
    let pieces = await Promise.all(words.map((w) => textPiece(w, fontSize, ink, face)));
    if (chips) {
      // Each word on its own chip, alternating sticker colour and white (like the reference's word stickers).
      pieces = await Promise.all(pieces.map(async (p, i) => {
        const cw = p.info.width + pad * 2; const chh = p.info.height + pad * 1.4;
        const fill = i % 2 === 0 ? look.sticker.color : "#FFFFFF";
        const data = await sharp(Buffer.from(stickerSvg("bar", cw, Math.round(chh), fill)))
          .composite([{ input: p.data, left: pad, top: Math.round(pad * 0.7) }]).png().toBuffer();
        return { data, info: { width: cw, height: Math.round(chh) } };
      }));
    }
    const wordPieces = [];
    let wi = 0; let widest = 0;
    lines.forEach((line, li) => {
      const n = line.split(" ").length;
      const row = pieces.slice(wi, wi + n);
      const rowW = row.reduce((s2, p) => s2 + p.info.width, 0) + space * (n - 1);
      widest = Math.max(widest, rowW);
      let x = (W - rowW) / 2;
      row.forEach((p, k) => {
        const tilt = chips ? ((wi + k) % 2 === 0 ? look.sticker.tilt : -look.sticker.tilt) : look.sticker.tilt;
        wordPieces.push({ img: p.data, w: p.info.width, h: p.info.height, cx: x + p.info.width / 2, cy: layout.headlineY + 22 + lineH * (li + 0.5), at: wordFrames[wi + k], tilt });
        x += p.info.width + space;
      });
      wi += n;
    });
    return { wordPieces, widest, lineH };
  };

  let fitted = await layoutHeadline(layout.headlineFontSize);
  if (fitted.widest > maxTextW) {
    const shrunk = Math.max(32, Math.floor(layout.headlineFontSize * (maxTextW / fitted.widest)));
    fitted = await layoutHeadline(shrunk);
  }
  const { wordPieces, widest, lineH } = fitted;

  let bar = null;
  if (!chips) {
    const barW = Math.min(W - 60, Math.round(widest + barPadding));
    const barH = Math.round(lines.length * lineH + 44);
    bar = { img: await sharp(Buffer.from(stickerSvg(look.sticker.kind, barW, barH, look.sticker.color))).png().toBuffer(), w: barW, h: barH, cx: W / 2, cy: layout.headlineY + barH / 2, at: Math.min(...wordFrames) - POP.hold };
  }

  const sh = shapeSvg(look.shape.kind, look.shape.color);
  const shape = await sharp(Buffer.from(sh.svg)).png().toBuffer();

  let badge = null;
  if (card.badge) {
    const t = await textPiece(card.badge.toUpperCase(), 40, "#fff", face);
    const bw = t.info.width + 70; const bh = 64;
    const img = await sharp({ create: { width: bw, height: bh, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
      .composite([
        { input: Buffer.from(`<svg width="${bw}" height="${bh}" xmlns="http://www.w3.org/2000/svg"><rect width="${bw}" height="${bh}" rx="12" fill="${look.badge}"/></svg>`) },
        { input: t.data, left: 35, top: Math.round((bh - t.info.height) / 2) },
      ]).png().toBuffer();
    badge = { img, w: bw, h: bh, cx: W / 2, cy: layout.badgeY, at: POP.badgeAt };
  }

  return {
    shape: { img: shape, w: sh.w, h: sh.h, cx: layout.chibiCenterX + look.shiftX, cy: placement.top + placement.height * 0.42, at: 0 },
    badge,
    bar,
    words: wordPieces,
    stickerCentre: { x: W / 2, y: layout.headlineY + (lines.length * lineH + 44) / 2 },
  };
}

/** One element drawn at `scale` (x and y), centred on (cx, cy), optionally tilted; null when off screen. */
async function placed(piece, sx, sy, tilt, layout) {
  if (sx <= 0 || sy <= 0) return null;
  const w = Math.max(1, Math.round(piece.w * sx));
  const h = Math.max(1, Math.round(piece.h * sy));
  let img = await sharp(piece.img).resize(w, h, { fit: "fill" }).png().toBuffer();
  let ow = w; let oh = h;
  if (tilt) {
    const r = await sharp(img).rotate(tilt, { background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer({ resolveWithObject: true });
    img = r.data; ow = r.info.width; oh = r.info.height;
  }
  let left = Math.round(piece.cx - ow / 2);
  let top = Math.round(piece.cy - oh / 2);
  // Keep inside the frame (sharp refuses overlays that stick out).
  const cl = Math.max(0, -left); const ct = Math.max(0, -top);
  const cw = Math.min(ow - cl, layout.width - Math.max(0, left));
  const ch = Math.min(oh - ct, layout.height - Math.max(0, top));
  if (cw <= 0 || ch <= 0) return null;
  if (cl || ct || cw !== ow || ch !== oh) img = await sharp(img).extract({ left: cl, top: ct, width: cw, height: ch }).png().toBuffer();
  left = Math.max(0, left); top = Math.max(0, top);
  return { input: img, left, top };
}

/**
 * The chibi art is drawn small (about 350px wide, same in the artist's source file) and the close-up shows it
 * ~2.7x bigger, which looked fuzzy. assets/chibi-hd holds every frame's shared chibi box upscaled 4x by an
 * anime upscaler (see assets/chibi-hd/source.json), so the close-up only ever shrinks art, never blows it up.
 * Fails loudly if the HD art is missing or was made from a different crop than today's assets/chibi.
 */
export const CHIBI_HD_DIR = path.join("assets", "chibi-hd");
export function loadChibiHd({ root, box }) {
  const dir = path.join(root, CHIBI_HD_DIR);
  const sourcePath = path.join(dir, "source.json");
  if (!fsSync.existsSync(sourcePath)) throw new Error(`chibi close-up needs the upscaled art in ${dir} (source.json missing)`);
  const source = JSON.parse(fsSync.readFileSync(sourcePath, "utf8"));
  const same = ["left", "top", "width", "height"].every((k) => source.box?.[k] === box[k]);
  if (!same) throw new Error(`chibi-hd was made from box ${JSON.stringify(source.box)} but assets/chibi now spans ${JSON.stringify(box)}; re-upscale the chibi art`);
  const files = fsSync.readdirSync(path.join(root, "assets", "chibi")).filter((f) => f.endsWith(".png"));
  const missing = files.filter((f) => !fsSync.existsSync(path.join(dir, f)));
  if (missing.length) throw new Error(`chibi-hd is missing ${missing.join(", ")}; re-upscale the chibi art`);
  return { dir, scale: source.scale, width: box.width * source.scale, height: box.height * source.scale };
}

/** Rotates point (x, y) about (ox, oy) by deg degrees. */
function turn(x, y, ox, oy, deg) {
  const a = (deg * Math.PI) / 180;
  return { x: ox + (x - ox) * Math.cos(a) - (y - oy) * Math.sin(a), y: oy + (x - ox) * Math.sin(a) + (y - oy) * Math.cos(a) };
}

/**
 * Prepares the close-up painter. Returns closeupFrame(shot, chibiFile, localFrame, wordFrames, look) -> 1080x1920
 * PNG. Close-ups show no running captions (see shotShowsCaptions in render-story.mjs).
 * wordFrames = headlinePopFrames(...) for the shot; look = pickCloseupLook(...).
 */
export async function prepareChibiCloseup({ root, layout = CHIBI_CLOSEUP }) {
  const chibiDir = path.join(root, "assets", "chibi");
  const box = await chibiArtBox(chibiDir);
  const hd = loadChibiHd({ root, box });
  const placement = chibiCloseupPlacement(box, layout);
  if (placement.top + placement.height < layout.floorTopY) {
    throw new Error(`chibi close-up: the art ends at y=${placement.top + placement.height}, above the floor (y=${layout.floorTopY}); his cut-off chest would show`);
  }
  const { width: W, height: H } = layout;
  const lookCache = new Map();
  const shotCache = new Map();
  const chibiCache = new Map();
  const drawingCache = new Map();
  const lookLayers = async (look) => {
    if (!lookCache.has(look.id)) {
      lookCache.set(look.id, {
        ground: await sharp(Buffer.from(`<svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg"><rect width="${W}" height="${H}" fill="${look.background}"/></svg>`)).png().toBuffer(),
        floor: await sharp(Buffer.from(`<svg width="${W}" height="${H - layout.floorTopY}" xmlns="http://www.w3.org/2000/svg"><rect width="100%" height="100%" fill="${look.floor}"/><rect width="100%" height="10" fill="${layout.ink}"/></svg>`)).png().toBuffer(),
      });
    }
    return lookCache.get(look.id);
  };

  const closeupFrame = async (shot, chibiFile, localFrame, wordFrames, look = CLOSEUP_LOOKS[0]) => {
    const { ground, floor } = await lookLayers(look);
    const shotKey = `${shot.id}:${look.id}`;
    if (!shotCache.has(shotKey)) shotCache.set(shotKey, await buildShotPieces(shot.top, wordFrames, placement, layout, look));
    const p = shotCache.get(shotKey);
    const left = Math.round(layout.chibiCenterX + look.shiftX - placement.width / 2);
    const artKey = `${chibiFile}:${look.flip}:${left}`;
    if (!chibiCache.has(artKey)) {
      let art = sharp(path.join(hd.dir, chibiFile));
      if (look.flip) art = art.flop();
      const big = await art.resize(placement.width, placement.height, { kernel: "lanczos3" }).png().toBuffer();
      const l = Math.max(0, -left);
      const w = Math.min(placement.width - l, W - Math.max(0, left));
      const h = Math.min(placement.height, H - placement.top);
      chibiCache.set(artKey, await sharp(big).extract({ left: l, top: 0, width: w, height: h }).png().toBuffer());
    }
    // On twos: the stickers only change on even frames, so one drawing serves two frames.
    const drawn = localFrame - (localFrame % POP.hold);
    const key = `${shotKey}:${drawn}`;
    if (!drawingCache.has(key)) {
      const behind = []; // under chibi
      const layers = []; // over chibi
      const shapeS = popScale(drawn - p.shape.at, [0.5, 1.1, 1]);
      const shape = await placed(p.shape, shapeS, shapeS, 0, layout);
      if (shape) behind.push(shape);
      if (p.badge) {
        const s2 = popScale(drawn - p.badge.at);
        const b2 = await placed(p.badge, s2, s2, 0, layout);
        if (b2) layers.push(b2);
      }
      if (p.bar) {
        const barS = popScale(drawn - p.bar.at, POP.barWidths);
        const bar = await placed(p.bar, barS, barS ? 1 : 0, look.sticker.tilt, layout);
        if (bar) layers.push(bar);
      }
      for (const w of p.words) {
        const s2 = popScale(drawn - w.at);
        // Words on a bar sit on the tilted sticker; chips tilt on their own.
        const c2 = p.bar ? turn(w.cx, w.cy, p.stickerCentre.x, p.stickerCentre.y, w.tilt) : { x: w.cx, y: w.cy };
        const piece = await placed({ ...w, cx: c2.x, cy: c2.y }, s2, s2, w.tilt, layout);
        if (piece) layers.push(piece);
      }
      drawingCache.set(key, { behind, layers });
      if (drawingCache.size > 64) drawingCache.delete(drawingCache.keys().next().value);
    }
    return sharp(ground)
      .composite([
        ...drawingCache.get(key).behind,
        { input: chibiCache.get(artKey), left: Math.max(0, left), top: placement.top },
        { input: floor, left: 0, top: layout.floorTopY },
        ...drawingCache.get(key).layers,
      ])
      .png()
      .toBuffer();
  };
  return { closeupFrame, placement, box };
}
