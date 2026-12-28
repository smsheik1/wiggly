// The big headline on the opening shot: a solid band across the bottom of the photo slot, there from the very first
// frame, so someone scrolling with the sound off knows what the story is before Shaz says a word.
import sharp from "./sharp.mjs";
import { escapeXml, getGroboldBase64 } from "./captions.mjs";

export const HEADLINE_BAND = Object.freeze({
  height: 250, background: "#FFE600", ink: "#111111", sidePadding: 44, topPadding: 24, lineGap: 18, maxLetterHeight: 94,
});
export const MAX_HEADLINE_LENGTH = 34; // two lines a phone can read at a glance

/** Splits a headline into two lines of about the same length (one line when it is a single word). */
export function headlineLines(text) {
  const words = String(text).trim().toUpperCase().split(/\s+/);
  if (words.length < 2) return words;
  const splits = words.slice(1).map((_, i) => [words.slice(0, i + 1).join(" "), words.slice(i + 1).join(" ")]);
  return splits.reduce((best, s) => (Math.max(...s.map((l) => l.length)) < Math.max(...best.map((l) => l.length)) ? s : best));
}

async function drawLine(text, color) {
  const font = getGroboldBase64();
  if (!font) throw new Error("the headline font assets/fonts/GROBOLD.ttf is missing");
  const size = 160;
  const svg = `<svg width="${text.length * size + size}" height="${size * 2}" xmlns="http://www.w3.org/2000/svg">
    <style>@font-face { font-family: 'Grobold'; src: url(data:font/truetype;charset=utf-8;base64,${font}) format('truetype'); }</style>
    <text x="${size / 2}" y="${size * 1.4}" font-family="'Grobold', Impact, 'Arial Black', sans-serif" font-size="${size}" fill="${color}">${escapeXml(text)}</text>
  </svg>`;
  return sharp(Buffer.from(svg)).trim().png().toBuffer({ resolveWithObject: true });
}

/** The band as a PNG, `width` wide and HEADLINE_BAND.height tall, with the lines as big as they fit. */
export async function renderHeadlineBand({ text, width, band = HEADLINE_BAND }) {
  const lines = headlineLines(text);
  const drawn = await Promise.all(lines.map((line) => drawLine(line, band.ink)));
  const room = (band.height - band.topPadding * 2 - band.lineGap * (lines.length - 1)) / lines.length;
  // One scale for every line, so the letters are the same size.
  const scale = Math.min(...drawn.map(({ info }) => Math.min((width - band.sidePadding * 2) / info.width, Math.min(room, band.maxLetterHeight) / info.height)));
  const sized = await Promise.all(drawn.map(({ data, info }) => sharp(data).resize(Math.round(info.width * scale), Math.round(info.height * scale), { fit: "fill" })
    .png().toBuffer({ resolveWithObject: true })));
  const blockHeight = sized.reduce((sum, { info }) => sum + info.height, 0) + band.lineGap * (lines.length - 1);
  let top = Math.round((band.height - blockHeight) / 2);
  const layers = sized.map(({ data, info }) => {
    const layer = { input: data, left: Math.round((width - info.width) / 2), top };
    top += info.height + band.lineGap;
    return layer;
  });
  return sharp({ create: { width, height: band.height, channels: 4, background: band.background } }).composite(layers).png().toBuffer();
}
