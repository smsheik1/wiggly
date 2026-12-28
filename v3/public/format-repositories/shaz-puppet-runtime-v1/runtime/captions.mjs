// Word-by-word captions shared by every vertical video (layout B story video and the old letterbox).
import fsSync from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "./sharp.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const groboldFontPath = path.resolve(__dirname, "../assets/fonts/GROBOLD.ttf");

let cachedFontBase64 = null;
export function getGroboldBase64() {
  if (!cachedFontBase64 && fsSync.existsSync(groboldFontPath)) {
    cachedFontBase64 = fsSync.readFileSync(groboldFontPath).toString("base64");
  }
  return cachedFontBase64 || "";
}

export function escapeXml(unsafe) {
  return String(unsafe).replace(/[<>&'"]/g, (c) => {
    switch (c) {
      case "<": return "&lt;";
      case ">": return "&gt;";
      case "&": return "&amp;";
      case "'": return "&apos;";
      case "\"": return "&quot;";
    }
  });
}

/**
 * Dynamically groups transcript words into high-energy subtitle cues (1 to 3 words each).
 * Respects sentence punctuation, natural pauses (>250ms), and punchline cadence.
 */
export function groupWordsIntoCues(words) {
  if (!Array.isArray(words) || words.length === 0) return [];
  const cues = [];
  let currentChunk = [];

  for (let i = 0; i < words.length; i += 1) {
    const word = words[i];
    currentChunk.push(word);

    const text = (word.text || word.word || "").trim();
    const hasPunctuation = /[.,!?;:]["'”’)\]]*$/.test(text); // also when a quote closes right after it: `better."`
    const nextWord = words[i + 1];
    const hasPause = nextWord ? nextWord.startMs - word.endMs > 250 : true;

    if (currentChunk.length >= 3 || hasPunctuation || hasPause || !nextWord) {
      const startMs = currentChunk[0].startMs;
      const endMs = currentChunk[currentChunk.length - 1].endMs;
      cues.push({
        startMs,
        endMs: Math.max(endMs, startMs + 400),
        words: currentChunk,
      });
      currentChunk = [];
    }
  }
  return cues;
}

/**
 * Renders a dynamic subtitle overlay frame for a given phrase with active word pop.
 */
export async function renderSubtitlePhrase({
  phraseWords,
  activeWordIndex = -1,
  activeColor = "#FFE600",
  width = 1080,
  height = 200,
}) {
  const fontBase64 = getGroboldBase64();
  const fontFaceStyle = fontBase64
    ? `@font-face { font-family: 'Grobold'; src: url(data:font/truetype;charset=utf-8;base64,${fontBase64}) format('truetype'); font-weight: normal; font-style: normal; }`
    : "";
  const fontFamily = fontBase64 ? "'Grobold', Impact, 'Arial Black', sans-serif" : "Impact, 'Arial Black', sans-serif";

  // Render words in a line with active word highlighted and bold stroke pop
  const tspans = phraseWords.map((item, idx) => {
    const wordStr = (item.text || item.word || "").trim();
    const isActive = idx === activeWordIndex;
    const color = isActive ? activeColor : "#FFFFFF";
    const strokeWidth = isActive ? "14" : "10";
    const dx = idx > 0 ? 'dx="26"' : "";
    const spacer = idx < phraseWords.length - 1 ? "&#160;" : "";
    return `<tspan fill="${color}" stroke="#000000" stroke-width="${strokeWidth}" stroke-linejoin="round" ${dx}>${escapeXml(wordStr.toUpperCase())}${spacer}</tspan>`;
  }).join("");

  const tspansFill = phraseWords.map((item, idx) => {
    const wordStr = (item.text || item.word || "").trim();
    const isActive = idx === activeWordIndex;
    const color = isActive ? activeColor : "#FFFFFF";
    const dx = idx > 0 ? 'dx="26"' : "";
    const spacer = idx < phraseWords.length - 1 ? "&#160;" : "";
    return `<tspan fill="${color}" ${dx}>${escapeXml(wordStr.toUpperCase())}${spacer}</tspan>`;
  }).join("");

  const svg = `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
    <style>
      ${fontFaceStyle}
      .sub-text { font-family: ${fontFamily}; font-size: 54px; font-weight: 900; text-anchor: middle; }
    </style>
    <rect width="100%" height="100%" fill="transparent" />
    <g transform="translate(${Math.round(width / 2)}, 100)">
      <text class="sub-text" xml:space="preserve">${tspans}</text>
      <text class="sub-text" xml:space="preserve">${tspansFill}</text>
    </g>
  </svg>`;

  return sharp(Buffer.from(svg)).png().toBuffer();
}
