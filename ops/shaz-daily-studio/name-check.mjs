// Names the voice may say wrong.
//
// The writer gives a sound-it-out spelling for hard names (script.sayAs, e.g. { "Shein": "SHE-in" }).
// The voice reads that spelling; captions and posts keep the real one. After the voice is made, the
// transcript is checked: any name it did not hear is flagged in the Telegram review message.
// The check never stops the video (owner's call, 2026-12-02): a wrong-sounding name is a warning.
//
// Real misses this guards (heard by the transcriber, 2026-11-25..12-02): Shein -> "Xi'an",
// Sky Xu -> "Sky Shoe", Zhuan Zhuan -> "Juan Juan", Bilibili -> "Billy Billy", Xie Na -> "Xianna".
import {
  alignScriptToTranscript,
  normalizeToken,
} from "../../v3/public/format-repositories/shaz-puppet-runtime-v1/runtime/script-alignment.mjs";

export const NAME_CHECK_FILE = "name-check.json";
const MAX_SAY_AS_LENGTH = 40;

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function wholeWord(name) {
  return new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(name)}(?![\\p{L}\\p{N}])`, "gu");
}

function squash(text) {
  return String(text || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

function sayAsEntries(sayAs) {
  if (!sayAs || typeof sayAs !== "object" || Array.isArray(sayAs)) return [];
  return Object.entries(sayAs)
    .map(([name, spoken]) => [String(name).trim(), String(spoken ?? "").trim()])
    .filter(([name, spoken]) => name && spoken)
    .sort((a, b) => b[0].length - a[0].length);
}

/** The text the voice reads: every sayAs name swapped for its sound-it-out spelling (whole words only). */
export function applySayAs(text, sayAs) {
  let out = String(text || "");
  for (const [name, spoken] of sayAsEntries(sayAs)) {
    out = out.replace(wholeWord(name), spoken);
  }
  return out;
}

/** Throws (so the writer fixes it) when sayAs is malformed or names something the script never says. */
export function validateSayAs(script, dialogueText) {
  const sayAs = script?.sayAs;
  if (sayAs === undefined || sayAs === null) return;
  if (typeof sayAs !== "object" || Array.isArray(sayAs)) {
    throw new Error('sayAs must be an object like { "Shein": "SHE-in" }');
  }
  for (const [name, spoken] of Object.entries(sayAs)) {
    if (typeof spoken !== "string" || !spoken.trim() || spoken.trim().length > MAX_SAY_AS_LENGTH) {
      throw new Error(`sayAs["${name}"] must be a sound-it-out spelling of 1-${MAX_SAY_AS_LENGTH} characters`);
    }
    if (/\d/.test(spoken)) {
      throw new Error(`sayAs["${name}"] must spell the sound in letters, not digits`);
    }
    if (!wholeWord(String(name).trim()).test(dialogueText)) {
      throw new Error(`sayAs names "${name}", but the spoken script never says it (use the exact spelling from the script)`);
    }
  }
}

/** Words to check: every sayAs name, plus capitalised words that do not start a sentence. */
function namesToCheck(script, alignedWords) {
  const names = new Set();
  for (const [name] of sayAsEntries(script?.sayAs)) {
    for (const part of name.split(/\s+/)) names.add(normalizeToken(part));
  }
  for (let i = 0; i < alignedWords.length; i += 1) {
    const raw = alignedWords[i].text;
    const prev = i > 0 ? alignedWords[i - 1].text : "";
    const startsSentence = i === 0 || /[.!?]["')\]]*$/.test(prev) || alignedWords[i].segmentOrder !== alignedWords[i - 1].segmentOrder;
    if (!/^["'“(]*\p{Lu}/u.test(raw) || normalizeToken(raw) === "i") continue;
    // Mid-sentence capitals are names. A sentence-opening word counts only if the transcriber missed
    // it ("Shein saw..." heard as "Xi'an saw..."); ordinary openers like "The" are always heard.
    if (!startsSentence || !alignedWords[i].matched) names.add(normalizeToken(raw));
  }
  names.delete("");
  return names;
}

/**
 * Compares the script's names with what the transcriber heard.
 * Returns { checked: [...names], flagged: [{ name, heard, sayAs }] }. Never throws on a mismatch.
 */
export function checkSpokenNames({ script, transcript }) {
  const alignment = alignScriptToTranscript({ script, transcript, minCoverage: 0 });
  const words = alignment.words || [];
  const heardWords = Array.isArray(transcript?.words) ? transcript.words : [];
  const names = namesToCheck(script, words);
  const spokenByName = new Map(sayAsEntries(script?.sayAs).map(([name, spoken]) => [squash(name), spoken]));

  // Group neighbouring missed name words ("Zhuan Zhuan") into one finding.
  const groups = [];
  for (let i = 0; i < words.length; i += 1) {
    const w = words[i];
    if (w.matched || !names.has(normalizeToken(w.text))) continue;
    const last = groups[groups.length - 1];
    if (last && last.end === i - 1) {
      last.words.push(w);
      last.end = i;
    } else {
      groups.push({ words: [w], end: i });
    }
  }

  const flagged = [];
  for (const g of groups) {
    const name = g.words.map((w) => w.text.replace(/^["'“(]+|["'”),.!?:;]+$/g, "")).join(" ");
    // What was heard between the last word before and the first word after that the transcriber did hear.
    const first = g.end - g.words.length + 1;
    const before = words[first - 1];
    const after = words[g.end + 1];
    const fromMs = before?.matched ? before.endMs - 20 : g.words[0].startMs - 120;
    const toMs = after?.matched ? after.startMs + 20 : g.words[g.words.length - 1].endMs + 120;
    const heard = heardWords
      .filter((t) => t.startMs >= fromMs && t.endMs <= toMs)
      .map((t) => String(t.text).trim())
      .join(" ")
      .replace(/[,.!?;:]+$/, "");
    const sayAs = spokenByName.get(squash(name)) ?? null;
    // The transcriber wrote the name or the sound-it-out spelling, just split differently: fine.
    if (squash(heard) === squash(name) || (sayAs && squash(heard) === squash(sayAs))) continue;
    if (flagged.some((f) => f.name === name && f.heard === heard)) continue;
    flagged.push({ name, heard: heard || "(nothing)", sayAs });
  }
  return { checked: [...names].sort(), flagged };
}

/** One line per flagged name for the Telegram review message (plain text; the caller escapes it). */
export function formatNameWarnings(nameCheck) {
  if (nameCheck?.error) return [`Name check did not run: ${nameCheck.error}`];
  // Telegram captions hold 1024 characters, so at most 4 lines.
  const flagged = nameCheck?.flagged || [];
  const lines = flagged.slice(0, 4).map((f) =>
    `Check how "${f.name}" sounds: heard as "${f.heard}"${f.sayAs ? ` (voice read "${f.sayAs}")` : ""}`.slice(0, 160));
  if (flagged.length > 4) lines.push(`...and ${flagged.length - 4} more in ${NAME_CHECK_FILE}`);
  return lines;
}
