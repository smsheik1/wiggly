// Guardrails (2026-12-24): the live writer never saw the scripts Shaz loved, and openings took 7 seconds to say.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { checkClearStory, checkHeadline, checkOpening, loadVoiceGuide } from "../script-room.mjs";
import { authorShazScript, loadRecentScripts, loadStudioConfig } from "../studio-daily.mjs";

test("a slow opening line is sent back; a short first sentence passes even when the hook goes on", () => {
  assert.throws(() => checkOpening({ hook: { text: "PlayStation Germany asked fans which games they unwrapped under the Christmas tree, while Sony plans to stop selling discs." } }), /has 19 words/);
  checkOpening({ hook: { text: "Sony got roasted so hard it deleted its own Christmas post. I've seen divorced parents get through Christmas calmer than that." } });
  checkOpening({ hook: { text: "“Wait, GTA 6 got banned?” That was my mom, who has never once held a controller in her life." } });
});

test("the live writer gets the loved scripts, the keep-watching rules and its latest videos", async () => {
  const config = { ...(await loadStudioConfig()), scriptFlow: "single", maxScriptAttempts: 1 };
  let prompt = "";
  await assert.rejects(authorShazScript({ title: "Story" }, {
    article: { url: "https://example.com/a", text: "Some article text." },
    config,
    recentScripts: ["Yesterday's joke about a beige Corolla."],
    askAgentFn: async (text) => { prompt = text; return {}; },
  }));
  assert.ok(prompt.includes((await loadVoiceGuide()).trim()));
  assert.match(prompt, /FIRST SENTENCE HAS AT MOST 12 WORDS/);
  assert.match(prompt, /beige Corolla/);
});

test("latest videos: published only, newest first, cleaned-up run folders skipped", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "recent-"));
  try {
    const ledgerPath = path.join(dir, "ledger.json");
    const entry = (runId, at) => ({ title: runId, published: { runId, at } });
    await fs.writeFile(ledgerPath, JSON.stringify({ schemaVersion: 2, entries: [entry("a", "2026-12-01T00:00:00Z"), entry("gone", "2026-12-02T00:00:00Z"), entry("b", "2026-12-03T00:00:00Z"), { title: "only shown" }] }));
    for (const id of ["a", "b"]) {
      await fs.mkdir(path.join(dir, id));
      await fs.writeFile(path.join(dir, id, "script.json"), JSON.stringify({ hook: { text: `Hook ${id}.` }, beats: [], landing: { text: "Why?" } }));
    }
    const texts = await loadRecentScripts({ ledgerPath, runDirectoryOf: (id) => path.join(dir, id) });
    assert.deepEqual(texts.map((t) => t.match(/Hook (\w)/)[1]), ["b", "a"]);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

// 2026-12-28: scripts had become strings of "it's like..." jokes ("bro what are you talking about"), and the user chose
// the clearer story with the award: "Yes, use it daily".
test("a script needs the award once at the end, at most one comparison, and a question long enough to read", () => {
  const script = ({ beat = "Buddy, you graded his homework! I'm with the guy. xQc, you win today's Shameless Award.", first = "He made it alone.", ask = "Whose side are you on, the guy or xQc?" } = {}) => ({
    hook: { text: "This streamer cloned a guy's game in twenty minutes." },
    beats: [{ text: first }, { text: beat }],
    landing: { text: ask },
  });
  checkClearStory(script());
  checkClearStory(script({ first: "He made it alone, like a hermit." }));
  assert.throws(() => checkClearStory(script({ beat: "I'm with the guy." })), /exactly once.*found 0/);
  assert.throws(() => checkClearStory(script({ first: "He wins today's Shameless Award.", beat: "I'm with the guy." })), /wrong place/);
  assert.throws(() => checkClearStory(script({ first: "He wins the Shameless Award." })), /found 2/);
  assert.throws(() => checkClearStory(script({ first: "He built it like a hermit, as if my uncle ran it." })), /2 comparisons \("like a", "as if my"\)/);
  assert.throws(() => checkClearStory(script({ ask: "Whose side?" })), /2 words; use at least 6/);
});

test("the first-frame headline says what happened and fits", () => {
  checkHeadline("HE CLONED THIS GAME IN 20 MINUTES");
  assert.throws(() => checkHeadline("BANNED"), /at least 2 words/);
  assert.throws(() => checkHeadline("THIS STREAMER CLONED SOMEBODY'S WHOLE GAME"), /at most 34 characters/);
  assert.throws(() => checkHeadline(undefined), /headline must be/);
});
