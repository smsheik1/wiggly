// The acting director gives the agent the words, the vocabulary and the method, checks what comes back, retries with
// the exact problems, and fails loudly. No real agent is called here (fake askAgentFn).
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { AgentUnavailableError } from "../../../v3/lib/agent-bridge.ts";
import sharp from "../../../v3/public/format-repositories/shaz-puppet-runtime-v1/runtime/sharp.mjs";
import { FACES, HANDS, LEANS, MOVES } from "../../../v3/public/format-repositories/shaz-puppet-runtime-v1/runtime/performance.mjs";
import {
  ACTING_RECEIPT_FILE, ActingDirectorError, buildActingPrompt, directStoryWithAgent, planPerformanceWithAgent, readRecentOpenings,
  readRecentPerformances,
} from "../acting-director.mjs";
import { CandidateSkipError } from "../errors.mjs";

const WORDS = Array.from({ length: 30 }, (_, i) => ({
  text: i % 5 === 4 ? `w${i}.` : `w${i}`, startMs: i * 500, endMs: i * 500 + (i % 5 === 4 ? 200 : 460),
}));
const TOTAL = 360;
const PLAN = {
  shots: [
    { startFrame: 0, endFrameExclusive: 116, top: { type: "photo" }, why: "the gold car" },
    { startFrame: 116, endFrameExclusive: 176, top: { type: "card" } },
    { startFrame: 176, endFrameExclusive: 360, top: { type: "photo" }, why: "the traffic" },
  ],
};
const move = (at, kind, hands, lean, face) => ({ at, words: "...", doing: "tells us", move: kind, hands, lean, face });
const GOOD = { moves: [
  move(0, "hit", "thumb", "back", "happy"),
  move(60, "hit", "finger", "close", "curious"),
  move(108, "ease", "finger", "center", "flat"),
  move(156, "pop", "open", "far-back", "delighted"),
  move(216, "slow", "heart", "close", "sincere"),
  move(276, "hit", "hips", "back", "smug"),
  move(324, "ease", "hips", "forward", "smug"),
] };
const makeRun = async (name = "daily-2026-12-14-next") => {
  const run = path.join(await fs.mkdtemp(path.join(os.tmpdir(), "acting-director-")), name);
  await fs.mkdir(run, { recursive: true });
  return run;
};
const ask = (runDirectory, askAgentFn, more = {}) => planPerformanceWithAgent({
  runDirectory, transcript: { words: WORDS }, totalFrames: TOTAL, plan: PLAN, askAgentFn, ...more,
});

test("the brief carries every choice, the words with their frames, the pauses, and what covers him", () => {
  const prompt = buildActingPrompt({ story: { title: "Gold car" }, words: WORDS, totalFrames: TOTAL, shots: PLAN.shots, recent: ["opens show/happy"] });
  for (const id of [...Object.keys(HANDS), ...Object.keys(LEANS), ...Object.keys(FACES), ...Object.keys(MOVES)]) assert.ok(prompt.includes(`  - ${id}: `), id);
  assert.match(prompt, /DOING TO THE VIEWER/);
  assert.match(prompt, / 48 {2}w4\. {3}\(pause, 7 frames\)/);
  assert.match(prompt, /photo above him: the gold car/);
  assert.match(prompt, /116-176: a full-screen card covers him/);
  assert.match(prompt, /opens show\/happy/);
});

test("saves good acting and a receipt, using the director's model", async () => {
  const run = await makeRun();
  const seen = [];
  const { performance, attempts } = await ask(run, async (_p, options) => { seen.push(options); return GOOD; }, {
    config: { directorAgent: "claude", directorModel: "claude-opus-5-6", directorEffort: "high" },
  });
  assert.equal(attempts.length, 1);
  assert.equal(seen[0].agent, "claude");
  assert.equal(seen[0].model, "claude-opus-5-6");
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(run, "performance.json"), "utf8")), performance);
  assert.equal(JSON.parse(await fs.readFile(path.join(run, ACTING_RECEIPT_FILE), "utf8")).attempts.length, 1);
});

test("sends broken acting back with every problem", async () => {
  const prompts = [];
  const answers = [{ moves: GOOD.moves.map((m) => ({ ...m, hands: "show" })) }, GOOD];
  const { attempts } = await ask(await makeRun(), async (p) => { prompts.push(p); return answers.shift(); });
  assert.deepEqual(attempts.map((a) => a.ok), [false, true]);
  assert.match(prompts[1], /WAS REJECTED/);
  assert.match(prompts[1], /different gestures/);
});

test("three broken answers skip the story and save nothing; an unreachable agent stops at once", async () => {
  const run = await makeRun();
  await assert.rejects(ask(run, async () => ({ moves: [] })), (err) => (
    err instanceof ActingDirectorError && err instanceof CandidateSkipError && err.attempts.length === 3
  ));
  await assert.rejects(fs.access(path.join(run, "performance.json")));
  let calls = 0;
  await assert.rejects(ask(run, async () => { calls += 1; throw new AgentUnavailableError("not signed in"); }), AgentUnavailableError);
  assert.equal(calls, 1);
});

test("remembers how the last videos were acted, newest first, without tripping on broken ones", async () => {
  const run = await makeRun();
  const parent = path.dirname(run);
  for (const [name, text] of [["daily-2026-12-10-a", JSON.stringify(GOOD)], ["daily-2026-12-12-b", JSON.stringify({ moves: GOOD.moves.slice(1) })], ["daily-2026-12-13-c", "{bad"]]) {
    await fs.mkdir(path.join(parent, name));
    await fs.writeFile(path.join(parent, name, "performance.json"), text);
  }
  const recent = readRecentPerformances(run);
  assert.equal(recent.length, 2);
  assert.match(recent[0], /^opens finger\/curious, closes hips\/smug; hands: finger > open > heart > hips$/);
});

test("directs the shots first, then the acting over them; without acting no plan is left behind", async () => {
  const run = await makeRun();
  await fs.mkdir(path.join(run, "media"));
  const media = [1, 2, 3, 4, 5, 6].map((n) => `media/broll-0${n}.png`);
  for (const m of media) await sharp({ create: { width: 64, height: 48, channels: 3, background: "#456" } }).png().toFile(path.join(run, m));
  const shots = media.map((m, i) => ({
    startFrame: i ? i * 60 - 4 : 0, endFrameExclusive: i === 5 ? TOTAL : (i + 1) * 60 - 4, why: `photo ${i} fits`,
    top: { type: "photo", media: m, motion: i % 2 ? "zoom-in" : "zoom-out" },
  }));
  const prompts = [];
  const direct = (acting) => directStoryWithAgent({
    runDirectory: run, transcript: { words: WORDS }, totalFrames: TOTAL,
    askAgentFn: async (p) => { prompts.push(p); return /character animator/.test(p) ? acting : { shots }; },
  });
  const out = await direct(GOOD);
  assert.equal(out.plan.performed, true);
  assert.equal(out.performance.moves.length, 7);
  assert.equal(out.attempts.length, 2);
  assert.match(prompts[1], /photo 3 fits/);
  await assert.rejects(direct({ moves: [] }), ActingDirectorError);
  await assert.rejects(fs.access(path.join(run, "story-plan.json")));
});

test("a video that opens like a recent one is sent back", async () => {
  const run = await makeRun();
  const recent = path.join(path.dirname(run), "daily-2026-12-13-before");
  await fs.mkdir(recent);
  await fs.writeFile(path.join(recent, "performance.json"), JSON.stringify(GOOD));
  assert.deepEqual(readRecentOpenings(run), ["thumb"]);
  const prompts = [];
  const answers = [GOOD, { moves: GOOD.moves.map((m, i) => (i ? m : { ...m, hands: "listen" })) }];
  const { performance } = await ask(run, async (prompt) => { prompts.push(prompt); return answers.shift(); });
  assert.match(prompts[0], /opened with thumb/);
  assert.match(prompts[1], /like a recent video/);
  assert.equal(performance.moves[0].hands, "listen");
});
