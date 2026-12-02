// Captions show numbers as digits, while the voice keeps reading the words.
//
// Scripts spell numbers out so the voice says them right ("twenty-twenty-seven"), and captions show
// the script's words, so the screen read "TWENTY-TWENTY-SEVEN", "SIX THOUSAND LIRA" and
// "TWENTY-SEVEN PERCENT" (2026-11-24..27). This turns spoken-number runs into "2027", "6,000 LIRA"
// and "27%" for display only. Small numbers ("one day", "five shops") stay as words.

const UNITS = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9 };
const TEENS = { ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 };
const TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const SCALES = { thousand: 1_000, million: 1_000_000, billion: 1_000_000_000 };

function kindOf(part) {
  if (part in UNITS) return "unit";
  if (part in TEENS) return "teen";
  if (part in TENS) return "tens";
  if (part === "hundred") return "hundred";
  if (part in SCALES) return "scale";
  return null;
}

/** What may follow each kind of number word ("twenty" may be followed by "seven", not by "five five"). */
const NEXT = {
  start: ["unit", "teen", "tens"],
  unit: ["hundred", "scale"],
  teen: ["hundred", "scale"],
  tens: ["unit", "hundred", "scale"],
  hundred: ["unit", "teen", "tens", "scale", "and"],
  scale: ["unit", "teen", "tens"],
  and: ["unit", "teen", "tens"],
};

function splitWord(raw) {
  const m = String(raw).match(/^([^\p{L}\p{N}]*)(.*?)([^\p{L}\p{N}]*)$/u);
  return { lead: m[1], core: m[2], trail: m[3] };
}

function partsOf(core) {
  return core.toLowerCase().split("-");
}

/** "nineteen ninety-nine" / "twenty-twenty-seven" -> 1999 / 2027, else null. */
function readYear(parts) {
  if (parts.length < 2 || (parts[0] !== "nineteen" && parts[0] !== "twenty")) return null;
  const rest = parts.slice(1);
  let yy = null;
  if (rest.length === 1 && rest[0] in TEENS) yy = TEENS[rest[0]];
  else if (rest.length === 1 && rest[0] in TENS) yy = TENS[rest[0]];
  else if (rest.length === 2 && rest[0] in TENS && rest[1] in UNITS && UNITS[rest[1]] > 0) yy = TENS[rest[0]] + UNITS[rest[1]];
  return yy === null ? null : (parts[0] === "nineteen" ? 1900 : 2000) + yy;
}

function valueOf(parts) {
  let total = 0;
  let current = 0;
  for (const p of parts) {
    const k = kindOf(p);
    if (k === "unit") current += UNITS[p];
    else if (k === "teen") current += TEENS[p];
    else if (k === "tens") current += TENS[p];
    else if (k === "hundred") current *= 100;
    else if (k === "scale") { total += current * SCALES[p]; current = 0; }
  }
  return total + current;
}

/** A year said as two numbers: "twenty-twenty-seven" (one word) or "nineteen ninety-nine" (two). */
function readYearRun(words, start) {
  const one = splitWord(words[start].text);
  if (!one.core) return null;
  if (readYear(partsOf(one.core)) !== null) return { end: start + 1, parts: partsOf(one.core) };
  const nextWord = words[start + 1];
  if (one.trail || !nextWord) return null;
  const two = splitWord(nextWord.text);
  if (!two.core || two.lead) return null;
  const parts = [...partsOf(one.core), ...partsOf(two.core)];
  return readYear(parts) !== null ? { end: start + 2, parts } : null;
}

/** Longest run of whole words starting at `start` that reads as one number. */
function readRun(words, start) {
  const year = readYearRun(words, start);
  if (year) return year;
  let state = "start";
  const parts = [];
  let end = start;
  for (let i = start; i < words.length; i += 1) {
    const { lead, core, trail } = splitWord(words[i].text);
    if (!core || (i > start && lead)) break;
    const wordParts = partsOf(core);
    let s = state;
    let ok = true;
    for (const p of wordParts) {
      const k = p === "and" ? "and" : kindOf(p);
      if (!k || !NEXT[s].includes(k)) { ok = false; break; }
      s = k;
    }
    if (!ok) break;
    state = s;
    if (s === "and") {
      // "three hundred and five": keep "and" only if a number follows it.
      if (trail) break;
      continue;
    }
    parts.push(...wordParts.filter((p) => p !== "and"));
    end = i + 1;
    if (trail) break; // punctuation ends the number
  }
  return end > start ? { end, parts } : null;
}

function withCommas(n) {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/**
 * Returns new caption words with spoken-number runs turned into digits. Each merged run keeps the
 * first word's fields, starts when its first word starts and ends when its last word ends.
 */
export function numeralizeCaptionWords(words) {
  if (!Array.isArray(words)) return words;
  const out = [];
  let i = 0;
  while (i < words.length) {
    const run = readRun(words, i);
    if (!run) { out.push(words[i]); i += 1; continue; }

    const first = splitWord(words[i].text);
    const last = splitWord(words[run.end - 1].text);
    const year = readYear(run.parts);
    const value = year ?? valueOf(run.parts);
    const nextWord = words[run.end];
    const next = nextWord && !last.trail ? splitWord(nextWord.text) : null;
    const nextCore = next?.core.toLowerCase() ?? "";
    const hasScale = run.parts.some((p) => p === "hundred" || p in SCALES);

    let display = null;
    let consumed = run.end;
    let trail = last.trail;
    if (nextCore === "percent" && !next.lead) {
      display = `${value}%`;
      consumed = run.end + 1;
      trail = next.trail;
    } else if (nextCore === "dollars" && !next.lead) {
      display = `$${withCommas(value)}`;
      consumed = run.end + 1;
      trail = next.trail;
    } else if (year !== null) {
      display = String(year);
    } else if (/^(million|billion)$/.test(run.parts[run.parts.length - 1]) && value % 1_000_000 === 0) {
      // "three million" reads better as "3 MILLION" than "3,000,000".
      const scale = run.parts[run.parts.length - 1];
      display = `${withCommas(valueOf(run.parts.slice(0, -1)))} ${scale}`;
    } else if (value >= 10 || hasScale) {
      // 1100-2099 with no unit after it is almost always a year ("two thousand twenty-six").
      display = value >= 1100 && value <= 2099 && !hasScale ? String(value) : withCommas(value);
      if (run.parts[0] === "two" && run.parts[1] === "thousand" && value > 2000 && value <= 2099) display = String(value);
    }

    if (display === null) { out.push(words[i]); i += 1; continue; }
    const lastMerged = words[consumed - 1];
    out.push({
      ...words[i],
      text: `${first.lead}${display}${trail}`,
      startMs: words[i].startMs,
      endMs: lastMerged.endMs,
      ...(words.slice(i, consumed).some((w) => w.matched) ? { matched: true } : {}),
    });
    i = consumed;
  }
  return out;
}
