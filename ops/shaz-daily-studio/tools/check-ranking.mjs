#!/usr/bin/env node
// Do the story ratings still predict views? Rates every measured video's headline blind (Claude never sees
// the views), then compares each question with real views against Shaz's other videos at the same age.
// The weights adjust themselves daily (story-learning.mjs); run this to see the whole picture:
//   node ops/shaz-daily-studio/tools/check-ranking.mjs
import fs from "node:fs/promises";
import { judgeChannel } from "../performance-note.mjs";
import { STATS_CHANNELS, getDefaultPostStatsPath } from "../post-stats.mjs";
import { writerCallOptions } from "../newsmcp.mjs";
import { learnWeights } from "../story-learning.mjs";
import { QUESTIONS, rateStories } from "../story-ranking.mjs";
import { loadStudioConfig } from "../studio-daily.mjs";

function ranks(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return values.map((v) => (sorted.indexOf(v) + sorted.lastIndexOf(v)) / 2);
}
/** Spearman rank correlation: 1 = same order, 0 = no link, -1 = opposite. */
export function rankCorrelation(a, b) {
  const [x, y] = [ranks(a), ranks(b)];
  const mean = (v) => v.reduce((s, n) => s + n, 0) / v.length;
  const [mx, my] = [mean(x), mean(y)];
  const sum = (fn) => x.reduce((s, _v, i) => s + fn(x[i] - mx, y[i] - my), 0);
  const spread = Math.sqrt(sum((p) => p * p) * sum((_p, q) => q * q));
  return spread ? sum((p, q) => p * q) / spread : 0;
}

if (import.meta.main) {
  const { videos } = JSON.parse(await fs.readFile(getDefaultPostStatsPath(), "utf8"));
  const measured = videos.map((video) => {
    const found = STATS_CHANNELS.map((service) => judgeChannel(video, service, videos).ratio).filter((r) => r > 0);
    return { ...video, eventId: video.runId, title: video.storyTitle, snippet: "", views: found.length ? Math.exp(found.reduce((s, r) => s + Math.log(r), 0) / found.length) : null };
  }).filter((v) => v.views && v.title);
  const config = await loadStudioConfig();
  const { weights } = learnWeights(videos);
  const rated = await rateStories({ stories: measured, weights, callOptions: writerCallOptions(config), timeoutMs: config.agentTimeoutMs });
  const views = rated.map((v) => v.views);
  console.log(`${rated.length} videos. 1 = predicts views perfectly, 0 = no link. Under about 0.3 is probably luck.\n`);
  console.log(`score today (${JSON.stringify(weights)}): ${rankCorrelation(rated.map((v) => v.score), views).toFixed(2)}`);
  for (const key of Object.keys(QUESTIONS)) console.log(`${key}: ${rankCorrelation(rated.map((v) => v.ratings[key]), views).toFixed(2)}`);
  const known = rated.filter((v) => v.newsrooms > 0);
  if (known.length >= 10) console.log(`newsrooms (${known.length} videos): ${rankCorrelation(known.map((v) => v.newsrooms), known.map((v) => v.views)).toFixed(2)}`);
  else console.log(`newsrooms: only ${known.length} videos have it saved so far, need 10`);
}
