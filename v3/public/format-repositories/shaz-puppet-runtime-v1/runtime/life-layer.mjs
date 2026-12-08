// Life layer: small always-on movement on top of whatever pose is playing, so Shaz is
// never frozen (2026-12-07: his body moved only 25% of the time). Driven by his own voice:
// - head nods on stressed words (the loudest word starts), and a slow head tilt that changes each phrase;
// - eyebrows lift on the most stressed words;
// - back hair trails the head (follow-through);
// - blinks every few seconds and at phrase ends.
// It only touches head, eyebrows, back hair and eyes; never Shaz_Master-P (rule 11). Offsets stay well inside
// the range the artist's approved gestures already use (head tilt up to 32 degrees; here at most ~4).
import { execFileSync } from "node:child_process";

import { applyControlState, controlStateForNode } from "./pose-recipe.mjs";

const FPS = 24;
const HEAD = "Head_Movement-P";
const BROWS = "Eyebrows";
const HAIR = "Back_Hair-P";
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

// Attack/release bump: 0 -> 1 over `up` frames, back to 0 over `down` frames.
function bump(d, up, down) {
  if (d < 0 || d >= up + down) return 0;
  const s = (t) => t * t * (3 - 2 * t);
  return d < up ? s((d + 1) / up) : s(1 - (d - up + 1) / down);
}

/**
 * Builds the per-frame life track: { head: {rot, y}, brows: y, hair: rot, blink: bool } per frame.
 * words: [{startMs, endMs, word}], loudness: per-frame 0-1.
 */
export function buildLifeTrack({ words, loudness, totalFrames, seed = 7 }) {
  const rand = seeded(seed);
  const wordFrames = words.map((w) => ({
    start: Math.round((w.startMs / 1000) * FPS),
    end: Math.round((w.endMs / 1000) * FPS),
    text: w.word ?? w.text ?? "",
  }));
  // Stress = loudness over the first frames of each word.
  for (const w of wordFrames) {
    const span = loudness.slice(w.start, Math.min(w.end, w.start + 6));
    w.stress = span.length ? Math.max(...span) : 0;
  }
  const sorted = [...wordFrames].map((w) => w.stress).sort((a, b) => a - b);
  const q = (p) => sorted[Math.floor(p * (sorted.length - 1))] ?? 1;
  const nodAt = q(0.7);
  const browAt = q(0.9);
  const phraseEnds = wordFrames.filter((w) => /[.!?,]$/.test(w.text)).map((w) => w.end);

  const nods = [];
  let lastNod = -999;
  for (const w of wordFrames) {
    if (w.stress >= nodAt && w.start - lastNod >= 12) {
      nods.push({ at: w.start - 1, size: 0.6 + 0.4 * Math.min(1, (w.stress - nodAt) / Math.max(1e-6, 1 - nodAt)), brow: w.stress >= browAt });
      lastNod = w.start;
    }
  }

  // Head tilt target changes at each phrase end; eased between.
  const tiltKeys = [{ at: 0, tilt: 0 }];
  for (const end of phraseEnds) tiltKeys.push({ at: end, tilt: (rand() * 2 - 1) * 3 });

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

  const track = [];
  for (let f = 0; f < totalFrames; f += 1) {
    let nod = 0;
    let brow = 0;
    for (const n of nods) {
      const b = bump(f - n.at, 3, 7) * n.size;
      nod = Math.max(nod, b);
      if (n.brow) brow = Math.max(brow, bump(f - n.at, 3, 12));
    }
    // Ease from the previous phrase's tilt to this phrase's tilt over 18 frames.
    const ki = tiltKeys.findLastIndex((k) => k.at <= f);
    const from = ki > 0 ? tiltKeys[ki - 1].tilt : 0;
    const t = Math.min(1, (f - tiltKeys[ki].at) / 18);
    const easedTilt = from + (tiltKeys[ki].tilt - from) * t * t * (3 - 2 * t);
    const breathe = Math.sin((f / FPS) * Math.PI * 2 / 3.4);
    track.push({
      head: { rot: easedTilt + nod * -2.5, y: -0.035 * nod + 0.006 * breathe },
      brows: 0.035 * brow,
      hair: -(easedTilt + nod * -2.5) * 0.6,
      blink: blinkStarts.some((s) => f >= s && f < s + BLINK_FRAMES),
    });
  }
  return track;
}

/** Wraps a pose runtime so it draws with the life offsets for one frame added on top. */
export function withLife(runtime, life) {
  if (!life) return runtime;
  const add = (node, sample) => {
    const name = node.path.split("/").at(-1);
    let dRot = 0;
    let dY = 0;
    if (name === HEAD) { dRot = life.head.rot; dY = life.head.y; } else if (name === BROWS) { dY = life.brows; } else if (name === HAIR) { dRot = life.hair; } else return sample;
    const state = controlStateForNode(sample);
    return applyControlState(sample, { ...state, rotation: state.rotation + dRot, position: [state.position[0], state.position[1] + dY, state.position[2]] });
  };
  return {
    ...runtime,
    recipeSha256: `${runtime.recipeSha256}+life`,
    sampleNodeAtFrame(node, columns, frame) {
      return add(node, runtime.sampleNodeAtFrame(node, columns, frame));
    },
    resolveDrawing(node, frame) {
      const d = runtime.resolveDrawing(node, frame);
      if (!life.blink || !d) return d;
      const name = node.path.split("/").at(-1);
      if (name === "Left_Pupil" || name === "Right_Pupil") return null;
      if (name === "Left_Eye" || name === "Right_Eye") return { ...d, drawing: "5", file: d.file.replace(/-\d+\.tvg$/, "-5.tvg") };
      return d;
    },
  };
}

export function lifeKey(life) {
  if (!life) return "";
  return `|L${life.head.rot.toFixed(2)},${life.head.y.toFixed(3)},${life.brows.toFixed(3)},${life.hair.toFixed(2)},${life.blink ? 1 : 0}`;
}
