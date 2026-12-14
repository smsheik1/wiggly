import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import sharp from "../runtime/sharp.mjs";
import {
  FACE_EXPRESSIONS,
  FACE_EXPRESSION_IDS,
  GAZE_DIRECTIONS,
  buildFaceTrack,
  faceKey,
  normalizeFaceCue,
  withFaceExpression,
} from "../runtime/face-layer.mjs";
import { withLife } from "../runtime/life-layer.mjs";
import { clipPupilInsideEyeSclera, loadManifest, renderRigFrame } from "../runtime/rig-v2-renderer.mjs";
import { loadPoseRegistry } from "../runtime/run-common.mjs";

const KIT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("normalizeFaceCue and buildFaceTrack fill frames safely with neutral/camera fallback", () => {
  assert.deepEqual(normalizeFaceCue(), { expression: "neutral", gaze: "camera" });
  assert.deepEqual(normalizeFaceCue({ expression: "bogus", gaze: "moon" }), { expression: "neutral", gaze: "camera" });
  assert.deepEqual(normalizeFaceCue({ expression: "skeptic", gaze: "up-photo" }), { expression: "skeptic", gaze: "up-photo" });

  assert.equal(faceKey({ expression: "neutral", gaze: "camera" }), "");
  assert.equal(faceKey({ expression: "deadpan", gaze: "left" }), "|face(deadpan,left)");

  const track = buildFaceTrack([
    { startFrame: 0, endFrameExclusive: 10, expression: "skeptic", gaze: "up-photo" },
    { startFrame: 10, endFrameExclusive: 24, expression: "deadpan" },
  ], 30);
  assert.equal(track.length, 30);
  assert.deepEqual(track[0], { expression: "skeptic", gaze: "up-photo" });
  assert.deepEqual(track[15], { expression: "deadpan", gaze: "camera" });
  assert.deepEqual(track[29], { expression: "neutral", gaze: "camera" });
});

test("clipPupilInsideEyeSclera keeps pupil only inside opaque white sclera pixels", async () => {
  const width = 4;
  const height = 1;
  // Pixel 0: exterior transparent; Pixel 1: brown eyelid; Pixel 2: outline black; Pixel 3: white sclera.
  const eye = await sharp(
    Buffer.from([
      0, 0, 0, 0,
      219, 130, 91, 255,
      0, 0, 0, 255,
      255, 255, 255, 255,
    ]),
    { raw: { width, height, channels: 4 } },
  ).png().toBuffer();
  const pupil = await sharp(
    Buffer.from([
      0, 0, 0, 255,
      0, 0, 0, 255,
      0, 0, 0, 255,
      0, 0, 0, 255,
    ]),
    { raw: { width, height, channels: 4 } },
  ).png().toBuffer();

  const clippedPng = await clipPupilInsideEyeSclera(pupil, eye, width, height);
  const clipped = await sharp(clippedPng).raw().toBuffer();
  assert.equal(clipped[3], 0, "exterior pixel cleared");
  assert.equal(clipped[7], 0, "eyelid skin pixel clears overhanging pupil");
  assert.equal(clipped[11], 0, "eye ring outline pixel clears pupil");
  assert.equal(clipped[15], 255, "white sclera pixel preserves pupil");
});

test("withFaceExpression swaps brow/eye/pupil artwork, shifts peg+read offsets, preserves Rule 11, and yields to blinks", async () => {
  const manifest = await loadManifest(path.join(KIT_ROOT, "rig-v2", "runtime.json"));
  const registry = await loadPoseRegistry(KIT_ROOT, manifest);
  const neutral = registry.byId.get("neutral-listening").poseRuntime;
  const nodes = manifest.scenes[0].nodes;
  const columns = manifest.scenes[0].columns;

  const findNode = (suffix) => nodes.find((n) => n.path.endsWith(suffix));
  const masterNode = findNode("/Shaz_Master-P");
  const browPeg = findNode("/Eyebrows-P");
  const browRead = findNode("/Eyebrows");
  const leftEyeRead = findNode("/Left_Eye");
  const rightEyeRead = findNode("/Right_Eye");
  const leftPupilRead = findNode("/Left_Pupil");
  const rightPupilRead = findNode("/Right_Pupil");

  for (const expression of FACE_EXPRESSION_IDS) {
    if (expression === "neutral") continue;
    for (const gaze of Object.keys(GAZE_DIRECTIONS)) {
      const wrapped = withFaceExpression(neutral, { expression, gaze });
      // Rule 11: Shaz_Master-P stays at exact universal scale 1 and offset 0.
      const masterSample = wrapped.sampleNodeAtFrame(masterNode, columns, 1);
      const baseMaster = neutral.sampleNodeAtFrame(masterNode, columns, 1);
      assert.deepEqual(masterSample.attrs, baseMaster.attrs);

      // Eyebrow drawing & peg offset match expression config.
      assert.equal(wrapped.resolveDrawing(browRead, 1).drawing, FACE_EXPRESSIONS[expression].brow);
      assert.equal(wrapped.resolveDrawing(leftEyeRead, 1).drawing, FACE_EXPRESSIONS[expression].eye);
      assert.equal(wrapped.resolveDrawing(leftPupilRead, 1).drawing, FACE_EXPRESSIONS[expression].pupil);

      const baseBrow = neutral.sampleNodeAtFrame(browPeg, columns, 1);
      const faceBrow = wrapped.sampleNodeAtFrame(browPeg, columns, 1);
      const [dx, dy] = FACE_EXPRESSIONS[expression].browOffset;
      const baseY = Array.isArray(baseBrow.attrs.position?.attr3dpath)
        ? baseBrow.attrs.position.attr3dpath[1]
        : baseBrow.attrs.position.y;
      assert.ok(Math.abs(faceBrow.attrs.position.y - (baseY + dy)) < 1e-9);
      if (Array.isArray(faceBrow.attrs.position.attr3dpath)) {
        assert.ok(Math.abs(faceBrow.attrs.position.attr3dpath[1] - (baseY + dy)) < 1e-9);
        assert.ok(Math.abs(faceBrow.attrs.position.attr3dpath[0] - (baseBrow.attrs.position.attr3dpath[0] + dx)) < 1e-9);
      }

      // Pupil gaze updates READ attrs.offset on both pupils.
      const [gx, gy] = GAZE_DIRECTIONS[gaze].offset;
      for (const pupilNode of [leftPupilRead, rightPupilRead]) {
        const basePupil = neutral.sampleNodeAtFrame(pupilNode, columns, 1);
        const facePupil = wrapped.sampleNodeAtFrame(pupilNode, columns, 1);
        assert.ok(Math.abs(facePupil.attrs.offset.x - ((basePupil.attrs.offset?.x ?? 0) + gx)) < 1e-9);
        assert.ok(Math.abs(facePupil.attrs.offset.y - ((basePupil.attrs.offset?.y ?? 0) + gy)) < 1e-9);
      }
    }
  }

  // Natural blinks from withLife(withFaceExpression(...)) must still close both eyes cleanly.
  const blinked = withLife(withFaceExpression(neutral, { expression: "shocked", gaze: "up-photo" }), { blink: true, headTilt: 0 });
  assert.equal(blinked.resolveDrawing(leftEyeRead, 1).drawing, "5");
  assert.equal(blinked.resolveDrawing(rightEyeRead, 1).drawing, "5");

  // Authored pose blinks on the underlying runtime must also stay closed underneath withFaceExpression.
  const presentPose = registry.byId.get("present").poseRuntime;
  const preservedPoseBlink = withFaceExpression(presentPose, { expression: "skeptic", gaze: "up-photo" });
  if (presentPose.resolveDrawing(leftEyeRead, 7)?.drawing === "5") {
    assert.equal(preservedPoseBlink.resolveDrawing(leftEyeRead, 7).drawing, "5");
  }

  // Full rig render sanity check across expressions.
  const assetCache = new Map();
  const propCache = new Map();
  const neutralRender = await renderRigFrame({
    manifest,
    frame: 1,
    assetRoot: path.join(KIT_ROOT, "rig-v2", "assets"),
    propRoot: path.join(KIT_ROOT, "assets", "props"),
    assetCache,
    propCache,
    poseRuntime: neutral,
  });
  const deadpanLeftRender = await renderRigFrame({
    manifest,
    frame: 1,
    assetRoot: path.join(KIT_ROOT, "rig-v2", "assets"),
    propRoot: path.join(KIT_ROOT, "assets", "props"),
    assetCache,
    propCache,
    poseRuntime: withFaceExpression(neutral, { expression: "deadpan", gaze: "left" }),
  });
  assert.notEqual(
    Buffer.compare(neutralRender.buffer, deadpanLeftRender.buffer),
    0,
    "deadpan/left render differs from neutral/camera",
  );
});
