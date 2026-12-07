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
  background: "#F4EFD6",
  ink: "#16130F",
  badgeY: 150, // centre of the badge
  headlineY: 250, // top of the headline sticker
  headlineFontSize: 92,
  headlineMaxLineChars: 14,
  captionTopY: 560,
  chibiTopY: 760,
  chibiWidth: 960, // the chibi art (about 330px wide) drawn about 3x
  chibiCenterX: 540,
  floorTopY: 1530,
  floorColor: "#E4DCB8",
  badgeColor: "#9FA03A",
  stickerColor: "#F7CE1B",
  stickerTilt: -2.5,
  blobs: { "warm-red": "#F7CE1B", "cold-blue": "#5B8CFF" },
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
  const lines = [""];
  for (const w of words) {
    const cur = lines.at(-1);
    if (cur && (cur + " " + w).length > maxChars && lines.length < 2) lines.push(w);
    else lines[lines.length - 1] = cur ? `${cur} ${w}` : w;
  }
  return lines;
}

const norm = (w) => String(w).toLowerCase().replace(/['’]s$/, "").replace(/[^a-z0-9%]/g, "");

/**
 * The frame (counted from the start of the shot) each headline word pops in: on the frame Shaz says it
 * when he says it during the shot, otherwise a beat after the word before. Always in reading order.
 * spoken = caption words [{text, startMs}] (numbers already as digits, "8%").
 */
export function headlinePopFrames(headline, spoken, { shotStartFrame, fps, firstAt = POP.badgeAt + POP.hold * 2 }) {
  const words = String(headline).trim().split(/\s+/);
  const heard = spoken.map((w) => ({ key: norm(w.text), frame: Math.round((w.startMs / 1000) * fps) - shotStartFrame }));
  const frames = [];
  let prev = firstAt - POP.wordGap;
  let from = 0;
  for (const word of words) {
    const i = heard.findIndex((h, k) => k >= from && h.key === norm(word) && h.frame >= 0);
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

async function textPiece(text, size, fill, face) {
  const w = Math.ceil(text.length * size * 0.9 + size);
  const h = Math.ceil(size * 1.6);
  const svg = `<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg"><style>${face} .t { font-family: 'Grobold', Impact, sans-serif; font-size: ${size}px; fill: ${fill}; }</style><text x="${size * 0.3}" y="${size * 1.15}" class="t">${escapeXml(text)}</text></svg>`;
  return sharp(Buffer.from(svg)).png().trim({ threshold: 1 }).toBuffer({ resolveWithObject: true });
}

/** Static pieces of one shot's close-up: the elements, each with its centre and pop time. */
async function buildShotPieces(top, wordFrames, placement, layout) {
  const { width: W } = layout;
  const face = fontFace();
  const card = top.card;
  const words = String(card.headline).trim().split(/\s+/);
  const lines = headlineLines(card.headline, layout.headlineMaxLineChars);
  const lineH = layout.headlineFontSize * 1.12;
  const space = layout.headlineFontSize * 0.3;

  // Headline words, laid out line by line, centred.
  const wordPieces = [];
  let wi = 0;
  const pieces = await Promise.all(words.map((w) => textPiece(w, layout.headlineFontSize, layout.ink, face)));
  let widest = 0;
  lines.forEach((line, li) => {
    const n = line.split(" ").length;
    const row = pieces.slice(wi, wi + n);
    const rowW = row.reduce((s, p) => s + p.info.width, 0) + space * (n - 1);
    widest = Math.max(widest, rowW);
    let x = (W - rowW) / 2;
    row.forEach((p, k) => {
      wordPieces.push({ img: p.data, w: p.info.width, h: p.info.height, cx: x + p.info.width / 2, cy: layout.headlineY + 22 + lineH * (li + 0.5), at: wordFrames[wi + k] });
      x += p.info.width + space;
    });
    wi += n;
  });

  const barW = Math.min(W - 60, Math.round(widest + 90));
  const barH = Math.round(lines.length * lineH + 44);
  const bar = await sharp(Buffer.from(`<svg width="${barW}" height="${barH}" xmlns="http://www.w3.org/2000/svg"><rect width="${barW}" height="${barH}" rx="18" fill="${layout.stickerColor}"/></svg>`)).png().toBuffer();

  const blobColor = layout.blobs[card.theme] ?? layout.blobs["warm-red"];
  const blobW = 1000; const blobH = 1000;
  const blob = await sharp(Buffer.from(`<svg width="${blobW}" height="${blobH}" xmlns="http://www.w3.org/2000/svg"><path d="M 500 80 C 830 30 1000 340 950 640 C 910 920 680 1020 440 980 C 140 930 0 700 50 380 C 90 120 270 110 500 80 Z" fill="${blobColor}"/></svg>`)).png().toBuffer();

  let badge = null;
  if (card.badge) {
    const t = await textPiece(card.badge.toUpperCase(), 40, "#fff", face);
    const bw = t.info.width + 70; const bh = 64;
    badge = await sharp({ create: { width: bw, height: bh, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
      .composite([
        { input: Buffer.from(`<svg width="${bw}" height="${bh}" xmlns="http://www.w3.org/2000/svg"><rect width="${bw}" height="${bh}" rx="12" fill="${layout.badgeColor}"/></svg>`) },
        { input: t.data, left: 35, top: Math.round((bh - t.info.height) / 2) },
      ]).png().toBuffer();
    badge = { img: badge, w: bw, h: bh };
  }

  const firstWord = Math.min(...wordFrames);
  return {
    blob: { img: blob, w: blobW, h: blobH, cx: layout.chibiCenterX, cy: placement.top + placement.height * 0.42, at: 0 },
    badge: badge && { ...badge, cx: W / 2, cy: layout.badgeY, at: POP.badgeAt },
    bar: { img: bar, w: barW, h: barH, cx: W / 2, cy: layout.headlineY + barH / 2, at: firstWord - POP.hold },
    words: wordPieces,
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
 * The chibi art is drawn small (about 350px wide, same in the artist's source file), so the close-up
 * blows it up ~2.7x. Cartoon art (flat colour, thick ink) survives that well if we sharpen the colour
 * and harden the soft alpha edge the resize leaves, instead of showing a blurry halo.
 */
export const CHIBI_SHARPEN = Object.freeze({ sigma: 1.6, m1: 1.5, m2: 3, alphaLow: 90, alphaHigh: 165 });
export async function sharpenUpscaled(png, opts = CHIBI_SHARPEN) {
  const sharpened = await sharp(png).sharpen({ sigma: opts.sigma, m1: opts.m1, m2: opts.m2 }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { data, info } = sharpened;
  const span = opts.alphaHigh - opts.alphaLow;
  for (let i = 3; i < data.length; i += 4) {
    const v = data[i];
    data[i] = v <= opts.alphaLow ? 0 : v >= opts.alphaHigh ? 255 : Math.round(((v - opts.alphaLow) / span) * 255);
  }
  return sharp(data, { raw: info }).png().toBuffer();
}

/** Rotates point (x, y) about (ox, oy) by deg degrees. */
function turn(x, y, ox, oy, deg) {
  const a = (deg * Math.PI) / 180;
  return { x: ox + (x - ox) * Math.cos(a) - (y - oy) * Math.sin(a), y: oy + (x - ox) * Math.sin(a) + (y - oy) * Math.cos(a) };
}

/**
 * Prepares the close-up painter. Returns closeupFrame(shot, chibiFile, localFrame, wordFrames) -> 1080x1920 PNG
 * without captions (the story renderer adds captions at layout.captionTopY, the same as other shots).
 * wordFrames = headlinePopFrames(...) for the shot.
 */
export async function prepareChibiCloseup({ root, layout = CHIBI_CLOSEUP }) {
  const chibiDir = path.join(root, "assets", "chibi");
  const box = await chibiArtBox(chibiDir);
  const placement = chibiCloseupPlacement(box, layout);
  if (placement.top + placement.height < layout.floorTopY) {
    throw new Error(`chibi close-up: the art ends at y=${placement.top + placement.height}, above the floor (y=${layout.floorTopY}); his cut-off chest would show`);
  }
  const { width: W, height: H } = layout;
  const ground = await sharp(Buffer.from(`<svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg"><rect width="${W}" height="${H}" fill="${layout.background}"/></svg>`)).png().toBuffer();
  const floor = await sharp(Buffer.from(`<svg width="${W}" height="${H - layout.floorTopY}" xmlns="http://www.w3.org/2000/svg"><rect width="100%" height="100%" fill="${layout.floorColor}"/><rect width="100%" height="10" fill="${layout.ink}"/></svg>`)).png().toBuffer();
  const shotCache = new Map();
  const chibiCache = new Map();
  const drawingCache = new Map();

  const closeupFrame = async (shot, chibiFile, localFrame, wordFrames) => {
    if (!shotCache.has(shot.id)) shotCache.set(shot.id, await buildShotPieces(shot.top, wordFrames, placement, layout));
    const p = shotCache.get(shot.id);
    if (!chibiCache.has(chibiFile)) {
      const art = await sharpenUpscaled(await sharp(path.join(chibiDir, chibiFile))
        .extract({ left: box.left, top: box.top, width: box.width, height: box.height })
        .resize(placement.width, placement.height, { kernel: "lanczos3" })
        .png()
        .toBuffer());
      const l = Math.max(0, -placement.left);
      const w = Math.min(placement.width - l, W - Math.max(0, placement.left));
      const h = Math.min(placement.height, H - placement.top);
      chibiCache.set(chibiFile, await sharp(art).extract({ left: l, top: 0, width: w, height: h }).png().toBuffer());
    }
    // On twos: the stickers only change on even frames, so one drawing serves two frames.
    const drawn = localFrame - (localFrame % POP.hold);
    const key = `${shot.id}:${drawn}`;
    if (!drawingCache.has(key)) {
      const tilt = layout.stickerTilt;
      const barCentre = { x: p.bar.cx, y: p.bar.cy };
      const behind = []; // under chibi
      const layers = []; // over chibi
      const blobS = popScale(drawn - p.blob.at, [0.5, 1.1, 1]);
      const blob = await placed(p.blob, blobS, blobS, 0, layout);
      if (blob) behind.push(blob);
      if (p.badge) {
        const s = popScale(drawn - p.badge.at);
        const b = await placed(p.badge, s, s, 0, layout);
        if (b) layers.push(b);
      }
      const barS = popScale(drawn - p.bar.at, POP.barWidths);
      const bar = await placed(p.bar, barS, barS ? 1 : 0, tilt, layout);
      if (bar) layers.push(bar);
      for (const w of p.words) {
        const s = popScale(drawn - w.at);
        const c = turn(w.cx, w.cy, barCentre.x, barCentre.y, tilt); // words sit on the tilted sticker
        const piece = await placed({ ...w, cx: c.x, cy: c.y }, s, s, tilt, layout);
        if (piece) layers.push(piece);
      }
      drawingCache.set(key, { behind, layers });
      if (drawingCache.size > 64) drawingCache.delete(drawingCache.keys().next().value);
    }
    return sharp(ground)
      .composite([
        ...drawingCache.get(key).behind,
        { input: chibiCache.get(chibiFile), left: Math.max(0, placement.left), top: placement.top },
        { input: floor, left: 0, top: layout.floorTopY },
        ...drawingCache.get(key).layers,
      ])
      .png()
      .toBuffer();
  };
  return { closeupFrame, placement, box };
}
