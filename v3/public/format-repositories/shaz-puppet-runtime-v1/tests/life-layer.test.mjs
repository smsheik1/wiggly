// Guardrails for the life layer: natural blinks without bobblehead head/brow/hair wobbles (2026-12-09:
// moving Head_Movement-P without moving the body/arms looked like a bobblehead and clipped his chin),
// master peg untouched (rule 11), and never mixing two poses together.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { buildLifeTrack, lifeKey, withLife } from "../runtime/life-layer.mjs";

const FPS = 24;
const TOTAL = FPS * 20;

function fakeSpeech() {
  const words = [];
  for (let i = 0, ms = 200; ms < (TOTAL / FPS) * 1000 - 400; i += 1, ms += 320) {
    words.push({ word: i % 9 === 8 ? "end." : "word", startMs: ms, endMs: ms + 260 });
  }
  return { words, totalFrames: TOTAL };
}

test("the life track is the same every time for the same voice", () => {
  assert.deepEqual(buildLifeTrack(fakeSpeech()), buildLifeTrack(fakeSpeech()));
});

test("no bobblehead: head, eyebrows and hair offsets stay strictly zero", () => {
  const track = buildLifeTrack(fakeSpeech());
  for (const l of track) {
    assert.equal(l.head.rot, 0, `head rotation offset leaked: ${l.head.rot}`);
    assert.equal(l.head.y, 0, `head vertical offset leaked: ${l.head.y}`);
    assert.equal(l.brows, 0, `eyebrow offset leaked: ${l.brows}`);
    assert.equal(l.hair, 0, `hair offset leaked: ${l.hair}`);
  }
  assert.equal(lifeKey({ head: { rot: 0, y: 0 }, brows: 0, hair: 0, blink: false }), "");
  assert.equal(lifeKey({ head: { rot: 0, y: 0 }, brows: 0, hair: 0, blink: true }), "|blink");
});

test("blinks are short and spaced out, like a person's", () => {
  const track = buildLifeTrack(fakeSpeech());
  const starts = track.flatMap((l, f) => (l.blink && !track[f - 1]?.blink ? [f] : []));
  assert.ok(starts.length >= 3, `only ${starts.length} blinks in 20 seconds`);
  for (let i = 1; i < starts.length; i += 1) assert.ok(starts[i] - starts[i - 1] >= 36, "two blinks closer than 1.5s");
  for (const s of starts) assert.ok(track.slice(s, s + 4).filter((l) => l.blink).length <= 3, "a blink longer than 3 frames");
});

test("withLife swaps eyes only during blinks and leaves all peg transforms untouched", () => {
  const sample = { marker: "untouched" };
  const runtime = {
    recipeSha256: "abc",
    sampleNodeAtFrame: () => sample,
    resolveDrawing: (node) => ({ drawing: "1", file: `${node.path.split("/").at(-1)}-1.tvg` }),
  };
  const track = buildLifeTrack(fakeSpeech());
  const nonBlink = track.find((l) => !l.blink);
  const blink = track.find((l) => l.blink);
  assert.equal(withLife(runtime, nonBlink), runtime, "non-blink frames reuse the base pose runtime directly");
  assert.equal(withLife(runtime, null), runtime, "no life means the pose is drawn exactly as authored");
  const wrapped = withLife(runtime, blink);
  for (const name of ["Shaz_Master-P", "Head_Movement-P", "Body-P", "Left_Arm-P", "Back_Hair-P", "Mouth"]) {
    assert.equal(wrapped.sampleNodeAtFrame({ path: `Top/${name}` }, [], 1), sample, `${name} was changed`);
  }
  assert.equal(wrapped.resolveDrawing({ path: "Top/Left_Pupil" }, 1), null);
  assert.equal(wrapped.resolveDrawing({ path: "Top/Left_Eye" }, 1).drawing, "5");
});

test("the story renderer adds life on top of poses and never mixes two poses", () => {
  const src = fs.readFileSync(new URL("../runtime/render-story.mjs", import.meta.url), "utf8");
  assert.match(src, /life = true/, "life must be on by default for daily videos");
  assert.match(src, /withLife\(/);
  assert.doesNotMatch(src, /pose-blend|blendPoseRuntimes/, "pose mixing was dropped; do not bring it back");
});
