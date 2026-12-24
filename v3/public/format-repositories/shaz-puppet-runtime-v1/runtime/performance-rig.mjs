// Draws Shaz's performance (runtime/performance.mjs) with the one renderer, renderRigFrame.
// The rig root keeps scale 1 and no offset; framing is PERFORMANCE_STAGE_VIEW plus the story layout (Rule 11).
import path from "node:path";

import { createPoseRuntime } from "./pose-recipe.mjs";
import { renderRigFrame } from "./rig-v2-renderer.mjs";
import { PERFORMANCE_STAGE_VIEW } from "./render-sequence.mjs";
import sharp from "./sharp.mjs";
import { indexColumns, sampleScalarColumn } from "./vendor/runtime_channels.mjs";

export const PERFORMANCE_WIDTH = 1920;
export const PERFORMANCE_HEIGHT = 1080;
const BASE_FRAME = 299;
const TRANSPARENT = { r: 0, g: 0, b: 0, alpha: 0 };

const r3 = (v) => Math.round(v * 1000) / 1000;

// The artist's neck, from 16 settled Ep05 poses: the head turns 1.64x the body's lean, and sinks as it tips back, so
// the collar keeps the same visible thickness at every lean.
const neckTurn = (m) => 1.64 * m - 1.7;
const neckDrop = (m) => -0.17 + 0.025 * Math.min(8.7, neckTurn(m));

function handScale(drawing) {
  if (drawing === 7) return 0.9;
  if (drawing >= 11) return 0.88;
  return drawing === 8 || drawing === 10 ? 0.93 : 1;
}

function handOffset(side, drawing) {
  if (drawing === 1) return [0, 0, 0];
  if (drawing === 9) return side === "L" ? [-0.81, 1.72, 0] : [0.17, 0.53, 0];
  return side === "L" ? [-0.32, 0.54, 0.08] : [0.17, 0.53, 0.08];
}

// Where the artist puts each shoulder for the three things an arm does: hand on hip, hanging, hand up. The forearm's
// bend says which one it is, and in between the shoulder travels with it. [Arm_MOVE-P, Arm_Pivot-P], from Ep05.
const SHOULDER = {
  L: { hip: [[-0.07, -0.06], [-0.2, 1.02]], down: [[-0.07, -0.06], [0, 0]], up: [[-0.06, -0.02], [-0.56, 0.35]] },
  R: { hip: [[0.3, 0.39], [0.19, 0.05]], down: [[0.13, -0.28], [0, 0]], up: [[0.16, 0.05], [-0.03, 0.28]] },
};
const FULL_BEND = 100;
const LEAN_IN_RIDE = [0.28, 1.02];
const RIGHT_ARM_TURN = 35.3; // `ra` is counted from the hand-on-hip drawing

function shoulder(side, forearm, lean) {
  const toHip = (side === "L" ? forearm : -forearm) / FULL_BEND;
  const { down, ...ends } = SHOULDER[side];
  const end = toHip > 0 ? ends.hip : ends.up;
  const amount = Math.min(1, Math.abs(toHip));
  const spots = down.map((from, i) => [...from.map((v, axis) => v + (end[i][axis] - v) * amount), 0]);
  // Leaning in swings the chest over the far shoulder, so that shoulder rides up and out to stay outside the hoodie.
  if (side === "L") {
    const ride = Math.min(1, Math.max(0, lean / 6)) * (1 - amount);
    spots[1][0] -= LEAN_IN_RIDE[0] * ride;
    spots[1][1] += LEAN_IN_RIDE[1] * ride;
  }
  return spots.map((spot) => spot.map(r3));
}

/** Every rig control for one frame of the performance. */
export function controlsForFrame(frame, p) {
  const key = (value) => ({ frame, interpolation: "hold", ...value });
  const hand = (side, turn, drawing) => key({
    rotation: r3(turn), position: handOffset(side, drawing), scale: [handScale(drawing), handScale(drawing)],
  });
  const { m, mh } = p;
  const [leftMove, leftPivot] = shoulder("L", p.lf, m);
  const [rightMove, rightPivot] = shoulder("R", p.rf, m);
  return {
    "Shaz_Master-P": key({ rotation: r3(m), position: [0, 0, 0], scale: [1, 1], skew: 0 }),
    "Body_Main-P": key({ position: [r3(0.0055 * m), r3(-0.004 * Math.abs(m) + p.dy), 0] }),
    "Collar-P": key({ rotation: r3(m * 0.9), position: [r3(0.04 - 0.018 * m), r3(-0.03 - 0.012 * Math.max(0, m)), 0], scale: [1.02, 1] }),
    // The pocket stays square on the hoodie and only drifts against the lean, as the artist keys it.
    "Pouch-P": key({ rotation: r3(-0.39 * m), position: [r3(0.005 * m), r3(-0.013 * m), 0], scale: [1, 1], skew: 0 }),
    "Arms_Master-P": key({ rotation: r3(m * 0.25), position: [r3(-0.015 * m), r3(-0.06 - 0.01 * Math.max(0, m)), 0] }),
    "Head_Movement-P": key({
      rotation: r3(p.hr + neckTurn(mh)),
      position: [r3(0.008 * Math.max(0, -mh) - 0.02 * mh), r3(p.hy + neckDrop(mh) + p.dy), 0],
    }),
    "Left_Arm_MOVE-P": key({ rotation: 0, position: leftMove }),
    "Left_Arm_Pivot-P": key({ rotation: r3(p.la), position: leftPivot }),
    "Left_Forearm_Pivot-P": key({ rotation: r3(p.lf) }),
    "Left_Hand-P": hand("L", p.lw, p.L),
    "Right_Arm_MOVE-P": key({ rotation: 0, position: rightMove }),
    "Right_Arm_Pivot-P": key({ rotation: r3(p.ra + RIGHT_ARM_TURN), position: rightPivot }),
    "Right_Forearm_Pivot-P": key({ rotation: r3(p.rf) }),
    "Right_Hand-P": hand("R", p.rw, p.R),
    Left_Pupil: key({ rotation: 0, position: [r3(p.gx), r3(p.gy), 0] }),
    Right_Pupil: key({ rotation: 0, position: [r3(p.gx), r3(p.gy), 0] }),
    "Eyebrows-P": key({ position: [0, r3(p.by), 0] }),
  };
}

/** Turns per-frame values into a pose recipe the shared pose runtime reads, plus how far the torso bends per frame. */
export function performanceRecipe(manifest, frames) {
  const controls = {};
  const drawings = {};
  const bends = []; // one entry per different body lean
  const deformationFrames = [];
  const put = (name, frame, drawing) => {
    const keys = (drawings[name] ??= []);
    if (!keys.length || keys.at(-1).drawing !== drawing) keys.push({ frame, drawing });
  };
  frames.forEach((p, i) => {
    const frame = i + 1;
    for (const [name, value] of Object.entries(controlsForFrame(frame, p))) (controls[name] ??= []).push(value);
    put("Left_Forearm", frame, "1");
    put("Right_Forearm", frame, "1");
    put("Left_Hand", frame, String(p.L));
    put("Right_Hand", frame, String(p.R));
    put("Eyebrows", frame, String(p.B));
    put("Mouth", frame, String(p.M));
    for (const side of ["Left", "Right"]) {
      put(`${side}_Eye`, frame, String(p.E));
      put(`${side}_Pupil`, frame, p.E === 5 ? null : String(p.P));
    }
    const lean = Math.round(p.m * 10) / 10;
    let index = bends.indexOf(lean);
    if (index < 0) index = bends.push(lean) - 1;
    deformationFrames.push(index + 1);
  });
  return {
    recipe: {
      schemaVersion: "shaz-pose-recipe-v1",
      id: "performance",
      fps: 24,
      durationFrames: frames.length,
      baseFrame: BASE_FRAME,
      sourceXstageSha256: manifest.source.sha256,
      artistRenderedFramesUsed: false,
      controls,
      drawings,
      deformationFrames,
    },
    bends,
  };
}

// The hoodie's own shape is the artist's puppet at rest: an unbent bell, chest narrow, waist wide, pocket square on.
const REST_FRAME = 1;
// How the two body bones answer to each degree of lean, measured from 135 of the artist's Ep05 poses: the chest bends
// with the lean, 1.33 degrees for each one (up to 5, where the shoulder line would poke past the collar), and its length keeps the shoulder line tucked under the collar.
const BONE_RESPONSE = {
  Bone: { orientation: (m) => -0.19 * m, length: (m) => 0.045 * Math.max(0, -m) },
  Bone_1: { orientation: (m) => 1.33 * Math.min(5, m), length: (m) => 0.035 * m, radius: (m) => 0.012 * m },
};

/** A private copy of the manifest whose body bones bend with each lean; the shared one is never changed. */
export function manifestWithBends(manifest, bends) {
  const copy = structuredClone(manifest);
  const scene = copy.scenes[0];
  const columns = indexColumns(scene);
  for (const node of scene.nodes.filter((n) => ["CurveModule", "OffsetModule", "BendyBoneModule"].includes(n.type))) {
    for (const [, name] of JSON.stringify(node.attrs).matchAll(/"col":"([^"]+)"/g)) {
      const column = columns.get(name);
      const value = sampleScalarColumn(column, REST_FRAME);
      if (column.type !== 3 || value == null) throw new Error(`performance cannot bend ${node.name}`);
      const attribute = Object.entries(node.attrs.children).find(([, list]) => list[0]?.attributes?.col === column.name)?.[0];
      const response = BONE_RESPONSE[node.name]?.[attribute] ?? (() => 0);
      column.points = bends.map((lean, i) => ({
        frames: [i + 1],
        value: r3(value + response(lean)),
        constantSegment: true,
      }));
    }
  }
  return copy;
}

// The show's own palette: warm dark-brown ink, brick mouth, coral tongue, and a slightly heavier line.
const INK = [75, 16, 2];
const SWAPS = [
  { from: [150, 0, 21], to: [139, 49, 45], reach: 70 },
  { from: [242, 109, 125], to: [222, 104, 98], reach: 18 },
];
const KEEP = [[98, 41, 36], [150, 0, 21], [160, 88, 62], [60, 20, 20]];

/** Recolours a straight RGBA picture to the show's palette. Returns a new buffer. */
export function gradeToShow(d, width, height) {
  const bright = new Uint8Array(width * height);
  for (let i = 0; i < bright.length; i += 1) bright[i] = d[i * 4 + 3] < 8 ? 255 : Math.max(d[i * 4], d[i * 4 + 1], d[i * 4 + 2]);
  const near = (j, c) => Math.abs(d[j] - c[0]) + Math.abs(d[j + 1] - c[1]) + Math.abs(d[j + 2] - c[2]);
  const ink = (q) => bright[q] < 20 && d[q * 4 + 3] > 200;
  const out = Buffer.from(d);
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const i = y * width + x;
      const j = i * 4;
      if (d[j + 3] < 8) continue;
      let inkAmount = 0;
      if (bright[i] < 14) inkAmount = 1;
      else if (!KEEP.some((c) => near(j, c) < 24)) {
        let lo = 255;
        let hi = 0;
        for (let a = -1; a < 2; a += 1) {
          for (let b = -1; b < 2; b += 1) {
            const q = i + a * width + b;
            if (d[q * 4 + 3] < 8) continue;
            if (bright[q] < lo) lo = bright[q];
            if (bright[q] > hi) hi = bright[q];
          }
        }
        if (lo < 70 && hi > 0) inkAmount = Math.max(0, 1 - bright[i] / Math.max(hi, 60));
      }
      let c = [d[j], d[j + 1], d[j + 2]];
      for (const { from, to, reach } of SWAPS) {
        const w = Math.max(0, 1 - near(j, from) / reach);
        if (w) c = c.map((v, k) => v + w * (to[k] - from[k]));
      }
      // The artist's line is a touch heavier: ink bleeds 20% into its direct neighbours.
      if (inkAmount < 1 && (ink(i - 1) || ink(i + 1) || ink(i - width) || ink(i + width))) {
        inkAmount = 0;
        const dark = Math.max(0, 1 - bright[i] / 255) * (bright[i] < 100 ? 1 : 0.4);
        c = c.map((v, k) => v + dark * INK[k] + 0.2 * (INK[k] - (v + dark * INK[k])));
      }
      for (let k = 0; k < 3; k += 1) out[j + k] = Math.max(0, Math.min(255, Math.round(c[k] + inkAmount * INK[k])));
    }
  }
  return out;
}

/** What a frame looks like, as a cache key: held drawings are drawn once. */
export function performanceKey(p) {
  return JSON.stringify([controlsForFrame(0, p), p.M, p.E, p.P, p.B, p.L, p.R]);
}

/** Prepares a performance for drawing. draw(i) returns frame i (0-based) as plain RGBA pixels. */
export function preparePerformance({ root, manifest, frames, width = PERFORMANCE_WIDTH, height = PERFORMANCE_HEIGHT }) {
  const { recipe, bends } = performanceRecipe(manifest, frames);
  const bent = manifestWithBends(manifest, bends);
  const poseRuntime = createPoseRuntime(bent, recipe);
  const assetCache = new Map();
  return {
    keyAt: (i) => performanceKey(frames[i]),
    draw: async (i, { includeLayerBuffers = false } = {}) => {
      const drawn = await renderRigFrame({
        manifest: bent,
        frame: i + 1,
        assetRoot: path.join(root, "rig-v2", "assets"),
        assetCache,
        poseRuntime,
        background: TRANSPARENT,
        stageView: PERFORMANCE_STAGE_VIEW,
        outputWidth: width,
        outputHeight: height,
        performanceRig: true,
        includeLayerBuffers,
      });
      const { data, info } = await sharp(drawn.buffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      return {
        input: gradeToShow(data, info.width, info.height),
        raw: { width: info.width, height: info.height, channels: 4 },
        ...(includeLayerBuffers ? { layers: drawn.analysisLayers } : {}),
      };
    },
  };
}
