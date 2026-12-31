// Shaz in a drawn gag is always the real rig: the artist's own arm poses, in the artist's own layer order.
// Hand-made arms broke him three times (2026-12-30), so a pose is a choice from lists, never free angles.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

import { HANDS } from "../../../v3/public/format-repositories/shaz-puppet-runtime-v1/runtime/performance.mjs";
import { gradeToShow, manifestWithBends, performanceRecipe } from "../../../v3/public/format-repositories/shaz-puppet-runtime-v1/runtime/performance-rig.mjs";
import { createPoseRuntime } from "../../../v3/public/format-repositories/shaz-puppet-runtime-v1/runtime/pose-recipe.mjs";
import { PERFORMANCE_STAGE_VIEW } from "../../../v3/public/format-repositories/shaz-puppet-runtime-v1/runtime/render-sequence.mjs";
import { loadManifest, renderRigFrame } from "../../../v3/public/format-repositories/shaz-puppet-runtime-v1/runtime/rig-v2-renderer.mjs";
import sharp from "../../../v3/public/format-repositories/shaz-puppet-runtime-v1/runtime/sharp.mjs";

const RIG = path.resolve(import.meta.dirname, "../../../v3/public/format-repositories/shaz-puppet-runtime-v1/rig-v2");

export const GAG_HANDS = Object.freeze({
  hips: "both hands on hips: calm, smug, unimpressed", open: "both palms up: shrug, pleading", claws: "both hands up, fingers spread: panic, outrage",
  stop: "one flat hand up: 'hey, wait'", finger: "one finger up: 'but...'", fists: "both fists up: excited, cheering", temple: "points at his own head: thinking",
  thumb: "thumb up", listen: "hand cupped to his ear", down: "arms hanging: frozen, caught out",
});
export const GAG_FACES = Object.freeze({
  grin: { M: 2, E: 3, B: 9, by: 0.13, m: 2, note: "big easy grin" },
  smug: { M: 2, E: 2, B: 9, by: 0.14, m: 3, note: "grin with half-shut eyes: cheeky, pleased with himself" },
  flat: { M: 6, E: 2, B: 1, by: 0.04, m: 1, note: "half-shut eyes, mouth down: unimpressed (his best deadpan)" },
  worried: { M: 6, E: 1, by: 0.15, m: -1, note: "wide eyes, small frown: 'uh oh'" },
  protest: { M: 7, E: 1, by: 0.15, m: 3, note: "wide eyes, mouth open: 'hey!'" },
  grit: { M: 8, E: 1, by: 0.18, m: -2, note: "wide eyes, gritted teeth: bracing" },
  scream: { M: 9, E: 1, by: 0.18, m: -3, mouth: [1.35, 1.5, -6, 12], note: "screaming" },
  scream2: { M: 9, E: 1, by: 0.18, m: -4, mouth: [1.35, 1.75, -6, 20], note: "screaming wider; swap with scream every 2 frames to shake" },
  wince: { M: 7, E: 5, by: 0.16, m: 3, note: "eyes squeezed shut, mouth open: ouch" },
  content: { M: 1, E: 3, B: 9, by: 0.1, m: 1, note: "small smile, happy eyes" },
});
export const GAG_LOOKS = Object.freeze({ camera: [0, 0], left: [-0.13, -0.05], right: [0.13, -0.05], up: [-0.06, 0.12], down: [0, -0.13], "left-down": [-0.13, -0.13], "right-down": [0.13, -0.13] });

export function parsePose(pose) {
  const [hands, face, look = "camera"] = String(pose).split("/");
  const problems = [];
  if (!GAG_HANDS[hands]) problems.push(`hands "${hands}" (use ${Object.keys(GAG_HANDS).join(", ")})`);
  if (!GAG_FACES[face]) problems.push(`face "${face}" (use ${Object.keys(GAG_FACES).join(", ")})`);
  if (!GAG_LOOKS[look]) problems.push(`look "${look}" (use ${Object.keys(GAG_LOOKS).join(", ")})`);
  if (problems.length) throw new Error(`Shaz pose "${pose}": unknown ${problems.join("; ")}`);
  return { hands, face, look };
}

const REST = { m: 0, mh: 0, hr: 0, hy: 0, dy: 0, la: 4, lf: 4, lw: 0, ra: -26, rf: -4, rw: 0, gx: 0, gy: 0, by: 0.05, L: 1, R: 1, B: 1, M: 1, E: 1, P: 1 };
// Back to front, as the artist stacks them: his left arm goes behind the hoodie, his right arm in front, the head on top.
const LAYERS = ["Left_Forearm", "Left_Hand", "Body", "Pouch", "Strings", "Collar", "Right_Forearm", "Right_Hand", "Back_Hair", "Hair", "Head_Base", "Mouth", "Bangs_back", "Bangs_front", "Right_Eye", "Right_Pupil", "Left_Eye", "Left_Pupil", "Nose", "Eyebrows"];
const SHADE = [229, 131, 92];
let rig = null;

/** Closes the hairline gaps between two flat colors, and the see-through spots on the forehead (the artist has orange shade there). */
async function seal(full, fullW, fullH, face) {
  // Work only where the layer has paint, with a small margin: most of a layer is empty.
  const { info: t } = await sharp(full).trim({ threshold: 0 }).toBuffer({ resolveWithObject: true });
  const pad = 12, left = Math.max(0, -t.trimOffsetLeft - pad), top = Math.max(0, -t.trimOffsetTop - pad);
  const W = Math.min(fullW - left, t.width + pad * 2), H = Math.min(fullH - top, t.height + pad * 2);
  const { data: d } = await sharp(full).extract({ left, top, width: W, height: H }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const o = Buffer.from(d), alpha = (i) => d[i * 4 + 3], R = Math.round(fullW / 480), dark = (i) => Math.max(d[i * 4], d[i * 4 + 1], d[i * 4 + 2]) < 60;
  for (let y = R; y < H - R; y += 1) {
    for (let x = R; x < W - R; x += 1) {
      const i = y * W + x;
      if (alpha(i) > 250) continue;
      let hit = -1;
      for (const s of [W, 1, W + 1, W - 1]) {
        let a = 0, c = 0;
        for (let k = 1; k <= R && !(a && c); k += 1) { if (!a && alpha(i + s * k) > 250) a = k; if (!c && alpha(i - s * k) > 250) c = k; }
        if (a && c && !dark(i + s * a) && !dark(i - s * c)) { hit = a < c ? i + s * a : i - s * c; break; }
      }
      if (hit >= 0) { d.copy(o, i * 4, hit * 4, hit * 4 + 3); o[i * 4 + 3] = 255; }
    }
  }
  if (face) {
    const out = new Uint8Array(W * H), queue = [0];
    out[0] = 1;
    while (queue.length) {
      const i = queue.pop(), x = i % W;
      for (const j of [x ? i - 1 : -1, x < W - 1 ? i + 1 : -1, i - W, i + W]) if (j >= 0 && j < W * H && !out[j] && o[j * 4 + 3] < 200) { out[j] = 1; queue.push(j); }
    }
    for (let i = 0; i < W * H; i += 1) {
      if (out[i] || o[i * 4 + 3] >= 250) continue;
      const a = o[i * 4 + 3] / 255;
      for (let k = 0; k < 3; k += 1) o[i * 4 + k] = Math.round(o[i * 4 + k] * a + SHADE[k] * (1 - a));
      o[i * 4 + 3] = 255;
    }
  }
  return { input: o, raw: { width: W, height: H, channels: 4 }, left, top };
}

async function stretchMouth(buffer, W, H, [sx, sy, dx, dy]) {
  const { data, info } = await sharp(buffer).trim().png().toBuffer({ resolveWithObject: true });
  const left = -info.trimOffsetLeft, top = -info.trimOffsetTop, w = Math.round(info.width * sx), h = Math.round(info.height * sy);
  return sharp({ create: { width: W, height: H, channels: 4, background: "#0000" } })
    .composite([{ input: await sharp(data).resize(w, h, { fit: "fill", kernel: "lanczos3" }).png().toBuffer(), left: Math.round(left + (info.width - w) / 2 + dx * 2), top: Math.round(top + (info.height - h) / 2 + dy * 2) }])
    .png({ compressionLevel: 1 }).toBuffer();
}

/** Draws one pose at twice the size and shrinks it, so his lines are smooth. 1920x1080, see-through, cut at the waist. */
async function drawPose({ hands, face, look }) {
  const W = 3840, H = 2160;
  rig ??= { manifest: await loadManifest(path.join(RIG, "runtime.json")), assets: new Map() };
  const { la, lf, L, ra, rf, R } = HANDS[hands], { note, mouth, ...expression } = GAG_FACES[face], [gx, gy] = GAG_LOOKS[look];
  const p = { ...REST, la, lf, L, ra, rf, R, ...expression, gx, gy };
  p.mh = p.m;
  const { recipe, bends } = performanceRecipe(rig.manifest, [p, p]), manifest = manifestWithBends(rig.manifest, bends);
  const { analysisLayers } = await renderRigFrame({
    manifest, frame: 1, assetRoot: path.join(RIG, "assets"), assetCache: rig.assets, poseRuntime: createPoseRuntime(manifest, recipe),
    background: { r: 0, g: 0, b: 0, alpha: 0 }, stageView: PERFORMANCE_STAGE_VIEW, outputWidth: W, outputHeight: H, performanceRig: true, includeLayerBuffers: true,
  });
  const by = Object.fromEntries(analysisLayers.map((l) => [l.nodePath.split("/").pop(), l.input]));
  await Promise.all(["Bangs_front", "Bangs_back", "Hair", "Back_Hair", "Head_Base", "Body", "Collar"].filter((k) => by[k]).map(async (k) => { by[k] = await seal(by[k], W, H, k === "Head_Base"); }));
  if (mouth) by.Mouth = await stretchMouth(by.Mouth, W, H, mouth);
  const flatPicture = await sharp({ create: { width: W, height: H, channels: 4, background: "#0000" } })
    .composite(LAYERS.filter((k) => by[k]).map((k) => (by[k].raw ? by[k] : { input: by[k] }))).raw().toBuffer();
  return sharp(gradeToShow(flatPicture, W, H), { raw: { width: W, height: H, channels: 4 } }).resize(1920, 1080).png({ compressionLevel: 3 }).toBuffer();
}

/** Draws the poses that are not saved yet; returns pose text -> embedded picture. */
export async function loadPoses(poses, { cacheDir }) {
  fs.mkdirSync(cacheDir, { recursive: true });
  const version = crypto.createHash("sha256").update(fs.readFileSync(import.meta.filename)).update(JSON.stringify(HANDS)).digest("hex").slice(0, 10);
  const todo = [...new Set(poses)], out = {};
  const worker = async () => {
    while (todo.length) {
      const pose = todo.shift(), parsed = parsePose(pose), file = path.join(cacheDir, `${Object.values(parsed).join("_")}-${version}.png`);
      if (!fs.existsSync(file)) {
        const png = await drawPose(parsed), partial = `${file}.${process.pid}.tmp`;
        fs.writeFileSync(partial, png);
        fs.renameSync(partial, file);
      }
      out[pose] = `<image width="1920" height="1080" href="data:image/png;base64,${fs.readFileSync(file).toString("base64")}"/>`;
    }
  };
  await Promise.all([1, 2, 3].map(worker));
  return out;
}
