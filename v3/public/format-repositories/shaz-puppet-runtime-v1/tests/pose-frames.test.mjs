import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { POSE_HOLD_FRAME, POSE_START_FRAME, recipeFrameForShot } from "../runtime/pose-frames.mjs";

// Bug class (2026-12-04): think skipped its closed-blink frames only for the shot's first 6 frames, then
// reset to normal counting, so the pose rewound from frame 12 to 7 and the arm jumped on every think shot.
test("a pose never plays backwards inside a shot", () => {
  for (const poseId of ["think", "present", "shrug", "aha"]) {
    let prev = 0;
    for (let f = 0; f < 120; f += 1) {
      const frame = recipeFrameForShot(poseId, f, 60);
      assert.ok(frame >= prev, `${poseId} went from recipe frame ${prev} to ${frame} at shot frame ${f}`);
      assert.ok(frame >= 1 && frame <= 60);
      prev = frame;
    }
  }
});

test("think skips its closed-blink opening frames for the whole shot", () => {
  assert.equal(recipeFrameForShot("think", 0, 60), POSE_START_FRAME.think);
  assert.equal(recipeFrameForShot("think", 6, 60), POSE_START_FRAME.think + 6);
  assert.equal(recipeFrameForShot("present", 0, 60), 1);
});

test("poses with authored return-to-neutral tails clamp at peak POSE_HOLD_FRAME", () => {
  for (const poseId of ["shrug", "excited-celebration"]) {
    assert.equal(recipeFrameForShot(poseId, 80, 31), POSE_HOLD_FRAME[poseId]);
  }
});

test("every renderer uses the shared pose-frame rule (no private think offsets)", () => {
  for (const file of ["render-story.mjs", "render-multi-shot.mjs"]) {
    const src = fs.readFileSync(new URL(`../runtime/${file}`, import.meta.url), "utf8");
    assert.match(src, /recipeFrameForShot\(/, `${file} must use recipeFrameForShot`);
    assert.doesNotMatch(src, /poseId === "think"/, `${file} must not special-case think on its own`);
  }
});

// Bug class (2026-12-07): shrug and excited-celebration open on closed-eye frames, so Shaz's eyes flashed
// shut at every pose change. Every pose recipe must start a shot with its eyes open.
test("every pose starts a shot with its eyes open (no blink on the first frame)", () => {
  const dir = new URL("../poses/", import.meta.url);
  const files = ["authored", "generated"].flatMap((sub) =>
    fs.readdirSync(new URL(`${sub}/`, dir)).filter((f) => f.endsWith(".json")).map((f) => new URL(`${sub}/${f}`, dir)));
  assert.ok(files.length >= 9, "expected the pose recipes on disk");
  const drawingAt = (keys = [], frame) => {
    let cur = "rig";
    for (const k of keys) if (k.frame <= frame) cur = k.drawing;
    return cur;
  };
  for (const file of files) {
    const recipe = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!recipe.drawings) continue;
    const start = recipeFrameForShot(recipe.id, 0, recipe.durationFrames || 1);
    for (const layer of ["Left_Pupil", "Right_Pupil"]) {
      assert.notEqual(
        drawingAt(recipe.drawings[layer], start), null,
        `${recipe.id} starts a shot on frame ${start} with ${layer} hidden (eyes closed); add it to POSE_START_FRAME`,
      );
    }
  }
});
