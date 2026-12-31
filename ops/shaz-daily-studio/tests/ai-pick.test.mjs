import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fakeKitStep, fakePlanStory } from "./fake-kit.mjs";

import { pickedByFromDelivery } from "../post-stats.mjs";
import { loadStudioConfig, runDailyBatch } from "../studio-daily.mjs";
import { sendApprovalVideo } from "../telegram-approval.mjs";

/** A batch where everything but the studio's own decisions is faked. */
const fakeDeps = ({ tempRoot, sentForms = [], telegramTexts = [], published = [] }) => ({
  loadStudioConfig: async () => ({ batchSize: 2, minFreeDiskMb: 0, pickMode: "ai-now", noPickAction: "post-top", retentionDays: 7, postAll: true }),
  findTopStories: async () => [
    { source: "mock", topic: { eventId: "e1", title: "Top Story", link: "https://example.com/1" } },
    { source: "mock", topic: { eventId: "e2", title: "Second Story", link: "https://example.com/2" } },
  ],
  fetchArticleForTopic: async (t) => ({
    url: t.link, fetchedAt: new Date().toISOString(), sha256: "a".repeat(64), title: t.title,
    text: "Article body content for the story. ".repeat(30),
  }),
  authorShazScript: async (topic) => ({ title: topic.title, headline: `${topic.title} HEADLINE`, backgroundId: "living-room" }),
  compileDialogueText: () => "Spoken words for this story.",
  sourceStoryMedia: async () => [],
  synthesizeShazVoice: async ({ outputPath }) => fs.writeFile(outputPath, Buffer.from("wav")),
  resolveRunDirectory: (_root, runId) => path.join(tempRoot, runId),
  execute: (_cmd, args) => {
    const runArg = args.find((a) => a.startsWith("--run="))?.split("=")[1];
    fakeKitStep(runArg ? path.join(tempRoot, runArg) : null, args[1]);
  },
  assertScriptAligned: () => ({ ok: true, coverage: 1, matchedCount: 1, totalCount: 1, unmatchedWords: [], segments: [] }),
  planStory: fakePlanStory,
  validateVerticalDeliverable: async ({ verticalVideoPath }) => ({
    file: path.basename(verticalVideoPath), sha256: "b".repeat(64), width: 1080, height: 1920, durationSeconds: 30, bytes: 3,
  }),
  sendApprovalVideo: async (args) =>
    sendApprovalVideo({
      ...args,
      token: "123:TEST",
      chatId: "999",
      fetchFn: async (_url, init) => {
        sentForms.push(init.body);
        return { ok: true, json: async () => ({ ok: true, result: { message_id: 7 } }) };
      },
    }),
  sendTelegramMessage: async ({ text }) => {
    telegramTexts.push(text);
    return { message_id: 8 };
  },
  pollBatchDecision: async () => {
    throw new Error("ai-now must not wait for a Telegram pick");
  },
  sha256: async () => "b".repeat(64),
  uploadPublishVideo: async () => ({ url: "https://example.convex.cloud/api/storage/x", storageId: "s1", sha256: "b".repeat(64), bytes: 3 }),
  publishVideoToAllChannels: async (args) => {
    published.push(args);
    return { success: true, channels: { youtube: { success: true, service: "youtube", postId: "p1", status: "sent" } }, pending: [] };
  },
  youtubePostsPerDay: async () => 1,
  getBufferPostsStatus: async () => ({ allSent: true, hasError: false, pendingIds: [], posts: [] }),
  deletePublishVideo: async () => ({ deleted: true }),
  recordShown: async () => {},
  recordTopic: async () => [],
  sleepFn: async () => {},
  bufferPollIntervalMs: 0,
  bufferPollMaxAttempts: 2,
});

// Guardrail: pickMode "ai-now" posts the top-ranked video right away. It must never wait on a Telegram pick,
// never send previews nobody asked for (a Telegram hiccup there used to stop the post), and must record the post as the AI's pick (not Shaz's).
test("pickMode ai-now posts the top video right away and the rest later, with no Telegram previews, messages or wait", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "studio-ai-pick-"));
  const origLog = console.log;
  console.log = () => {};
  const sentForms = [];
  const telegramTexts = [];
  const published = [];
  try {
    const result = await runDailyBatch({
      count: 2,
      env: { ...process.env, WIGGLY_STUDIO_HOME: tempRoot },
      deps: fakeDeps({ tempRoot, sentForms, telegramTexts, published }),
    });

    assert.equal(result.status, "published");
    // The top video goes everywhere now; the other one goes out later, without YouTube.
    assert.equal(published.length, 2);
    assert.equal(published[0].checkpoint.postAt, undefined);
    assert.deepEqual(published[0].checkpoint.channels, {});
    assert.match(published[1].title, /Second Story/);
    assert.ok(Date.parse(published[1].checkpoint.postAt) >= Date.now() + 2.9 * 3_600_000);
    assert.equal(published[1].checkpoint.channels.youtube.status, "skipped");
    assert.equal(result.alsoPosted.length, 1);
    assert.match(published[0].text ?? JSON.stringify(published[0]), /Top Story HEADLINE/);

    // Telegram is for problems only: no previews, no "ready for review", no "it's live".
    assert.equal(sentForms.length, 0);
    assert.deepEqual(telegramTexts, []);

    const runs = (await fs.readdir(tempRoot)).filter((n) => n.startsWith("daily-"));
    const deliveries = [];
    for (const r of runs) {
      const p = path.join(tempRoot, r, "studio-delivery.json");
      const raw = await fs.readFile(p, "utf8").catch(() => null);
      if (raw) deliveries.push(JSON.parse(raw));
    }
    assert.equal(deliveries.length, 2);
    assert.equal(deliveries[0].mode, "ai-pick");
    assert.equal(pickedByFromDelivery(deliveries[0]), "ai");
    assert.equal(deliveries[1].mode, "ai-pick");
  } finally {
    console.log = origLog;
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

// Guardrail: the drawn gag is practice. It may only start once everything that posts today has been handed over.
test("practice gags start after both videos are posted, get the config, and never run in a dry run", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "studio-gag-"));
  const orig = console.log;
  console.log = () => {};
  const published = [], calls = [];
  try {
    const deps = { ...fakeDeps({ tempRoot, published }), practiceGag: async (a) => { calls.push({ ...a, posted: published.length }); return { status: "failed" }; } };
    const env = { ...process.env, WIGGLY_STUDIO_HOME: tempRoot };
    assert.equal((await runDailyBatch({ count: 2, env, deps })).status, "published");
    assert.equal(calls.length, 1);
    assert.equal(calls[0].posted, 2);
    assert.equal(calls[0].runDirectories.length, 2);
    assert.equal(calls[0].config.pickMode, "ai-now");
    await runDailyBatch({ count: 2, dryRun: true, noTelegram: true, env, deps });
    assert.equal(calls.length, 1);
  } finally {
    console.log = orig;
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("one refused channel does not hold back the day's other videos, and no two videos share a room", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "studio-post-all-"));
  const orig = { log: console.log, error: console.error };
  console.log = console.error = () => {};
  const telegramTexts = [];
  const tried = [];
  try {
    const file = path.join(tempRoot, "room.png");
    await fs.writeFile(file, "x");
    const deps = fakeDeps({ tempRoot, telegramTexts });
    const offered = [];
    await assert.rejects(() => runDailyBatch({
      count: 3,
      env: { ...process.env, WIGGLY_STUDIO_HOME: tempRoot },
      deps: {
        ...deps,
        findTopStories: async () => ["One", "Two", "Three"].map((title, i) => (
          { source: "mock", topic: { eventId: `e${i}`, title, link: `https://example.com/${i}` } }
        )),
        roomChoices: async () => ["a", "b", "c"].map((id) => ({ id, about: id, file })),
        authorShazScript: async (topic, { rooms }) => {
          offered.push(rooms.map((r) => r.id).join(""));
          return { title: topic.title, headline: topic.title, roomId: rooms[0].id };
        },
        youtubePostsPerDay: async () => 3,
        // The first two are refused by one channel; the third is fine.
        publishVideoToAllChannels: async (args) => {
          tried.push(args.title);
          assert.deepEqual(args.checkpoint.channels, {}, "with three YouTube posts a day, no video skips YouTube");
          if (args.title.startsWith("Three")) return deps.publishVideoToAllChannels(args);
          return { success: false, channels: {}, pending: [], failed: [{ service: "tiktok", lastError: "no" }], unknown: [] };
        },
      },
    }), /Buffer publish incomplete/);
    assert.deepEqual(tried.map((t) => t.split(" ")[0]), ["One", "Two", "Three"]);
    assert.deepEqual(offered, ["abc", "bc", "c"]);
    assert.equal(telegramTexts.length, 2, "one message per refused video, and nothing about the good one");
  } finally {
    Object.assign(console, orig);
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("studio.config.json pickMode: defaults to telegram, rejects unknown values loudly", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "studio-pickmode-"));
  try {
    const { pickMode: _livePickMode, ...base } = JSON.parse(await fs.readFile(new URL("../studio.config.json", import.meta.url), "utf8"));
    const write = async (obj) => {
      const p = path.join(tempDir, `c-${Math.random()}.json`);
      await fs.writeFile(p, JSON.stringify(obj));
      return p;
    };
    assert.equal((await loadStudioConfig(await write(base))).pickMode, "telegram");
    assert.equal((await loadStudioConfig(await write({ ...base, pickMode: "ai-now" }))).pickMode, "ai-now");
    const badPath = await write({ ...base, pickMode: "whenever" });
    await assert.rejects(() => loadStudioConfig(badPath), /pickMode 'whenever'/);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});
