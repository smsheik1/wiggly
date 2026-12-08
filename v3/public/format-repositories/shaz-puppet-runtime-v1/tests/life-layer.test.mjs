// Guardrails for the life layer: Shaz must never stand frozen between gestures (2026-12-07: his body moved
// only 25% of the time), the extra movement stays small, never touches the master peg (rule 11), and the
// story renderer never goes back to mixing two poses together (that looked terrible).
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
  const loudness = Array.from({ length: TOTAL }, (_, f) => 0.3 + 0.7 * Math.abs(Math.sin(f * 0.37) * Math.sin(f * 0.051)));
  return { words, loudness, totalFrames: TOTAL };
}

test("the life track is the same every time for the same voice", () => {
  assert.deepEqual(buildLifeTrack(fakeSpeech()), buildLifeTrack(fakeSpeech()));
});

test("Shaz is never frozen: his head moves in every second of talking", () => {
  const track = buildLifeTrack(fakeSpeech());
  for (let start = 0; start + FPS <= TOTAL; start += FPS) {
    const keys = new Set(track.slice(start, start + FPS).map(lifeKey));
    assert.ok(keys.size > 1, `no movement at all from frame ${start} to ${start + FPS}`);
  }
});

test("the movement stays small, well inside what the artist's gestures already do", () => {
  for (const l of buildLifeTrack(fakeSpeech())) {
    assert.ok(Math.abs(l.head.rot) <= 6, `head turns ${l.head.rot} degrees`);
    assert.ok(Math.abs(l.head.y) <= 0.05, `head moves ${l.head.y}`);
    assert.ok(l.brows >= 0 && l.brows <= 0.04, `eyebrows move ${l.brows}`);
    assert.ok(Math.abs(l.hair) <= 6, `hair turns ${l.hair} degrees`);
  }
});

test("blinks are short and spaced out, like a person's", () => {
  const track = buildLifeTrack(fakeSpeech());
  const starts = track.flatMap((l, f) => (l.blink && !track[f - 1]?.blink ? [f] : []));
  assert.ok(starts.length >= 3, `only ${starts.length} blinks in 20 seconds`);
  for (let i = 1; i < starts.length; i += 1) assert.ok(starts[i] - starts[i - 1] >= 36, "two blinks closer than 1.5s");
  for (const s of starts) assert.ok(track.slice(s, s + 4).filter((l) => l.blink).length <= 3, "a blink longer than 3 frames");
});

test("the life layer never moves the master peg or any part other than head, brows and hair", () => {
  const sample = { marker: "untouched" };
  const runtime = {
    recipeSha256: "abc",
    sampleNodeAtFrame: () => sample,
    resolveDrawing: () => ({ drawing: "1", file: "x-1.tvg" }),
  };
  const life = buildLifeTrack(fakeSpeech()).find((l) => l.head.rot !== 0);
  const wrapped = withLife(runtime, life);
  for (const name of ["Shaz_Master-P", "Body-P", "Left_Arm-P", "Mouth"]) {
    assert.equal(wrapped.sampleNodeAtFrame({ path: `Top/${name}` }, [], 1), sample, `${name} was changed`);
  }
  assert.equal(withLife(runtime, null), runtime, "no life means the pose is drawn exactly as authored");
});

test("the story renderer adds life on top of poses and never mixes two poses", () => {
  const src = fs.readFileSync(new URL("../runtime/render-story.mjs", import.meta.url), "utf8");
  assert.match(src, /life = true/, "life must be on by default for daily videos");
  assert.match(src, /withLife\(/);
  assert.doesNotMatch(src, /pose-blend|blendPoseRuntimes/, "pose mixing was dropped; do not bring it back");
});
