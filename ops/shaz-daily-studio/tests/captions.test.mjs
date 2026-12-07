import assert from "node:assert/strict";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fakeKitStep, fakePlanStory } from "./fake-kit.mjs";

import { CandidateSkipError, runDailyBatch } from "../studio-daily.mjs";

test("studio-daily skips candidate on <90% script-to-transcript mismatch BEFORE running validate/render", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "studio-align-skip-"));
  const stagesByStory = [];
  const telegramMessages = [];
  try {
    let storyIdx = 0;
    const res = await runDailyBatch({
      count: 1,
      dryRun: true,
      ledgerPath: path.join(tmpDir, "ledger.json"),
      env: { ...process.env, WIGGLY_STUDIO_HOME: tmpDir },
      deps: {
        findTopStories: async () => [
          { source: "newsmcp", topic: { eventId: "e-bad-align", title: "Sony Updates PlayStation Firmware" } },
          { source: "newsmcp", topic: { eventId: "e-good-align", title: "Backup Aligned Story" } },
        ],
        fetchArticleForTopic: async (topic) => ({
          url: `https://example.com/${topic.eventId}`,
          fetchedAt: "2026-11-11T12:00:00Z",
          sha256: "a".repeat(64),
          title: topic.title,
          text: "Sony shipped firmware updates for PS5 Pro consoles today across retail bundles. ".repeat(12),
        }),
        authorShazScript: async () => ({
          schemaVersion: "shaz-script-v1",
          sourceUrl: "https://example.com/e-bad-align",
          title: "Sony Updates PlayStation Firmware",
          headline: "PS5 UPDATE",
          backgroundId: "living-room",
          hook: { text: "Sony dropped updates today." },
          beats: [{ text: "Stores restocked bundles." }],
          landing: { text: "Ready?" },
        }),
        compileDialogueText: (s) => `${s.hook.text} ${s.beats[0].text} ${s.landing.text}`,
        sourceStoryMedia: async () => [],
        synthesizeShazVoice: async ({ outputPath }) => fs.writeFile(outputPath, Buffer.from("wav")),
        resolveRunDirectory: (_root, runId) => path.join(tmpDir, runId),
        execute: (_cmd, args) => {
          const sub = args[1];
          const runArg = args.find((a) => a.startsWith("--run="))?.split("=")[1];
          const runDir = path.join(tmpDir, runArg);
          fsSync.mkdirSync(runDir, { recursive: true });
          if (sub === "init") {
            storyIdx += 1;
            stagesByStory.push([]);
          }
          stagesByStory[storyIdx - 1].push(sub);
          if (sub === "init") {
            const words = storyIdx === 1
              ? [{ text: "garbled", startMs: 0, endMs: 500 }, { text: "audio", startMs: 510, endMs: 900 }]
              : [
                  { text: "Sony", startMs: 0, endMs: 250 },
                  { text: "dropped", startMs: 260, endMs: 550 },
                  { text: "updates", startMs: 560, endMs: 850 },
                  { text: "today", startMs: 860, endMs: 1150 },
                  { text: "Stores", startMs: 1200, endMs: 1450 },
                  { text: "restocked", startMs: 1460, endMs: 1750 },
                  { text: "bundles", startMs: 1760, endMs: 2050 },
                  { text: "Ready", startMs: 2100, endMs: 2350 },
                ];
            fsSync.writeFileSync(path.join(runDir, "transcript.json"), JSON.stringify({ words }));
          }
          fakeKitStep(runDir, args[1]);
        },
        planStory: fakePlanStory,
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

    assert.equal(res.candidates.length, 1);
    assert.equal(res.skips.length, 1);
    assert.deepEqual(stagesByStory[0], ["init"], "mismatched story must skip at script-alignment BEFORE validate/render");
    assert.deepEqual(stagesByStory[1], ["init", "validate", "render-story"]);
    assert.match(telegramMessages.join("\n"), /script-alignment/i);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
