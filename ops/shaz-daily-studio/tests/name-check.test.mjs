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
import { fakeKitStep, fakePlanStory } from "./fake-kit.mjs";

import {
  NAME_CHECK_FILE,
  checkSpokenNames,
  formatNameWarnings,
} from "../name-check.mjs";
import { applyNameSounds, normalizeSounds, speakWithNames, validateNameSounds } from "../name-voice.mjs";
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

const RUKIA = "ˈ|ɹ|u|k|i|ə";

test("hard names reach the voice as exact sounds: whole words, longest name first, 's kept", () => {
  const sounds = { Xu: "ˈ|ʃ|u", "Zhuan Zhuan": "ˈ|dʒ|w|ɑ|n ˈ|dʒ|w|ɑ|n", Zhuan: "ˈ|z|u", Rukia: RUKIA };
  assert.equal(
    applyNameSounds("Xu and Xus met Zhuan Zhuan. Rukia's here, Rukia.", sounds),
    `<<ˈ|ʃ|u>> and Xus met <<ˈ|dʒ|w|ɑ|n>> <<ˈ|dʒ|w|ɑ|n>>. <<${RUKIA}|z>> here, <<${RUKIA}>>.`,
  );
  assert.equal(applyNameSounds("No names here.", undefined), "No names here.");
});

test("fake spellings are refused: the voice reads their capitals letter by letter (Rukia -> R.O.K.A.)", () => {
  const text = "Rukia left. Evan Hubinger stayed.";
  assert.throws(() => validateNameSounds({ Rukia: "ROO-kee-ah" }, text), /not in the voice's sound list/);
  assert.throws(() => validateNameSounds({ Temu: "ˈ|t|i|m|u" }, text), /not in the spoken script/);
  assert.throws(() => validateNameSounds({ Rukia: "ɹ|u|k|i|ə" }, text), /stress mark/);
  assert.throws(() => validateNameSounds(["Rukia"], text), /must be an object/);
  assert.deepEqual(validateNameSounds({ "Rukia's": `<<${RUKIA}>>` }, text), { Rukia: RUKIA });
  assert.deepEqual(validateNameSounds({}, text), {});
  // Look-alike letters and ə|ɹ are tidied to what the voice knows.
  assert.equal(normalizeSounds("ˈ|g|r|ʌ|b|ə|r"), "ˈ|ɡ|ɹ|ə|b|ɝ");
  assert.equal(normalizeSounds("ə|ˈ|ɹ|aɪ|v"), "ɝ|ˈ|aɪ|v");
});

async function speak({ heard, answers }) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "name-voice-"));
  const outputPath = path.join(dir, "voice.wav");
  const texts = [];
  const prompts = [];
  const script = { hook: { text: "Then Rukia said sorry." }, beats: [], landing: { text: "Would you forgive it?" } };
  try {
    const result = await speakWithNames({
      script, dialogueText: "Then Rukia said sorry. Would you forgive it?", outputPath, config: { writerAgent: "claude" }, warn: () => {},
      synthesize: async ({ text, outputPath: file }) => { texts.push(text); await fs.writeFile(file, text); },
      transcribe: async (file) => {
        const h = heard[(await fs.readFile(file, "utf8")) === texts[0] ? 0 : 1];
        if (h instanceof Error) throw h;
        return transcriptOf(h);
      },
      askAgentFn: async (prompt) => {
        prompts.push(prompt);
        const answer = answers[prompts.length - 1];
        if (answer instanceof Error) throw answer;
        return { names: answer };
      },
    });
    return { ...result, texts, prompts, kept: await fs.readFile(outputPath, "utf8"), files: await fs.readdir(dir) };
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
const SAID_WRONG = "Then R.O.K.A. said sorry. Would you forgive it?";
const SAID_RIGHT = "Then Rukia said sorry. Would you forgive it?";

test("a name said wrong is recorded once more with corrected sounds", async () => {
  const r = await speak({ heard: [SAID_WRONG, SAID_RIGHT], answers: [{}, { Rukia: RUKIA }] });
  assert.equal(r.calls, 2);
  assert.match(r.kept, /<<ˈ\|ɹ\|u/);
  assert.deepEqual(r.nameSounds, { Rukia: RUKIA });
  assert.deepEqual(r.files, ["voice.wav"]);
});

test("a name that only looks different to the transcriber is not recorded again or warned about", async () => {
  const r = await speak({ heard: ["Then Roo Keya said sorry. Would you forgive it?"], answers: [{ Rukia: RUKIA }, {}] });
  assert.equal(r.calls, 1);
  assert.deepEqual(r.heardFine, [{ name: "Rukia", heard: "Roo Keya" }]);
});

test("names never stop the video: a failed listen-back keeps the first take and says so", async () => {
  const r = await speak({ heard: [new Error("no transcriber")], answers: [{ Rukia: RUKIA }] });
  assert.equal(r.calls, 1);
  assert.match(r.error, /listening back failed: no transcriber/);
  const dead = Object.assign(new Error("claude is down"), { name: "AgentUnavailableError" });
  await assert.rejects(speak({ heard: [SAID_RIGHT], answers: [dead] }), /claude is down/);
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

test("names said right are not flagged, even when the transcriber splits them", () => {
  const script = SCRIPT;
  const heard = "Shei n saw European revenue plunge after new import fees. CEO Sky Xu warned sales could stay low until late next year. Meanwhile Zhuan Zhuan posted an apology on Bilibili today. Would you keep ordering cheap clothes?";
  assert.deepEqual(checkSpokenNames({ script, transcript: transcriptOf(heard) }).flagged, []);
});

test("ordinary words opening a sentence are never treated as names", () => {
  const script = { hook: { text: "The price went up. Would you pay it?" }, beats: [], landing: { text: "Maybe not." } };
  const { checked, flagged } = checkSpokenNames({ script, transcript: transcriptOf("The price went up. Would you pay it? Maybe not.") });
  assert.deepEqual(flagged, []);
  assert.deepEqual(checked, []);
});

test("warnings fit in a Telegram caption and a broken check says so instead of going quiet", () => {
  const flagged = Array.from({ length: 6 }, (_, i) => ({ name: `Name${i}`, heard: "x".repeat(300) }));
  const lines = formatNameWarnings({ flagged });
  assert.equal(lines.length, 5);
  assert.ok(lines.slice(0, 4).every((l) => l.length <= 160));
  assert.match(lines[4], /and 2 more in name-check\.json/);
  assert.deepEqual(formatNameWarnings({ error: "boom" }), ["Name check did not run: boom"]);
  assert.deepEqual(formatNameWarnings(null), []);
});

test("the writer avoids names a casual viewer does not know, and no longer invents spellings", () => {
  const prompt = buildAuthorPrompt({ title: "Shein revenue drops" }, { now: new Date("2026-12-02T12:00:00Z") });
  assert.match(prompt, /who is that\?/);
  assert.doesNotMatch(prompt, /sayAs/);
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

test("daily run: the voice gets the exact sounds, the video is still made, and Telegram gets the warning", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "studio-names-"));
  const script = {
    schemaVersion: "shaz-script-v1",
    title: "Shein Revenue Plunges",
    headline: "SHEIN REVENUE PLUNGES",
    targetDurationSeconds: 30,
    ...SCRIPT,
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
        speakWithNames: async ({ dialogueText, outputPath, synthesize }) => {
          const nameSounds = { Shein: "ˈ|ʃ|i|ɪ|n" };
          await synthesize({ text: applyNameSounds(dialogueText, nameSounds), outputPath });
          return { nameSounds, heardFine: [], characters: 1, calls: 1, error: null };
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
          fakeKitStep(runDir, args[1]);
        },
        assertScriptAligned: () => ({ ok: true, coverage: 1, matchedCount: 1, totalCount: 1, unmatchedWords: [], words: [], segments: [] }),
        planStory: fakePlanStory,
        validateVerticalDeliverable: async ({ verticalVideoPath, sha256Fn }) => ({
          file: path.basename(verticalVideoPath), sha256: await sha256Fn(verticalVideoPath), width: 1080, height: 1920, durationSeconds: 30, bytes: 4,
        }),
        sendApprovalVideo: async (args) => { sent.push(args); return { messageId: 1 }; },
        sendTelegramMessage: async () => ({}),
      },
    });
    assert.equal(result.status, "dry-run-success");
    assert.equal(voiceTexts.length, 1);
    assert.match(voiceTexts[0], /^<<ˈ\|ʃ\|i\|ɪ\|n>> saw European revenue/);
    assert.doesNotMatch(voiceTexts[0], /Shein/);
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0].warnings, ['Check how "Shein" sounds: heard as "Xi\'an"']);
    const runDir = path.join(tmpDir, result.candidates[0].runId);
    const saved = JSON.parse(await fs.readFile(path.join(runDir, NAME_CHECK_FILE), "utf8"));
    assert.equal(saved.flagged[0].name, "Shein");
    const savedScript = JSON.parse(await fs.readFile(path.join(runDir, "script.json"), "utf8"));
    assert.match(savedScript.hook.text, /^Shein saw/, "captions keep the real spelling");
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
