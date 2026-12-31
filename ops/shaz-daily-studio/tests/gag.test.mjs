// Drawn gags: the sheet's rules, the loop that draws, looks and judges, and practice mode, which must never post,
// never touch a finished video and never stop the day's posts. No real agent is called here (fake askAgentFn).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { AgentOutputError, AgentUnavailableError } from "../../../v3/lib/agent-bridge.ts";
import { GAG_FILE, GAG_RECEIPT_FILE, GagDirectorError, applyChanges, buildDrawPrompt, buildIdeaPrompt, gagWindow, makeGag, passes, readStory } from "../gag-director.mjs";
import { practiceGag } from "../gag-practice.mjs";
import { GagError, drawFrame, layerAt, posesIn, validateGag } from "../gags/contract.mjs";
import { LIBRARY } from "../gags/library.mjs";
import { framesToShow } from "../gags/render-gag.mjs";
import { GAG_FACES, GAG_HANDS } from "../gags/shaz-poses.mjs";

const EXAMPLES = path.join(import.meta.dirname, "..", "gags", "examples");
const load = (n) => JSON.parse(fs.readFileSync(path.join(EXAMPLES, `${n}.json`), "utf8"));
const OPEN = { allowedFrom: 96, allowedTo: 700 };
const broken = (change, window = OPEN) => {
  const gag = load("cat");
  change(gag);
  try { validateGag(gag, window); } catch (err) {
    assert.ok(err instanceof GagError, err.stack);
    return err.problems.join("\n");
  }
  return "";
};

test("both approved gags pass the rules and every frame of them draws", () => {
  for (const name of ["cat", "speed-bump"]) {
    const gag = validateGag(load(name), OPEN), poses = Object.fromEntries(posesIn(gag).map((p) => [p, `<image data-p="${p}"/>`]));
    for (let f = gag.from; f < gag.to; f += 7) {
      const svg = drawFrame(gag, f, poses);
      assert.doesNotMatch(svg, /undefined|NaN/, `${name} frame ${f}`);
    }
    assert.ok(framesToShow(gag, 20).length <= 20);
  }
});

test("the drawing sample in the brief is itself a legal drawing", () => {
  const gag = load("cat");
  Object.assign(gag.drawings, JSON.parse(fs.readFileSync(path.join(EXAMPLES, "drawing-sample.json"), "utf8")));
  validateGag(gag, OPEN);
});

test("a gag sheet is data: markup, code, files and links in it are refused or shown as plain text", () => {
  assert.match(broken((g) => { g.drawings.x = [["script", "alert(1)"]]; }), /unknown stroke/);
  assert.match(broken((g) => { g.drawings.x = [["constructor", "0,0 1,1"]]; }), /unknown stroke/);
  assert.match(broken((g) => { g.drawings.x = [["shape", "0,0 9,9 5,5", "url(https://x.test)"]]; }), /not a color/);
  assert.match(broken((g) => { g.drawings.x = [["shape", "0,0 9,9 5,5", '#fff"/><image href="file:///etc/passwd']]; }), /not a color/);
  assert.match(broken((g) => { g.drawings.x = [["use", "__proto__"]]; }), /no drawing called/);
  assert.match(broken((g) => { g.shots[0].layers[0].lib = "toString"; }), /not in the library/);
  const gag = load("cat");
  gag.drawings["prop drop"] = [["text", "<b>&\"", 0, 0, 40]];
  const svg = drawFrame(validateGag(gag, OPEN), 486, {});
  assert.ok(svg.includes("&lt;b&gt;&amp;&quot;"));
});

test("Shaz's cut-off waist may never show, not even for one frame of a hop", () => {
  assert.match(broken((g) => { g.shots[1].layers[0].keys[1][1].y = 1290; }), /cut at the waist/);
  assert.match(broken((g) => { g.shots[1].layers = g.shots[1].layers.filter((l) => l.lib !== "counter"); }), /cut at the waist/);
  // A counter with a visible left end does not cover him.
  assert.match(broken((g) => { g.shots[1].layers.find((l) => l.lib === "counter").keys[0][1].left = 372; }), /cut at the waist/);
});

test("the world stays black, white and gray; only props have color", () => {
  assert.match(broken((g) => { g.drawings.hen = [["shape", "0,0 90,0 50,80", "#ff0000"]]; }), /black, white and gray/);
  assert.equal(broken((g) => { g.drawings["prop hen"] = [["shape", "0,0 90,0 50,80", "#ff0000"]]; g.drawings.hen = [["shape", "0,0 90,0 50,80", "#e4e4e4"]]; }), "");
});

test("words stay in the picture and off the captions, and each problem is reported once, not once per frame", () => {
  const off = broken((g) => { g.shots[0].layers[2].keys[0][1].x = 60; });
  assert.match(off, /runs off the side/);
  assert.equal(off.match(/runs off the side/g).length, 1);
  // Sliding in from outside is fine.
  assert.equal(broken((g) => { const k = g.shots[0].layers[2].keys; k.push([k[0][0] + 4, { x: k[0][1].x }]); k[0][1].x = -300; }), "");
  assert.match(broken((g) => { g.shots[0].layers[3].keys[1][1].y = 200; }), /covers the captions/);
});

test("timing: inside the window, on the video's cuts, shots without gaps, never frozen", () => {
  assert.match(broken(() => {}, { allowedFrom: 96, allowedTo: 500 }), /stay inside frames 96-500/);
  assert.match(broken(() => {}, { ...OPEN, cuts: [300, 538] }), /"from" must be one of the video's own cuts/);
  assert.match(broken((g) => { g.shots[1].from += 5; }), /must start at frame 388/);
  assert.match(broken((g) => { g.shots.splice(1, 4, { from: 388, to: 538, layers: [{ shaz: true, keys: [[388, { y: 1930, pose: "hips/grin" }]] }] }); }), /nothing moves for more than/);
  assert.match(broken((g) => { g.shots[1].layers[0].keys[0][1].pose = "wave/grin"; }), /hands "wave"/);
});

test("keys hold until the next one, and changing the size also drops an old squash", () => {
  const layer = { draw: "a", keys: [[10, { x: 1, s: 2, sy: 1.5 }], [14, { x: 5 }], [20, { s: 1 }]] };
  assert.deepEqual([13, 14, 20].map((f) => { const { x, s, sy } = layerAt(layer, f); return [x, s, sy]; }), [[1, 2, 1.5], [5, 2, 1.5], [5, 1, 1]]);
});

// ---------------- the loop ----------------
const makeRuns = (n = 1) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gag-"));
  return Array.from({ length: n }, (_, i) => {
    const dir = path.join(root, `daily-2026-12-3${i}-aaaa`), write = (f, v) => fs.writeFileSync(path.join(dir, f), typeof v === "string" ? v : JSON.stringify(v));
    fs.mkdirSync(dir);
    write("script.json", { title: `Sony: careful? #${i + 1}` });
    write("transcript.json", { words: Array.from({ length: 64 }, (_, k) => ({ text: `w${k}`, startMs: k * 500, endMs: k * 500 + 400 })) });
    write("story-plan.json", { shots: [[0, 73], [73, 194], [194, 341], [341, 419], [419, 538], [538, 641], [641, 703, { type: "card", card: { icon: "trophy" } }], [703, 772]].map(([a, b, top]) => ({ startFrame: a, endFrameExclusive: b, top: top ?? { type: "photo" } })) });
    write("final-vertical.mp4", "the finished video");
    return dir;
  });
};
const IDEA = { ideas: [], video: 1, from: 341, to: 538, line: "like a cat", joke: "a cat pushes a glass", soundOff: "a cat", characters: "a cat", beats: [] };
const GOOD = { drawing: 8, clear: 8, funny: 8, broken: [], offLimits: null, advice: [], verdict: "good" };
/** Answers each kind of question from its own list; the last answer repeats. */
const fakeAgent = (answers, seen = []) => async (prompt, options) => {
  const kind = /Pick the ONE line/.test(prompt) ? "idea" : /You know nothing else about it/.test(prompt) ? "blind" : /You decide whether/.test(prompt) ? "judge" : /YOU HAVE ALREADY DRAWN IT/.test(prompt) ? "fix" : "draw";
  seen.push({ kind, prompt, options });
  const list = answers[kind], a = list.length > 1 ? list.shift() : list[0];
  if (a instanceof Error) throw a;
  return structuredClone(a);
};
const run = (runDirectories, answers, seen, more = {}) => makeGag({
  runDirectories, askAgentFn: fakeAgent({ idea: [IDEA], draw: [load("cat")], fix: [{ faults: [], changes: null }], blind: [{ whatHappens: "a cat", confusing: [] }], judge: [GOOD], ...answers }, seen),
  takePicturesFn: async (_g, dir, tag) => ({ shots: [{ path: path.join(dir, `${tag}.png`), what: "frames" }], all: [{ path: path.join(dir, `${tag}.png`), what: "frames" }] }),
  renderVideoFn: async ({ out }) => { fs.writeFileSync(out, "gag video"); return out; }, log: () => {}, ...more,
});

test("the window leaves out the opening, the award and the closing question", () => {
  const { window } = readStory(makeRuns()[0]);
  assert.deepEqual(window, { allowedFrom: 194, allowedTo: 641, cuts: [194, 341, 419, 538, 641] });
  assert.equal(gagWindow({ shots: [{ startFrame: 0 }, { startFrame: 200 }, { startFrame: 600 }] }).allowedTo, 600);
});

test("a good gag is saved next to the finished video, which is not touched", async () => {
  const [dir] = makeRuns(), seen = [];
  const r = await run([dir], {}, seen, { config: { directorAgent: "claude", directorModel: "claude-opus-5-6" } });
  assert.equal(r.status, "made");
  assert.equal(fs.readFileSync(path.join(dir, "final-vertical.mp4"), "utf8"), "the finished video");
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, GAG_FILE))).from, 341);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, GAG_RECEIPT_FILE))).status, "made");
  assert.deepEqual(seen.map((s) => s.kind), ["idea", "draw", "fix", "blind", "judge"]);
  assert.ok(seen.every((s) => s.options.model === "claude-opus-5-6" && s.options.requireJson));
  // It really looks at its pictures; the first viewer is not told the joke.
  assert.deepEqual(seen[2].options.readDirs, [path.join(dir, "gag")]);
  assert.doesNotMatch(seen[3].prompt, /pushes a glass/);
});

test("a broken sheet goes back with the exact problems, and only the broken part has to be sent again", async () => {
  const bad = load("cat"), seen = [];
  bad.shots[1].layers[0].keys[1][1].y = 1290;
  const fixed = { faults: ["waist"], changes: { layers: { "2.1": load("cat").shots[1].layers[0] } } };
  const r = await run(makeRuns(), { draw: [bad, new AgentOutputError("not json"), fixed] }, seen);
  assert.equal(r.status, "made");
  const draws = seen.filter((s) => s.kind === "draw");
  assert.match(draws[1].prompt, /cut at the waist/);
  assert.match(draws[1].prompt, /YOUR SHEET IS NOW THIS/);
  assert.match(draws[1].prompt, /Send only what changes/);
  assert.match(draws[2].prompt, /not one valid JSON object/);
});

test("corrections replace whole drawings, layers or shots, and anything else is refused", () => {
  const gag = load("cat"), layer = { lib: "word", keys: [] };
  const out = applyChanges(gag, { drawings: { hen: [["line", "0,0 9,9"]], "prop drop": null }, layers: { "1.1": null, "1.2": layer, "1.3": null }, shots: { 2: { from: 1 } } });
  assert.deepEqual(Object.keys(out.drawings), ["hen"]);
  assert.equal(out.shots[0].layers.length, gag.shots[0].layers.length - 2);
  assert.deepEqual(out.shots[0].layers[0], layer);
  assert.deepEqual(out.shots[1], { from: 1 });
  assert.equal(gag.shots[0].layers[0].lib, "cat", "the old sheet is not changed");
  for (const bad of [{ layers: { "9.1": layer } }, { layers: { 1: layer } }, { shots: { 9: {} } }, { title: "x" }, []]) assert.throws(() => applyChanges(gag, bad), GagError);
});

test("a gag that fails gets the viewer's notes and one more round; if it still fails it is not called good", async () => {
  const seen = [], bad = { ...GOOD, funny: 4, broken: ["frame 400: the paw misses the glass"] };
  const r = await run(makeRuns(), { judge: [bad], fix: [{ faults: [], changes: null }, { faults: ["paw"], changes: { layers: { "1.3": load("cat").shots[0].layers[2] } } }] }, seen);
  assert.equal(r.status, "not-good-enough");
  assert.match(seen.filter((s) => s.kind === "fix").at(-1).prompt, /the paw misses the glass/);
  assert.equal(seen.filter((s) => s.kind === "judge").length, 2);
});

test("passing needs every mark at the standard, nothing broken, nothing off limits", () => {
  assert.equal(passes(GOOD), true);
  for (const change of [{ drawing: 6 }, { clear: 6 }, { funny: 6 }, { broken: ["x"] }, { offLimits: "a real person" }]) assert.equal(passes({ ...GOOD, ...change }), false);
  assert.throws(() => passes({ drawing: "8" }), GagDirectorError);
});

test("no good line today is a normal answer, not a failure", async () => {
  assert.equal((await run(makeRuns(), { idea: [{ none: "all sad stories" }] })).status, "no-idea");
});

test("it gives up out loud: rules broken three times, the clock, or no agent", async () => {
  const [dir] = makeRuns();
  await assert.rejects(run([dir], { idea: [{ ...IDEA, from: 300 }] }), /still broke the rules after 3 tries/);
  let t = 0;
  await assert.rejects(run([dir], {}, [], { now: () => (t += 60_000 * 20) }), /took longer than 75 minutes/);
  await assert.rejects(run([dir], { draw: [new AgentUnavailableError("claude is logged out")] }), /logged out/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, GAG_RECEIPT_FILE))).status, "failed");
});

test("the briefs carry the tools, the words with their frames, and the rules about people", () => {
  const story = readStory(makeRuns()[0]), idea = buildIdeaPrompt({ stories: [story], recent: ["a hen steals fries"] }), draw = buildDrawPrompt({ story, idea: IDEA });
  assert.match(idea, /Never draw a real person/);
  assert.match(idea, /a hen steals fries/);
  assert.match(idea, /348 w29/);
  for (const k of [...Object.keys(LIBRARY).map((l) => `- ${l}: `), ...Object.keys(GAG_HANDS), ...Object.keys(GAG_FACES)]) assert.ok(draw.includes(k), k);
});

// ---------------- practice mode ----------------
test("practice mode saves a dated copy to watch, marks the ones that failed, and does nothing when off", async () => {
  const [dir] = makeRuns(), out = fs.mkdtempSync(path.join(os.tmpdir(), "gag-out-")), video = path.join(dir, "gag-practice.mp4");
  fs.writeFileSync(video, "gag");
  const go = (status, gagMode = "practice") => practiceGag({ runDirectories: [dir], config: { gagMode }, env: { WIGGLY_GAG_DIR: out }, now: new Date("2026-12-31T15:00:00Z"), log: () => {}, makeGagFn: async () => ({ status, video, title: 'Sony: "careful"? / yes' }) });
  await go("made");
  await go("not-good-enough");
  assert.deepEqual(fs.readdirSync(out).sort(), ["2026-12-31 Sony careful yes (not good enough).mp4", "2026-12-31 Sony careful yes.mp4"]);
  assert.equal((await go("made", "off")).status, "off");
});

test("a problem in practice mode is shouted and never thrown", async () => {
  const shouted = [], orig = console.error;
  console.error = (m) => shouted.push(m);
  try {
    const r = await practiceGag({ runDirectories: makeRuns(), config: { gagMode: "practice" }, log: () => {}, makeGagFn: async () => { throw new Error("claude is logged out"); } });
    assert.equal(r.status, "failed");
  } finally { console.error = orig; }
  assert.match(shouted.join(""), /practice gag FAILED[\s\S]*claude is logged out/);
});

// 2026-12-30: run by hand, the script and studio-daily.mjs waited on each other and it quit without a word.
test("run by hand without a folder it says how to use it instead of quitting silently", () => {
  const r = spawnSync(process.execPath, [path.join(import.meta.dirname, "..", "gag-practice.mjs")], { encoding: "utf8" });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Usage: node gag-practice/);
});
