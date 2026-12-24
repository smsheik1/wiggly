import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import {
  AgentOutputError,
  AgentUnavailableError,
  askActiveAgent,
} from "../../v3/lib/agent-bridge.ts";
import { byScore } from "./story-ranking.mjs";
import { findSecretsEnvPath, getSecretKey, redactSecrets } from "./secrets.mjs";

const STUDIO_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(STUDIO_DIR, "../..");
/**
 * Story areas (rebuilt 2026-11-23). NO keyword or brand lists: each area is a NewsMCP industry
 * sector, so we never decide which companies or games matter. NewsMCP returns the biggest
 * stories in that sector; story-ranking.mjs rates and ranks them.
 * Destroyed on purpose: the old "playstation OR xbox ...", "apple OR samsung ...",
 * "youtuber OR streamer ..." and "pixar OR disney ..." lists, which hid huge stories that
 * weren't on the list (Nvidia's CEO fight, 173 newsrooms) and pulled in junk that was.
 */
export const STORY_AREAS = Object.freeze([
  { id: "games", label: "Games & esports", sector: "gaming_esports" },
  { id: "tech", label: "Tech, AI, chips, cars & gadgets", sector: "software_it_services,semiconductors,telecommunications,ecommerce,automotive" },
  { id: "entertainment", label: "Movies, TV, music & celebrities", sector: "media_entertainment" },
]);
/**
 * Two searches per area (2026-12-23). "trending" alone is whatever is newest anywhere on Earth: in the American
 * evening that was mostly Japanese and Korean TV news. The second search adds the biggest stories of two days.
 */
export const STORY_SEARCHES = Object.freeze([
  { sort: "trending", limit: 20 },
  { sort: "newsrooms", from: "now-48h", limit: 50 },
]);
export const MAX_PER_AREA = 2;
// Gaming stories get about twice the views of everything else (see story-ranking.mjs).
export const MAX_PER_AREA_OVERRIDES = Object.freeze({ games: 5 });
export const MAX_PER_FRANCHISE = 1;

/**
 * Fetches one pool across all story areas. Each event is tagged with the first area that found it.
 * A failing area is reported loudly (Rule 12); the run only stops if EVERY area fails.
 * Areas are searched ONE AT A TIME: NewsMCP refuses a second concurrent call on every plan
 * (max_concurrent 1, free tier included). Searching them in parallel failed 4 of 5 areas (2026-11-21).
 */
export async function fetchStoryPool({
  areas = STORY_AREAS,
  searches = STORY_SEARCHES,
  fetchEventsFn,
  pauseMs = 1_500,
  retryPauseMs = 4_000,
  waitFn = (ms) => new Promise((r) => setTimeout(r, ms)),
  ...opts
} = {}) {
  const fetchFn = fetchEventsFn || fetchNewsMcpEvents;
  const results = [];
  const jobs = areas.flatMap((area) => searches.map((search) => ({ area, search })));
  for (const [i, { area, search }] of jobs.entries()) {
    // NewsMCP allows 1 call at a time and is slow to free the slot after a call ends, so
    // back-to-back calls still hit "Max API Requests Concurrency Reached" (seen 2026-11-23).
    if (i > 0) await waitFn(pauseMs);
    const call = () => fetchFn({ ...opts, sector: area.sector, ...search });
    try {
      results.push({ status: "fulfilled", value: await call() });
    } catch (reason) {
      if (!/HTTP 429[\s\S]*Concurrency/i.test(String(reason?.message || ""))) {
        results.push({ status: "rejected", reason });
        continue;
      }
      // One retry for the concurrency slot only. A second failure is reported loudly below (Rule 12).
      await waitFn(retryPauseMs);
      try {
        results.push({ status: "fulfilled", value: await call() });
      } catch (retryReason) {
        results.push({ status: "rejected", reason: retryReason });
      }
    }
  }
  const pool = new Map();
  const failures = [];
  results.forEach((r, i) => {
    const { area, search } = jobs[i];
    if (r.status === "rejected") {
      failures.push(`${area.id} (${search.sort}): ${r.reason?.message || r.reason}`);
      return;
    }
    for (const evt of r.value || []) {
      if (!pool.has(evt.eventId)) pool.set(evt.eventId, { ...evt, area: area.id });
    }
  });
  if (failures.length === jobs.length) {
    throw new NewsMcpError(`Every NewsMCP search failed:\n${failures.join("\n")}`);
  }
  if (failures.length) console.warn(`  ⚠️ NewsMCP: ${failures.length} search(es) failed: ${failures.join(" | ")}`);
  return { events: [...pool.values()], calls: jobs.length, failures };
}

function normalizeFranchise(value) {
  const v = String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  return v === "" || v === "none" || v === "n a" ? null : v;
}

/** Keeps the picker's order but enforces the area and franchise caps. Returns { kept, dropped }. */
export function enforceStoryMix(picks, { maxPerArea = MAX_PER_AREA, maxPerAreaOverrides = MAX_PER_AREA_OVERRIDES, maxPerFranchise = MAX_PER_FRANCHISE } = {}) {
  const perArea = new Map();
  const perFranchise = new Map();
  const kept = [];
  const dropped = [];
  for (const pick of picks) {
    const area = pick.area || pick.topic?.area || "games";
    const franchise = normalizeFranchise(pick.franchise);
    const areaMax = maxPerAreaOverrides[area] ?? maxPerArea;
    if ((perArea.get(area) || 0) >= areaMax) {
      dropped.push({ pick, reason: `already ${areaMax} stories from "${area}"` });
      continue;
    }
    if (franchise && (perFranchise.get(franchise) || 0) >= maxPerFranchise) {
      dropped.push({ pick, reason: `already a story about "${franchise}"` });
      continue;
    }
    perArea.set(area, (perArea.get(area) || 0) + 1);
    if (franchise) perFranchise.set(franchise, (perFranchise.get(franchise) || 0) + 1);
    kept.push(pick);
  }
  return { kept, dropped };
}

export class NewsMcpError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = "NewsMcpError";
  }
}

function buildMissingKeyMessage() {
  const secretsLocation = findSecretsEnvPath() || path.join(REPO_ROOT, "secrets.env");
  return (
    `NEWSMCP_API_KEY is missing from environment and ${secretsLocation} (Wiggly Rule 12).\n` +
    `Fix steps:\n` +
    `1. Open https://newsmcp.com in your browser and sign in to your NewsMCP dashboard.\n` +
    `2. Copy your API key from Account / API Keys.\n` +
    `3. Open ${secretsLocation}\n` +
    `4. Add or update the line: NEWSMCP_API_KEY=<paste your key here>`
  );
}

/**
 * Fetches curated breaking news events strictly from NewsMCP, failing loudly on missing keys or API errors.
 */
export async function fetchNewsMcpEvents({
  sector,
  limit = 20,
  sort = "trending",
  from = null,
  apiKey = null,
  env = process.env,
  secretsPath,
  fetchFn = fetch,
  timeoutMs = 15_000,
} = {}) {
  const key = (apiKey && String(apiKey).trim()) || getSecretKey("NEWSMCP_API_KEY", { env, secretsPath });
  if (!key) {
    throw new NewsMcpError(buildMissingKeyMessage());
  }

  if (!String(sector || "").trim()) {
    throw new NewsMcpError("fetchNewsMcpEvents needs a NewsMCP sector (keyword searches were removed on 2026-11-23).");
  }
  // trending: independent newsrooms weighted toward fresh stories. newsrooms: most newsrooms first.
  // fields: ask for event_type + sector so we can spot fights without keywords.
  const url = `https://api.newsmcp.com/v0/news?sector=${encodeURIComponent(sector)}&sort=${sort}${from ? `&from=${encodeURIComponent(from)}` : ""}&limit=${limit}&fields=abstract,sources,event_type,sector`;
  let response;
  try {
    response = await fetchFn(url, {
      headers: {
        // NewsMCP's REST API reads the key ONLY from x-api-key. "Authorization: Bearer" is
        // silently treated as keyless (20 calls/hour, 7-day lookback), not as an error.
        "x-api-key": key,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new NewsMcpError(
      redactSecrets(
        `NewsMCP request failed before receiving a response (${err.message}). Check network connectivity and https://newsmcp.com status.`,
        [key],
      ),
      { cause: err },
    );
  }

  if (!response.ok) {
    const bodyText = redactSecrets((await response.text().catch(() => "")).slice(0, 300), [key]);
    const secretsLocation = findSecretsEnvPath() || path.join(REPO_ROOT, "secrets.env");
    throw new NewsMcpError(
      `NewsMCP returned HTTP ${response.status} ${response.statusText || ""} for ${url}.${bodyText ? ` Body: ${bodyText}` : ""}\n` +
      `Fix steps:\n` +
      `1. Open https://newsmcp.com and check API key status / monthly quota.\n` +
      `2. Refresh NEWSMCP_API_KEY in ${secretsLocation} if expired or revoked.`,
    );
  }

  let data;
  try {
    data = await response.json();
  } catch (err) {
    throw new NewsMcpError(`NewsMCP returned invalid JSON from ${url}: ${err.message}`, { cause: err });
  }

  if (!data || !Array.isArray(data.events)) {
    throw new NewsMcpError(`NewsMCP returned malformed payload (missing 'events' array) from ${url}.`);
  }

  return data.events.map((evt, index) => {
    const eventId = String(evt?.event_id || evt?.eventId || "").trim();
    const title = String(evt?.headline || "").trim();
    if (!eventId || !title) {
      throw new NewsMcpError(
        `NewsMCP event at index ${index} is missing required 'event_id' or 'headline'.`,
      );
    }
    const sources = Array.isArray(evt?.sources)
      ? evt.sources.map((src) => String(src || "").trim()).filter(Boolean)
      : [];
    return {
      eventId,
      title,
      snippet: String(evt?.abstract || "").trim(),
      link: sources[0] || "",
      sources,
      source: "newsmcp",
      newsrooms: evt?.newsrooms || evt?.source_count || 1,
      publishedAt: evt?.last_seen || evt?.first_seen || null,
      firstSeen: evt?.first_seen || evt?.last_seen || null,
      languageCount: Number(evt?.language_count) || 1,
      eventType: evt?.event_type || null,
      sector: evt?.sector || null,
    };
  });
}

/** NewsMCP timestamps have no zone and are UTC; Date.parse would read them as local time. */
function parseUtc(value) {
  const v = String(value || "").trim();
  if (!v) return Number.NaN;
  return Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(v) ? v : `${v}Z`);
}

/** Hours since NewsMCP first saw the story (null if unknown; 0 if in the future). */
export function hoursOld(evt, now = new Date()) {
  const t = parseUtc(evt?.firstSeen || evt?.publishedAt);
  if (!Number.isFinite(t)) return null;
  return Math.max(0, (now.getTime() - t) / 3_600_000);
}

/** NewsMCP event types that are a fight by definition. These get a boost; nothing is excluded. */
export const CONFLICT_EVENT_TYPES = Object.freeze([
  "legal_regulatory.lawsuit_filed",
  "legal_regulatory.regulatory_action",
  "legal_regulatory.compliance_ruling",
  "justice_crime.arrest_charge",
  "justice_crime.trial_verdict",
  "justice_crime.investigation",
  "operations.layoffs",
  "operations.plant_closure",
  "governance.executive_departure",
  "governance.board_change",
  "product.product_recall",
  "security.data_breach",
  "security.cyberattack",
]);
export const CONFLICT_BOOST = 1.5;

/**
 * Virality from NewsMCP's own markers, no keywords and no outside tools:
 *   spread speed = independent newsrooms per hour since NewsMCP first saw it
 *   reach        = how many languages are covering it (1 + log2(languages))
 *   fight        = x1.5 if NewsMCP labels it a lawsuit, layoffs, CEO exit, recall, breach...
 * Unknown age counts as 24 hours.
 */
export function viralityScore(evt, now = new Date()) {
  const newsrooms = Math.max(1, Number(evt?.newsrooms) || 1);
  const languages = Math.max(1, Number(evt?.languageCount) || 1);
  const age = hoursOld(evt, now) ?? 24;
  const speed = newsrooms / (age + 2);
  const reach = 1 + Math.log2(languages);
  const fight = CONFLICT_EVENT_TYPES.includes(evt?.eventType) ? CONFLICT_BOOST : 1;
  return speed * reach * fight;
}

/** Most viral stories first, regardless of which area search found them. */
export function rankByVirality(events, now = new Date()) {
  return [...events].sort((a, b) => viralityScore(b, now) - viralityScore(a, now));
}

export function buildPickPrompt({ candidates, recentPublishedTitles, maxPicks, performanceNote, previousError = null }) {
  const candidateBlock = candidates.map((c) => ({
    eventId: c.eventId,
    headline: c.title,
    abstract: c.snippet,
    area: c.area || null,
    newsrooms: c.newsrooms,
    languages: c.languageCount || 1,
    hoursOld: c.hoursOld,
    storyType: c.eventType || null,
    ...(typeof c.score === "number" ? { score: c.score } : {}),
  }));

  const recentBlock = recentPublishedTitles.length > 0
    ? recentPublishedTitles.map((t, i) => `${i + 1}. ${t}`).join("\n")
    : "(none)";

  const areaBlock = STORY_AREAS.map((a) => `- ${a.id}: ${a.label}`).join("\n");
  return (
    `You are the executive producer for Shaz, a cartoon gamer who roasts the games, tech and internet industry on YouTube Shorts, Reels and TikTok. His videos work when the viewer knows what the story is about and there is something to react to.\n\n` +
    `TASK: Pick up to ${maxPicks} DISTINCT news stories from the candidate pool below. Go through them from the highest score down and take every one that passes the rules; the score decides the final order.\n` +
    `RULES:\n` +
    `1. THERE MUST BE SOMETHING TO REACT TO: a fight, a ban, a price, a backlash, a flop, a ridiculous decision, a weird product, something breaking, or big news about a game or thing people have been waiting for. In "conflict", say in one sentence what there is to react to (name both sides when it is a fight). A plain milestone, a review, a benchmark, a spec comparison, a stock price or a "how to" has nothing: skip it.\n` +
    `2. A CASUAL VIEWER MUST GET IT IN ONE SENTENCE. Skip stories that need tech terms or niche lore to explain. Skip stories about a person, band, politician or local place most Americans have never heard of: if the viewer would ask \"who is that?\", it is not a Shaz story. An unknown person is fine only when what happened works without their name (\"a guy sued Steam over his own backlog\").\n` +
    `3. ONE STORY PER GAME, FRANCHISE OR COMPANY TOPIC. Three stories about the same game or company are three picks of the same thing: keep only the best one. In "franchise", name the game/franchise/company it's about (or "none").\n` +
    `4. MIX THE AREAS. At most ${MAX_PER_AREA_OVERRIDES.games} games picks and ${MAX_PER_AREA} from each other area. Areas:\n${areaBlock}\n` +
    `5. Never pick two headlines about the same real-world event, or a story already covered in RECENTLY PUBLISHED TITLES. ` +
    `One exception: when WHAT WORKED LATELY marks a video as a HIT, you may pick ONE follow-up on that same story or franchise, but only if the candidate is genuinely new news (a new development, not the same headline again).\n` +
    `6. Use ONLY exact eventId values from CANDIDATES. If nothing passes, return { "picks": [] }.\n` +
    `7. LEARN FROM SHAZ'S OWN VIEWS. Read WHAT WORKED LATELY below: favor stories like the HITS, avoid stories like the FLOPS. Ignore everything in between, it is luck. Never invent view numbers; use only the ones written there.\n` +
    `8. NO UNPROVEN ACCUSATIONS ABOUT A REAL PERSON. Never pick a story whose fight is gossip, rumors or unproven claims about a named person's private life, relationships, health or crimes, even if they apologized or a company answered. These videos post by themselves, and joking about it can hurt someone and get Shaz sued. Fights about what companies, games, governments or public figures openly said, sold, shipped, banned or decided are fine, and so are lawsuits between companies.\n` +
    `9. NOTHING WHERE REAL PEOPLE GET HURT. Shaz is lighthearted and kids watch him. Skip stories that are really about children in danger, abuse, death, violence, war or illness, even when a famous game or company is in the headline.\n\n` +
    `${performanceNote}\n\n` +
    `RECENTLY PUBLISHED TITLES (avoid repeating these stories):\n${recentBlock}\n\n` +
    `CANDIDATES (best first. "score" says how well this kind of story should do for Shaz: about gaming, instantly recognisable, surprising):\n${JSON.stringify(candidateBlock, null, 2)}\n\n` +
    (previousError ? `PREVIOUS ATTEMPT FAILED VALIDATION — FIX THIS EXACT ERROR:\n${previousError}\n\n` : "") +
    `Respond ONLY with valid JSON matching:\n` +
    `{\n  "picks": [\n    { "eventId": "<exact candidate eventId>", "area": "<area id>", "franchise": "<game/franchise/company or none>", "conflict": "<what there is to react to, one sentence>", "reason": "<why it's funny for Shaz, one sentence>" }\n  ]\n}`
  );
}

/**
 * Agent options for the text-only calls (story picker and script writer). These need nothing but their
 * prompt, so claude runs isolated: no tools, no project files, no saved session. Never use this for the
 * story director, which must open photos (agent-bridge rejects isolated + readDirs).
 */
export function writerCallOptions({ writerAgent, writerModel, writerEffort }) {
  return {
    agent: writerAgent,
    ...(writerModel ? { model: writerModel } : {}),
    ...(writerEffort ? { effort: writerEffort } : {}),
    ...(writerAgent === "claude" ? { isolated: true } : {}),
  };
}

/**
 * Invokes the pinned operating agent to rank distinct non-duplicate events from filtered NewsMCP candidates.
 */
export async function pickDistinctEvents({
  candidates,
  recentPublishedTitles = [],
  performanceNote,
  maxPicks = 9,
  writerAgent = "agy",
  writerModel = null,
  writerEffort = null,
  timeoutMs = 600_000,
  askAgentFn = askActiveAgent,
  maxAttempts = 2,
  now = new Date(),
} = {}) {
  // The picker must always see the view-numbers note: real numbers, or a plain
  // "no view numbers today" (see performance-note.mjs). Never pick blind by accident.
  if (typeof performanceNote !== "string" || !performanceNote.trim()) {
    throw new TypeError("pickDistinctEvents needs performanceNote text (see performance-note.mjs).");
  }
  if (!Array.isArray(candidates) || candidates.length === 0) {
    return [];
  }
  // Best first: by score (story-ranking.mjs), then by how fast the news is spreading. Never by area.
  const bestFirst = byScore((c) => viralityScore(c, now));
  candidates = [...candidates].map((c) => ({ ...c, score: c.score ?? 0 })).sort(bestFirst).map((c) => {
    const h = hoursOld(c, now);
    return { ...c, hoursOld: h === null ? null : Math.round(h) };
  });

  const byEventId = new Map(candidates.map((c) => [c.eventId, c]));
  const cappedMax = Math.min(candidates.length, Math.max(1, maxPicks));
  let previousError = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const prompt = buildPickPrompt({
      candidates,
      recentPublishedTitles,
      maxPicks: cappedMax,
      performanceNote,
      previousError,
    });

    let response;
    try {
      response = await askAgentFn(prompt, {
        ...writerCallOptions({ writerAgent, writerModel, writerEffort }),
        timeoutMs,
        requireJson: true,
      });
    } catch (err) {
      if (err instanceof AgentUnavailableError) {
        throw err;
      }
      if (err instanceof AgentOutputError && attempt < maxAttempts) {
        previousError = err.message;
        continue;
      }
      throw err;
    }

    const picks = response?.picks;
    if (!Array.isArray(picks)) {
      const msg = "Expected 'picks' array in JSON response.";
      if (attempt < maxAttempts) {
        previousError = msg;
        continue;
      }
      throw new AgentOutputError(`Event selection validation failed: ${msg}`, JSON.stringify(response));
    }

    if (picks.length === 0) {
      return [];
    }

    const seen = new Set();
    let validationError = null;
    const selected = [];
    for (const item of picks) {
      const id = String(item?.eventId || "").trim();
      if (!id || !byEventId.has(id)) {
        validationError = `Unknown eventId '${id}' — every pick must use an exact candidate eventId.`;
        break;
      }
      if (seen.has(id)) {
        validationError = `Duplicate eventId '${id}' — every pick must be unique.`;
        break;
      }
      const conflict = String(item?.conflict || "").trim();
      if (conflict.length < 10) {
        validationError = `Pick '${id}' has no "conflict" (what there is to react to). Skip stories with nothing to react to.`;
        break;
      }
      seen.add(id);
      const topic = byEventId.get(id);
      const area = STORY_AREAS.some((a) => a.id === item?.area) ? item.area : topic.area || "games";
      selected.push({
        topic: { ...topic, area },
        area,
        franchise: String(item?.franchise || "none").trim(),
        conflict,
        source: `newsmcp (${topic.newsrooms} newsrooms)`,
        pickReason: String(item?.reason || "").trim(),
      });
    }

    if (validationError) {
      if (attempt < maxAttempts) {
        previousError = validationError;
        continue;
      }
      throw new AgentOutputError(`Event selection validation failed: ${validationError}`, JSON.stringify(response));
    }

    selected.sort((a, b) => bestFirst(a.topic, b.topic));
    const { kept, dropped } = enforceStoryMix(selected);
    for (const d of dropped) {
      console.log(`  ↪︎ Story mix: dropped "${d.pick.topic.title}" (${d.reason}).`);
    }
    return kept.slice(0, cappedMax);
  }

  return [];
}
