// Which recipe frame a pose shows on each frame of a shot. Shared by every renderer so the rule cannot drift.

// "think" opens on closed-blink frames 1-6, so a shot starts at frame 7. The whole shot is shifted by the
// same amount; resetting to normal counting after 6 frames rewound the pose (frame 12 -> 7) and made the
// arm jump on every think shot (2026-12-04).
// "shrug" and "excited-celebration" open on closed-eye frames 1-2: starting there flashed Shaz's eyes shut
// for a frame at every pose change (2026-12-07). tests/pose-frames.test.mjs checks every recipe in poses/
// starts with its eyes open, so a new pose that opens on a blink fails the tests until it is listed here.
export const POSE_START_FRAME = Object.freeze({ think: 7, shrug: 3, "excited-celebration": 3 });

// "shrug" and "excited-celebration" return to resting arms-down + blink in frames 25-31 of their
// authored recipes. Clamping held beats at their peak frame keeps them holding cleanly instead of
// dropping dead back to neutral mid-sentence.
export const POSE_HOLD_FRAME = Object.freeze({ shrug: 22, "excited-celebration": 22 });

/** 1-based recipe frame for a 0-based frame inside a shot. Never goes backwards; holds at peak. */
export function recipeFrameForShot(poseId, localFrame, recipeFrames) {
  const start = POSE_START_FRAME[poseId] ?? 1;
  const maxHold = POSE_HOLD_FRAME[poseId] ? Math.min(recipeFrames, POSE_HOLD_FRAME[poseId]) : recipeFrames;
  return Math.min(maxHold, start + localFrame);
}
