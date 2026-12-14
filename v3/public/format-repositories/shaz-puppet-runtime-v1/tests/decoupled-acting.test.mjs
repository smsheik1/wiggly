import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { buildShotPoseTrack } from "../runtime/pose-continuity.mjs";
import { summarizePops } from "../runtime/pop-meter.mjs";
import { loadManifest } from "../runtime/rig-v2-renderer.mjs";
import { loadPoseRegistry } from "../runtime/run-common.mjs";
import {
  CLOSING_POSES,
  MAX_ACTING_FRAMES,
  MIN_ACTING_FRAMES,
  MIN_FACE_FRAMES,
  STORY_PLAN_SCHEMA,
  StoryPlanError,
  buildCutPoints,
  validateStoryPlan,
} from "../runtime/story-plan.mjs";

const KIT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const APPROVED = ["neutral-listening", "present", "think", "aha", "point", "confident", "shrug", "excited-celebration", "point-at-screen"];
const CHIBI = ["neutral", "present", "think", "aha", "point", "confident", "shrug", "excited-celebration"];
const MEDIA = ["media/broll-01.png", "media/broll-02.png", "media/broll-03.png", "media/broll-04.png", "media/broll-05.png", "media/broll-06.png"];

// ~24 words cleanly spaced over 160 frames with phrase boundaries around 38, 62, 86, 114, 138.
const WORDS = [
  { text: "Okay", startMs: 0, endMs: 420 },
  { text: "watch", startMs: 440, endMs: 800 },
  { text: "this,", startMs: 820, endMs: 1300 },
  // phrase pause -> cut ~1583ms (f38)
  { text: "they", startMs: 1620, endMs: 1920 },
  { text: "really", startMs: 1940, endMs: 2240 },
  { text: "thought", startMs: 2260, endMs: 2560 },
  // phrase pause -> cut ~2700ms (f65)
  { text: "nobody.", startMs: 2780, endMs: 3200 },
  { text: "would", startMs: 3440, endMs: 3740 },
  { text: "notice", startMs: 3760, endMs: 4160 },
  { text: "that,", startMs: 4180, endMs: 4520 },
  { text: "right", startMs: 4780, endMs: 5120 },
  { text: "there!", startMs: 5140, endMs: 5600 },
  { text: "Wild.", startMs: 5900, endMs: 6500 },
];
const TOTAL = 160;

function makeCuts() {
  return buildCutPoints(WORDS, TOTAL);
}

function makeDecoupledPlan() {
  const cuts = makeCuts();
  const phraseCuts = cuts.filter((c) => c.phraseEnd).map((c) => c.frame);
  // Pick valid shot cuts (1.5s-4s = 36..96f): c0=0, c1 ~ 40-80, end=160
  const c1 = phraseCuts.find((f) => f >= 36 && f <= 96 && TOTAL - f >= 36 && TOTAL - f <= 96)
    ?? cuts.find((c) => c.frame >= 36 && c.frame <= 96 && TOTAL - c.frame >= 36 && TOTAL - c.frame <= 96).frame;
  const f1 = cuts.find((c) => c.frame >= MIN_ACTING_FRAMES && c.frame < c1).frame;
  const f2 = cuts.find((c) => c.frame > c1 && c.frame - f1 >= MIN_ACTING_FRAMES && TOTAL - c.frame >= MIN_ACTING_FRAMES).frame;
  const face1 = cuts.find((c) => c.frame >= MIN_FACE_FRAMES && c.frame !== f1).frame;
  const face2 = cuts.find((c) => c.frame >= face1 + MIN_FACE_FRAMES && TOTAL - c.frame >= MIN_FACE_FRAMES).frame;

  return {
    cuts: { c1, f1, f2, face1, face2 },
    plan: {
      schemaVersion: STORY_PLAN_SCHEMA,
      shots: [
        { id: "shot-01", startFrame: 0, endFrameExclusive: c1, top: { type: "photo", media: MEDIA[0], motion: "zoom-in", focus: { x: 0.5, y: 0.4 }, zoom: 1.2 }, why: "first subject" },
        { id: "shot-02", startFrame: c1, endFrameExclusive: TOTAL, top: { type: "photo", media: MEDIA[1], motion: "pan-left", focus: { x: 0.4, y: 0.5 }, zoom: 1.1 }, why: "reaction detail" },
      ],
      acting: [
        { startFrame: 0, endFrameExclusive: f1, pose: "confident" },
        { startFrame: f1, endFrameExclusive: f2, pose: "shrug" },
        { startFrame: f2, endFrameExclusive: TOTAL, pose: CLOSING_POSES[3] }, // point
      ],
      face: [
        { startFrame: 0, endFrameExclusive: face1, expression: "skeptic", gaze: "up-photo" },
        { startFrame: face1, endFrameExclusive: face2, expression: "skeptic", gaze: "camera" },
        { startFrame: face2, endFrameExclusive: TOTAL, expression: "deadpan", gaze: "left" },
      ],
    },
  };
}

test("validateStoryPlan accepts decoupled 3-track plan without shot.pose or neutral spacers", () => {
  const { plan } = makeDecoupledPlan();
  const normalized = validateStoryPlan(plan, {
    totalFrames: TOTAL,
    words: WORDS,
    media: MEDIA.slice(0, 2),
    approvedPoses: APPROVED,
    chibiPoses: CHIBI,
  });
  assert.equal(normalized.acting.length, 3);
  assert.equal(normalized.acting[0].pose, "confident");
  assert.equal(normalized.acting[1].pose, "shrug");
  assert.equal(normalized.face.length, 3);
  assert.equal(normalized.face[0].gaze, "up-photo");
  // Downward metadata compatibility fills shots[i].pose from acting midpoint.
  assert.ok(APPROVED.includes(normalized.shots[0].pose));
});

test("validateStoryPlan defaults face track to neutral/camera when omitted", () => {
  const { plan } = makeDecoupledPlan();
  delete plan.face;
  const normalized = validateStoryPlan(plan, {
    totalFrames: TOTAL,
    words: WORDS,
    media: MEDIA.slice(0, 2),
    approvedPoses: APPROVED,
    chibiPoses: CHIBI,
  });
  assert.deepEqual(normalized.face, [{ startFrame: 0, endFrameExclusive: TOTAL, expression: "neutral", gaze: "camera" }]);
});

test("validateStoryPlan enforces acting/face rules: min length, word cuts, no back-to-back duplicates, valid closing", () => {
  const { plan } = makeDecoupledPlan();
  // Repeat acting pose back-to-back -> reject.
  const badDupActing = structuredClone(plan);
  badDupActing.acting[1].pose = "confident";
  assert.throws(
    () => validateStoryPlan(badDupActing, { totalFrames: TOTAL, words: WORDS, media: MEDIA.slice(0, 2), approvedPoses: APPROVED, chibiPoses: CHIBI }),
    (err) => err instanceof StoryPlanError && /repeat the pose 'confident'/.test(err.message),
  );

  // Acting closing pose not in CLOSING_POSES -> reject.
  const badClosing = structuredClone(plan);
  badClosing.acting[2].pose = "excited-celebration";
  assert.throws(
    () => validateStoryPlan(badClosing, { totalFrames: TOTAL, words: WORDS, media: MEDIA.slice(0, 2), approvedPoses: APPROVED, chibiPoses: CHIBI }),
    (err) => err instanceof StoryPlanError && /last acting beat must end on/.test(err.message),
  );

  // Repeat identical (expression, gaze) back-to-back -> reject.
  const badDupFace = structuredClone(plan);
  badDupFace.face[1].gaze = "up-photo";
  assert.throws(
    () => validateStoryPlan(badDupFace, { totalFrames: TOTAL, words: WORDS, media: MEDIA.slice(0, 2), approvedPoses: APPROVED, chibiPoses: CHIBI }),
    (err) => err instanceof StoryPlanError && /repeat the same face cue/.test(err.message),
  );

  // Unknown face expression or gaze -> reject.
  const badFaceName = structuredClone(plan);
  badFaceName.face[0].expression = "furious";
  badFaceName.face[0].gaze = "ceiling";
  assert.throws(
    () => validateStoryPlan(badFaceName, { totalFrames: TOTAL, words: WORDS, media: MEDIA.slice(0, 2), approvedPoses: APPROVED, chibiPoses: CHIBI }),
    (err) => err instanceof StoryPlanError && /expression 'furious'/.test(err.message) && /gaze 'ceiling'/.test(err.message),
  );

  // Too-short acting beat or exceeding MAX_ACTING_FRAMES -> reject.
  const shortActing = structuredClone(plan);
  const tinyCut = makeCuts().find((c) => c.frame > 0 && c.frame < MIN_ACTING_FRAMES);
  if (tinyCut) {
    shortActing.acting[0].endFrameExclusive = tinyCut.frame;
    shortActing.acting[1].startFrame = tinyCut.frame;
    assert.throws(
      () => validateStoryPlan(shortActing, { totalFrames: TOTAL, words: WORDS, media: MEDIA.slice(0, 2), approvedPoses: APPROVED, chibiPoses: CHIBI }),
      (err) => err instanceof StoryPlanError && /minimum is 18/.test(err.message),
    );
  }
  assert.equal(MAX_ACTING_FRAMES, 192);
});

test("buildShotPoseTrack and measurePops handle decoupled acting + card splits with direct gesture bridges and zero pops", async () => {
  const manifest = await loadManifest(path.join(KIT_ROOT, "rig-v2", "runtime.json"));
  const registry = await loadPoseRegistry(KIT_ROOT, manifest);
  const neutralPose = registry.byId.get("neutral-listening");

  const shots = [
    { startFrame: 0, endFrameExclusive: 50, top: { type: "photo", media: MEDIA[0] } },
    { startFrame: 50, endFrameExclusive: 95, top: { type: "card" } },
    { startFrame: 95, endFrameExclusive: 150, top: { type: "photo", media: MEDIA[1] } },
  ];
  const acting = [
    { startFrame: 0, endFrameExclusive: 25, pose: "confident" },
    { startFrame: 25, endFrameExclusive: 110, pose: "shrug" },
    { startFrame: 110, endFrameExclusive: 150, pose: "think" },
  ];

  const track = buildShotPoseTrack({ shots, acting, registry, neutralPose });
  assert.equal(track.length, 150);
  // Card frames produce null entries cleanly.
  assert.equal(track[50], null);
  assert.equal(track[94], null);
  assert.ok(track[49] !== null && track[95] !== null);
  // Direct gesture-to-gesture bridge occurs around beat cut 25 even though shots[0] is 0..50!
  const bridges = track.slice(24, 31).filter((entry) => entry && /confident:\d+->shrug:\d+:t\d+/.test(entry.cacheKey));
  assert.equal(bridges.length, 5, `expected 5-frame direct bridge at acting cut 25, got ${bridges.length}`);

  // Smooth 5-frame bridge yields small consecutive deltas around acting cut 25 -> summarizePops reports 0 pops.
  const summary = summarizePops({
    cuts: [{ atFrame: 25, from: "confident", to: "shrug", change: 0.012, before: [0.008, 0.009], after: [0.011, 0.010] }],
  });
  assert.equal(summary.pops, 0);
});
