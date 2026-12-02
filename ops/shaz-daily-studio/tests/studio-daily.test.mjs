import assert from "node:assert/strict";
import crypto from "node:crypto";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { STORY_AREAS } from "../newsmcp.mjs";

import { loadLedger, recordTopic } from "../content-ledger.mjs";
import { CandidateSkipError } from "../errors.mjs";
import {
  assertStoryImageQueries,
  buildAuthorPrompt,
  buildTargetedImageQueries,
  findTopStories,
  runDailyBatch,
  sourceStoryMedia,
} from "../studio-daily.mjs";
import { AgentUnavailableError } from "../../../v3/lib/agent-bridge.ts";

test("buildAuthorPrompt includes current date, relative countdown, and temporal grounding instructions", () => {
  const topic = {
    title: "Grand Theft Auto VI Is Scheduled for November 19, 2026 Release",
    snippet: "Reports identify November 19, 2026, as the planned release date for Grand Theft Auto VI.",
    publishedAt: "2026-11-03T09:22:07",
  };
  const now = new Date("2026-11-07T12:00:00Z");

  const prompt = buildAuthorPrompt(topic, { now });

  assert.match(prompt, /TODAY IS: Saturday, November 7, 2026/);
  assert.match(prompt, /The current year is strictly 2026/);
  assert.match(prompt, /CRITICAL DATE MATH: The event \(November 19, 2026\) is in EXACTLY 12 days from today/);
  assert.match(prompt, /TEMPORAL ANCHORING \(CRITICAL — PREVENTS AI SLOP\)/);
  assert.match(prompt, /Under NO circumstance assume the current year is 2023, 2024, or 2025/);
  assert.match(prompt, /Story Published: 2026-11-03 \(4 days ago\)/);
  assert.match(prompt, /visualQueries/);
});

test("buildTargetedImageQueries prioritizes author-provided visualQueries", () => {
  const authoredScript = {
    title: "Polish guides highlight video game and Xbox shopping",
    visualQueries: [
      "Xbox Series X retail display Poland Black Friday",
      "Polish gaming deals website shopping guide",
      "Console discounts retail receipt high resolution",
    ],
  };

  const queries = buildTargetedImageQueries("Polish guides highlight video game and Xbox shopping", authoredScript);
  assert.deepEqual(queries, authoredScript.visualQueries);
});

// Guardrail: photos come only from the writer's searches about THIS story. The old generic
// "<title> official announcement press key art 16:9" templates filled 1-2 photos per video with
// gaming junk in 6 of 8 videos (2026-11-30..12-02), because the writer was only asked for 3 searches.
test("the writer is asked for 7 named image searches, with no gaming filler templates", () => {
  const prompt = buildAuthorPrompt({ title: "Photographer apologizes over AI images" }, { now: new Date("2026-12-02T12:00:00Z") });
  assert.match(prompt, /visualQueries MUST list 7 different image searches/);
  const slots = prompt.slice(prompt.indexOf('"visualQueries"'), prompt.indexOf('"beats"'));
  assert.equal(slots.match(/"<exact /g)?.length, 7);
  assert.doesNotMatch(slots, /key art|16:9|console|in-game|esports/i);
});

test("a script with fewer than 5 image searches is sent back to the writer", () => {
  assert.throws(() => assertStoryImageQueries({ visualQueries: ["a b c", "d e f", "g h i"] }), /at least 5/);
  assert.throws(() => assertStoryImageQueries({ visualQueries: ["Xie Na", "xie na", "Wang Ran", "WANG RAN", "taxi"] }), /got 3/);
  assert.doesNotThrow(() => assertStoryImageQueries({ visualQueries: ["Xie Na", "Wang Ran", "taxi squat", "Hong Kong street", "AI photo"] }));
});

test("no story searches means no photos: skip loudly, never invent generic searches", () => {
  for (const script of [{}, { visualQueries: [] }, { visualQueries: ["only one search"] }]) {
    assert.throws(
      () => buildTargetedImageQueries("Back Market offers €40 off refurbished PlayStation 5 consoles", script),
      (err) => err instanceof CandidateSkipError && err.stage === "media-sourcing" && /no generic fallback/i.test(err.message),
    );
  }
});

test("when photos run short, sourcing only ever searches the story's own searches", async () => {
  const stageDir = await fs.mkdtemp(path.join(os.tmpdir(), "wiggly-story-queries-"));
  const searched = [];
  const visualQueries = ["Xie Na actress", "Wang Ran photographer"];
  try {
    await assert.rejects(
      sourceStoryMedia({
        topic: { title: "Photographer Apologizes After Dispute Over AI Images" },
        script: { title: "Photographer Apologizes", visualQueries },
        targetCount: 8,
        stageDir,
        searchFn: async (q) => { searched.push(q); return []; },
        fetchFn: async () => { throw new Error("no downloads expected"); },
      }),
      (err) => err instanceof CandidateSkipError,
    );
    assert.deepEqual(searched, visualQueries);
  } finally {
    await fs.rm(stageDir, { recursive: true, force: true });
  }
});

test("findTopStories uses NewsMCP only, applies v2 ledger filters, and delegates event deduplication to pinned agent", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "studio-scout-test-"));
  const ledgerPath = path.join(tmpDir, "published-topics.json");
  try {
    await recordTopic(
      { eventId: "evt_old", link: "https://example.com/old", title: "Already Published Event" },
      { ledgerPath, runId: "run-0" },
    );

    let capturedAgentOpts = null;
    let newsMcpCalls = 0;
    const picks = await findTopStories({
      count: 2,
      ledgerPath,
      performanceNote: "WHAT WORKED LATELY: (test note)",
      deps: {
        newsMcpApiKey: "test-key",
        fetchFn: async () => (newsMcpCalls += 1, {
          ok: true,
          json: async () => ({
            events: [
              { event_id: "evt_old", headline: "Already Published Event", sources: ["https://example.com/old"], newsrooms: 3 },
              { event_id: "evt_new_a", headline: "Switch 2 Sales Milestone", sources: ["https://example.com/a"], newsrooms: 5 },
              { event_id: "evt_new_b", headline: "Valve Steam Frame Headset Pricing", sources: ["https://example.com/b"], newsrooms: 2 },
            ],
          }),
        }),
        askAgentFn: async (_prompt, opts) => {
          capturedAgentOpts = opts;
          return {
            picks: [
              { eventId: "evt_new_b", reason: "Hardware pricing drama", franchise: "Valve", conflict: "Valve vs fans shocked by the headset price" },
              { eventId: "evt_new_a", reason: "Sales milestone", franchise: "Nintendo", area: "games", conflict: "Nintendo vs scalpers buying every unit" },
            ],
          };
        },
      },
    });

    assert.equal(capturedAgentOpts.agent, "agy");
    assert.equal(capturedAgentOpts.requireJson, true);
    assert.deepEqual(picks.map((p) => p.topic.eventId), ["evt_new_b", "evt_new_a"]);
    assert.equal(newsMcpCalls, STORY_AREAS.length, "one NewsMCP search per story area");
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("runDailyBatch alerts Telegram & stops on 0 fresh stories or AgentUnavailableError, and skips ledger writes during dryRun", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "studio-batch-guards-"));
  const ledgerPath = path.join(tmpDir, "published-topics.json");
  const testEnv = { ...process.env, WIGGLY_STUDIO_HOME: tmpDir };
  const telegramMessages = [];

  try {
    // Zero fresh stories -> Telegram alert + throw
    await assert.rejects(
      () =>
        runDailyBatch({
          count: 3,
          ledgerPath,
          env: testEnv,
          deps: {
            findTopStories: async () => [],
            sendTelegramMessage: async ({ text }) => {
              telegramMessages.push(text);
              return {};
            },
          },
        }),
      /No fresh stories available/,
    );
    assert.match(telegramMessages[0], /No Fresh Stories Today/);

    // AgentUnavailableError -> Telegram alert + rethrow
    telegramMessages.length = 0;
    await assert.rejects(
      () =>
        runDailyBatch({
          count: 3,
          ledgerPath,
          env: testEnv,
          deps: {
            findTopStories: async () => {
              throw new AgentUnavailableError("Pinned agent CLI 'agy' is unavailable");
            },
            sendTelegramMessage: async ({ text }) => {
              telegramMessages.push(text);
              return {};
            },
          },
        }),
      AgentUnavailableError,
    );
    assert.match(telegramMessages[0], /Agent Unavailable/);

    // dryRun must never write shown or published into ledger
    const res = await runDailyBatch({
      count: 3,
      dryRun: true,
      ledgerPath,
      env: testEnv,
      deps: {
        findTopStories: async () => [{ source: "mock", topic: { eventId: "evt_dry", title: "Dry Run Only" } }],
        fetchArticleForTopic: async () => ({
          url: "https://example.com/dry",
          fetchedAt: new Date().toISOString(),
          sha256: "drysha",
          title: "Dry Run Only",
          text: "Dry run article content ".repeat(40),
        }),
        authorShazScript: async () => ({ title: "Dry Run Only", backgroundId: "living-room" }),
        compileDialogueText: () => "Short dry run script.",
        sourceStoryMedia: async () => [],
        synthesizeShazVoice: async ({ outputPath }) => fs.writeFile(outputPath, Buffer.from("wav")),
        resolveRunDirectory: (_root, runId) => path.join(tmpDir, runId),
        execute: (_cmd, args) => {
          const runArg = args.find((a) => a.startsWith("--run="))?.split("=")[1];
          const runDir = runArg ? path.join(tmpDir, runArg) : null;
          if (!runDir) return;
          fsSync.mkdirSync(runDir, { recursive: true });
          if (args.includes("render")) {
            fsSync.writeFileSync(path.join(runDir, "final.mp4"), Buffer.from("mp4"));
          }
          if (args.includes("inspect")) {
            const sha = crypto.createHash("sha256").update(Buffer.from("mp4")).digest("hex");
            fsSync.writeFileSync(
              path.join(runDir, "quality-report.json"),
              JSON.stringify({ schemaVersion: 1, status: "pass", outputSha256: sha }),
            );
          }
        },
        assertScriptAligned: () => ({ ok: true, coverage: 1, matchedCount: 1, totalCount: 1, unmatchedWords: [], words: [], segments: [] }),
        composeVerticalVideo: async ({ outputPath }) => {
          await fs.mkdir(path.dirname(outputPath), { recursive: true });
          await fs.writeFile(path.join(path.dirname(outputPath), "transcript.json"), JSON.stringify({ words: [] }));
          await fs.writeFile(outputPath, Buffer.from("vert"));
        },
        validateVerticalDeliverable: async ({ verticalVideoPath, sha256Fn }) => ({
          file: path.basename(verticalVideoPath),
          sha256: await sha256Fn(verticalVideoPath),
          width: 1080,
          height: 1920,
          durationSeconds: 30,
          bytes: 4,
        }),
        sendApprovalVideo: async () => ({ messageId: 1 }),
        sendTelegramMessage: async ({ text }) => {
          telegramMessages.push(text);
          return {};
        },
      },
    });
    assert.equal(res.status, "dry-run-success");
    assert.equal((await loadLedger(ledgerPath)).entries.length, 0);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("sourceStoryMedia throws loud Rule 12 error on 0 results rather than silently falling back to PS5 images", async () => {
  const mockScript = {
    title: "Obscure Unsearchable Widget",
    visualQueries: [
      "unfindable query 1",
      "unfindable query 2",
      "unfindable query 3",
    ],
  };

  await assert.rejects(
    async () => {
      await sourceStoryMedia({
        topic: { title: "Obscure Unsearchable Widget" },
        script: mockScript,
        stageDir: "/tmp",
        searchFn: async () => [],
      });
    },
    (err) => {
      assert.match(err.message, /IMAGE SOURCING ERROR|0 CANDIDATES RETURNED/i);
      return true;
    },
  );
});
