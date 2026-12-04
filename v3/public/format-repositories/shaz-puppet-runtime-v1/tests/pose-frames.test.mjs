import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { POSE_START_FRAME, recipeFrameForShot } from "../runtime/pose-frames.mjs";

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

test("every renderer uses the shared pose-frame rule (no private think offsets)", () => {
  for (const file of ["render-story.mjs", "render-multi-shot.mjs"]) {
    const src = fs.readFileSync(new URL(`../runtime/${file}`, import.meta.url), "utf8");
    assert.match(src, /recipeFrameForShot\(/, `${file} must use recipeFrameForShot`);
    assert.doesNotMatch(src, /poseId === "think"/, `${file} must not special-case think on its own`);
  }
});
