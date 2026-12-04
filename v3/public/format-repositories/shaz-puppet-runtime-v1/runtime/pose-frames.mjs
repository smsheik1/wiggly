// Which recipe frame a pose shows on each frame of a shot. Shared by every renderer so the rule cannot drift.

// "think" opens on closed-blink frames 1-6, so a shot starts at frame 7. The whole shot is shifted by the
// same amount; resetting to normal counting after 6 frames rewound the pose (frame 12 -> 7) and made the
// arm jump on every think shot (2026-12-04).
export const POSE_START_FRAME = Object.freeze({ think: 7 });

/** 1-based recipe frame for a 0-based frame inside a shot. Never goes backwards; holds the last frame. */
export function recipeFrameForShot(poseId, localFrame, recipeFrames) {
  const start = POSE_START_FRAME[poseId] ?? 1;
  return Math.min(recipeFrames, start + localFrame);
}
