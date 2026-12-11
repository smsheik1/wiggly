import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { loadManifest } from "../runtime/rig-v2-renderer.mjs";
import { indexColumns } from "../runtime/vendor/runtime_channels.mjs";
import { loadPoseRegistry } from "../runtime/run-common.mjs";
import { controlStateForNode } from "../runtime/pose-recipe.mjs";
import { summarizePops } from "../runtime/pop-meter.mjs";
import {
  TRANSITION_FRAMES,
  breathLevelAtFrame,
  bridgePoseRuntimes,
  buildShotPoseTrack,
  smoothstep,
  withBreathHold,
  withOpenEyes,
} from "../runtime/pose-continuity.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

let cachedAssets;
async function loadRigAndPoses() {
  if (!cachedAssets) {
    const manifest = await loadManifest(path.join(root, "rig-v2", "runtime.json"));
    const scene = manifest.scenes[0];
    const columns = indexColumns(scene);
    const registry = await loadPoseRegistry(root, manifest);
    cachedAssets = { manifest, scene, columns, registry };
  }
  return cachedAssets;
}

test("Rule 11: transitions and breathing never alter Shaz_Master-P scale, position, or rotation", async () => {
  const { scene, columns, registry } = await loadRigAndPoses();
  const masterPeg = scene.nodes.find((node) => node.name === "Shaz_Master-P");
  assert.ok(masterPeg, "Shaz_Master-P peg must exist in rig manifest");

  const neutral = registry.byId.get("neutral-listening");
  const aha = registry.byId.get("aha");
  const confident = registry.byId.get("confident");
  const think = registry.byId.get("think");
  const baseNeutral = controlStateForNode(neutral.poseRuntime.sampleNodeAtFrame(masterPeg, columns, 1));
  const baseAha = controlStateForNode(aha.poseRuntime.sampleNodeAtFrame(masterPeg, columns, 1));
  const baseConfident = controlStateForNode(confident.poseRuntime.sampleNodeAtFrame(masterPeg, columns, 13));
  const baseThink = controlStateForNode(think.poseRuntime.sampleNodeAtFrame(masterPeg, columns, 3));

  for (const breath of [0, 0.5, 1]) {
    const held = withBreathHold(neutral.poseRuntime, { breath, amplitude: 1 });
    const state = controlStateForNode(held.sampleNodeAtFrame(masterPeg, columns, 1));
    assert.deepEqual(state.scale, baseNeutral.scale, `withBreathHold(${breath}) must not alter Shaz_Master-P scale`);
    assert.deepEqual(state.position, baseNeutral.position, `withBreathHold(${breath}) must not alter Shaz_Master-P position`);
    assert.equal(state.rotation, baseNeutral.rotation, `withBreathHold(${breath}) must not alter Shaz_Master-P rotation`);
  }

  for (const progress of [0.2, 0.5, 0.8]) {
    const midAha = controlStateForNode(
      bridgePoseRuntimes(neutral.poseRuntime, 1, aha.poseRuntime, 1, progress).sampleNodeAtFrame(masterPeg, columns, 1),
    );
    for (const axis of [0, 1]) {
      const lo = Math.min(baseNeutral.scale[axis], baseAha.scale[axis]) - 1e-9;
      const hi = Math.max(baseNeutral.scale[axis], baseAha.scale[axis]) + 1e-9;
      assert.ok(midAha.scale[axis] >= lo && midAha.scale[axis] <= hi);
      assert.ok(Math.abs(midAha.scale[axis] - 1) < 1e-3);
    }
    const midThink = controlStateForNode(
      bridgePoseRuntimes(confident.poseRuntime, 13, withOpenEyes(think.poseRuntime, 7), 3, progress).sampleNodeAtFrame(masterPeg, columns, 3),
    );
    for (const axis of [0, 1]) {
      const lo = Math.min(baseConfident.scale[axis], baseThink.scale[axis]) - 1e-9;
      const hi = Math.max(baseConfident.scale[axis], baseThink.scale[axis]) + 1e-9;
      assert.ok(midThink.scale[axis] >= lo && midThink.scale[axis] <= hi);
      assert.ok(Math.abs(midThink.scale[axis] - 1) < 1e-3);
    }
  }
});

test("living hold breathes downward-only on twos and skips chin OL_Hand overlay arm", async () => {
  const { scene, columns, registry } = await loadRigAndPoses();
  const rigPeg = scene.nodes.find((node) => node.name === "Shaz_Rig-P");
  const leftArmPeg = scene.nodes.find((node) => node.name === "Left_Arm_Pivot-P");
  assert.ok(rigPeg && leftArmPeg);

  const neutral = registry.byId.get("neutral-listening");
  const think = registry.byId.get("think");

  assert.equal(withBreathHold(neutral.poseRuntime, { breath: 0, amplitude: 1 }), neutral.poseRuntime);

  const seenLevels = new Set();
  for (let g = 0; g < 48; g += 2) {
    const level = breathLevelAtFrame(g);
    assert.equal(breathLevelAtFrame(g + 1), level, "breath must hold on twos");
    assert.ok(level >= 0 && level <= 1);
    seenLevels.add(level);
  }
  assert.ok(seenLevels.size >= 8 && seenLevels.size <= 13, "48f twos breath cycle should stay quantized cleanly");

  const baseRig = controlStateForNode(neutral.poseRuntime.sampleNodeAtFrame(rigPeg, columns, 1));
  const exhaledRig = controlStateForNode(
    withBreathHold(neutral.poseRuntime, { breath: 1, amplitude: 1 }).sampleNodeAtFrame(rigPeg, columns, 1),
  );
  assert.ok(exhaledRig.position[1] < baseRig.position[1], "exhale must settle downward (never climb toward photo seam)");

  const baseThinkArm = controlStateForNode(think.poseRuntime.sampleNodeAtFrame(leftArmPeg, columns, 49));
  const heldThinkArm = controlStateForNode(
    withBreathHold(think.poseRuntime, { breath: 1, amplitude: 1 }).sampleNodeAtFrame(leftArmPeg, columns, 49),
  );
  assert.deepEqual(heldThinkArm, baseThinkArm, "OL_Hand chin arm must stay anchored while Head-P owns OL_Hand");
});

test("buildShotPoseTrack bridges adjacent shots smoothly, protects think eyes/OL_Hand, and resets on cards", async () => {
  const { scene, registry } = await loadRigAndPoses();
  const neutralPose = registry.byId.get("neutral-listening");
  const leftEyeNode = scene.nodes.find((node) => node.name === "Left_Eye");
  const olHandNode = scene.nodes.find((node) => node.name === "OL_Hand");
  const leftHandNode = scene.nodes.find((node) => node.name === "Left_Hand");
  assert.ok(leftEyeNode && olHandNode && leftHandNode);

  const think = registry.byId.get("think");
  const expectedOpenEye = think.poseRuntime.resolveDrawing(leftEyeNode, 7);
  const expectedDropHand = think.poseRuntime.resolveDrawing(leftHandNode, 5);

  const shots = [
    { startFrame: 0, endFrameExclusive: 20, pose: "confident", top: { type: "none" } },
    { startFrame: 20, endFrameExclusive: 80, pose: "think", top: { type: "none" } },
    { startFrame: 80, endFrameExclusive: 120, pose: "aha", top: { type: "none" } },
    { startFrame: 120, endFrameExclusive: 140, pose: "present", top: { type: "card" } },
    { startFrame: 140, endFrameExclusive: 170, pose: "neutral-listening", top: { type: "none" } },
  ];

  const track = buildShotPoseTrack({ shots, registry, neutralPose });
  assert.equal(track.length, 170);

  // Entering think: frames 20..23 use think@3,3,4,5 without blink drawing "5"; 24..26 continue seamlessly 7,8,9 (no skip!).
  assert.deepEqual(track.slice(20, 27).map((e) => e.frame), [3, 3, 4, 5, 7, 8, 9]);
  for (let g = 20; g <= 23; g += 1) {
    const eye = track[g].runtime.resolveDrawing(leftEyeNode, track[g].frame);
    assert.ok(eye && eye.drawing !== "5", `think entry frame ${g} must keep open eyes (got ${eye?.drawing})`);
  }
  assert.deepEqual(track[22].runtime.resolveDrawing(leftEyeNode, track[22].frame), expectedOpenEye);
  assert.deepEqual(track[23].runtime.resolveDrawing(leftEyeNode, track[23].frame), expectedOpenEye);

  // Exiting think into aha: f=0 eases without popping drawings, then f=1..2 drop through think@5 -> think@4 (Left_Hand replaces OL_Hand).
  assert.deepEqual(track.slice(81, 83).map((e) => e.frame), [5, 4]);
  assert.equal(track[81].runtime.resolveDrawing(olHandNode, track[81].frame), null);
  assert.deepEqual(track[81].runtime.resolveDrawing(leftHandNode, track[81].frame), expectedDropHand);
  assert.equal(track[82].runtime.resolveDrawing(olHandNode, track[82].frame), null);
  assert.deepEqual(track[82].runtime.resolveDrawing(leftHandNode, track[82].frame), expectedDropHand);

  // Short aha shot (13 authored frames inside 40f hold) ramps subtle breathing after settling instead of freezing identically.
  const settledCacheKeys = new Set(track.slice(95, 120).map((e) => e.cacheKey));
  assert.ok(settledCacheKeys.size > 1, "held gesture past authored duration must breathe instead of freezing");

  // Card shot resets continuity: nulls inside card, clean neutral start without bleed after card.
  for (let g = 120; g < 140; g += 1) assert.equal(track[g], null);
  assert.equal(track[140].pose.id, "neutral-listening");
  assert.ok(!track[140].cacheKey.includes("->"), "post-card shot must not blend from card");
  const neutralKeys = new Set(track.slice(140, 170).map((e) => e.cacheKey));
  assert.ok(neutralKeys.size > 1, "neutral-listening hold must breathe instead of freezing on one image");
});

test("exiting raised gesture to neutral leads with upper arm and delays hand morph until forearm settles", async () => {
  const { scene, columns, registry } = await loadRigAndPoses();
  const neutralPose = registry.byId.get("neutral-listening");
  const aha = registry.byId.get("aha");
  const rightArmPeg = scene.nodes.find((node) => node.name === "Right_Arm_Pivot-P");
  const rightForePeg = scene.nodes.find((node) => node.name === "Right_Forearm_Pivot-P");
  const rightHandNode = scene.nodes.find((node) => node.name === "Right_Hand");
  assert.ok(rightArmPeg && rightForePeg && rightHandNode);

  const track = buildShotPoseTrack({
    shots: [
      { startFrame: 0, endFrameExclusive: 20, pose: "aha", top: { type: "none" } },
      { startFrame: 20, endFrameExclusive: 32, pose: "neutral-listening", top: { type: "none" } },
    ],
    registry,
    neutralPose,
  });

  const armFrac = (g) => {
    const start = controlStateForNode(aha.poseRuntime.sampleNodeAtFrame(rightArmPeg, columns, 13)).rotation;
    const end = controlStateForNode(neutralPose.poseRuntime.sampleNodeAtFrame(rightArmPeg, columns, 1)).rotation;
    const cur = controlStateForNode(track[g].runtime.sampleNodeAtFrame(rightArmPeg, columns, 1)).rotation;
    return (cur - start) / (end - start);
  };
  const foreFrac = (g) => {
    const start = controlStateForNode(aha.poseRuntime.sampleNodeAtFrame(rightForePeg, columns, 13)).rotation;
    const end = controlStateForNode(neutralPose.poseRuntime.sampleNodeAtFrame(rightForePeg, columns, 1)).rotation;
    const cur = controlStateForNode(track[g].runtime.sampleNodeAtFrame(rightForePeg, columns, 1)).rotation;
    return (cur - start) / (end - start);
  };

  // At midpoint (f=2 -> frame 22), shoulder leads elbow cleanly so arm folds down near ribs instead of flapping out.
  assert.ok(armFrac(22) > foreFrac(22) + 0.15, "upper arm must lead forearm back into torso");
  // Pointing hand ("9") holds until after midpoint (f=2), only becoming neutral ("1") once forearm drops (f=3).
  assert.equal(track[22].runtime.resolveDrawing(rightHandNode, 1).drawing, "9");
  assert.equal(track[23].runtime.resolveDrawing(rightHandNode, 1).drawing, "1");
});

test("continuity keeps renderer and pop-meter contract invariants intact", async () => {
  const [renderSrc, popSrc] = await Promise.all([
    fs.readFile(path.join(root, "runtime", "render-story.mjs"), "utf8"),
    fs.readFile(path.join(root, "runtime", "pop-meter.mjs"), "utf8"),
  ]);
  assert.match(renderSrc, /buildShotPoseTrack/);
  assert.match(popSrc, /buildShotPoseTrack/);
  assert.doesNotMatch(renderSrc, /pose-blend|blendPoseRuntimes/);
  assert.equal(TRANSITION_FRAMES, 6);
  assert.equal(smoothstep(0), 0);
  assert.equal(smoothstep(1), 1);

  // Smooth multi-frame change should never be flagged by pop-meter.
  const smooth = summarizePops({
    cuts: [{ frame: 50, from: "neutral-listening", to: "aha", change: 0.9, before: [0.05, 0.05], after: [2.1, 2.2] }],
  });
  assert.equal(smooth.pops, 0);
});
