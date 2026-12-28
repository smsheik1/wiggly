// The story director hands the agent the photos and timed words, checks its plan, retries with
// the exact problems, and fails loudly. No real agent is called here (fake askAgentFn).
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import sharp from "../../../v3/public/format-repositories/shaz-puppet-runtime-v1/runtime/sharp.mjs";
import { AgentUnavailableError } from "../../../v3/lib/agent-bridge.ts";
import {
  PHOTO_SHEET_FILE,
  StoryDirectorError,
  planStoryWithAgent,
} from "../story-director.mjs";

const WORDS = Array.from({ length: 60 }, (_, i) => ({
  text: (i + 1) % 7 === 0 ? `w${i}.` : `w${i}`,
  startMs: i * 400,
  endMs: i * 400 + 300,
}));
const TRANSCRIPT = { words: WORDS };
const TOTAL = 576;
const CUTS = [0, 66, 133, 200, 268, 335, 402, 469, 536, TOTAL];
const MOTIONS = ["zoom-in", "pan-left", "zoom-out", "pan-right"];
const POSES = ["present", "neutral-listening", "think", "neutral-listening", "aha", "neutral-listening", "point", "neutral-listening", "think"];

function plan(mediaFor = (i) => `media/broll-0${(i % 7) + 1}.png`) {
  return {
    schemaVersion: "shaz-story-plan-v1",
    shots: CUTS.slice(0, -1).map((start, i) => ({
      id: `shot-${i + 1}`,
      startFrame: start,
      endFrameExclusive: CUTS[i + 1],
      pose: POSES[i],
      top: { type: "photo", media: mediaFor(i), motion: MOTIONS[i % MOTIONS.length], focus: { x: 0.5, y: 0.4 }, zoom: 1.2 },
      why: "matches the words",
    })),
  };
}

async function makeRun({ photos = 7 } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "story-director-"));
  await fs.mkdir(path.join(dir, "media"), { recursive: true });
  for (let i = 1; i <= photos; i += 1) {
    await sharp({ create: { width: 320, height: 180, channels: 3, background: { r: 30 * i, g: 80, b: 120 } } })
      .png().toFile(path.join(dir, "media", `broll-0${i}.png`));
  }
  await fs.writeFile(path.join(dir, "media-sources.json"), JSON.stringify({
    items: [{ file: "media/broll-02.png", query: "police car outside the house" }],
  }));
  return dir;
}

test("the agent gets the photo sheet, every photo, the timed cut points and the rules", async () => {
  const runDirectory = await makeRun();
  const calls = [];
  const { plan: out } = await planStoryWithAgent({
    runDirectory,
    transcript: TRANSCRIPT,
    totalFrames: TOTAL,
    story: { title: "Brother heist" },
    config: { judgeModel: "claude-opus-5-6" },
    askAgentFn: async (prompt, options) => { calls.push({ prompt, options }); return plan(); },
  });
  assert.equal(calls.length, 1);
  const { prompt, options } = calls[0];
  const sheet = path.join(runDirectory, "director", PHOTO_SHEET_FILE);
  assert.ok(prompt.includes(sheet), "prompt names the photo sheet");
  for (let i = 1; i <= 7; i += 1) assert.ok(prompt.includes(path.join(runDirectory, "media", `broll-0${i}.png`)));
  assert.ok(prompt.includes("police car outside the house"), "prompt carries what each photo was searched for");
  assert.match(prompt, /CUT 66 \(phrase end\)/);
  assert.match(prompt, /Never pick a photo by its file order/);
  assert.doesNotMatch(prompt, /'acting'|'face'/, "Shaz's acting belongs to the acting director");
  assert.equal(options.agent, "agy");
  assert.equal(options.model, undefined, "agy default must not inherit judgeModel (claude-opus-5-6)");
  assert.equal(options.requireJson, true);
  assert.ok(options.readDirs.includes(path.join(runDirectory, "director")));
  assert.ok(options.readDirs.includes(path.join(runDirectory, "media")));
  const meta = await sharp(sheet).metadata();
  assert.ok(meta.width > 0 && meta.height > 0, "photo sheet was written");
  assert.equal(out.shots.length, 9);
  assert.equal(out.performed, true);
  const saved = JSON.parse(await fs.readFile(path.join(runDirectory, "story-plan.json"), "utf8"));
  assert.equal(saved.schemaVersion, "shaz-story-plan-v1");
  const receipt = JSON.parse(await fs.readFile(path.join(runDirectory, "story-director-receipt.json"), "utf8"));
  assert.equal(receipt.attempts.length, 1);
});

test("a broken plan is sent back with every problem, and the fixed plan is kept", async () => {
  const runDirectory = await makeRun();
  const prompts = [];
  const answers = [plan(() => "media/broll-01.png"), plan()];
  const { attempts } = await planStoryWithAgent({
    runDirectory,
    transcript: TRANSCRIPT,
    totalFrames: TOTAL,
    askAgentFn: async (prompt) => { prompts.push(prompt); return answers.shift(); },
  });
  assert.equal(attempts.length, 2);
  assert.equal(attempts[0].ok, false);
  assert.match(prompts[1], /WAS REJECTED/);
  assert.match(prompts[1], /at least 5 different photos/);
  assert.match(prompts[1], /same photo back to back/);
});

test("fails loudly after three broken plans and saves nothing", async () => {
  const runDirectory = await makeRun();
  await assert.rejects(
    planStoryWithAgent({
      runDirectory,
      transcript: TRANSCRIPT,
      totalFrames: TOTAL,
      askAgentFn: async () => ({ shots: [] }),
    }),
    (err) => err instanceof StoryDirectorError && /failed after 3 attempt/.test(err.message) && err.attempts.length === 3,
  );
  await assert.rejects(fs.access(path.join(runDirectory, "story-plan.json")));
});

test("an unavailable agent stops at once (no retries, no fallback plan)", async () => {
  const runDirectory = await makeRun();
  let calls = 0;
  await assert.rejects(
    planStoryWithAgent({
      runDirectory,
      transcript: TRANSCRIPT,
      totalFrames: TOTAL,
      askAgentFn: async () => { calls += 1; throw new AgentUnavailableError("claude is not signed in"); },
    }),
    (err) => err instanceof AgentUnavailableError,
  );
  assert.equal(calls, 1);
});

test("directorAgent routes to explicit claude or agy with its own model config", async () => {
  const runDirectory = await makeRun();
  const seen = [];
  await planStoryWithAgent({
    runDirectory,
    transcript: TRANSCRIPT,
    totalFrames: TOTAL,
    config: { directorAgent: "claude", judgeModel: "claude-opus-5-6" },
    askAgentFn: async (_prompt, options) => { seen.push(options); return plan(); },
  });
  await planStoryWithAgent({
    runDirectory,
    transcript: TRANSCRIPT,
    totalFrames: TOTAL,
    config: { directorAgent: "agy", directorModel: "gemini-4-hydrogen-xhigh", judgeModel: "claude-opus-5-6" },
    askAgentFn: async (_prompt, options) => { seen.push(options); return plan(); },
  });
  assert.equal(seen[0].agent, "claude");
  assert.equal(seen[0].model, "claude-opus-5-6");
  assert.equal(seen[1].agent, "agy");
  assert.equal(seen[1].model, "gemini-4-hydrogen-xhigh");
});

test("refuses to direct a run without photos", async () => {
  const runDirectory = await makeRun({ photos: 1 });
  await assert.rejects(
    planStoryWithAgent({ runDirectory, transcript: TRANSCRIPT, totalFrames: TOTAL, askAgentFn: async () => plan() }),
    (err) => err instanceof StoryDirectorError && /needs photos/.test(err.message),
  );
});

// 2026-12-28: Chibi Shaz has one job now, handing out the award; the headline is on the first frame of every video.
const AWARD_WORDS = WORDS.map((w, i) => (i === 45 ? { ...w, text: "Shameless" } : i === 46 ? { ...w, text: "Award." } : w));
const AWARD_SCRIPT = {
  headline: "HE CLONED THIS GAME IN 20 MINUTES",
  hook: { text: "He cloned it." },
  beats: [{ text: "xQc, you win today's Shameless Award." }],
  landing: { text: "Whose side are you on?" },
};
function awardPlan({ card = 6, chibiPose = "talk-gesture" } = {}) {
  const p = plan();
  if (card !== null) p.shots[card].top = { type: "card", chibiPose, closeup: { look: "coral-rays", layout: "classic" } };
  return p;
}
const direct = async (answers, script = AWARD_SCRIPT) => {
  const prompts = [];
  const result = await planStoryWithAgent({
    runDirectory: await makeRun(), script, transcript: { words: AWARD_WORDS }, totalFrames: TOTAL,
    askAgentFn: async (prompt) => { prompts.push(prompt); return answers.shift(); },
  });
  return { ...result, prompts };
};

test("the headline and the award card's words come from the show, not from the agent", async () => {
  const { plan: out, prompts, attempts } = await direct([awardPlan()]);
  assert.equal(attempts.length, 1);
  assert.equal(out.shots[0].top.headline, AWARD_SCRIPT.headline);
  assert.equal(out.shots[6].top.card.headline, "SHAMELESS AWARD");
  assert.match(prompts[0], /HE CLONED THIS GAME IN 20 MINUTES/);
  assert.match(prompts[0], /THE AWARD CARD, exactly one card shot/);
});

test("a plan without the award card, with it at the wrong moment, or ending head down is sent back", async () => {
  const { attempts } = await direct([awardPlan({ card: null }), awardPlan({ card: 3 }), awardPlan()]);
  assert.deepEqual(attempts.map((a) => a.ok), [false, false, true]);
  assert.match(attempts[0].problems[0], /must be on screen at frame 442/);
  assert.match(attempts[1].problems[0], /must be on screen at frame 442/);
  const sad = await direct([awardPlan({ chibiPose: "think-chin" }), awardPlan()]);
  assert.match(sad.attempts[0].problems[0], /chibiPose must be one of talk-gesture/);
});

test("a script without the award gets no card shot at all", async () => {
  const { attempts, prompts } = await direct([awardPlan(), plan()], { headline: "TWO WORDS", hook: { text: "Hi." }, beats: [], landing: { text: "Why?" } });
  assert.match(prompts[0], /no card shots/);
  assert.equal(attempts[0].ok, false);
  assert.equal(attempts[1].ok, true);
});
