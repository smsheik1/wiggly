// Shaz's acting engine: the rules an acting plan must follow, and what the engine promises about every frame.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  FACES, HANDS, LEANS, MAX_UPSET_FRAMES, MOVES, PERFORMANCE_SCHEMA, PerformanceError, buildPerformanceFrames, validatePerformance,
} from "../runtime/performance.mjs";
import { controlsForFrame, manifestWithBends, performanceKey, performanceRecipe, preparePerformance } from "../runtime/performance-rig.mjs";
import { loadManifest } from "../runtime/rig-v2-renderer.mjs";
import { defaultStoryWorkers, planStorySegments } from "../runtime/render-story.mjs";
import { validateStoryPlan } from "../runtime/story-plan.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// 30 words, half a second each, with a pause after every fifth word.
const WORDS = Array.from({ length: 30 }, (_, i) => ({ text: `w${i}`, startMs: i * 500, endMs: i * 500 + (i % 5 === 4 ? 200 : 460) }));
const TOTAL = 360;
const CUES = Array.from({ length: 60 }, (_, i) => ({ timeSeconds: i * 0.25, symbol: "ABCDEFGHIJKX"[i % 12] }));
const move = (at, kind, hands, lean, face, more = {}) => ({ at, doing: "tells us", move: kind, hands, lean, face, ...more });
const GOOD = [
  move(0, "hit", "thumb", "back", "happy", { glance: true }),
  move(60, "hit", "finger", "close", "curious"),
  move(108, "ease", "finger", "center", "flat"),
  move(156, "pop", "open", "far-back", "delighted"),
  move(216, "slow", "heart", "close", "sincere"),
  move(276, "hit", "hips", "back", "smug"),
  move(324, "ease", "hips", "forward", "smug"),
];
const check = (moves, extra = {}) => validatePerformance({ moves }, { totalFrames: TOTAL, words: WORDS, ...extra });
const rejects = (moves, pattern, extra) => assert.throws(() => check(moves, extra), (err) => err instanceof PerformanceError && pattern.test(err.message));
const edit = (index, change) => GOOD.map((m, i) => (i === index ? { ...m, ...change } : m));
const frames = () => buildPerformanceFrames({ moves: check(GOOD).moves, totalFrames: TOTAL, words: WORDS, cues: CUES });

test("a good performance passes, and a frame that is off by rounding lands on its word", () => {
  const out = check(edit(1, { at: 61 }));
  assert.equal(out.schemaVersion, PERFORMANCE_SCHEMA);
  assert.equal(out.moves[1].at, 60);
});

test("rejects acting that breaks the rules the approved takes follow", () => {
  rejects(edit(1, { at: 66 }), /not the start of a word/);
  rejects(edit(1, { hands: "jazz-hands" }), /hands 'jazz-hands' must be one of/);
  rejects(edit(1, { hands: "constructor" }), /must be one of/);
  rejects(edit(1, { doing: " " }), /must say what he is doing/);
  rejects(edit(6, { face: "sincere" }), /must end on a happy face/);
  rejects(edit(1, { hands: "thumb" }), /same hands/);
  rejects(edit(2, { lean: "close" }), /nothing would move/);
  rejects(edit(2, { at: 72 }), /he needs 16 to finish/);
  rejects(GOOD.filter((_, i) => i !== 2 && i !== 1), /nothing moves for/);
  rejects(edit(3, { face: "worried" }), new RegExp(`keep serious moments to ${MAX_UPSET_FRAMES}`));
  rejects(GOOD.map((m) => ({ ...m, face: "happy" })), /different faces/);
  assert.throws(() => validatePerformance(null, { totalFrames: TOTAL, words: WORDS }), PerformanceError);
});

// Bug class (Dec 24, 2026): every video opened with Shaz presenting the photo in one pose for 2.5 to 3 seconds, and he
// blinked a third of a second in.
test("the opening acts instead of presenting, turns within 3 seconds, and differs from recent videos", () => {
  rejects(edit(0, { hands: "show" }), /only presents the photo/);
  rejects(edit(0, { move: "ease" }), /must be a big move/);
  rejects(edit(1, { face: "happy" }), /opening never turns/);
  rejects(GOOD, /like a recent video/, { recentOpenings: ["fists", "thumb"] });
  check(GOOD, { recentOpenings: ["fists"] });
});

test("he snaps into his first pose at once, eyes open", () => {
  const all = frames();
  const travel = Math.abs(all[0].lf - all[16].lf) + Math.abs(all[0].rf - all[16].rf);
  assert.ok(travel > 90, `his arms only travel ${travel} degrees`);
  assert.ok(Math.abs(all[0].m - all[16].m) > 4, "his body barely moves");
  assert.ok(all.slice(0, 18).every((f) => f.E !== 5), "he blinks while people decide to stay");
});

// Bug class (Dec 24, 2026): the steering-wheel pose was used for a puppy, a game controller and "Mario Kart".
test("the steering-wheel pose needs the words, a turn, and only one moment", () => {
  const say = (text) => ({ words: WORDS.map((w, i) => (i === 14 ? { ...w, text } : w)) }); // spoken during moves[3]
  const wheel = edit(3, { hands: "hold" });
  const turned = [...wheel.slice(0, 4), move(192, "ease", "hold", "back", "delighted"), ...wheel.slice(4)];
  check(turned, say("steering"));
  rejects(turned, /only for a steering wheel/, say("puppy"));
  rejects(wheel, /never turns the wheel/, say("wheel"));
  rejects(turned.map((m, i) => (i === 1 ? { ...m, hands: "hold" } : m)), /more than one moment/, say("driving"));
});

test("a card that hides Shaz does not count as standing still or being upset", () => {
  const moves = GOOD.filter((_, i) => i !== 3).map((m) => ({ ...m, ...(m.at === 60 ? { face: "worried" } : m.at === 216 ? { face: "happy" } : {}) }));
  rejects(moves, /nothing moves|serious moments/);
  check(moves, { shots: [{ top: { type: "card" }, startFrame: 120, endFrameExclusive: 216 }] });
});

test("the rig root never moves, and his body never jumps from one drawing to the next", () => {
  const all = frames();
  assert.equal(all.length, TOTAL);
  all.forEach((p, i) => {
    const root = controlsForFrame(i + 1, p)["Shaz_Master-P"];
    assert.deepEqual([root.position, root.scale], [[0, 0, 0], [1, 1]]);
    for (const [key, value] of Object.entries(p)) assert.ok(Number.isFinite(value), `${key} at ${i}`);
    if (i % 2 === 1) assert.equal(p.la, all[i - 1].la, "drawings hold for two frames");
    if (i > 1) assert.ok(Math.abs(p.m - all[i - 2].m) < 6, `lean jumps at ${i}`);
  });
});

test("he is truly still between moves, and lands each pose close to its word", () => {
  const all = frames();
  const body = (p) => [p.m, p.la, p.lf, p.ra, p.rf, p.hr, p.hy].map((v) => v.toFixed(3)).join();
  for (const m of GOOD) {
    const settled = Math.max(5, m.at) + MOVES[m.move].settle; // the first move starts a few frames in
    assert.equal(body(all[settled]), body(all[settled + 6]), `still after the move at ${m.at}`);
  }
});

test("his mouth closes in pauses, and clenched teeth never sit under smiling half-lids", () => {
  const all = frames();
  assert.ok([1, 6].includes(all[59 - 3].M), "closed in the pause before frame 60");
  assert.equal(all.at(-1).M, 1);
  assert.ok(all.some((p) => p.E === 3));
  assert.ok(!all.some((p) => p.E === 3 && p.M === 4));
  assert.ok(all.some((p) => [6, 7, 8].includes(p.M)), "upset faces use upset mouths");
});

test("every face change hides behind a blink", () => {
  const all = frames();
  for (let i = 1; i < all.length; i += 1) {
    if (all[i].B !== all[i - 1].B) assert.ok(all.slice(i - 3, i + 3).some((p) => p.E === 5), `brows change in the open at ${i}`);
  }
});

test("every gesture, lean and face has a note and draws from drawings the kit has", () => {
  for (const [id, spec] of Object.entries({ ...HANDS, ...LEANS, ...FACES, ...MOVES })) assert.ok(spec.note, id);
  const has = (side, n) => fs.existsSync(path.join(ROOT, "rig-v2/assets", `${side}-hand-${String(n).padStart(2, "0")}.png`));
  for (const [id, h] of Object.entries(HANDS)) assert.ok(has("left", h.L) && has("right", h.R), id);
});

test("bending the body never touches the shared rig, and one lean is stored once", async () => {
  const manifest = await loadManifest(path.join(ROOT, "rig-v2/runtime.json"));
  const before = JSON.stringify(manifest);
  const { recipe, bends } = performanceRecipe(manifest, frames());
  manifestWithBends(manifest, bends);
  assert.equal(JSON.stringify(manifest), before);
  assert.equal(new Set(bends).size, bends.length);
  assert.ok(Math.max(...recipe.deformationFrames) <= manifest.scenes[0].stopFrame);
});

test("draws a frame with a see-through background and both hands inside the phone picture", async () => {
  const manifest = await loadManifest(path.join(ROOT, "rig-v2/runtime.json"));
  const all = frames();
  const pick = [all[30], all[190]];
  const shaz = preparePerformance({ root: ROOT, manifest, frames: pick, width: 960, height: 540 });
  assert.notEqual(performanceKey(pick[0]), performanceKey(pick[1]));
  const { input, raw } = await shaz.draw(1);
  assert.deepEqual([raw.width, raw.height, input.length], [960, 540, 960 * 540 * 4]);
  assert.equal(input[3], 0);
  let solid = 0;
  for (let i = 3; i < input.length; i += 4) if (input[i] > 200) solid += 1;
  assert.ok(solid > 960 * 540 * 0.1);
});

// Bug class (Dec 24, 2026): the hoodie was squeezed and piped straight below the chest, and rested on a leaning drawing,
// so his waist did not look like the artist's puppet.
test("the hoodie keeps the artist's bell shape: waist wider than chest, sides never pinch in", async () => {
  const manifest = await loadManifest(path.join(ROOT, "rig-v2/runtime.json"));
  // Arms straight out, so each row below them holds the body alone.
  const pose = { hr: 0, hy: 0, dy: 0, la: -85, lf: -10, lw: 0, ra: 65, rf: 10, rw: 0, gx: 0, gy: 0, by: 0.09, E: 1, P: 1, B: 9, L: 1, R: 1, M: 1 };
  const shaz = preparePerformance({ root: ROOT, manifest, frames: [{ ...pose, m: 0, mh: 0 }], width: 960, height: 540 });
  const { input, raw } = await shaz.draw(0);
  const width = (y) => {
    let n = 0;
    for (let x = 0; x < raw.width; x += 1) if (input[(y * raw.width + x) * 4 + 3] > 128) n += 1;
    return n;
  };
  const rows = [420, 440, 460, 480, 500, 520].map(width);
  for (let i = 1; i < rows.length; i += 1) assert.ok(rows[i] >= rows[i - 1] - 1, `the body narrows on the way down: ${rows}`);
  assert.ok(rows.at(-1) > rows[0] * 1.1, `the waist should be clearly wider than the chest: ${rows}`);
});

// Bug class (Dec 24, 2026): both shoulders stayed at their hand-on-hip spot, so a hanging arm stood clear of the body and
// looked about to fall off. The artist moves the shoulder into the hoodie when the arm hangs.
test("a hanging arm stays joined to his body at every lean", async () => {
  const manifest = await loadManifest(path.join(ROOT, "rig-v2/runtime.json"));
  const leans = Object.values(LEANS).map(({ m }) => m);
  const { la, lf, L, ra, rf, R } = HANDS.down;
  const pose = { hr: 0, hy: 0.06, dy: 0, la, lf, lw: 0, ra, rf, rw: 0, gx: 0, gy: 0, by: 0, E: 1, P: 1, B: 9, L, R, M: 1 };
  const shaz = preparePerformance({ root: ROOT, manifest, frames: leans.map((m) => ({ ...pose, m, mh: m })), width: 960, height: 540 });
  for (const [i, lean] of leans.entries()) {
    const { input, raw } = await shaz.draw(i);
    for (let y = 340; y <= 440; y += 10) { // from under the collar to the bottom stripe
      let pieces = 0;
      for (let x = 1; x < raw.width; x += 1) {
        const solid = (at) => input[(y * raw.width + at) * 4 + 3] > 128;
        if (solid(x) && !solid(x - 1)) pieces += 1;
      }
      assert.equal(pieces, 1, `lean ${lean}: there is a gap between arm and body at row ${y}`);
    }
  }
});

test("the chest bends with the lean, as the artist keys it, and is straight at rest", async () => {
  const manifest = await loadManifest(path.join(ROOT, "rig-v2/runtime.json"));
  const { scenes: [scene] } = manifestWithBends(manifest, [0, 6, -6]);
  const bone = scene.nodes.find((n) => n.name === "Bone_1" && n.type === "BendyBoneModule");
  const name = bone.attrs.children.orientation[0].attributes.col;
  const [rest, right, left] = scene.columns.find((c) => c.name === name).points.map((p) => p.value);
  assert.ok(Math.abs(rest) < 4, `bent ${rest} degrees at rest`);
  assert.ok(right - rest > 6 && rest - left > 6);
});

test("a performed story plan holds shots only", () => {
  const words = WORDS.map((w, i) => ({ ...w, text: i % 5 === 4 ? `w${i}.` : `w${i}` }));
  const media = ["a", "b", "c", "d", "e", "f"].map((n) => `media/${n}.png`);
  const shots = media.map((m, i) => ({
    startFrame: i ? i * 60 - 4 : 0, endFrameExclusive: i === 5 ? TOTAL : (i + 1) * 60 - 4, why: "fits",
    top: { type: "photo", media: m, motion: i % 2 ? "zoom-in" : "zoom-out" },
  }));
  const plan = validateStoryPlan({ performed: true, shots, acting: [{ pose: "x" }] }, { totalFrames: TOTAL, words, media });
  assert.equal(plan.performed, true);
  assert.equal(plan.acting, undefined);
  assert.equal(plan.shots[0].pose, undefined);
  assert.throws(() => validateStoryPlan({ shots }, { totalFrames: TOTAL, words, media, approvedPoses: ["present"] }), /not an approved pose/);
});

test("splitting a render covers every frame once and leaves cores free", () => {
  for (const [total, workers] of [[697, 6], [100, 6], [30, 4], [697, 1]]) {
    const parts = planStorySegments(total, workers);
    assert.equal(parts[0].fromFrame, 0);
    assert.equal(parts.at(-1).toFrame, total);
    parts.slice(1).forEach((p, i) => assert.equal(p.fromFrame, parts[i].toFrame));
    assert.ok(parts.length <= workers);
  }
  assert.equal(defaultStoryWorkers({ cores: 10, memoryBytes: 32 * 2 ** 30 }), 6);
  assert.equal(defaultStoryWorkers({ cores: 1, memoryBytes: 2 ** 30 }), 1);
});
