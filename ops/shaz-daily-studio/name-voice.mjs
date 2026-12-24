// How Shaz says names.
//
// Hard names go to the voice as exact sounds (IPA phonemes, Cartesia's <<...>> form), never as a fake
// spelling. Fake spellings were the "AI slop": the voice reads capitals letter by letter, so
// "HYOO-bing-er" came out "H. Ubinger" and "ROO-kee-ah" came out "R.O.K.A." (tested 2026-12-23).
//
// 1. A separate agent call reads the final script and writes the sounds for every hard name.
// 2. The voice records the script; the local transcriber writes down what it heard.
// 3. If a name was heard differently, the agent decides whether it really sounds wrong (a transcriber
//    writes "Jeff" for Geoff). Wrong ones get corrected sounds and the voice records once more.
// Names never stop the video (owner's call, 2026-12-02): what is still wrong is a Telegram warning.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { AgentUnavailableError, askActiveAgent } from "../../v3/lib/agent-bridge.ts";
import { generateTranscript } from "../../v3/public/format-repositories/shaz-puppet-runtime-v1/runtime/transcription.mjs";
import { checkSpokenNames, wholeWord } from "./name-check.mjs";

const KIT_ROOT = path.resolve(import.meta.dirname, "../../v3/public/format-repositories/shaz-puppet-runtime-v1");

const CONSONANTS = ["p", "b", "t", "d", "k", "ɡ", "tʃ", "dʒ", "f", "v", "θ", "ð", "s", "z", "ʃ", "ʒ", "h", "m", "n", "ŋ", "l", "ɹ", "j", "w"];
const VOWELS = ["i", "ɪ", "ɛ", "æ", "ɑ", "ɔ", "ʊ", "u", "ə", "ɝ", "eɪ", "aɪ", "ɔɪ", "aʊ", "oʊ"];
const STRESS = ["ˈ", "ˌ"];
const SYMBOLS = new Set([...CONSONANTS, ...VOWELS, ...STRESS]);
// Look-alikes and sounds outside the voice's list, mapped to the symbol it knows.
const FIXES = { g: "ɡ", r: "ɹ", "ʌ": "ə", "ɚ": "ɝ", "ɫ": "l", "ɾ": "t", "'": "ˈ", e: "eɪ", o: "oʊ", a: "ɑ" };

/** Checks and tidies one name's sounds ("ˈ|ɹ|u|k|i|ə", words split by spaces). Throws with a plain reason. */
export function normalizeSounds(raw) {
  const words = String(raw ?? "").replace(/<<|>>/g, " ").trim().split(/\s+/).filter(Boolean);
  if (!words.length || words.length > 5) throw new Error("needs 1-5 words of sounds");
  return words.map((word) => {
    const parts = word.split("|").filter(Boolean).map((p) => p.replace(/[ː͡]/gu, "")).map((p) => FIXES[p] ?? p);
    const bad = parts.filter((p) => !SYMBOLS.has(p));
    if (bad.length) throw new Error(`uses "${bad.join('", "')}", which is not in the voice's sound list (put | between every sound)`);
    if (!parts.includes("ˈ")) throw new Error("every word needs a main stress mark ˈ");
    if (!parts.some((p) => VOWELS.includes(p))) throw new Error("every word needs a vowel");
    if (parts.length > 30) throw new Error("is too long for one word");
    // The voice has one r-coloured vowel: ə|ɹ is always written ɝ, also across a stress mark.
    return parts.join("|").replace(/ə\|ɹ(?=\||$)/gu, "ɝ").replace(/ə\|([ˈˌ])\|ɹ(?=\|)/gu, "ɝ|$1");
  }).join(" ");
}

function possessiveEnding(sounds) {
  const last = sounds.split(/[ |]/).at(-1);
  if (["s", "z", "ʃ", "ʒ", "tʃ", "dʒ"].includes(last)) return "|ɪ|z";
  return ["p", "t", "k", "f", "θ"].includes(last) ? "|s" : "|z";
}

/** The text the voice reads: every listed name swapped for its sounds. Longest names first, whole words only. */
export function applyNameSounds(text, nameSounds) {
  let out = String(text || "");
  const slots = [];
  const names = Object.entries(nameSounds || {}).sort((a, b) => b[0].length - a[0].length);
  for (const [name, sounds] of names) {
    out = out.replace(new RegExp(`${wholeWord(name).source}(['’]s(?![\\p{L}\\p{N}]))?`, "gu"), (_m, possessive) => {
      slots.push(`${sounds}${possessive ? possessiveEnding(sounds) : ""}`.split(" ").map((w) => `<<${w}>>`).join(" "));
      return `\u0000${slots.length - 1}\u0000`;
    });
  }
  return out.replace(/\u0000(\d+)\u0000/g, (_m, i) => slots[Number(i)]);
}

/** Tidies an agent's { name: sounds } answer; collects every problem so it can be sent back. */
export function validateNameSounds(raw, dialogueText) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error('"names" must be an object like { "Rukia": "ˈ|ɹ|u|k|i|ə" }');
  const problems = [];
  const out = {};
  for (const [key, value] of Object.entries(raw)) {
    const name = key.trim().replace(/['’]s$/u, "");
    if (!name || !wholeWord(name).test(dialogueText)) {
      problems.push(`"${key}" is not in the spoken script (copy the exact spelling)`);
      continue;
    }
    try {
      out[name] = normalizeSounds(value);
    } catch (err) {
      problems.push(`"${key}" ${err.message}`);
    }
  }
  if (problems.length) throw new Error(problems.join("; "));
  return out;
}

const SOUND_GUIDE = `HOW TO WRITE SOUNDS (American accent):
- Put | between sounds and a space between words. Use ONLY these symbols.
- Consonants: ${CONSONANTS.join(" ")}   (j = the y in yes, ɹ = r, ɡ = g in go, dʒ = j in jam, ŋ = sing)
- Vowels: i see, ɪ bit, ɛ bed, æ cat, ɑ cot, ɔ law, ʊ book, u two, ə cup/sofa, ɝ bird/letter, eɪ day, aɪ my, ɔɪ boy, aʊ now, oʊ go
- ˈ goes before the consonants that begin the stressed syllable; every word has one. ˌ marks a lighter stress in long words.
- Write ɝ, never ə|ɹ. Before an r that ends a syllable: ɑ|ɹ start, ɔ|ɹ more, ɛ|ɹ square, ɪ|ɹ near.
- Examples: Kyiv "ˈ|k|i|v", Hubinger "ˈ|h|j|u|b|ɪ|ŋ|ɝ", Luce "ˈ|l|u|tʃ|eɪ", Rukia "ˈ|ɹ|u|k|i|ə", Zhuan Zhuan "ˈ|dʒ|w|ɑ|n ˈ|dʒ|w|ɑ|n", America "ə|ˈ|m|ɛ|ɹ|ə|k|ə"`;

export function buildNameSoundsPrompt({ dialogueText, article = null }) {
  return `An American voice is about to read this script out loud. It says ordinary words and famous names (Nintendo, Tesla, Elon Musk) right by itself, but it can say unusual names wrong.

SCRIPT:
${dialogueText}

WHERE THE STORY IS FROM: ${[article?.title, article?.url].filter(Boolean).join(" | ") || "(unknown)"}

TASK: list every person, company, product, place or made-up word in the script that an American voice could plausibly say wrong, with its exact sounds.
- Say it the way an American news host who checked would say it: the real pronunciation, in American sounds. Think about which language the name is from. For a brand, use how the company itself says it.
- If the script writes a name in capitals but it is said as a word, list it. Leave real initials (GTA, CEO, UK) out.
- Leave famous names and ordinary words OUT: the voice already says them right, and a wrong guess makes them worse.
- Keys are copied exactly from the script, without 's. Give a person's first and last name as one key when they are said together.

${SOUND_GUIDE}

Return ONLY JSON, with {} when every name is easy: { "names": { "<name>": "<sounds>" } }`;
}

export function buildNameJudgePrompt({ dialogueText, flagged, nameSounds }) {
  const rows = flagged.map((f) => `- "${f.name}" | sounds we asked for: ${soundsFor(f.name, nameSounds) || "(none, plain spelling)"} | a transcriber wrote: "${f.heard}"`);
  return `An American voice read this script out loud, and a speech transcriber wrote down what it heard. For the names below it wrote something different from the script.

SCRIPT:
${dialogueText}

NAMES:
${rows.join("\n")}

The transcriber does not know rare names, so it guesses a spelling. Read its spelling out loud: if that sounds like the right pronunciation ("Jeff" for Geoff, "Hubenger" for Hubinger, "St" for Saint), the voice said it RIGHT: leave it out. It is WRONG only when the sound itself is off: missing or added syllables, letters read one by one ("H. U. Binger"), a clearly different vowel or consonant, or the wrong word.

For every name that is WRONG, give the sounds to use next time. If sounds were already asked for, change them so the mistake goes away (for example a clearer vowel or a different stress).

${SOUND_GUIDE}

Return ONLY JSON, with {} when nothing is wrong: { "names": { "<name copied from the script, without 's>": "<sounds>" } }`;
}

function soundsFor(name, nameSounds) {
  return Object.entries(nameSounds || {}).filter(([key]) => wholeWord(key).test(name)).map(([key, s]) => `${key} = ${s}`).join(", ");
}

async function askForSounds(prompt, { dialogueText, config, askAgentFn, maxAttempts = 2 }) {
  let problem = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const answer = await askAgentFn(problem ? `${prompt}\n\nYOUR PREVIOUS ANSWER WAS REJECTED: ${problem}\nReturn the whole corrected JSON.` : prompt, {
        agent: config.writerAgent,
        ...(config.writerModel ? { model: config.writerModel } : {}),
        effort: config.writerEffort || "high",
        ...(config.writerAgent === "claude" ? { isolated: true } : {}),
        timeoutMs: config.agentTimeoutMs || 600_000,
        requireJson: true,
      });
      return validateNameSounds(answer?.names, dialogueText);
    } catch (err) {
      if (err instanceof AgentUnavailableError || err?.name === "AgentUnavailableError") throw err;
      problem = err?.message || String(err);
    }
  }
  throw new Error(`the agent gave no usable name sounds: ${problem}`);
}

/** Runs the kit's local transcriber on one recording. */
export async function transcribeRecording(audioPath) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "shaz-names-"));
  try {
    const { transcript } = await generateTranscript({
      root: KIT_ROOT, audioPath, outputPath: path.join(dir, "transcript.json"), receiptPath: path.join(dir, "receipt.json"),
    });
    return transcript;
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

/**
 * Records the script with every name said right, as far as we can check. Returns
 * { nameSounds, heardFine: [{ name, heard }], characters, calls, error }.
 * A dead agent or a failed voice call stops the run as usual; anything else about names is only a warning.
 */
export async function speakWithNames({
  script, dialogueText, article = null, outputPath, config, synthesize, transcribe = transcribeRecording, askAgentFn = askActiveAgent, warn = console.warn,
}) {
  const usage = { characters: 0, calls: 0 };
  const record = async (nameSounds, file) => {
    const text = applyNameSounds(dialogueText, nameSounds);
    await synthesize({ text, outputPath: file, provider: "cartesia" });
    usage.characters += text.length;
    usage.calls += 1;
  };
  const listen = async (nameSounds, file) => checkSpokenNames({ script: { ...script, nameSounds }, transcript: await transcribe(file) }).flagged;
  const softly = async (label, fn) => {
    try {
      return { value: await fn() };
    } catch (err) {
      if (err instanceof AgentUnavailableError || err?.name === "AgentUnavailableError") throw err;
      warn(`  ⚠️ NAMES: ${label} failed: ${err.message}`);
      return { error: `${label} failed: ${err.message}` };
    }
  };
  const judge = async (flagged, nameSounds) => {
    if (!flagged.length) return {};
    return askForSounds(buildNameJudgePrompt({ dialogueText, flagged, nameSounds }), { dialogueText, config, askAgentFn });
  };
  const isWrong = (flag, wrong) => Object.keys(wrong).some((name) => wholeWord(name).test(flag.name));

  const planned = await softly("writing the name sounds", () => askForSounds(buildNameSoundsPrompt({ dialogueText, article }), { dialogueText, config, askAgentFn }));
  const first = { nameSounds: planned.value ?? {} };
  await record(first.nameSounds, outputPath);
  const done = (take, error = planned.error ?? null) => ({
    nameSounds: take.nameSounds,
    heardFine: (take.flagged ?? []).filter((f) => !isWrong(f, take.wrong ?? {})).map(({ name, heard }) => ({ name, heard })),
    ...usage,
    error,
  });

  const checked = await softly("listening back", async () => {
    first.flagged = await listen(first.nameSounds, outputPath);
    first.wrong = await judge(first.flagged, first.nameSounds);
  });
  if (checked.error) return done({ nameSounds: first.nameSounds }, checked.error);
  if (!Object.keys(first.wrong).length) return done(first);

  console.log(`  Names said wrong, recording again: ${Object.keys(first.wrong).join(", ")}`);
  const second = { nameSounds: { ...first.nameSounds, ...first.wrong } };
  const retakePath = path.join(path.dirname(outputPath), `retake-${path.basename(outputPath)}`);
  await record(second.nameSounds, retakePath);
  const rechecked = await softly("listening to the second take", async () => {
    second.flagged = await listen(second.nameSounds, retakePath);
    second.wrong = await judge(second.flagged, second.nameSounds);
  });
  // Keep the take with fewer wrong names; on a tie, the corrected one.
  if (!rechecked.error && Object.keys(second.wrong).length <= Object.keys(first.wrong).length) {
    await fs.rename(retakePath, outputPath);
    return done(second);
  }
  await fs.rm(retakePath, { force: true });
  return done(first, rechecked.error ?? planned.error ?? null);
}
