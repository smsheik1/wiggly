// Captions showed "TWENTY-TWENTY-SEVEN", "SIX THOUSAND LIRA" and "TWENTY-SEVEN PERCENT" because the
// script spells numbers out for the voice (2026-11-24..27). Captions must show digits; the voice
// keeps the words. Every case below is from a real script.
import assert from "node:assert/strict";
import test from "node:test";

import { numeralizeCaptionWords } from "../runtime/caption-numbers.mjs";

function show(text) {
  const words = text.split(/\s+/).map((t, i) => ({ text: t, startMs: i * 100, endMs: i * 100 + 80, segmentId: "s" }));
  return numeralizeCaptionWords(words).map((w) => w.text).join(" ");
}

test("real script numbers become digits", () => {
  assert.equal(show("revenue plunge twenty-seven percent after fees"), "revenue plunge 27% after fees");
  assert.equal(show("adding twenty-five euros to an order"), "adding 25 euros to an order");
  assert.equal(show("warehouses open in late twenty-twenty-seven."), "warehouses open in late 2027.");
  assert.equal(show("a six thousand lira fine"), "a 6,000 lira fine");
  assert.equal(show("one hundred thousand players"), "100,000 players");
  assert.equal(show("three million downloads"), "3 million downloads");
  assert.equal(show("signed seventeen NDAs"), "signed 17 NDAs");
  assert.equal(show("cut marketing by forty percent,"), "cut marketing by 40%,");
});

test("years, dollars and plain hundreds", () => {
  assert.equal(show("back in nineteen ninety-nine"), "back in 1999");
  assert.equal(show("in two thousand twenty-six"), "in 2026");
  assert.equal(show("costs five hundred dollars!"), "costs $500!");
  assert.equal(show("three hundred and five games"), "305 games");
});

test("small numbers and number-like words stay as words", () => {
  assert.equal(show("one day five shops two players"), "one day five shops two players");
  assert.equal(show("the nineties were the first era"), "the nineties were the first era");
  assert.equal(show("someone gave one, then another"), "someone gave one, then another");
});

test("punctuation splits numbers, and merged words keep the full timing", () => {
  assert.equal(show("twenty, thirty, forty."), "20, 30, 40.");
  const out = numeralizeCaptionWords([
    { text: "six", startMs: 100, endMs: 300, matched: true },
    { text: "thousand", startMs: 310, endMs: 600, matched: true },
    { text: "lira", startMs: 610, endMs: 900, matched: true },
  ]);
  assert.deepEqual(out.map((w) => [w.text, w.startMs, w.endMs]), [["6,000", 100, 600], ["lira", 610, 900]]);
});
