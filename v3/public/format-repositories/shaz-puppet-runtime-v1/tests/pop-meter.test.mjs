import assert from "node:assert/strict";
import test from "node:test";

import { frameChange, POP_MIN_CHANGE, summarizePops } from "../runtime/pop-meter.mjs";

// The pop meter is how we prove pose changes stopped jumping (2026-12-07 baseline: 10 of 11 cuts popped).
// These tests pin what it calls a pop so the number can be trusted.

test("frameChange is 0 for identical frames and 100 for black vs white", () => {
  const black = Buffer.alloc(100, 0);
  const white = Buffer.alloc(100, 255);
  assert.equal(frameChange(black, black), 0);
  assert.equal(frameChange(black, white), 100);
  assert.throws(() => frameChange(black, Buffer.alloc(10)), /frame sizes differ/);
});

test("a big one-frame jump out of a still hold is a pop", () => {
  const r = summarizePops({ cuts: [{ frame: 54, from: "present", to: "neutral-listening", change: 6.5, before: [0, 0], after: [0, 0] }] });
  assert.equal(r.pops, 1);
});

test("a jump out of stillness into a moving gesture is still a pop (calmer side decides)", () => {
  const r = summarizePops({ cuts: [{ frame: 287, from: "neutral-listening", to: "point-at-screen", change: 3.9, before: [0, 0], after: [2.4, 2.3] }] });
  assert.equal(r.pops, 1);
});

test("a smooth change that moves on both sides of the cut is not a pop", () => {
  const r = summarizePops({ cuts: [{ frame: 100, from: "a", to: "b", change: 2.2, before: [1.9, 2.0], after: [2.1, 1.8] }] });
  assert.equal(r.pops, 0);
});

test("a tiny change is never a pop, however still the frames around it are", () => {
  const r = summarizePops({ cuts: [{ frame: 100, from: "a", to: "b", change: POP_MIN_CHANGE / 2, before: [0], after: [0] }] });
  assert.equal(r.pops, 0);
});
