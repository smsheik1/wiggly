// Guardrails for the layout B story plan. Each rule here came from a real failure:
// - cuts mid-sentence and 0.2s flicker shots at the end (old Jev director, 2026-11-25)
// - photos picked in file order, the same zoom-in on every photo (old Jev director)
// - 7-8s holds, one photo for the whole video, blank picture cards (old agent director)
import assert from "node:assert/strict";
import test from "node:test";

import {
  MAX_SHOT_FRAMES,
  MIN_SHOT_FRAMES,
  StoryPlanError,
  buildCutPoints,
  frameToMs,
  validateStoryPlan,
} from "../runtime/story-plan.mjs";

// 60 words, 300ms each with a 100ms gap; every 7th word ends a sentence.
const WORDS = Array.from({ length: 60 }, (_, i) => ({
  text: (i + 1) % 7 === 0 ? `w${i}.` : `w${i}`,
  startMs: i * 400,
  endMs: i * 400 + 300,
}));
const TOTAL = 576;
const MEDIA = Array.from({ length: 7 }, (_, i) => `media/broll-0${i + 1}.png`);
const POSES = ["neutral-listening", "present", "think", "aha", "point", "confident", "shrug", "excited-celebration", "point-at-screen"];
const CHIBI = ["talk-gesture", "present-card", "think-chin", "shrug-open", "point-emphasis"];
const CTX = { totalFrames: TOTAL, words: WORDS, media: MEDIA, approvedPoses: POSES, chibiPoses: CHIBI, closeupLooks: ["sunny-blob", "night-oval"], closeupLayouts: ["classic", "punch-in"] };

// Phrase ends fall at frames 66, 133, 200, 268, 335, 402, 469, 536.
const CUTS = [0, 66, 133, 200, 268, 335, 402, 469, 536, TOTAL];
const MOTIONS = ["zoom-in", "pan-left", "zoom-out", "pan-right"];
const PLAN_POSES = ["present", "neutral-listening", "think", "neutral-listening", "aha", "neutral-listening", "point", "neutral-listening", "think"];

function validPlan() {
  return {
    shots: CUTS.slice(0, -1).map((start, i) => ({
      id: `shot-${i + 1}`,
      startFrame: start,
      endFrameExclusive: CUTS[i + 1],
      pose: PLAN_POSES[i],
      top: { type: "photo", media: MEDIA[i % MEDIA.length], motion: MOTIONS[i % MOTIONS.length] },
      why: `photo ${i + 1} matches the words`,
    })),
  };
}

function problemsOf(plan) {
  try {
    validateStoryPlan(plan, CTX);
  } catch (err) {
    assert.ok(err instanceof StoryPlanError, `expected StoryPlanError, got ${err}`);
    return err.problems;
  }
  return [];
}

function assertRejects(plan, pattern) {
  const problems = problemsOf(plan);
  assert.ok(problems.some((p) => pattern.test(p)), `expected a problem matching ${pattern}, got:\n${problems.join("\n")}`);
}

test("a plan that follows every rule passes and gets default framing", () => {
  const out = validateStoryPlan(validPlan(), CTX);
  assert.equal(out.shots.length, 9);
  assert.deepEqual(out.shots[0].top.focus, { x: 0.5, y: 0.5 });
  assert.equal(out.shots[0].top.zoom, 1);
});

test("cut points are never inside a word, and phrase ends are marked", () => {
  const points = buildCutPoints(WORDS, TOTAL);
  for (const p of points) {
    const ms = frameToMs(p.frame);
    assert.ok(!WORDS.some((w) => ms > w.startMs + 40 && ms < w.endMs - 40), `cut ${p.frame} lands inside a word`);
  }
  assert.deepEqual(points.filter((p) => p.phraseEnd).map((p) => p.frame), [66, 133, 200, 268, 335, 402, 469, 536]);
});

test("rejects a shot longer than 4s", () => {
  const plan = validPlan();
  plan.shots[0].endFrameExclusive = 133;
  plan.shots.splice(1, 1);
  assertRejects(plan, new RegExp(`maximum is ${MAX_SHOT_FRAMES}`));
});

test("rejects a flicker shot shorter than 1.5s", () => {
  const plan = validPlan();
  plan.shots[7].endFrameExclusive = 560;
  plan.shots[8].startFrame = 560;
  assertRejects(plan, new RegExp(`minimum is ${MIN_SHOT_FRAMES}`));
});

test("rejects a cut inside a word", () => {
  const plan = validPlan();
  plan.shots[0].endFrameExclusive = 70;
  plan.shots[1].startFrame = 70;
  assertRejects(plan, /not between two words/);
});

test("rejects a mid-phrase cut when a phrase end is in reach", () => {
  const plan = validPlan();
  plan.shots[0].endFrameExclusive = 56;
  plan.shots[1].startFrame = 56;
  assertRejects(plan, /mid-phrase/);
});

test("rejects plans that do not cover exactly the voice", () => {
  const plan = validPlan();
  plan.shots[8].endFrameExclusive = TOTAL - 10;
  assertRejects(plan, /end of the voice/);
});

test("rejects the same photo or the same camera move back to back", () => {
  const plan = validPlan();
  plan.shots[3].top.media = plan.shots[2].top.media;
  assertRejects(plan, /same photo back to back/);
  const plan2 = validPlan();
  plan2.shots[3].top.motion = plan2.shots[2].top.motion;
  assertRejects(plan2, /same camera move/);
});

test("rejects leaning on too few photos", () => {
  const plan = validPlan();
  plan.shots.forEach((s, i) => { s.top.media = MEDIA[i % 2]; });
  assertRejects(plan, /at least 5 different photos/);
});

test("rejects photos that are not the run's, unknown moves, and bad framing", () => {
  const plan = validPlan();
  plan.shots[1].top.media = "media/broll-99.png";
  plan.shots[2].top.motion = "spin";
  plan.shots[3].top.zoom = 4;
  plan.shots[4].top.focus = { x: 1.4, y: 0.5 };
  const problems = problemsOf(plan);
  assert.ok(problems.some((p) => /not one of the run's photos/.test(p)));
  assert.ok(problems.some((p) => /motion 'spin'/.test(p)));
  assert.ok(problems.some((p) => /zoom must be between/.test(p)));
  assert.ok(problems.some((p) => /focus must be/.test(p)));
});

test("rejects a photo shot without a reason it matches the words", () => {
  const plan = validPlan();
  delete plan.shots[2].why;
  assertRejects(plan, /why must say/);
});

test("rejects unapproved poses, repeated gestures and a non-question ending", () => {
  const plan = validPlan();
  plan.shots[1].pose = "facepalm";
  assertRejects(plan, /not an approved pose/);
  const plan2 = validPlan();
  plan2.shots[1].pose = "present";
  assertRejects(plan2, /repeat the pose 'present'/);
  const plan3 = validPlan();
  plan3.shots[8].pose = "excited-celebration";
  assertRejects(plan3, /last shot is Shaz asking the question/);
});

test("neutral-listening may repeat back to back", () => {
  const plan = validPlan();
  plan.shots[2].pose = "neutral-listening";
  assert.deepEqual(problemsOf(plan), []);
});

test("cards: at most one, never first or last, with clean short text", () => {
  const card = { type: "card", card: { headline: "17 NDAS SIGNED", badge: "SECRET", theme: "warm-red", icon: "star" }, chibiPose: "present-card" };
  const ok = validPlan();
  ok.shots[4].top = card;
  delete ok.shots[4].why;
  assert.deepEqual(problemsOf(ok), []);

  const two = validPlan();
  two.shots[3].top = card;
  two.shots[5].top = card;
  assertRejects(two, /at most 1 card shot/);

  const first = validPlan();
  first.shots[0].top = card;
  assertRejects(first, /must open on a photo/);

  const last = validPlan();
  last.shots[8].top = card;
  assertRejects(last, /last shot must be a photo/);

  const long = validPlan();
  long.shots[4].top = { ...card, card: { ...card.card, headline: "THIS HEADLINE IS FAR TOO LONG TO READ" } };
  assertRejects(long, /headline must be 1-28 characters/);
});

test("the director may pick the chibi close-up's look and layout, but only real ones", () => {
  const card = { type: "card", card: { headline: "17 NDAS SIGNED", badge: "SECRET", theme: "warm-red", icon: "star" }, chibiPose: "present-card" };
  const ok = validPlan();
  ok.shots[4].top = { ...card, closeup: { look: "night-oval", layout: "punch-in" } };
  delete ok.shots[4].why;
  assert.deepEqual(problemsOf(ok), []);

  const badLook = validPlan();
  badLook.shots[4].top = { ...card, closeup: { look: "disco-ball" } };
  assertRejects(badLook, /closeup.look must be one of sunny-blob, night-oval/);

  const badLayout = validPlan();
  badLayout.shots[4].top = { ...card, closeup: { layout: "sideways" } };
  assertRejects(badLayout, /closeup.layout must be one of classic, punch-in/);

  const notObject = validPlan();
  notObject.shots[4].top = { ...card, closeup: "night-oval" };
  assertRejects(notObject, /closeup must be/);
});

test("lists every broken rule at once so the agent can fix them all", () => {
  const plan = validPlan();
  plan.shots[1].pose = "facepalm";
  delete plan.shots[2].why;
  plan.shots[8].pose = "aha";
  assert.ok(problemsOf(plan).length >= 3);
});

// The opening headline (2026-12-28): the first frame had no words on it, so people scrolling with the sound off
// could not tell what the video was about.
test("the opening shot may carry a short headline, and it survives validation", () => {
  const plan = validPlan();
  plan.shots[0].top.headline = " HE CLONED THIS GAME IN 20 MINUTES ";
  const out = validateStoryPlan(plan, CTX);
  assert.equal(out.shots[0].top.headline, "HE CLONED THIS GAME IN 20 MINUTES");
  assert.equal("headline" in out.shots[1].top, false);
});

test("a headline is only for the opening shot, and never empty or too long to read", () => {
  const later = validPlan();
  later.shots[2].top.headline = "TOO LATE";
  assertRejects(later, /only the opening shot may have a headline/);
  for (const headline of ["", "   ", "X".repeat(35), 7]) {
    const plan = validPlan();
    plan.shots[0].top.headline = headline;
    assertRejects(plan, /headline must be 1-34 characters/);
  }
});

test("a photo shot may show a second, different photo beside the first", () => {
  const plan = validPlan();
  plan.shots[0].top.beside = { media: MEDIA[4], zoom: 1.3 };
  const out = validateStoryPlan(plan, CTX);
  assert.deepEqual(out.shots[0].top.beside, { media: MEDIA[4], focus: { x: 0.5, y: 0.5 }, zoom: 1.3 });
  assert.equal("beside" in out.shots[1].top, false);
  for (const [beside, why] of [[{ media: MEDIA[0] }, /must be a different photo/], [{ media: "media/none.png" }, /beside.media 'media\/none.png' is not one/], [{ media: MEDIA[4], zoom: 9 }, /beside.zoom must be between/], ["x", /beside.media/]]) {
    const bad = validPlan();
    bad.shots[0].top.beside = beside;
    assertRejects(bad, why);
  }
});
