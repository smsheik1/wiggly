const CHERRY_SYMBOLS = new Set("ABCDEFGHIJKX".split(""));

// Talking set (limited-animation style): 1 rest, 5 small open, 2 wide open, 4 teeth.
// - D/T/K and CH/SH ride the small open mouth: drawing them as the toothy grin made Shaz talk through a
//   clenched smile about half the time.
// - The rig's "o" (drawing 3) is a tiny surprised oval drawn off to one side; every OH/OO read as a gasp
//   and made the mouth jump. Rounded sounds use the small open mouth instead.
// - The toothy grin is kept only for sounds that really show teeth (EE, F/V). (2026-12-04)
const SHAZ_FIVE_MOUTH_V1 = Object.freeze({
  A: "1", // closed: M/B/P
  B: "5", // D/K/T
  C: "5", // EH
  D: "2", // wide open: AH
  E: "5", // OH
  F: "5", // W/OO
  G: "4", // teeth: F/V
  H: "5", // L
  I: "4", // teeth: EE
  J: "5", // CH/J/SH
  K: "5", // R
  X: "1", // rest
});

function parseCherryTsv(text, { fps = 24, totalFrames }) {
  if (!Number.isInteger(fps) || fps < 1 || fps > 120) {
    throw new Error("lipSync fps must be an integer from 1 to 120");
  }
  if (!Number.isInteger(totalFrames) || totalFrames < 1) {
    throw new Error("lipSync totalFrames must be a positive integer");
  }
  if (typeof text !== "string" || text.trim().length === 0) {
    throw new Error("Cherry cue file is empty");
  }
  const cues = [];
  for (const [index, sourceLine] of text.split(/\r?\n/).entries()) {
    const line = sourceLine.trim();
    if (!line) continue;
    const match = line.match(/^([0-9]+(?:\.[0-9]+)?)\s+([A-KX])$/);
    if (!match) throw new Error(`invalid Cherry cue at line ${index + 1}`);
    const timeSeconds = Number(match[1]);
    const symbol = match[2];
    if (!Number.isFinite(timeSeconds) || timeSeconds < 0) {
      throw new Error(`invalid Cherry timestamp at line ${index + 1}`);
    }
    if (!CHERRY_SYMBOLS.has(symbol)) {
      throw new Error(`unsupported Cherry symbol ${symbol} at line ${index + 1}`);
    }
    if (cues.length > 0 && timeSeconds <= cues.at(-1).timeSeconds) {
      throw new Error(`Cherry timestamps must increase at line ${index + 1}`);
    }
    cues.push({ timeSeconds, symbol, mouthDrawing: SHAZ_FIVE_MOUTH_V1[symbol] });
  }
  if (cues.length === 0 || cues[0].timeSeconds !== 0) {
    throw new Error("Cherry cues must begin at 0.000 seconds");
  }
  const durationSeconds = totalFrames / fps;
  // Cherry may emit a terminal cue exactly on the rounded output boundary.
  // That cue owns no rendered frame, so it is valid; anything later is not.
  if (cues.at(-1).timeSeconds > durationSeconds + 1e-9) {
    throw new Error("Cherry cues extend beyond the output duration");
  }

  // ─── PRO ANIMATION RULES (Cherry Lipsync Studio) ───────────────────────────
  // Rule 0: Anticipation (1 frame early). Measured against voice loudness, Cherry's raw cues run ~1 frame
  // late; 2 frames early overshot. (2026-12-04)
  const anticipationOffset = 1 / fps;
  const rawSymbols = [];

  for (let frame = 0; frame < totalFrames; frame += 1) {
    const timeSeconds = frame / fps;
    const futureTs = timeSeconds + anticipationOffset;
    let shape = "X";
    for (const cue of cues) {
      if (cue.timeSeconds <= futureTs + 1e-9) {
        shape = cue.symbol;
      } else {
        break;
      }
    }
    rawSymbols.push(shape);
  }

  const processedSymbols = [...rawSymbols];

  // Rule 2: Minimum Hold (no talking shape shorter than 2 frames)
  const minHoldFrames = 2;
  let i = 0;
  while (i < totalFrames) {
    const current = processedSymbols[i];
    const start = i;
    while (i < totalFrames && processedSymbols[i] === current) i += 1;
    const length = i - start;
    if (length < minHoldFrames && start > 0 && current !== "X" && current !== "A") {
      const prevShape = processedSymbols[start - 1];
      for (let j = start; j < i; j += 1) {
        processedSymbols[j] = prevShape;
      }
    }
  }

  // Rule 3: MBP Pop (Ensure bilabials A/M/B/P hold cleanly for 2 frames)
  const mbpPopFrames = 2;
  i = 0;
  while (i < totalFrames) {
    if (processedSymbols[i] === "A") {
      const startA = i;
      while (i < totalFrames && processedSymbols[i] === "A") i += 1;
      if (i - startA < mbpPopFrames) {
        const endA = Math.min(totalFrames, startA + mbpPopFrames);
        for (let j = startA; j < endA; j += 1) {
          processedSymbols[j] = "A";
        }
        i = startA + mbpPopFrames;
      }
    } else {
      i += 1;
    }
  }

  // No "tail hold" and no gap filling: the old tail-hold loop re-triggered on its own output and held the
  // mouth open through every pause, and gap filling hid real pauses. Together they dropped mouth/voice sync
  // from 0.41 to 0.02 (correlation of mouth-open with voice loudness, 2026-12-04 run). The mouth now closes
  // when Shaz stops talking.

  const frameSymbols = processedSymbols;
  const frameDrawings = frameSymbols.map((sym) => SHAZ_FIVE_MOUTH_V1[sym] ?? SHAZ_FIVE_MOUTH_V1.X);

  // End every reusable block on the canonical resting mouth. This changes only
  // the final video frame and prevents an open-mouth freeze at the cut.
  frameDrawings[totalFrames - 1] = SHAZ_FIVE_MOUTH_V1.X;
  frameSymbols[totalFrames - 1] = "X";

  const histogram = {};
  for (const drawing of frameDrawings) histogram[drawing] = (histogram[drawing] ?? 0) + 1;
  return {
    cues,
    frameDrawings,
    frameSymbols,
    histogram,
    mappingId: "shaz-five-mouth-v1",
    mapping: SHAZ_FIVE_MOUTH_V1,
    forcedFinalRestFrame: true,
  };
}

// Mouth drawing center in Mouth-P local field units (-2115, +239 model units / fieldGrid, invertY).
// Scaling Mouth-P without pinning this pivot pulls the mouth off Shaz's face toward (0, 0).
const SHAZ_MOUTH_PIVOT = Object.freeze({ x: -10.152, y: -1.530, z: 0 });

/**
 * Simple v1 mouth-bounce track (audited from 26 Ep05 artist Mouth-P pulses):
 * - 21/26 artist pulses are 2-frame same-direction squashes on closed/transition mouths.
 * - Keeps position/rotation locked; only pulses scale around SHAZ_MOUTH_PIVOT.
 * - Closed/transition ("1", "7") -> [0.92, 0.85]; stressed open/teeth ("2", "4", "8") -> [1.0, 1.06].
 * - Enforces >= cooldownFrames (default 9) between pulse starts.
 */
function buildMouthBounceTrack(frameDrawings, { cooldownFrames = 9 } = {}) {
  const track = new Array(frameDrawings.length).fill(null);
  let lastBounceFrame = -Infinity;
  let prev = null;
  for (let i = 0; i < frameDrawings.length; i += 1) {
    const dwg = String(frameDrawings[i] ?? "");
    const changed = i > 0 && dwg !== prev;
    if (changed && i - lastBounceFrame >= cooldownFrames) {
      let scale = null;
      if (dwg === "1" || dwg === "7") scale = [0.92, 0.85];
      else if (dwg === "2" || dwg === "4" || dwg === "8") scale = [1.0, 1.06];
      if (scale) {
        track[i] = scale;
        if (i + 1 < frameDrawings.length) track[i + 1] = scale;
        lastBounceFrame = i;
      }
    }
    prev = dwg;
  }
  return track;
}

/** Wraps a pose runtime so Mouth-P pulses around SHAZ_MOUTH_PIVOT without moving X/Y or rotation. */
function withMouthBounce(runtime, scale) {
  if (!scale || (scale[0] === 1 && scale[1] === 1)) return runtime;
  return {
    ...runtime,
    recipeSha256: `${runtime.recipeSha256}+mb:${scale[0]}x${scale[1]}`,
    sampleNodeAtFrame(node, columns, frame) {
      const sampled = runtime.sampleNodeAtFrame(node, columns, frame);
      if (node.name !== "Mouth-P" || !sampled?.attrs) return sampled;
      return {
        ...sampled,
        attrs: {
          ...sampled.attrs,
          pivot: SHAZ_MOUTH_PIVOT,
          scale: {
            ...(sampled.attrs.scale ?? {}),
            separate: true,
            x: scale[0],
            y: scale[1],
            xy: 1,
            z: 1,
          },
        },
      };
    },
  };
}

export {
  CHERRY_SYMBOLS,
  SHAZ_FIVE_MOUTH_V1,
  SHAZ_MOUTH_PIVOT,
  buildMouthBounceTrack,
  parseCherryTsv,
  withMouthBounce,
};
