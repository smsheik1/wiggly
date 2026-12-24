import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  BROKEN_VIEWS_MAX,
  PerformanceStatsError,
  STALE_AFTER_HOURS,
  buildPerformanceNote,
  judgeChannel,
  loadPerformanceNote,
} from "../performance-note.mjs";
import { buildPickPrompt, pickDistinctEvents } from "../newsmcp.mjs";
import { readPerformanceNote } from "../studio-daily.mjs";

const NOW = new Date("2026-12-02T15:00:00Z");
const DAY = 86_400_000;

/** One channel record with readings at the given [ageHours, views] points. */
function channel(points, extra = {}) {
  const history = points.map(([ageHours, views]) => ({
    at: new Date(NOW.getTime() - (points[points.length - 1][0] - ageHours) * 3_600_000).toISOString(),
    ageHours,
    metrics: { views, ...extra },
  }));
  return { history, latest: history[history.length - 1] };
}

function video(runId, daysAgo, channels, extra = {}) {
  return {
    runId,
    title: `Story ${runId}`,
    publishedAt: new Date(NOW.getTime() - daysAgo * DAY).toISOString(),
    pickedBy: "auto-8pm",
    channels,
    ...extra,
  };
}

function stats(videos, updatedAt = NOW.toISOString()) {
  return { schemaVersion: 1, updatedAt, videos };
}

// Four "normal" videos: TikTok ~300 at 36h, YouTube ~1000 at 36h and 60h.
const normalVideos = () => [
  video("n1", 3, { tiktok: channel([[12, 250], [36, 300]]), youtube: channel([[12, 0], [36, 1000], [60, 1010]]) }),
  video("n2", 4, { tiktok: channel([[12, 260], [36, 290]]), youtube: channel([[12, 0], [36, 950], [60, 980]]) }),
  video("n3", 5, { tiktok: channel([[12, 240], [36, 310]]), youtube: channel([[12, 0], [36, 1100], [60, 1120]]) }),
  video("n4", 6, { tiktok: channel([[12, 270], [36, 320]]), youtube: channel([[12, 0], [36, 1050], [60, 1060]]) }),
];

test("a video with 2x normal views at the same age is a HIT, half or less is a FLOP, in between is normal", () => {
  const vids = [
    ...normalVideos(),
    video("hit", 1.5, { tiktok: channel([[12, 600], [36, 900]]) }, { area: "games", hookStyle: "setup-payoff-tease", lengthSeconds: 29.5 }),
    video("flop", 2, { tiktok: channel([[12, 100], [36, 120]]) }),
  ];
  const note = buildPerformanceNote(stats(vids), { now: NOW });
  assert.deepEqual(note.hits.map((h) => h.video.runId), ["hit"]);
  assert.deepEqual(note.flops.map((f) => f.video.runId), ["flop"]);
  const hit = judgeChannel(vids[4], "tiktok", vids);
  assert.equal(hit.label, "hit");
  assert.equal(hit.views, 900);
  assert.equal(hit.normal, 300, "normal = median of the other videos at 36h (the flop included)");
  assert.match(note.promptText, /HITS \(look for more stories like these/);
  assert.match(note.promptText, /"Story hit" \(area games, hook setup-payoff-tease, 30s long\): TikTok 900 views at 36h vs normal 300 \(3\.0x\)/);
  assert.match(note.promptText, /ONE real follow-up on the same story/);
  assert.match(note.promptText, /FLOPS \(avoid stories like these\):\n- "Story flop"/);
  assert.match(note.telegramLine, /1 hit, 1 flop/);
});

test("a brand-new video is never judged against older videos' bigger numbers (same-age comparison)", () => {
  const vids = [...normalVideos(), video("young", 0.5, { tiktok: channel([[12, 255]]), youtube: channel([[12, 0]]) })];
  const tiktok = judgeChannel(vids[4], "tiktok", vids);
  assert.equal(tiktok.label, "normal", "255 at 12h vs ~255 for others at 12h, not vs ~300 at 36h");
  assert.equal(tiktok.ageHours, 12);
  const youtube = judgeChannel(vids[4], "youtube", vids);
  assert.equal(youtube.label, "too-new", "Buffer's YouTube count is 0 for about a day; never a flop");
  const note = buildPerformanceNote(stats(vids), { now: NOW });
  assert.equal(note.flops.length, 0);
  assert.match(note.promptText, /YouTube too new to judge \(0 views at 12h\)/);
});

test("a lagging early YouTube count is not a false flop: the oldest comparable reading is used", () => {
  // Real case (smart glasses, 2026-11-27): 363 at 36h, 991 by 60h.
  const vids = [...normalVideos(), video("lag", 3, { youtube: channel([[12, 0], [36, 363], [60, 991]]) })];
  const j = judgeChannel(vids[4], "youtube", vids);
  assert.equal(j.ageHours, 60);
  assert.equal(j.label, "normal");
});

test("a post with almost no views after a day is reported as broken, not as a flop, and is not used as 'normal'", () => {
  const vids = [
    ...normalVideos(),
    video("broken", 3, { tiktok: channel([[36, 1]]) }),
    video("other", 2, { tiktok: channel([[36, 310]]) }),
  ];
  const j = judgeChannel(vids[4], "tiktok", vids);
  assert.equal(j.label, "broken");
  assert.ok(j.views <= BROKEN_VIEWS_MAX);
  const other = judgeChannel(vids[5], "tiktok", vids);
  assert.equal(other.normal, 305, "the broken post is left out of the median (300,290,310,320)");
  const note = buildPerformanceNote(stats(vids), { now: NOW });
  assert.equal(note.flops.length, 0);
  assert.match(note.promptText, /TikTok post looks broken \(1 views at 36h, not counted\)/);
});

test("too few videos to compare means no hit or flop is claimed", () => {
  const vids = [
    video("a", 2, { tiktok: channel([[36, 300]]) }),
    video("b", 3, { tiktok: channel([[36, 3000]]) }),
  ];
  const note = buildPerformanceNote(stats(vids), { now: NOW });
  assert.equal(note.hits.length, 0);
  assert.equal(note.flops.length, 0);
  assert.match(note.promptText, /No clear lesson from the numbers right now/);
  assert.match(note.promptText, /too few other videos to compare/);
  assert.match(note.telegramLine, /no clear hits or flops/);
});

test("the note never invents numbers: a missing channel says 'no numbers', and every view count is copied from the stats", () => {
  const vids = [...normalVideos(), video("ig-less", 1.5, { tiktok: channel([[12, 600], [36, 900]]) })];
  const note = buildPerformanceNote(stats(vids), { now: NOW });
  assert.match(note.promptText, /Instagram no numbers/);
  assert.doesNotMatch(note.promptText, /Instagram 0 views/);
  const realViews = new Set(vids.flatMap((v) => Object.values(v.channels).flatMap((c) => c.history.map((h) => h.metrics.views))));
  const shown = [...note.promptText.matchAll(/(\d+) views/g)].map((m) => Number(m[1]));
  assert.ok(shown.length > 0);
  for (const n of shown) assert.ok(realViews.has(n), `${n} views is not in post-stats.json`);
});

test("only the last two weeks teach a lesson", () => {
  const vids = [...normalVideos(), video("old-hit", 20, { tiktok: channel([[36, 2000]]) })];
  const note = buildPerformanceNote(stats(vids), { now: NOW });
  assert.equal(note.hits.length, 0);
  assert.doesNotMatch(note.promptText, /old-hit/);
});

test("missing, broken, empty, wrong-version or stale stats fail loudly with PerformanceStatsError (Rule 12)", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "perf-note-"));
  const statsPath = path.join(dir, "post-stats.json");
  try {
    await assert.rejects(() => loadPerformanceNote({ statsPath, now: NOW }), (e) => e instanceof PerformanceStatsError && /No view numbers file yet/.test(e.message));

    await fs.writeFile(statsPath, "{ not json");
    await assert.rejects(() => loadPerformanceNote({ statsPath, now: NOW }), (e) => e instanceof PerformanceStatsError && /not valid JSON/.test(e.message));

    await fs.writeFile(statsPath, JSON.stringify(stats([])));
    await assert.rejects(() => loadPerformanceNote({ statsPath, now: NOW }), (e) => e instanceof PerformanceStatsError && /no videos yet/.test(e.message));

    await fs.writeFile(statsPath, JSON.stringify({ ...stats(normalVideos()), schemaVersion: 99 }));
    await assert.rejects(() => loadPerformanceNote({ statsPath, now: NOW }), (e) => e instanceof PerformanceStatsError && /schemaVersion 99/.test(e.message));

    const stale = new Date(NOW.getTime() - (STALE_AFTER_HOURS + 1) * 3_600_000).toISOString();
    await fs.writeFile(statsPath, JSON.stringify(stats(normalVideos(), stale)));
    await assert.rejects(() => loadPerformanceNote({ statsPath, now: NOW }), (e) => e instanceof PerformanceStatsError && /refresh from Buffer has been failing/.test(e.message));

    await fs.writeFile(statsPath, JSON.stringify(stats(normalVideos())));
    const ok = await loadPerformanceNote({ statsPath, now: NOW });
    assert.equal(ok.status, "ok");
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("readPerformanceNote shouts and tells the picker 'no view numbers today' without making any up; code bugs still crash", async () => {
  const errors = [];
  const origError = console.error;
  console.error = (...a) => errors.push(a.join(" "));
  try {
    const note = await readPerformanceNote({
      loadPerformanceNote: async () => { throw new PerformanceStatsError("No view numbers file yet at /x/post-stats.json."); },
    });
    assert.equal(note.status, "missing");
    assert.match(note.promptText, /NO VIEW NUMBERS TODAY/);
    assert.match(note.promptText, /Do not guess how past videos did/);
    assert.doesNotMatch(note.promptText, /\d+ views/);
    assert.match(note.telegramLine, /NO VIEW NUMBERS TODAY/);
    assert.match(errors.join("\n"), /NO VIEW NUMBERS FOR THE STORY PICKER TODAY[\s\S]*post-stats\.mjs/);
  } finally {
    console.error = origError;
  }
  await assert.rejects(
    () => readPerformanceNote({ loadPerformanceNote: async () => { throw new TypeError("bug"); } }),
    TypeError,
  );
});

test("the story picker always sees the note and may follow up a hit once", async () => {
  const candidates = [{ eventId: "evt_1", title: "Ubisoft cancels remake", snippet: "fans angry", newsrooms: 3 }];
  await assert.rejects(
    () => pickDistinctEvents({ candidates, askAgentFn: async () => ({ picks: [] }) }),
    /needs performanceNote/,
    "picking without the note is a bug, not a silent blind pick",
  );
  let prompt = "";
  await pickDistinctEvents({
    candidates,
    performanceNote: "WHAT WORKED LATELY: marker-123",
    askAgentFn: async (p) => { prompt = p; return { picks: [] }; },
  });
  assert.match(prompt, /WHAT WORKED LATELY: marker-123/);
  assert.match(prompt, /LEARN FROM SHAZ'S OWN VIEWS/);
  assert.match(prompt, /you may pick ONE follow-up on that same story or franchise/);
  assert.match(buildPickPrompt({ candidates, recentPublishedTitles: [], maxPicks: 1, performanceNote: "N" }), /Never invent view numbers/);
  // The videos post by themselves, so gossip about a real person must never be picked (2026-12-23).
  assert.match(buildPickPrompt({ candidates, recentPublishedTitles: [], maxPicks: 1, performanceNote: "N" }), /NO UNPROVEN ACCUSATIONS ABOUT A REAL PERSON/);
  // A top score alone put a child-safety settlement first (2026-12-23).
  assert.match(buildPickPrompt({ candidates, recentPublishedTitles: [], maxPicks: 1, performanceNote: "N" }), /NOTHING WHERE REAL PEOPLE GET HURT/);
});

// Bug class (2026-12-04 stats): Instagram showed 0 views at 12h while TikTok showed 144 for the same video, and
// the note called it a FLOP. A near-zero first-day count is the platform still counting, not a flop.
test("a near-zero count in the first day is too new to judge, not a flop", () => {
  const vids = [
    ...normalVideos(),
    video("lagging", 0.5, { tiktok: channel([[12, 255]]), instagram: channel([[12, 0]]) }),
  ];
  const note = buildPerformanceNote(stats(vids), { now: NOW });
  assert.deepEqual(note.flops.map((f) => f.video.runId), []);
  assert.equal(judgeChannel(vids[4], "instagram", vids).label, "too-new");
  // A real low count after the first day still counts.
  const late = [...normalVideos(), video("realflop", 2, { tiktok: channel([[12, 3], [36, 100]]) })];
  assert.equal(judgeChannel(late[4], "tiktok", late).label, "flop");
});
