// Guardrails for names the voice says wrong. Real misses (2026-11-25..12-02): Shein -> "Xi'an",
// Sky Xu -> "Sky Shoe", Zhuan Zhuan -> "Juan Juan", Bilibili -> "Billy Billy", Xie Na -> "Xianna".
// Nothing checked them, and the captions showed the right spelling, so nobody noticed.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  NAME_CHECK_FILE,
  applySayAs,
  checkSpokenNames,
  formatNameWarnings,
  validateSayAs,
} from "../name-check.mjs";
import { buildAuthorPrompt, compileDialogueText, runDailyBatch } from "../studio-daily.mjs";
import { sendApprovalVideo } from "../telegram-approval.mjs";

function transcriptOf(text) {
  return { words: text.split(/\s+/).filter(Boolean).map((w, i) => ({ text: w, startMs: i * 400, endMs: i * 400 + 300 })) };
}

const SCRIPT = {
  hook: { text: "Shein saw European revenue plunge after new import fees." },
  beats: [
    { id: "beat-01", text: "CEO Sky Xu warned sales could stay low until late next year." },
    { id: "beat-02", text: "Meanwhile Zhuan Zhuan posted an apology on Bilibili today." },
  ],
  landing: { text: "Would you keep ordering cheap clothes?" },
};

test("the voice reads the sound-it-out spelling, whole words only, longest name first", () => {
  const sayAs = { Xu: "Shoo", "Zhuan Zhuan": "Jwan Jwan", Zhuan: "WRONG", Shein: "SHE-in" };
  assert.equal(
    applySayAs("Shein and Sheinx. CEO Sky Xu met Zhuan Zhuan.", sayAs),
    "SHE-in and Sheinx. CEO Sky Shoo met Jwan Jwan.",
  );
  assert.equal(applySayAs("No names here.", undefined), "No names here.");
});

test("a broken sayAs is sent back to the writer", () => {
  const text = compileDialogueText(SCRIPT);
  assert.doesNotThrow(() => validateSayAs({ ...SCRIPT }, text));
  assert.doesNotThrow(() => validateSayAs({ ...SCRIPT, sayAs: {} }, text));
  assert.doesNotThrow(() => validateSayAs({ ...SCRIPT, sayAs: { Shein: "SHE-in", "Zhuan Zhuan": "Jwan Jwan" } }, text));
  assert.throws(() => validateSayAs({ ...SCRIPT, sayAs: ["Shein"] }, text), /must be an object/);
  assert.throws(() => validateSayAs({ ...SCRIPT, sayAs: { Temu: "TEE-moo" } }, text), /never says it/);
  assert.throws(() => validateSayAs({ ...SCRIPT, sayAs: { Shein: "" } }, text), /sound-it-out spelling/);
  assert.throws(() => validateSayAs({ ...SCRIPT, sayAs: { Shein: "SHE 1n" } }, text), /not digits/);
});

test("names the transcriber did not hear are flagged with exactly what it heard", () => {
  const heard = "Xi'an saw European revenue plunge after new import fees. CEO Sky Shoe warned sales could stay low until late next year. Meanwhile Juan Juan posted an apology on Billy Billy today. Would you keep ordering cheap clothes?";
  const { flagged } = checkSpokenNames({ script: SCRIPT, transcript: transcriptOf(heard) });
  assert.deepEqual(flagged.map((f) => [f.name, f.heard]), [
    ["Shein", "Xi'an"],
    ["Xu", "Shoe"],
    ["Zhuan Zhuan", "Juan Juan"],
    ["Bilibili", "Billy Billy"],
  ]);
});

test("names said right are not flagged, even when the transcriber splits the sound-it-out spelling", () => {
  const script = { ...SCRIPT, sayAs: { Shein: "SHE-in", Xu: "Shoo" } };
  const heard = "She in saw European revenue plunge after new import fees. CEO Sky Shoo warned sales could stay low until late next year. Meanwhile Zhuan Zhuan posted an apology on Bilibili today. Would you keep ordering cheap clothes?";
  assert.deepEqual(checkSpokenNames({ script, transcript: transcriptOf(heard) }).flagged, []);
});

test("ordinary words opening a sentence are never treated as names", () => {
  const script = { hook: { text: "The price went up. Would you pay it?" }, beats: [], landing: { text: "Maybe not." } };
  const { checked, flagged } = checkSpokenNames({ script, transcript: transcriptOf("The price went up. Would you pay it? Maybe not.") });
  assert.deepEqual(flagged, []);
  assert.deepEqual(checked, []);
});

test("warnings fit in a Telegram caption and a broken check says so instead of going quiet", () => {
  const flagged = Array.from({ length: 6 }, (_, i) => ({ name: `Name${i}`, heard: "x".repeat(300), sayAs: null }));
  const lines = formatNameWarnings({ flagged });
  assert.equal(lines.length, 5);
  assert.ok(lines.slice(0, 4).every((l) => l.length <= 160));
  assert.match(lines[4], /and 2 more in name-check\.json/);
  assert.deepEqual(formatNameWarnings({ error: "boom" }), ["Name check did not run: boom"]);
  assert.deepEqual(formatNameWarnings(null), []);
});

test("the writer is told about sayAs with the real misses as examples", () => {
  const prompt = buildAuthorPrompt({ title: "Shein revenue drops" }, { now: new Date("2026-12-02T12:00:00Z") });
  assert.match(prompt, /"sayAs"/);
  assert.match(prompt, /Shein as "Xi'an"/);
});

test("the Telegram review message shows name warnings, escaped", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tg-names-"));
  const videoPath = path.join(dir, "v.mp4");
  await fs.writeFile(videoPath, "mp4");
  let body = null;
  try {
    await sendApprovalVideo({
      videoPath,
      title: "Shein revenue",
      runId: "r1",
      captionText: "Shein saw revenue plunge",
      warnings: ['Check how "Shein" sounds: heard as "Xi\'an" <b>'],
      dryRun: true,
      token: "123:TEST",
      chatId: "1",
      fetchFn: async (_u, init) => {
        body = init.body;
        return { ok: true, status: 200, json: async () => ({ ok: true, result: { message_id: 1, video: { file_id: "f" } } }) };
      },
    });
    assert.match(body.get("caption"), /⚠️ Check how "Shein" sounds: heard as "Xi'an" &lt;b&gt;/);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("daily run: the voice gets the sound-it-out spelling, the video is still made, and Telegram gets the warning", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "studio-names-"));
  const script = {
    schemaVersion: "shaz-script-v1",
    title: "Shein Revenue Plunges",
    headline: "SHEIN REVENUE PLUNGES",
    targetDurationSeconds: 30,
    ...SCRIPT,
    sayAs: { Shein: "SHE-in" },
    visualQueries: ["Shein app", "Sky Xu CEO", "Zhuan Zhuan logo", "Bilibili logo", "EU customs warehouse"],
    hashtags: ["#shein"],
  };
  const heard = compileDialogueText(SCRIPT).replace("Shein", "Xi'an");
  const voiceTexts = [];
  const sent = [];
  try {
    const result = await runDailyBatch({
      count: 1,
      dryRun: true,
      env: { ...process.env, WIGGLY_STUDIO_HOME: tmpDir },
      deps: {
        findTopStories: async () => [{ source: "newsmcp", topic: { eventId: "e1", title: "Shein revenue", sources: ["https://open.example.com/a"] } }],
        fetchArticleForTopic: async () => ({ url: "https://open.example.com/a", text: "article", sha256: "x", fetchedAt: "now", title: "t" }),
        authorShazScript: async () => structuredClone(script),
        sourceStoryMedia: async () => [],
        synthesizeShazVoice: async ({ text, outputPath }) => {
          voiceTexts.push(text);
          await fs.writeFile(outputPath, Buffer.from("wav"));
        },
        resolveRunDirectory: (_root, runId) => path.join(tmpDir, runId),
        execute: (_cmd, args) => {
          const runArg = args.find((a) => a.startsWith("--run="))?.split("=")[1];
          const runDir = runArg ? path.join(tmpDir, runArg) : null;
          if (!runDir) return;
          fsSync.mkdirSync(runDir, { recursive: true });
          if (args.includes("init")) {
            fsSync.writeFileSync(path.join(runDir, "transcript.json"), JSON.stringify(transcriptOf(heard)));
          }
          if (args.includes("render")) fsSync.writeFileSync(path.join(runDir, "final.mp4"), Buffer.from("mp4"));
          if (args.includes("inspect")) {
            const sha = crypto.createHash("sha256").update(Buffer.from("mp4")).digest("hex");
            fsSync.writeFileSync(path.join(runDir, "quality-report.json"), JSON.stringify({ schemaVersion: 1, status: "pass", outputSha256: sha }));
          }
        },
        assertScriptAligned: () => ({ ok: true, coverage: 1, matchedCount: 1, totalCount: 1, unmatchedWords: [], words: [], segments: [] }),
        composeVerticalVideo: async ({ outputPath }) => fs.writeFile(outputPath, Buffer.from("vert")),
        validateVerticalDeliverable: async ({ verticalVideoPath, sha256Fn }) => ({
          file: path.basename(verticalVideoPath), sha256: await sha256Fn(verticalVideoPath), width: 1080, height: 1920, durationSeconds: 30, bytes: 4,
        }),
        sendApprovalVideo: async (args) => { sent.push(args); return { messageId: 1 }; },
        sendTelegramMessage: async () => ({}),
      },
    });
    assert.equal(result.status, "dry-run-success");
    assert.equal(voiceTexts.length, 1);
    assert.match(voiceTexts[0], /^SHE-in saw European revenue/);
    assert.doesNotMatch(voiceTexts[0], /Shein/);
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0].warnings, ['Check how "Shein" sounds: heard as "Xi\'an" (voice read "SHE-in")']);
    const runDir = path.join(tmpDir, result.candidates[0].runId);
    const saved = JSON.parse(await fs.readFile(path.join(runDir, NAME_CHECK_FILE), "utf8"));
    assert.equal(saved.flagged[0].name, "Shein");
    const savedScript = JSON.parse(await fs.readFile(path.join(runDir, "script.json"), "utf8"));
    assert.match(savedScript.hook.text, /^Shein saw/, "captions keep the real spelling");
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
