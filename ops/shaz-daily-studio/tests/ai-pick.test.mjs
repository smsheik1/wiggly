import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fakeKitStep, fakePlanStory } from "./fake-kit.mjs";

import { pickedByFromDelivery } from "../post-stats.mjs";
import { loadStudioConfig, runDailyBatch } from "../studio-daily.mjs";
import { sendApprovalVideo } from "../telegram-approval.mjs";

// Guardrail: pickMode "ai-now" posts the top-ranked video right away. It must never wait on a Telegram pick,
// never show Pick & Post buttons nobody will read, and must record the post as the AI's pick (not Shaz's).
test("pickMode ai-now posts the top video right away, with no Pick buttons and no Telegram wait", async () => {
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
      deps: {
        loadStudioConfig: async () => ({ batchSize: 2, minFreeDiskMb: 0, pickMode: "ai-now", noPickAction: "post-top", retentionDays: 7 }),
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
        getBufferPostsStatus: async () => ({ allSent: true, hasError: false, pendingIds: [], posts: [] }),
        deletePublishVideo: async () => ({ deleted: true }),
        recordShown: async () => {},
        recordTopic: async () => [],
        sleepFn: async () => {},
        bufferPollIntervalMs: 0,
        bufferPollMaxAttempts: 2,
      },
    });

    assert.equal(result.status, "published");
    assert.equal(published.length, 1);
    assert.match(published[0].text ?? JSON.stringify(published[0]), /Top Story HEADLINE/);

    // Both videos still reach Telegram for a look, but with no Pick & Post buttons.
    assert.equal(sentForms.length, 2);
    for (const form of sentForms) {
      assert.equal(form.get("reply_markup"), null, "no Pick & Post buttons in ai-now mode");
      assert.match(form.get("caption"), /AI picks and posts today's video/);
    }
    assert.match(telegramTexts.join("\n"), /AI is posting the top video now: #1 <b>Top Story<\/b>/);
    assert.doesNotMatch(telegramTexts.join("\n"), /tap <b>🚀 Pick/);

    const runs = (await fs.readdir(tempRoot)).filter((n) => n.startsWith("daily-"));
    const deliveries = [];
    for (const r of runs) {
      const p = path.join(tempRoot, r, "studio-delivery.json");
      const raw = await fs.readFile(p, "utf8").catch(() => null);
      if (raw) deliveries.push(JSON.parse(raw));
    }
    assert.equal(deliveries.length, 1);
    assert.equal(deliveries[0].mode, "ai-pick");
    assert.equal(pickedByFromDelivery(deliveries[0]), "ai");
  } finally {
    console.log = origLog;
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
