// Guardrails for failures that used to vanish. Before: ~a dozen Telegram sends ended in
// `.catch(() => {})`, so a half-failed post, a missed 8pm pick or a studio crash could go unreported
// whenever Telegram hiccuped (it returned 502s on 2026-11-29).
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { CandidateSkipError, RunStopError } from "../errors.mjs";
import { flushMissedNotices, getMissedNoticesPath, sendNotice } from "../notices.mjs";
import { measureAudioDurationSeconds, readRunJson } from "../studio-daily.mjs";

const STUDIO_SOURCE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../studio-daily.mjs");

async function tempEnv() {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "notices-"));
  return { env: { ...process.env, WIGGLY_STUDIO_HOME: home }, home };
}

test("a notice that sends fine is not saved", async () => {
  const { env, home } = await tempEnv();
  try {
    const out = await sendNotice(async (a) => ({ ok: a.text }), { text: "hi" }, { what: "Hello", env });
    assert.deepEqual(out, { ok: "hi" });
    await assert.rejects(fs.access(getMissedNoticesPath(env)));
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
});

test("a notice Telegram rejects is saved (never thrown), then sent first thing next run", async () => {
  const { env, home } = await tempEnv();
  try {
    const down = async () => { throw new Error("Telegram sendMessage HTTP 502"); };
    assert.equal(await sendNotice(down, { text: "⚠️ <b>Buffer Publish Incomplete</b> tiktok failed" }, { what: "Buffer Publish Incomplete", env }), null);
    assert.equal(await sendNotice(down, { caption: "✅ <b>Posted:</b> all" }, { what: "Posted", env }), null);
    const saved = JSON.parse(await fs.readFile(getMissedNoticesPath(env), "utf8")).notices;
    assert.deepEqual(saved.map((n) => n.what), ["Buffer Publish Incomplete", "Posted"]);
    assert.match(saved[0].error, /502/);

    // Telegram still down next run: the notices stay saved.
    assert.equal(await flushMissedNotices(down, { env }), 0);
    await fs.access(getMissedNoticesPath(env));

    // Telegram back: one message with everything, then the list is cleared.
    const sent = [];
    assert.equal(await flushMissedNotices(async (a) => { sent.push(a.text); }, { env }), 2);
    assert.equal(sent.length, 1);
    assert.match(sent[0], /Missed while Telegram was down \(2\)/);
    assert.match(sent[0], /Buffer Publish Incomplete/);
    assert.match(sent[0], /tiktok failed/);
    await assert.rejects(fs.access(getMissedNoticesPath(env)));
    assert.equal(await flushMissedNotices(async () => { throw new Error("should not send"); }, { env }), 0);
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
});

test("studio-daily swallows errors only for cleanup (temp folders and the run lock)", async () => {
  const source = await fs.readFile(STUDIO_SOURCE, "utf8");
  const lines = source.split("\n");
  const silent = lines
    .map((line, i) => ({ line, n: i + 1 }))
    .filter(({ line }) => /\.catch\(\(\) => (\{\}|null|undefined)\)/.test(line) || /\bcatch \{\}/.test(line));
  const allowed = /fs\.rm\(stageDir|lock\?\.release\(\)|const pubDate|dateMathHint/;
  for (const { line, n } of silent) {
    const context = lines.slice(Math.max(0, n - 9), n).join("\n");
    assert.ok(allowed.test(context), `studio-daily.mjs:${n} swallows an error silently:\n${line.trim()}`);
  }
});

test("a missing voice file skips the story instead of guessing its length", async () => {
  await assert.rejects(
    measureAudioDurationSeconds(path.join(os.tmpdir(), "no-such-voice-file.wav"), { dialogueText: "a b c" }),
    (err) => err instanceof CandidateSkipError && err.stage === "voice",
  );
});

test("resume never posts with a silently missing or broken script.json", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "run-json-"));
  try {
    await assert.rejects(readRunJson(path.join(dir, "script.json"), { required: true }), (err) => err instanceof RunStopError && /Cannot read/.test(err.message));
    assert.equal(await readRunJson(path.join(dir, "story.json")), null);
    await fs.writeFile(path.join(dir, "story.json"), "{broken");
    await assert.rejects(readRunJson(path.join(dir, "story.json")), (err) => err instanceof RunStopError && /not valid JSON/.test(err.message));
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
