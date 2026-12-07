// The chibi close-up: a "different angle" cut. When a story shot has chibi Shaz (a card shot), the whole
// 1080x1920 frame becomes a close-up of him on a cream, sticker-style background, with the card's headline
// as a big highlighted sticker. Passive: the director's plan picks the shot; this only paints it.
//
// Layout, top to bottom: badge + headline sticker, captions, chibi (on a colour blob), a floor band that
// hides where the chibi art is cut off. Chibi's face stays clear of the YouTube Shorts overlays
// (channel name from y ~1340 down, like/comment column at x > ~930).
import fsSync from "node:fs";
import path from "node:path";

import sharp from "./sharp.mjs";
import { escapeXml, getGroboldBase64 } from "./captions.mjs";

export const CHIBI_CLOSEUP = Object.freeze({
  width: 1080,
  height: 1920,
  background: "#F4EFD6",
  ink: "#16130F",
  badgeY: 150,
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
  blobs: { "warm-red": "#F7CE1B", "cold-blue": "#5B8CFF" },
});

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

function backgroundSvg({ card }, placement, layout) {
  const { width: W, height: H } = layout;
  const font = getGroboldBase64();
  const face = font ? `@font-face { font-family: 'Grobold'; src: url(data:font/truetype;base64,${font}) format('truetype'); }` : "";
  const blob = layout.blobs[card.theme] ?? layout.blobs["warm-red"];
  const cx = layout.chibiCenterX;
  const cy = placement.top + placement.height * 0.45;
  const lines = headlineLines(card.headline, layout.headlineMaxLineChars);
  const lineH = layout.headlineFontSize * 1.12;
  const stickerH = lines.length * lineH + 44;
  const longest = Math.max(...lines.map((l) => l.length));
  const stickerW = Math.min(W - 80, longest * layout.headlineFontSize * 0.62 + 90);
  const headline = lines.map((l, i) => `<text x="${W / 2}" y="${layout.headlineY + 22 + lineH * (i + 0.8)}" class="h">${escapeXml(l)}</text>`).join("");
  const badge = card.badge
    ? `<rect x="${W / 2 - (card.badge.length * 17 + 40)}" y="${layout.badgeY - 44}" width="${card.badge.length * 34 + 80}" height="64" rx="12" fill="${layout.badgeColor}"/>
       <text x="${W / 2}" y="${layout.badgeY + 2}" class="b">${escapeXml(card.badge.toUpperCase())}</text>`
    : "";
  return `<svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg">
  <style>${face} .h { font-family: 'Grobold', Impact, sans-serif; font-size: ${layout.headlineFontSize}px; fill: ${layout.ink}; text-anchor: middle; }
  .b { font-family: 'Grobold', Impact, sans-serif; font-size: 40px; fill: #fff; text-anchor: middle; }</style>
  <rect width="${W}" height="${H}" fill="${layout.background}"/>
  <path d="M ${cx} ${cy - 420} C ${cx + 330} ${cy - 470} ${cx + 500} ${cy - 160} ${cx + 450} ${cy + 140} C ${cx + 410} ${cy + 420} ${cx + 180} ${cy + 520} ${cx - 60} ${cy + 480} C ${cx - 360} ${cy + 430} ${cx - 500} ${cy + 200} ${cx - 450} ${cy - 120} C ${cx - 410} ${cy - 380} ${cx - 230} ${cy - 390} ${cx} ${cy - 420} Z" fill="${blob}"/>
  <circle cx="120" cy="${layout.captionTopY + 230}" r="30" fill="${layout.badgeColor}"/>
  <circle cx="${W - 110}" cy="${layout.headlineY + stickerH + 60}" r="20" fill="#2E55E8"/>
  <g transform="rotate(-2.5 ${W / 2} ${layout.headlineY + stickerH / 2})">
    <rect x="${(W - stickerW) / 2}" y="${layout.headlineY}" width="${stickerW}" height="${stickerH}" rx="18" fill="#F7CE1B"/>
    ${headline}
  </g>
  ${badge}
</svg>`;
}

/**
 * Prepares the close-up painter. Returns closeupFrame(shot, chibiFile) -> 1080x1920 PNG buffer
 * without captions (the story renderer adds captions at layout.captionTopY, the same as other shots).
 */
export async function prepareChibiCloseup({ root, layout = CHIBI_CLOSEUP }) {
  const chibiDir = path.join(root, "assets", "chibi");
  const box = await chibiArtBox(chibiDir);
  const placement = chibiCloseupPlacement(box, layout);
  if (placement.top + placement.height < layout.floorTopY) {
    throw new Error(`chibi close-up: the art ends at y=${placement.top + placement.height}, above the floor (y=${layout.floorTopY}); his cut-off chest would show`);
  }
  const floor = await sharp(Buffer.from(`<svg width="${layout.width}" height="${layout.height - layout.floorTopY}" xmlns="http://www.w3.org/2000/svg"><rect width="100%" height="100%" fill="${layout.floorColor}"/><rect width="100%" height="10" fill="${layout.ink}"/></svg>`)).png().toBuffer();
  const bgCache = new Map();
  const chibiCache = new Map();
  const closeupFrame = async (shot, chibiFile) => {
    if (!bgCache.has(shot.id)) bgCache.set(shot.id, await sharp(Buffer.from(backgroundSvg(shot.top, placement, layout))).png().toBuffer());
    if (!chibiCache.has(chibiFile)) {
      const art = await sharp(path.join(chibiDir, chibiFile))
        .extract({ left: box.left, top: box.top, width: box.width, height: box.height })
        .resize(placement.width, placement.height, { kernel: "lanczos3" })
        .png()
        .toBuffer();
      const l = Math.max(0, -placement.left);
      const w = Math.min(placement.width - l, layout.width - Math.max(0, placement.left));
      const h = Math.min(placement.height, layout.height - placement.top);
      chibiCache.set(chibiFile, await sharp(art).extract({ left: l, top: 0, width: w, height: h }).png().toBuffer());
    }
    return sharp(bgCache.get(shot.id))
      .composite([
        { input: chibiCache.get(chibiFile), left: Math.max(0, placement.left), top: placement.top },
        { input: floor, left: 0, top: layout.floorTopY },
      ])
      .png()
      .toBuffer();
  };
  return { closeupFrame, placement, box };
}
