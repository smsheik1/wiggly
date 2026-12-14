// Independent facial attitude and eye-gaze acting layer driving existing rig Eyebrows, Eye lids,
// and Pupil drawings/positions without modifying Shaz_Master-P or breaking natural blinks.

export const FACE_EXPRESSIONS = Object.freeze({
  neutral: Object.freeze({
    brow: null,
    eye: null,
    pupil: null,
    browOffset: [0, 0],
    note: "default open expression from the active pose",
  }),
  deadpan: Object.freeze({
    brow: "8",
    eye: "2",
    pupil: "1",
    browOffset: [0, 0.06],
    note: "relaxed flat brows + calm half-lids (RARE punchline only: dry sarcasm, unimpressed)",
  }),
  skeptic: Object.freeze({
    brow: "5",
    eye: "1",
    pupil: "1",
    browOffset: [0, 0.05],
    note: "one brow cocked + clear open eyes (questioning, 'wait really?', squinting at claims)",
  }),
  smug: Object.freeze({
    brow: "6",
    eye: "1",
    pupil: "1",
    browOffset: [0, 0.04],
    note: "knowing asymmetrical brows + clear eyes (calling something out, sharp aside)",
  }),
  annoyed: Object.freeze({
    brow: "2",
    eye: "1",
    pupil: "1",
    browOffset: [0, 0.13],
    note: "sharp V-brows + alert open eyes (calling out bad decisions, focused intensity)",
  }),
  worried: Object.freeze({
    brow: "3",
    eye: "1",
    pupil: "1",
    browOffset: [0, 0.04],
    note: "soft pinched brows + open eyes (wincing, awkward moments, sympathy)",
  }),
  shocked: Object.freeze({
    brow: "9",
    eye: "6",
    pupil: "1",
    browOffset: [0, 0.08],
    note: "wide alert eyes + raised brows (surprise, crazy numbers, plot twists)",
  }),
  hyped: Object.freeze({
    brow: "7",
    eye: "6",
    pupil: "1",
    browOffset: [0, 0.06],
    note: "wide bright eyes + raised brow (genuine excitement, big reveals)",
  }),
});

export const FACE_EXPRESSION_IDS = Object.freeze(Object.keys(FACE_EXPRESSIONS));

export const GAZE_DIRECTIONS = Object.freeze({
  camera: Object.freeze({ offset: [0, 0], note: "looking straight at the viewer" }),
  "up-photo": Object.freeze({ offset: [0, 0.095], note: "glancing up toward the top story photo" }),
  left: Object.freeze({ offset: [-0.09, 0], note: "glancing left (side-eye)" }),
  right: Object.freeze({ offset: [0.09, 0], note: "glancing right (side-eye)" }),
});

function shiftPegPosition(position, dx, dy) {
  const base = Array.isArray(position?.attr3dpath)
    ? position.attr3dpath
    : [position?.x ?? 0, position?.y ?? 0, position?.z ?? 0];
  const next = [base[0] + dx, base[1] + dy, base[2] ?? 0];
  return {
    ...position,
    x: next[0],
    y: next[1],
    z: next[2],
    ...(Array.isArray(position?.attr3dpath) ? { attr3dpath: next } : {}),
  };
}

function shiftReadOffset(offset, dx, dy) {
  return {
    ...offset,
    x: (offset?.x ?? 0) + dx,
    y: (offset?.y ?? 0) + dy,
    z: offset?.z ?? 0,
  };
}

export const GAZE_DIRECTION_IDS = Object.freeze(Object.keys(GAZE_DIRECTIONS));

export function normalizeFaceCue(cue = null) {
  const expression = FACE_EXPRESSIONS[cue?.expression] ? cue.expression : "neutral";
  const gaze = GAZE_DIRECTIONS[cue?.gaze] ? cue.gaze : "camera";
  return { expression, gaze };
}

/** Expands a contiguous face plan array across [0..totalFrames) with safe neutral/camera fallback. */
export function buildFaceTrack(facePlan = [], totalFrames = 0) {
  const track = Array.from({ length: totalFrames }, () => ({ expression: "neutral", gaze: "camera" }));
  if (!Array.isArray(facePlan) || facePlan.length === 0) return track;
  for (const cue of facePlan) {
    const normalized = normalizeFaceCue(cue);
    const start = Math.max(0, cue?.startFrame ?? 0);
    const end = Math.min(totalFrames, cue?.endFrameExclusive ?? 0);
    for (let f = start; f < end; f += 1) {
      track[f] = normalized;
    }
  }
  return track;
}

/**
 * Wraps a pose runtime so it expresses the chosen facial attitude and pupil gaze without
 * touching Shaz_Master-P (rule 11) or clobbering authored think-frame blink handling.
 */
export function withFaceExpression(runtime, faceCue) {
  const { expression, gaze } = normalizeFaceCue(faceCue);
  if (expression === "neutral" && gaze === "camera") return runtime;
  const spec = FACE_EXPRESSIONS[expression];
  const gazeOffset = GAZE_DIRECTIONS[gaze].offset;
  const [browDx, browDy] = spec.browOffset;
  const hasBrowOffset = browDx !== 0 || browDy !== 0;
  const hasGazeOffset = gazeOffset[0] !== 0 || gazeOffset[1] !== 0;

  return {
    ...runtime,
    recipeSha256: `${runtime.recipeSha256}+face(${expression},${gaze})`,
    sampleNodeAtFrame(node, columns, frame) {
      const sampled = runtime.sampleNodeAtFrame(node, columns, frame);
      if (hasBrowOffset && node.path.endsWith("/Eyebrows-P")) {
        return {
          ...sampled,
          attrs: {
            ...sampled.attrs,
            position: shiftPegPosition(sampled.attrs?.position, browDx, browDy),
          },
        };
      }
      if (hasGazeOffset && (node.path.endsWith("/Left_Pupil") || node.path.endsWith("/Right_Pupil"))) {
        return {
          ...sampled,
          attrs: {
            ...sampled.attrs,
            offset: shiftReadOffset(sampled.attrs?.offset, gazeOffset[0], gazeOffset[1]),
          },
        };
      }
      return sampled;
    },
    resolveDrawing(node, frame) {
      const d = runtime.resolveDrawing(node, frame);
      if (!d) return d;
      const name = node.path.split("/").at(-1);
      if (spec.brow && name === "Eyebrows") {
        return { ...d, drawing: spec.brow, file: `${d.element}/${d.element}-${spec.brow}.tvg` };
      }
      if (spec.eye && (name === "Left_Eye" || name === "Right_Eye")) {
        if (d.drawing === "5") return d; // preserve authored pose blink frames
        return { ...d, drawing: spec.eye, file: `${d.element}/${d.element}-${spec.eye}.tvg` };
      }
      if (spec.pupil && (name === "Left_Pupil" || name === "Right_Pupil")) {
        return { ...d, drawing: spec.pupil, file: `${d.element}/${d.element}-${spec.pupil}.tvg` };
      }
      return d;
    },
  };
}

export function faceKey(faceCue) {
  const { expression, gaze } = normalizeFaceCue(faceCue);
  if (expression === "neutral" && gaze === "camera") return "";
  return `|face(${expression},${gaze})`;
}
