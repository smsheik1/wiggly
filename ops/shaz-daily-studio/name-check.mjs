// Which names did the voice say wrong?
//
// Compares the script with what the local transcriber heard. name-voice.mjs uses it to decide on a second
// recording; whatever is still off is shown in the Telegram review message. It never stops the video
// (owner's call, 2026-12-02): a wrong-sounding name is a warning.
import {
  alignScriptToTranscript,
  normalizeToken,
} from "../../v3/public/format-repositories/shaz-puppet-runtime-v1/runtime/script-alignment.mjs";

export const NAME_CHECK_FILE = "name-check.json";

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Matches a name as whole words only ("Shein", never "Sheinx"). */
export function wholeWord(name) {
  return new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(name)}(?![\\p{L}\\p{N}])`, "gu");
}

function squash(text) {
  return String(text || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

/** Words to check: every name with set sounds, plus capitalised words that do not start a sentence. */
function namesToCheck(script, alignedWords) {
  const names = new Set();
  for (const name of Object.keys(script?.nameSounds ?? {})) {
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
 * Returns { checked: [...names], flagged: [{ name, heard }] }. Never throws on a mismatch.
 */
export function checkSpokenNames({ script, transcript }) {
  const alignment = alignScriptToTranscript({ script, transcript, minCoverage: 0 });
  const words = alignment.words || [];
  const heardWords = Array.isArray(transcript?.words) ? transcript.words : [];
  const names = namesToCheck(script, words);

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
    // The transcriber wrote the name, just split differently: fine.
    if (squash(heard) === squash(name)) continue;
    if (flagged.some((f) => f.name === name && f.heard === heard)) continue;
    flagged.push({ name, heard: heard || "(nothing)" });
  }
  return { checked: [...names].sort(), flagged };
}

/** One line per flagged name for the Telegram review message (plain text; the caller escapes it). */
export function formatNameWarnings(nameCheck) {
  if (nameCheck?.error) return [`Name check did not run: ${nameCheck.error}`];
  // Telegram captions hold 1024 characters, so at most 4 lines.
  const flagged = nameCheck?.flagged || [];
  const lines = flagged.slice(0, 4).map((f) =>
    `Check how "${f.name}" sounds: heard as "${f.heard}"`.slice(0, 160));
  if (flagged.length > 4) lines.push(`...and ${flagged.length - 4} more in ${NAME_CHECK_FILE}`);
  return lines;
}
