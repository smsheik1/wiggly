// Life layer: natural eye blinks on top of whatever pose is playing. Head nods, tilts, vertical head
// offsets and back-hair counter-rotation were removed (2026-12-09: moving Head_Movement-P without moving
// the body/arms caused a bobblehead look and clipped his jaw on think). Blinks only touch pupils and eyes,
// never Shaz_Master-P (rule 11) and never sampleNodeAtFrame.
import { execFileSync } from "node:child_process";

const FPS = 24;
const BLINK_FRAMES = 3;

/** Per-frame loudness (0-1) of a voice file at 24 fps. */
export function voiceLoudness(audioPath, totalFrames) {
  const raw = execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-i", audioPath, "-ac", "1", "-ar", "24000", "-f", "f32le", "pipe:1"], { maxBuffer: 1 << 28 });
  const samples = new Float32Array(raw.buffer, raw.byteOffset, Math.floor(raw.byteLength / 4));
  const per = 1000;
  const rms = Array.from({ length: totalFrames }, (_, f) => {
    let s = 0;
    const a = f * per;
    const b = Math.min(samples.length, a + per);
    for (let i = a; i < b; i += 1) s += samples[i] * samples[i];
    return b > a ? Math.sqrt(s / (b - a)) : 0;
  });
  const peak = Math.max(...rms, 1e-6);
  return rms.map((r) => r / peak);
}

// Small deterministic pseudo-random numbers so a run always renders the same.
function seeded(seed) {
  let x = seed >>> 0 || 1;
  return () => {
    x ^= x << 13; x >>>= 0; x ^= x >> 17; x ^= x << 5; x >>>= 0;
    return x / 4294967296;
  };
}

/**
 * Builds the per-frame life track: natural blinks only (zero head/brow/hair offsets).
 * words: [{startMs, endMs, word/text}].
 */
export function buildLifeTrack({ words = [], totalFrames, seed = 7 }) {
  const rand = seeded(seed);
  const phraseEnds = words
    .filter((w) => /[.!?,]$/.test(w.word ?? w.text ?? ""))
    .map((w) => Math.round((w.endMs / 1000) * FPS));

  // Blinks: every 2.5-5s, plus soon after phrase ends; never closer than 1.5s.
  const blinkStarts = [];
  let next = Math.round(FPS * (1 + rand() * 2));
  for (let f = 0; f < totalFrames; f += 1) {
    const afterPhrase = phraseEnds.some((e) => f === e + 2);
    if ((f >= next || afterPhrase) && (blinkStarts.at(-1) ?? -999) <= f - 36) {
      blinkStarts.push(f);
      next = f + Math.round(FPS * (2.5 + rand() * 2.5));
    }
  }

  return Array.from({ length: totalFrames }, (_, f) => ({
    head: { rot: 0, y: 0 },
    brows: 0,
    hair: 0,
    blink: blinkStarts.some((s) => f >= s && f < s + BLINK_FRAMES),
  }));
}

/** Wraps a pose runtime so it swaps eyes for natural blinks without modifying any peg transforms. */
export function withLife(runtime, life) {
  if (!life || !life.blink) return runtime;
  return {
    ...runtime,
    recipeSha256: `${runtime.recipeSha256}+blink`,
    resolveDrawing(node, frame) {
      const d = runtime.resolveDrawing(node, frame);
      if (!d) return d;
      const name = node.path.split("/").at(-1);
      if (name === "Left_Pupil" || name === "Right_Pupil") return null;
      if (name === "Left_Eye" || name === "Right_Eye") return { ...d, drawing: "5", file: d.file.replace(/-\d+\.tvg$/, "-5.tvg") };
      return d;
    },
  };
}

export function lifeKey(life) {
  return life?.blink ? "|blink" : "";
}
