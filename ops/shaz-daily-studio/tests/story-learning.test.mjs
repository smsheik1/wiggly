// Guardrails for the learning loop (2026-12-23): views move the story weights, slowly, never by one lucky video.
import assert from "node:assert/strict";
import test from "node:test";
import { learnWeights, loadLearnedWeights } from "../story-learning.mjs";
import { START_WEIGHTS } from "../story-ranking.mjs";

const NOW = new Date("2027-03-01T12:00:00Z");
/** Videos five days apart from nothing: every reading is at the same age, so views compare directly. */
function video(i, ratings, views, publishedAt = new Date(Date.UTC(2026, 11, 24 + i)).toISOString()) {
  const reading = { at: "x", ageHours: 100, metrics: { views } };
  return { runId: `r${i}`, publishedAt, ratings: { gaming: 3, known: 2, wild: 1, mine: 0, fight: 0, ...ratings }, channels: { tiktok: { latest: reading, history: [reading] } } };
}
const month = (rate, views, publishedAt) => Array.from({ length: 30 }, (_, i) => video(i, rate(i), views(i), publishedAt));

test("no new videos yet: the starting weights", () => {
  assert.deepEqual(learnWeights([], { now: NOW }), { weights: { ...START_WEIGHTS }, videos: 0 });
});

test("when surprising stories keep getting more views, 'wild' counts more; other weights barely move", () => {
  const { weights, videos } = learnWeights(month((i) => ({ wild: i % 4 }), (i) => 200 * 1.5 ** (i % 4)), { now: NOW });
  assert.equal(videos, 30);
  assert.ok(weights.wild > 2, `wild is ${weights.wild}`);
  assert.equal(weights.known, START_WEIGHTS.known);
});

test("one viral video cannot swing the ranking", () => {
  const { weights } = learnWeights(month((i) => ({ fight: i === 7 ? 3 : 0 }), (i) => (i === 7 ? 500_000 : 200)), { now: NOW });
  assert.ok(weights.fight > 0 && weights.fight < 1.6, `fight is ${weights.fight}`);
});

test("posting only gaming teaches nothing about gaming", () => {
  const { weights } = learnWeights(month((i) => ({ wild: i % 4 }), (i) => 200 + 10 * i), { now: NOW });
  assert.equal(weights.gaming, START_WEIGHTS.gaming);
});

test("older videos, too-new videos and videos without ratings are not lessons", () => {
  const old = month(() => ({}), () => 200, "2026-12-01T00:00:00Z");
  const fresh = [video(90, {}, 200, new Date(NOW - 86_400_000).toISOString()), { ...video(1, {}, 200), ratings: null }];
  assert.equal(learnWeights([...old, ...fresh], { now: NOW }).videos, 0);
});

test("unreadable view numbers: say so and use the starting weights", async () => {
  const warnings = [];
  const weights = await loadLearnedWeights({ statsPath: "/nope/post-stats.json", warn: (m) => warnings.push(m) });
  assert.deepEqual(weights, { ...START_WEIGHTS });
  assert.match(warnings[0], /could not learn/);
});
