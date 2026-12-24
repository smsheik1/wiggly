// The ranking keeps learning: every morning the weights are worked out again from how the videos really did.
//
// Topic is only part of a video's result (hook, acting, timing and luck are the rest), so this is careful:
//   - a video is compared with Shaz's other videos at the same age, on every channel it has numbers for;
//   - one viral hit or one dud is capped, so it cannot swing the ranking by itself;
//   - the weights start at START_WEIGHTS and are pulled away slowly (ridge regression, CAUTION);
//   - only videos after LEARN_FROM count. START_WEIGHTS came from the older ones; using them twice would cheat.
// Nothing is stored: the weights are recomputed from post-stats.json, so they can always be explained.
// Limit: a question every posted video answers the same way (all gaming) teaches nothing about that question.
import fs from "node:fs/promises";
import { judgeChannel } from "./performance-note.mjs";
import { STATS_CHANNELS, getDefaultPostStatsPath } from "./post-stats.mjs";
import { QUESTIONS, START_WEIGHTS } from "./story-ranking.mjs";

export const LEARN_FROM = "2026-12-24T00:00:00Z";
/** Early counts lag and jump; a video teaches something once it is three days old. */
export const MIN_AGE_DAYS = 3;
/** Higher = slower. At 50, a clearly wrong weight moves about a third of the way in a month of daily posts. */
export const CAUTION = 50;
export const MAX_WEIGHT = 5;
/** One point is worth about 5% more views (measured 7% on the first 32 videos, rounded down). */
const VIEWS_PER_POINT = 0.05;
/** A video counts as at most 4.5x or at least 1/4.5 of normal. */
const CAP = 1.5;
const KEYS = Object.keys(QUESTIONS);

/** How a video did: log of its views against normal, averaged over channels. Null when nothing is measured yet. */
export function videoResult(video, allVideos) {
  const ratios = STATS_CHANNELS.map((service) => judgeChannel(video, service, allVideos).ratio).filter((r) => r > 0);
  if (!ratios.length) return null;
  const mean = ratios.reduce((sum, r) => sum + Math.log(r), 0) / ratios.length;
  return Math.max(-CAP, Math.min(CAP, mean));
}

function solve(matrix, vector) {
  const rows = matrix.map((row, i) => [...row, vector[i]]);
  const n = rows.length;
  for (let i = 0; i < n; i += 1) {
    // CAUTION on the diagonal keeps this matrix positive definite, so the pivot is never zero.
    for (let j = 0; j < n; j += 1) {
      if (j === i) continue;
      const factor = rows[j][i] / rows[i][i];
      for (let k = i; k <= n; k += 1) rows[j][k] -= factor * rows[i][k];
    }
  }
  return rows.map((row, i) => row[n] / row[i]);
}

/** Returns { weights, videos }: today's weight per question and how many videos taught it. */
export function learnWeights(allVideos, { now = new Date() } = {}) {
  const lessons = allVideos
    .filter((v) => v.ratings && KEYS.every((key) => Number.isFinite(v.ratings[key])))
    .filter((v) => Date.parse(v.publishedAt) >= Date.parse(LEARN_FROM) && now - Date.parse(v.publishedAt) >= MIN_AGE_DAYS * 86_400_000)
    .map((v) => ({ x: KEYS.map((key) => v.ratings[key]), y: videoResult(v, allVideos) }))
    .filter((lesson) => lesson.y !== null);
  if (!lessons.length) return { weights: { ...START_WEIGHTS }, videos: 0 };
  const mean = (pick) => lessons.reduce((sum, lesson) => sum + pick(lesson), 0) / lessons.length;
  const xMean = KEYS.map((_key, i) => mean((l) => l.x[i]));
  const yMean = mean((l) => l.y);
  const start = KEYS.map((key) => START_WEIGHTS[key] * VIEWS_PER_POINT);
  const learned = solve(
    KEYS.map((_a, i) => KEYS.map((_b, j) => lessons.reduce((s, l) => s + (l.x[i] - xMean[i]) * (l.x[j] - xMean[j]), 0) + (i === j ? CAUTION : 0))),
    KEYS.map((_a, i) => lessons.reduce((s, l) => s + (l.x[i] - xMean[i]) * (l.y - yMean), 0) + CAUTION * start[i]),
  );
  const weights = Object.fromEntries(KEYS.map((key, i) => [key, Math.round(Math.max(0, Math.min(MAX_WEIGHT, learned[i] / VIEWS_PER_POINT)) * 100) / 100]));
  return { weights, videos: lessons.length };
}

export function describeWeights({ weights, videos }) {
  const list = KEYS.map((key) => {
    const change = weights[key] - START_WEIGHTS[key];
    return `${key} x${weights[key]}${Math.abs(change) >= 0.05 ? ` (started at ${START_WEIGHTS[key]})` : ""}`;
  }).join(", ");
  return `Story weights: ${list}. Learned from ${videos} video(s) since ${LEARN_FROM.slice(0, 10)}.`;
}

/** Today's weights. Unreadable view numbers never stop the run: it says so and uses the starting weights. */
export async function loadLearnedWeights({ env = process.env, statsPath = getDefaultPostStatsPath(env), now = new Date(), warn = console.warn } = {}) {
  try {
    const learned = learnWeights(JSON.parse(await fs.readFile(statsPath, "utf8")).videos, { now });
    console.log(`\n${describeWeights(learned)}`);
    return learned.weights;
  } catch (err) {
    warn(`  ⚠️ STORY WEIGHTS: could not learn from the view numbers (${err.message}). Using the starting weights today.`);
    return { ...START_WEIGHTS };
  }
}
