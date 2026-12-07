import fs from "node:fs/promises";
import process from "node:process";

import { POST_STATS_SCHEMA_VERSION, STATS_CHANNELS, getDefaultPostStatsPath } from "./post-stats.mjs";

/**
 * "What worked lately": turns post-stats.json into a short, honest note for the
 * story picker. Each video is compared with Shaz's other videos AT THE SAME AGE
 * (a 12-hour-old video is only compared with other videos at 12 hours), so a new
 * video never looks bad just for being new.
 *
 *   HIT  = 2x normal views or more on a channel
 *   FLOP = half of normal or less
 *
 * Every number in the note is copied from post-stats.json. When a number is
 * missing, the note says so; it never fills one in. When the file is missing,
 * broken or stale, loadPerformanceNote throws PerformanceStatsError (Rule 12) and
 * the caller shouts and tells the picker plainly that there are no numbers today.
 */

export const HIT_RATIO = 2;
export const FLOP_RATIO = 0.5;
// A reading of another video counts as "the same age" within this many hours.
export const AGE_MATCH_HOURS = 12;
// Need at least this many other videos at the same age before calling anything a hit or flop.
export const MIN_PEERS = 3;
// Buffer shows 0 YouTube views for roughly the first day; the real number appears by day 2.
export const MIN_AGE_HOURS = Object.freeze({ youtube: 30, tiktok: 10, instagram: 10 });
// At most this many views after a day means the post itself probably broke, not that people skipped it.
export const BROKEN_VIEWS_MAX = 5;
export const BROKEN_MIN_AGE_HOURS = 24;
// Only the newest videos from the last two weeks teach a lesson.
export const NOTE_VIDEOS = 8;
export const LESSON_WINDOW_DAYS = 14;
// post-stats.json is refreshed every morning; older than this means the refresh has been failing.
export const STALE_AFTER_HOURS = 72;

const CHANNEL_NAMES = Object.freeze({ youtube: "YouTube", tiktok: "TikTok", instagram: "Instagram" });

export class PerformanceStatsError extends Error {
  constructor(message, { cause } = {}) {
    super(message, cause ? { cause } : undefined);
    this.name = "PerformanceStatsError";
  }
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Throws PerformanceStatsError unless `stats` is a fresh, readable post-stats record with videos. */
export function validatePostStats(stats, { now = new Date() } = {}) {
  if (!stats || typeof stats !== "object") {
    throw new PerformanceStatsError("post-stats.json is not a JSON object.");
  }
  if (stats.schemaVersion !== POST_STATS_SCHEMA_VERSION) {
    throw new PerformanceStatsError(
      `post-stats.json has schemaVersion ${JSON.stringify(stats.schemaVersion)}, expected ${POST_STATS_SCHEMA_VERSION}.`,
    );
  }
  if (!Array.isArray(stats.videos)) {
    throw new PerformanceStatsError("post-stats.json has no \"videos\" list.");
  }
  if (stats.videos.length === 0) {
    throw new PerformanceStatsError("post-stats.json has no videos yet (nothing has been published and measured).");
  }
  const updatedMs = Date.parse(stats.updatedAt);
  if (!Number.isFinite(updatedMs)) {
    throw new PerformanceStatsError(`post-stats.json has a bad updatedAt: ${JSON.stringify(stats.updatedAt)}.`);
  }
  const ageHours = (now.getTime() - updatedMs) / 3_600_000;
  if (ageHours > STALE_AFTER_HOURS) {
    throw new PerformanceStatsError(
      `post-stats.json was last updated ${Math.round(ageHours)} hours ago (${stats.updatedAt}); ` +
        `the morning refresh from Buffer has been failing for over ${STALE_AFTER_HOURS} hours.`,
    );
  }
  return stats;
}

function readingsOf(channelRecord) {
  if (!channelRecord) return [];
  const all = [...(Array.isArray(channelRecord.history) ? channelRecord.history : [])];
  const latest = channelRecord.latest;
  if (latest && !all.some((r) => r.at === latest.at)) all.push(latest);
  return all.filter((r) => typeof r?.ageHours === "number" && typeof r?.metrics?.views === "number");
}

function looksBroken(reading) {
  return reading.ageHours >= BROKEN_MIN_AGE_HOURS && reading.metrics.views <= BROKEN_VIEWS_MAX;
}

// A near-zero count in the first day is the platform's stats lagging, not a flop (2026-12-04: Instagram
// showed 0 views at 12h while TikTok showed 144 for the same video). Treat it as too new to judge.
function stillCounting(reading) {
  return reading.ageHours < BROKEN_MIN_AGE_HOURS && reading.metrics.views <= BROKEN_VIEWS_MAX;
}

/** Another video's views closest to `ageHours` (within AGE_MATCH_HOURS), or null. */
export function viewsNearAge(channelRecord, ageHours, service) {
  let best = null;
  for (const r of readingsOf(channelRecord)) {
    if (r.ageHours < (MIN_AGE_HOURS[service] ?? 0)) continue;
    if (looksBroken(r) || stillCounting(r)) continue;
    const gap = Math.abs(r.ageHours - ageHours);
    if (gap > AGE_MATCH_HOURS) continue;
    if (!best || gap < best.gap) best = { gap, views: r.metrics.views };
  }
  return best ? best.views : null;
}

/**
 * Judges one video on one channel against all other videos at the same age.
 * label: hit | flop | normal | too-new | no-peers | broken | missing
 */
export function judgeChannel(video, service, allVideos) {
  const latest = video.channels?.[service]?.latest;
  if (!latest || typeof latest.metrics?.views !== "number" || typeof latest.ageHours !== "number") {
    return { service, label: "missing" };
  }
  const latestBase = { service, views: latest.metrics.views, ageHours: latest.ageHours };
  if (latest.ageHours < (MIN_AGE_HOURS[service] ?? 0) || stillCounting(latest)) return { ...latestBase, label: "too-new" };
  if (looksBroken(latest)) return { ...latestBase, label: "broken" };

  // Snapshots of different videos were taken at different ages, and early counts lag
  // (Buffer's YouTube count can sit at a third of the real number on day 2). Judge this
  // video at its OLDEST reading that still has at least MIN_PEERS other videos to
  // compare with at the same age.
  let chosen = null;
  for (const reading of readingsOf(video.channels[service])) {
    if (reading.ageHours < (MIN_AGE_HOURS[service] ?? 0) || looksBroken(reading) || stillCounting(reading)) continue;
    const peers = [];
    for (const other of allVideos) {
      if (other === video || other.runId === video.runId) continue;
      const v = viewsNearAge(other.channels?.[service], reading.ageHours, service);
      if (v !== null) peers.push(v);
    }
    if (peers.length < MIN_PEERS) continue;
    if (!chosen || reading.ageHours > chosen.reading.ageHours) chosen = { reading, peers };
  }
  const { reading, peers } = chosen || { reading: latest, peers: [] };
  const views = reading.metrics.views;
  const ageHours = reading.ageHours;
  const base = { service, views, ageHours };
  if (peers.length < MIN_PEERS) return { ...latestBase, peers: peers.length, label: "no-peers" };
  const normal = median(peers);
  if (normal <= 0) return { ...base, peers: peers.length, label: "no-peers" };
  const ratio = views / normal;
  const label = ratio >= HIT_RATIO ? "hit" : ratio <= FLOP_RATIO ? "flop" : "normal";
  return { ...base, peers: peers.length, normal, ratio, label };
}

function describeVideo(video) {
  const bits = [];
  if (video.area) bits.push(`area ${video.area}`);
  if (video.hookStyle) bits.push(`hook ${video.hookStyle}`);
  if (typeof video.lengthSeconds === "number") bits.push(`${Math.round(video.lengthSeconds)}s long`);
  return bits.length ? ` (${bits.join(", ")})` : "";
}

function fmtRatio(r) {
  return `${r.ratio.toFixed(1)}x`;
}

function describeChannel(j) {
  const name = CHANNEL_NAMES[j.service];
  switch (j.label) {
    case "missing":
      return `${name} no numbers`;
    case "too-new":
      return `${name} too new to judge (${j.views} views at ${Math.round(j.ageHours)}h)`;
    case "broken":
      return `${name} post looks broken (${j.views} views at ${Math.round(j.ageHours)}h, not counted)`;
    case "no-peers":
      return `${name} ${j.views} views at ${Math.round(j.ageHours)}h (too few other videos to compare)`;
    default:
      return `${name} ${j.views} views at ${Math.round(j.ageHours)}h = ${fmtRatio(j)} normal`;
  }
}

function lessonLine(video, judged, label) {
  const parts = judged
    .filter((j) => j.label === label)
    .map((j) => `${CHANNEL_NAMES[j.service]} ${j.views} views at ${Math.round(j.ageHours)}h vs normal ${Math.round(j.normal)} (${fmtRatio(j)})`);
  return `- "${video.title}"${describeVideo(video)}: ${parts.join("; ")}`;
}

/**
 * Builds the picker note from a validated post-stats record.
 * Returns { status: "ok", promptText, telegramLine, hits, flops, judged }.
 */
export function buildPerformanceNote(stats, { now = new Date() } = {}) {
  validatePostStats(stats, { now });
  const allVideos = stats.videos;
  const cutoffMs = now.getTime() - LESSON_WINDOW_DAYS * 86_400_000;
  const recent = [...allVideos]
    .filter((v) => Number.isFinite(Date.parse(v.publishedAt)) && Date.parse(v.publishedAt) >= cutoffMs)
    .sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt))
    .slice(0, NOTE_VIDEOS);

  const judged = recent.map((video) => ({
    video,
    channels: STATS_CHANNELS.map((service) => judgeChannel(video, service, allVideos)),
  }));
  const hits = judged.filter((j) => j.channels.some((c) => c.label === "hit"));
  const flops = judged.filter((j) => !hits.includes(j) && j.channels.some((c) => c.label === "flop"));

  const lines = [];
  lines.push(
    `WHAT WORKED LATELY (real view numbers from Shaz's own videos, measured ${stats.updatedAt.slice(0, 16).replace("T", " ")} UTC; ${allVideos.length} videos measured so far).`,
  );
  lines.push(
    `How to read it: each video is compared with Shaz's other videos at the same age. ` +
      `HIT = ${HIT_RATIO}x normal views or more. FLOP = ${FLOP_RATIO === 0.5 ? "half of" : `${FLOP_RATIO}x`} normal or less. ` +
      `Anything in between is luck: do not learn from it. Topic is what moves views most.`,
  );
  lines.push("");
  if (hits.length) {
    lines.push(
      "HITS (look for more stories like these: same kind of people, same kind of fight. " +
        "You MAY pick ONE real follow-up on the same story or franchise if the candidates have genuinely new news about it):",
    );
    for (const h of hits) lines.push(lessonLine(h.video, h.channels, "hit"));
  } else {
    lines.push("HITS: none lately.");
  }
  if (flops.length) {
    lines.push("FLOPS (avoid stories like these):");
    for (const f of flops) lines.push(lessonLine(f.video, f.channels, "flop"));
  } else {
    lines.push("FLOPS: none lately.");
  }
  if (!hits.length && !flops.length) {
    lines.push("No clear lesson from the numbers right now. Pick on the news.");
  }
  lines.push("");
  lines.push(`RECENT VIDEOS (newest first, last ${LESSON_WINDOW_DAYS} days):`);
  if (judged.length === 0) lines.push("(none in the last two weeks)");
  for (const { video, channels } of judged) {
    lines.push(`- ${String(video.publishedAt).slice(0, 10)} "${video.title}"${describeVideo(video)}: ${channels.map(describeChannel).join(" | ")}`);
  }

  const hitBits = hits.map((h) => {
    const best = h.channels.filter((c) => c.label === "hit").sort((a, b) => b.ratio - a.ratio)[0];
    return `"${h.video.title}" ${fmtRatio(best)} on ${CHANNEL_NAMES[best.service]}`;
  });
  const telegramLine = hits.length || flops.length
    ? `📊 Views lately: ${hits.length} hit${hits.length === 1 ? "" : "s"}, ${flops.length} flop${flops.length === 1 ? "" : "s"}` +
      (hitBits.length ? ` (${hitBits.join("; ")})` : "") +
      ". The story picker saw this."
    : "📊 Views lately: no clear hits or flops. The story picker saw this.";

  return { status: "ok", promptText: lines.join("\n"), telegramLine, hits, flops, judged };
}

/** Reads post-stats.json and builds the note. Any problem throws PerformanceStatsError. */
export async function loadPerformanceNote({
  env = process.env,
  statsPath = getDefaultPostStatsPath(env),
  now = new Date(),
  readFile = (p) => fs.readFile(p, "utf8"),
} = {}) {
  let raw;
  try {
    raw = await readFile(statsPath);
  } catch (err) {
    if (err?.code === "ENOENT") {
      throw new PerformanceStatsError(`No view numbers file yet at ${statsPath}.`, { cause: err });
    }
    throw new PerformanceStatsError(`Could not read ${statsPath}: ${err.message}`, { cause: err });
  }
  let stats;
  try {
    stats = JSON.parse(raw);
  } catch (err) {
    throw new PerformanceStatsError(`${statsPath} is not valid JSON: ${err.message}`, { cause: err });
  }
  return buildPerformanceNote(stats, { now });
}

/** What the picker is told when there are no trustworthy numbers. States the gap; invents nothing. */
export function noNumbersPromptText(reason) {
  return (
    "WHAT WORKED LATELY: NO VIEW NUMBERS TODAY. " +
    `The view stats could not be read (${reason}). ` +
    "Do not guess how past videos did. Pick on the news alone."
  );
}
