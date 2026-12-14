import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import sharp from "../../../v3/public/format-repositories/shaz-puppet-runtime-v1/runtime/sharp.mjs";
import { STORY_PLAN_SCHEMA, buildCutPoints } from "../../../v3/public/format-repositories/shaz-puppet-runtime-v1/runtime/story-plan.mjs";
import { buildStoryDirectorPrompt, planStoryWithAgent, readRecentPlanSummaries } from "../story-director.mjs";

const WORDS = [
  { text: "Okay", startMs: 0, endMs: 420 },
  { text: "watch", startMs: 440, endMs: 800 },
  { text: "this,", startMs: 820, endMs: 1300 },
  { text: "they", startMs: 1620, endMs: 1920 },
  { text: "really", startMs: 1940, endMs: 2240 },
  { text: "thought", startMs: 2260, endMs: 2560 },
  { text: "nobody.", startMs: 2780, endMs: 3200 },
  { text: "would", startMs: 3440, endMs: 3740 },
  { text: "notice", startMs: 3760, endMs: 4160 },
  { text: "that,", startMs: 4180, endMs: 4520 },
  { text: "right", startMs: 4780, endMs: 5120 },
  { text: "there!", startMs: 5140, endMs: 5600 },
  { text: "Wild.", startMs: 5900, endMs: 6500 },
];
const TOTAL = 160;

async function createTempRunsRoot() {
  return fs.mkdtemp(path.join(os.tmpdir(), "shaz-director-test-"));
}

async function seedPhotos(runDirectory, count = 2) {
  const mediaDir = path.join(runDirectory, "media");
  await fs.mkdir(mediaDir, { recursive: true });
  for (let i = 1; i <= count; i += 1) {
    const buf = await sharp({ create: { width: 120, height: 90, channels: 3, background: { r: 20 * i, g: 80, b: 140 } } }).png().toBuffer();
    await fs.writeFile(path.join(mediaDir, `broll-0${i}.png`), buf);
  }
}

test("buildStoryDirectorPrompt instructs 3 independent layers without present-opener lock", () => {
  const prompt = buildStoryDirectorPrompt({
    story: { title: "Test story" },
    words: WORDS,
    totalFrames: TOTAL,
    media: ["media/broll-01.png", "media/broll-02.png"],
    photoSheetPath: "/tmp/photo-sheet.png",
    photoPaths: ["/tmp/broll-01.png", "/tmp/broll-02.png"],
    approvedPoses: ["neutral-listening", "think", "confident", "shrug", "point", "present"],
    recentPlans: ["daily-2026-12-13: opener=present (neutral/camera), closer=shrug; acting: present -> think -> shrug"],
  });

  assert.match(prompt, /THREE independent layers/);
  assert.match(prompt, /'acting'/);
  assert.match(prompt, /'face'/);
  assert.match(prompt, /up-photo/);
  assert.match(prompt, /skeleton|neutral-listening|transition straight from gesture to gesture/);
  assert.doesNotMatch(prompt, /"pose": "present"/);
  assert.match(prompt, /RECENT VIDEOS ALREADY PUBLISHED/);
  assert.match(prompt, /daily-2026-12-13: opener=present/);
});

test("readRecentPlanSummaries reads newest sibling runs, excludes active run, and handles missing files", async () => {
  const runsRoot = await createTempRunsRoot();
  const oldRun = path.join(runsRoot, "daily-2026-12-10-a");
  const newRun = path.join(runsRoot, "daily-2026-12-12-b");
  const brokenRun = path.join(runsRoot, "daily-2026-12-13-broken");
  const currentRun = path.join(runsRoot, "daily-2026-12-14-current");
  await Promise.all([
    fs.mkdir(oldRun, { recursive: true }),
    fs.mkdir(newRun, { recursive: true }),
    fs.mkdir(brokenRun, { recursive: true }),
    fs.mkdir(currentRun, { recursive: true }),
  ]);
  await fs.writeFile(path.join(oldRun, "story-plan.json"), JSON.stringify({
    shots: [{ pose: "present" }, { pose: "shrug" }],
  }));
  await fs.writeFile(path.join(newRun, "story-plan.json"), JSON.stringify({
    shots: [{ pose: "think" }, { pose: "point" }],
    acting: [{ pose: "think" }, { pose: "confident" }, { pose: "point" }],
    face: [{ expression: "skeptic", gaze: "up-photo" }, { expression: "deadpan", gaze: "camera" }],
  }));
  await fs.writeFile(path.join(brokenRun, "story-plan.json"), "{bad json");
  await fs.writeFile(path.join(currentRun, "story-plan.json"), JSON.stringify({
    acting: [{ pose: "aha" }],
  }));

  const summaries = readRecentPlanSummaries(currentRun, 3);
  assert.equal(summaries.length, 2);
  assert.match(summaries[0], /^daily-2026-12-12-b: opener=think \(skeptic\/up-photo\), closer=point/);
  assert.match(summaries[1], /^daily-2026-12-10-a: opener=present \(neutral\/camera\), closer=shrug/);
});

test("planStoryWithAgent accepts 3-track decoupled JSON and injects sibling run memory", async () => {
  const runsRoot = await createTempRunsRoot();
  const prevRun = path.join(runsRoot, "daily-2026-12-13-prev");
  const runDir = path.join(runsRoot, "daily-2026-12-14-next");
  await fs.mkdir(prevRun, { recursive: true });
  await fs.writeFile(path.join(prevRun, "story-plan.json"), JSON.stringify({
    acting: [{ pose: "present" }, { pose: "shrug" }],
    face: [{ expression: "neutral", gaze: "camera" }],
  }));
  await seedPhotos(runDir, 2);

  const cuts = buildCutPoints(WORDS, TOTAL);
  const c1 = cuts.find((c) => c.phraseEnd && c.frame >= 36 && c.frame <= 96 && TOTAL - c.frame >= 36 && TOTAL - c.frame <= 96)?.frame
    ?? cuts.find((c) => c.frame >= 36 && c.frame <= 96 && TOTAL - c.frame >= 36 && TOTAL - c.frame <= 96).frame;
  const f1 = cuts.find((c) => c.frame >= 18 && c.frame < c1).frame;

  let seenPrompt = "";
  const { plan } = await planStoryWithAgent({
    runDirectory: runDir,
    transcript: { words: WORDS },
    totalFrames: TOTAL,
    askAgentFn: async (prompt) => {
      seenPrompt = prompt;
      return {
        schemaVersion: STORY_PLAN_SCHEMA,
        shots: [
          { id: "shot-01", startFrame: 0, endFrameExclusive: c1, top: { type: "photo", media: "media/broll-01.png", motion: "zoom-in", focus: { x: 0.5, y: 0.5 }, zoom: 1.2 }, why: "first photo" },
          { id: "shot-02", startFrame: c1, endFrameExclusive: TOTAL, top: { type: "photo", media: "media/broll-02.png", motion: "pan-left", focus: { x: 0.5, y: 0.5 }, zoom: 1.1 }, why: "second photo" },
        ],
        acting: [
          { startFrame: 0, endFrameExclusive: f1, pose: "confident" },
          { startFrame: f1, endFrameExclusive: TOTAL, pose: "point" },
        ],
        face: [
          { startFrame: 0, endFrameExclusive: f1, expression: "skeptic", gaze: "up-photo" },
          { startFrame: f1, endFrameExclusive: TOTAL, expression: "annoyed", gaze: "camera" },
        ],
      };
    },
  });

  assert.match(seenPrompt, /daily-2026-12-13-prev: opener=present/);
  assert.equal(plan.acting.length, 2);
  assert.equal(plan.face[0].expression, "skeptic");
  const mid = Math.floor(c1 / 2);
  assert.equal(plan.shots[0].pose, mid < f1 ? "confident" : "point");
});
