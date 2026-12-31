#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { AgentUnavailableError, askActiveAgent } from "../../v3/lib/agent-bridge.ts";
import { directStoryWithAgent } from "./acting-director.mjs";
import { AWARD_NAME, HEADLINE_RULE, JUDGE_DEFAULTS, KEEP_WATCHING_RULES, SCRIPT_ROOM_DEFAULTS, WRITER_HARD_RULES, checkClearStory, checkHeadline, checkOpening, loadVoiceGuide, runScriptRoom, stripStageMarks } from "./script-room.mjs";
import { flushMissedNotices, sendNotice, shoutFailure, shoutOnFail } from "./notices.mjs";
import { NAME_CHECK_FILE, checkSpokenNames, formatNameWarnings } from "./name-check.mjs";
import { speakWithNames } from "./name-voice.mjs";
import { roomChoices } from "./rooms.mjs";
import { extraVideoSlot } from "./youtube-slot.mjs";
import { loadLearnedWeights } from "./story-learning.mjs";
import { describeRanking, rateStories, shortlist } from "./story-ranking.mjs";
import { appendScriptFeedback, buildRunnerUpMessage } from "./script-feedback.mjs";
import { ArticleFetchError, fetchArticleForTopic, USER_AGENT as STUDIO_USER_AGENT } from "./article-fetch.mjs";
import {
  CandidateSkipError,
  classifyRunError,
  isJsCodeBug,
  RunStopError,
  ScriptAuthorError,
} from "./errors.mjs";
import { acquireStudioLock, assertFreeDiskSpace } from "./preflight.mjs";
import { pruneOldRuns } from "./prune-runs.mjs";
import { fetchNewsMcpEvents, fetchStoryPool, NewsMcpError, pickDistinctEvents, viralityScore, writerCallOptions } from "./newsmcp.mjs";

export { CandidateSkipError, RunStopError, ScriptAuthorError };
import {
  filterFreshTopics,
  getDefaultStudioHome,
  getRecentPublishedTitles,
  loadLedger,
  recordShown,
  recordTopic,
} from "./content-ledger.mjs";
import { countWords, validateScript } from "../../v3/public/format-repositories/shaz-puppet-runtime-v1/runtime/validate-script.mjs";
import { describeAiTellsForPrompt } from "../../v3/public/format-repositories/shaz-puppet-runtime-v1/runtime/ai-tells.mjs";
import { assertScriptAligned } from "../../v3/public/format-repositories/shaz-puppet-runtime-v1/runtime/script-alignment.mjs";
import { synthesizeShazVoice } from "../../v3/public/format-repositories/shaz-puppet-runtime-v1/runtime/voice.mjs";
import { STORY_LAYOUT, STORY_OUTPUT_FILE, STORY_REPORT_FILE, STORY_ROOM_FILE } from "../../v3/public/format-repositories/shaz-puppet-runtime-v1/runtime/render-story.mjs";
import {
  computeChicagoDeadline,
  editTelegramMessageCaption,
  escapeTelegramHtml,
  flushTelegramBacklog,
  getTelegramCredentials,
  pollApprovalDecision,
  pollBatchDecision,
  sendApprovalVideo,
  sendTelegramMessage,
} from "./telegram-approval.mjs";
import { publishVideoToAllChannels, youtubePostsPerDay, getBufferPostsStatus } from "./buffer-publisher.mjs";
import { uploadPublishVideo, deletePublishVideo } from "./media-host.mjs";
import { redactSecrets } from "./secrets.mjs";
import { execute, resolveRunDirectory, sha256, writeJson } from "../../v3/public/format-repositories/shaz-puppet-runtime-v1/runtime/run-common.mjs";
import { searchGoogleImages } from "../../v3/public/format-repositories/shaz-puppet-runtime-v1/runtime/serper-search.mjs";
import { normalizeBrollMedia } from "../../v3/public/format-repositories/shaz-puppet-runtime-v1/runtime/broll-renderer.mjs";
import { GAG_MODES, practiceGag } from "./gag-practice.mjs";
import { validateVerticalDeliverable } from "./vertical-gate.mjs";
import { buildStudioDeliveryRecord, verifyUploadedMediaChecksum } from "./studio-delivery.mjs";
import {
  createRunUsageTracker,
  readMediaSourcingUsage,
  updateRunUsage,
  writeRunUsage,
} from "./run-usage.mjs";
import sharp from "../../v3/public/format-repositories/shaz-puppet-runtime-v1/runtime/sharp.mjs";
import { formatScoreboard, getDefaultPostStatsPath, refreshPostStats } from "./post-stats.mjs";
import { PerformanceStatsError, loadPerformanceNote, noNumbersPromptText } from "./performance-note.mjs";

export const STUDIO_ROOT = path.dirname(fileURLToPath(import.meta.url));
export const KIT_ROOT = path.resolve(STUDIO_ROOT, "../../v3/public/format-repositories/shaz-puppet-runtime-v1");
export const DEFAULT_CONFIG_PATH = path.join(STUDIO_ROOT, "studio.config.json");
export const STORY_RENDER_TIMEOUT_MS = 900_000;
const root = KIT_ROOT;

/**
 * Loads and validates studio runtime configuration (`writerAgent`, timeouts, retry limits, batch size).
 */
export async function loadStudioConfig(configPath = DEFAULT_CONFIG_PATH) {
  const raw = await fs.readFile(configPath, "utf8");
  const parsed = JSON.parse(raw);
  const writerAgent = parsed?.writerAgent;
  if (writerAgent !== "agy" && writerAgent !== "claude") {
    throw new Error(`Invalid studio.config.json writerAgent '${writerAgent}': expected "agy" or "claude".`);
  }
  const writerModel = parsed?.writerModel === undefined ? null : parsed.writerModel;
  if (writerModel !== null && (typeof writerModel !== "string" || !writerModel.trim())) {
    throw new Error(`Invalid studio.config.json writerModel '${writerModel}': expected a model id or null.`);
  }
  const writerEffort = parsed?.writerEffort === undefined ? null : parsed.writerEffort;
  if (writerEffort !== null && !["low", "medium", "high", "max"].includes(writerEffort)) {
    throw new Error(`Invalid studio.config.json writerEffort '${writerEffort}': expected low, medium, high or max.`);
  }
  if (parsed?.director !== undefined && parsed.director !== "story") {
    throw new Error(
      `Invalid studio.config.json director '${parsed.director}': the Jev and agent directors were removed (2026-12-02). ` +
      `Delete the "director" line (the story director is the only one).`,
    );
  }
  const agentTimeoutMs = Number(parsed?.agentTimeoutMs);
  const maxScriptAttempts = Number(parsed?.maxScriptAttempts);
  const batchSize = Number(parsed?.batchSize);
  if (!Number.isFinite(agentTimeoutMs) || agentTimeoutMs < 1000) {
    throw new Error(`Invalid studio.config.json agentTimeoutMs '${parsed?.agentTimeoutMs}': expected >= 1000.`);
  }
  if (!Number.isInteger(maxScriptAttempts) || maxScriptAttempts < 1) {
    throw new Error(`Invalid studio.config.json maxScriptAttempts '${parsed?.maxScriptAttempts}': expected integer >= 1.`);
  }
  if (!Number.isInteger(batchSize) || batchSize < 1) {
    throw new Error(`Invalid studio.config.json batchSize '${parsed?.batchSize}': expected integer >= 1.`);
  }
  const minFreeDiskMb = parsed?.minFreeDiskMb === undefined ? 1500 : Number(parsed.minFreeDiskMb);
  const retentionDays = parsed?.retentionDays === undefined ? 7 : Number(parsed.retentionDays);
  if (!Number.isFinite(minFreeDiskMb) || minFreeDiskMb < 0) {
    throw new Error(`Invalid studio.config.json minFreeDiskMb '${parsed?.minFreeDiskMb}': expected >= 0.`);
  }
  if (!Number.isFinite(retentionDays) || retentionDays < 0) {
    throw new Error(`Invalid studio.config.json retentionDays '${parsed?.retentionDays}': expected >= 0.`);
  }
  const scriptFlow = parsed?.scriptFlow === undefined ? "room" : parsed.scriptFlow;
  if (scriptFlow !== "room" && scriptFlow !== "single") {
    throw new Error(`Invalid studio.config.json scriptFlow '${scriptFlow}': expected "room" (3 drafts + judge) or "single".`);
  }
  const directorAgent = parsed?.directorAgent === undefined ? writerAgent : parsed.directorAgent;
  if (directorAgent !== "agy" && directorAgent !== "claude") {
    throw new Error(`Invalid studio.config.json directorAgent '${directorAgent}': expected "agy" or "claude".`);
  }
  const directorModel = parsed?.directorModel === undefined ? null : parsed.directorModel;
  if (directorModel !== null && (typeof directorModel !== "string" || !directorModel.trim())) {
    throw new Error(`Invalid studio.config.json directorModel '${directorModel}': expected a model id or null.`);
  }
  const directorEffort = parsed?.directorEffort === undefined ? "high" : parsed.directorEffort;
  if (!["low", "medium", "high", "max"].includes(directorEffort)) {
    throw new Error(`Invalid studio.config.json directorEffort '${directorEffort}': expected low, medium, high or max.`);
  }
  const judgeAgent = parsed?.judgeAgent === undefined ? JUDGE_DEFAULTS.judgeAgent : parsed.judgeAgent;
  if (judgeAgent !== "agy" && judgeAgent !== "claude") {
    throw new Error(`Invalid studio.config.json judgeAgent '${judgeAgent}': expected "claude" or "agy".`);
  }
  if (scriptFlow === "room" && judgeAgent === writerAgent) {
    throw new Error(
      `Invalid studio.config.json: writerAgent and judgeAgent are both '${writerAgent}'. ` +
      `The judge must be a different model from the writer; set "judgeAgent" to the other agent.`,
    );
  }
  const judgeModel = parsed?.judgeModel === undefined ? JUDGE_DEFAULTS.judgeModel : parsed.judgeModel;
  const judgeEffort = parsed?.judgeEffort === undefined ? JUDGE_DEFAULTS.judgeEffort : parsed.judgeEffort;
  if (judgeModel !== null && (typeof judgeModel !== "string" || !judgeModel.trim())) {
    throw new Error(`Invalid studio.config.json judgeModel '${judgeModel}': expected a model id like "claude-opus-5-6".`);
  }
  if (!["low", "medium", "high", "max"].includes(judgeEffort)) {
    throw new Error(`Invalid studio.config.json judgeEffort '${judgeEffort}': expected low, medium, high or max.`);
  }
  const noPickAction = parsed?.noPickAction === undefined ? "skip" : parsed.noPickAction;
  if (noPickAction !== "skip" && noPickAction !== "post-top") {
    throw new Error(`Invalid studio.config.json noPickAction '${noPickAction}': expected "post-top" or "skip".`);
  }
  // pickMode "telegram": wait for Shaz to tap Pick & Post (noPickAction decides what happens at 8pm).
  // pickMode "ai-now": post the top-ranked video right away; Telegram only hears about problems.
  const pickMode = parsed?.pickMode === undefined ? "telegram" : parsed.pickMode;
  // postAll: in ai-now mode the other videos of the day go out too (YouTube takes one a day on Buffer's free plan).
  const postAll = parsed?.postAll ?? false;
  if (typeof postAll !== "boolean") {
    throw new Error(`Invalid studio.config.json postAll '${postAll}': expected true or false.`);
  }
  // gagMode "practice": once the day's videos are posted, make one drawn gag for Shaz to watch. Never posted (gag-practice.mjs).
  const gagMode = parsed?.gagMode === undefined ? "off" : parsed.gagMode;
  if (!GAG_MODES.includes(gagMode)) {
    throw new Error(`Invalid studio.config.json gagMode '${gagMode}': expected ${GAG_MODES.map((m) => `"${m}"`).join(" or ")}.`);
  }
  if (pickMode !== "telegram" && pickMode !== "ai-now") {
    throw new Error(`Invalid studio.config.json pickMode '${pickMode}': expected "telegram" or "ai-now".`);
  }
  return {
    pickMode,
    postAll,
    gagMode,
    noPickAction,
    writerAgent,
    writerModel,
    writerEffort,
    directorAgent,
    directorModel,
    directorEffort,
    judgeAgent,
    judgeModel,
    judgeEffort,
    scriptFlow,
    agentTimeoutMs,
    maxScriptAttempts,
    batchSize,
    minFreeDiskMb,
    retentionDays,
  };
}

/**
 * Scouts fresh distinct gaming/tech news events strictly from NewsMCP, filtered by the v2 ledger
 * and deduplicated by the pinned operating agent.
 */
export async function findTopStories({
  count = 3,
  now = new Date(),
  ledgerPath,
  env = process.env,
  configPath = DEFAULT_CONFIG_PATH,
  config = null,
  performanceNote,
  deps = {},
} = {}) {
  const cfg = config || await loadStudioConfig(configPath);
  const loadLedgerFn = deps.loadLedger || loadLedger;
  const fetchEventsFn = deps.fetchNewsMcpEvents || fetchNewsMcpEvents;
  const pickEventsFn = deps.pickDistinctEvents || pickDistinctEvents;
  const rateStoriesFn = deps.rateStories || rateStories;

  const fetchOpts = { apiKey: deps.newsMcpApiKey, env, secretsPath: deps.secretsPath, fetchFn: deps.fetchFn, waitFn: deps.waitFn };
  const [ledger, events] = await Promise.all([
    loadLedgerFn(ledgerPath, { env }),
    // One search per story area (NewsMCP sectors: games, tech, entertainment). No keywords.
    fetchStoryPool({ ...fetchOpts, fetchEventsFn }).then((r) => r.events),
  ]);

  const eligible = filterFreshTopics(events, ledger, { now });
  if (eligible.length === 0) {
    return [];
  }

  // Claude rates every story on a few questions; plain math ranks them (story-ranking.mjs) with weights
  // that keep learning from real views (story-learning.mjs).
  const rated = await rateStoriesFn({
    stories: eligible,
    weights: await (deps.loadLearnedWeights || loadLearnedWeights)({ env, now }),
    callOptions: writerCallOptions(cfg),
    timeoutMs: cfg.agentTimeoutMs,
    askAgentFn: deps.askAgentFn || askActiveAgent,
  });
  const best = shortlist(rated, { tieBreak: (s) => viralityScore(s, now) });
  console.log(`\nStory ranking: ${events.length} found, ${eligible.length} not covered yet, best ${best.length}:\n${describeRanking(best)}\n`);

  return pickEventsFn({
    candidates: best,
    recentPublishedTitles: getRecentPublishedTitles(ledger, 30),
    performanceNote,
    maxPicks: Math.min(best.length, count * 3),
    writerAgent: cfg.writerAgent,
    writerModel: cfg.writerModel,
    writerEffort: cfg.writerEffort,
    timeoutMs: cfg.agentTimeoutMs,
    askAgentFn: deps.askAgentFn || askActiveAgent,
  });
}

/**
 * Scouts the highest-ranked fresh NewsMCP event not yet covered or retired in the ledger.
 */
export async function findNextStory(options = {}) {
  const stories = await findTopStories({ ...options, count: 1 });
  return stories[0] || null;
}

/**
 * Builds an authentic, temporally anchored authoring prompt for the active coding agent.
 * Enforces current-year calendar grounding to prevent outdated AI slop and timeframe hallucinations.
 */
/**
 * Story + article + date + AI-tell block shared by every writing step (single-call prompt and the script room).
 */
export function buildStoryContext(topic, { now = new Date(), article = null } = {}) {
  return buildAuthorPrompt(topic, { now, article, contextOnly: true });
}

export function buildAuthorPrompt(topic, { now = new Date(), article = null, contextOnly = false, voiceGuide = "", recentScripts = [] } = {}) {
  const title = topic.title || "Breaking Story";
  const snippet = topic.snippet || "";
  const sourceUrl = String(article?.url || topic.link || topic?.sources?.[0] || "").trim();
  const articleText = String(article?.text || snippet || "").trim().slice(0, 12_000);
  const publishedAt = topic.publishedAt || topic.updated || null;
  const formattedToday = now.toLocaleDateString("en-US", {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
  });
  const isoToday = now.toISOString().slice(0, 10);
  const currentYear = now.getFullYear();

  let pubString = "";
  if (publishedAt) {
    try {
      const pubDate = new Date(publishedAt);
      if (!isNaN(pubDate.getTime())) {
        const diffDays = Math.round((now.getTime() - pubDate.getTime()) / (1000 * 60 * 60 * 24));
        const rel = diffDays === 0 ? "today" : diffDays === 1 ? "yesterday" : `${diffDays} days ago`;
        pubString = `\nStory Published: ${pubDate.toISOString().slice(0, 10)} (${rel})`;
      }
    } catch {}
  }

  // Detect explicit dates in snippet or title to calculate exact relative countdowns
  let dateMathHint = "";
  const dateMatch = (title + " " + snippet + " " + articleText).match(
    /(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{1,2})(?:st|nd|rd|th)?,?\s*(202\d)?/i
  );
  if (dateMatch) {
    const yearVal = dateMatch[3] ? parseInt(dateMatch[3], 10) : currentYear;
    try {
      const parsedTarget = new Date(`${dateMatch[1]} ${dateMatch[2]}, ${yearVal}`);
      if (!isNaN(parsedTarget.getTime())) {
        const diffMs = parsedTarget.getTime() - now.getTime();
        const diffDays = Math.round(diffMs / (1000 * 60 * 60 * 24));
        if (diffDays >= 0 && diffDays <= 60) {
          dateMathHint = `\nCRITICAL DATE MATH: The event (${dateMatch[0]}) is in EXACTLY ${diffDays} days from today! It is NOT years away, NOT months away. It is ${diffDays} days away.`;
        }
      }
    } catch {}
  }

  const storyContext = `Headline: "${title}"
Source URL: ${sourceUrl || "(none)"}
Snippet: "${snippet}"${pubString}

SOURCE ARTICLE TEXT (GROUNDING REQUIREMENT — ONLY STATE FACTS SUPPORTED BY THIS ARTICLE):
"""
${articleText}
"""

CURRENT DATE CONTEXT & TEMPORAL ANCHORING (CRITICAL — PREVENTS AI SLOP):
- TODAY IS: ${formattedToday} (${isoToday}).
- The current year is strictly ${currentYear}.${dateMathHint}
- Calculate all release countdowns, dates, and relative timeframes strictly relative to TODAY (${formattedToday}).
- Under NO circumstance assume the current year is 2023, 2024, or 2025.
- If the story discusses an upcoming release or event in ${currentYear}, calculate the exact days or weeks remaining relative to today. If an event is in ${currentYear}, it is happening in DAYS or WEEKS, NOT YEARS.
- Only state prices, specs, platforms, dates, sales numbers, and concrete details that appear in the SOURCE ARTICLE TEXT above. If a detail isn't in the article, do NOT invent it.

${describeAiTellsForPrompt()}`;

  if (contextOnly) return storyContext;

  return `You are Shaz, an internet-native animator and gaming commentator.
Write an authentic, punchy, funny 30-second script about this breaking news.
${voiceGuide ? `
THE VOICE GUIDE BELOW IS THE TARGET. Its approved samples are scripts Shaz loved. Match that voice and follow every lesson. Pick Shaz's own angle first, then write every line toward it.
<<<VOICE GUIDE
${voiceGuide}
VOICE GUIDE>>>
` : ""}
THE STORY:
${storyContext}

${KEEP_WATCHING_RULES}

${WRITER_HARD_RULES}

STAY FRESH. This is a daily show and the same people watch every day. The approved samples teach the voice; never reuse their jokes or stock phrases. The older samples tell a story in a looser shape than the rules above; when they disagree, the rules win.${recentScripts.length ? `
These are the latest videos. Don't reuse their jokes, comparisons, sentence openings or closing question style:
${recentScripts.map((text) => `- ${text}`).join("\n")}` : ""}
Before you answer, write three complete versions in your head, each with a different angle, and output only the one Shaz would love most. No [pause] marks.

Output ONLY valid JSON following this exact schema:
{
  "schemaVersion": "shaz-script-v1",
  "sourceUrl": "${sourceUrl.replace(/"/g, "")}",
  "title": "<STORY TITLE>",
  "headline": "<WHAT HAPPENED, 4-7 WORDS, UPPERCASE>",
  "targetDurationSeconds": 30,
  "research": {
    "primaryInsight": "<string >10 chars>",
    "counterintuitiveAngle": "<string >10 chars>",
    "concreteFactOrStory": "<string >10 chars>"
  },
  "claims": [
    {
      "target": "hook",
      "says": "<what the hook claims factually>",
      "quote": "<exact 4-30 word verbatim quote copied from SOURCE ARTICLE TEXT>"
    },
    {
      "target": "beat-01",
      "says": "<what beat-01 claims factually>",
      "quote": "<exact 4-30 word verbatim quote copied from SOURCE ARTICLE TEXT>"
    }
  ],
  "hook": {
    "formula": "<CHOOSE: uncomfortable-truth | surprising-stat | personal-confession | setup-payoff-tease>",
    "text": "<string: 12-22 words in total. First sentence: at most 12 words, the wildest part. Then the teaser>",
    "cardHeadline": "<3-5 WORD CARD HEADLINE>",
    "cardBadge": "<1-2 WORD BADGE>"
  },
  "visualQueries": [
    "<exact image search for the first named person, product, company or place in this story>",
    "<exact image search for the next named thing the script mentions>",
    "<exact image search for the next named thing the script mentions>",
    "<exact image search for the next named thing the script mentions>",
    "<exact image search for the moment or object the story is about>",
    "<exact image search for the next named thing the script mentions>",
    "<exact image search for the thing the closing question is about>"
  ],
  "beats": [
    {
      "id": "beat-01",
      "connector": "THEREFORE",
      "shotTypeSuggestion": "talk-to-camera",
      "cardHeadline": "<3-5 WORD CARD HEADLINE>",
      "cardBadge": "<1-2 WORD BADGE>",
      "text": "<string: 12-22 words>",
      "impliedQuestion": "<string>"
    },
    {
      "id": "beat-02",
      "connector": "BUT",
      "shotTypeSuggestion": "b-roll",
      "cardHeadline": "<3-5 WORD CARD HEADLINE>",
      "cardBadge": "<1-2 WORD BADGE>",
      "text": "<string: 12-22 words>",
      "impliedQuestion": "<string>"
    },
    {
      "id": "beat-03",
      "connector": "THEREFORE",
      "shotTypeSuggestion": "chibi-commentary",
      "cardHeadline": "<3-5 WORD CARD HEADLINE>",
      "cardBadge": "<1-2 WORD BADGE>",
      "text": "<string: 12-22 words, the held-back best part>",
      "impliedQuestion": "<string>"
    },
    {
      "id": "beat-04",
      "connector": "THEREFORE",
      "shotTypeSuggestion": "chibi-commentary",
      "cardHeadline": "<3-5 WORD CARD HEADLINE>",
      "cardBadge": "<1-2 WORD BADGE>",
      "text": "<string: 14-24 words: reaction, whose side Shaz is on, then today's ${AWARD_NAME}>",
      "impliedQuestion": "<string>"
    }
  ],
  "landing": {
    "type": "question",
    "text": "<string: 6-12 words>"
  },
  "hashtags": ["#<topic1>", "#<topic2>", "#<topic3>"]
}
Rules:
1. Total spoken words across hook + beats + landing MUST be strictly between ${SCRIPT_ROOM_DEFAULTS.minWords} and ${SCRIPT_ROOM_DEFAULTS.maxWords} words (hard validation gate rejects under ${SCRIPT_ROOM_DEFAULTS.minWords} or over ${SCRIPT_ROOM_DEFAULTS.hardMaxWords} words).
2. Grounding: include 2 to 5 claims in "claims", with at least one targeting "hook". Every "quote" must appear verbatim (4–30 words) in the SOURCE ARTICLE TEXT.
3. Causality connectors for beats 2, 3 and 4 MUST be 'THEREFORE' or 'BUT'.
4. visualQueries MUST list 7 different image searches (at least 5) for the named people, products, companies, places and moments in THIS story, in the order the script mentions them. The FIRST is the picture for the first frame: the main thing in the story, up close. At most two searches for the same person or character: spread the rest over the other people, the product, the place, the company and the proof (the post, the chart, the score). Only search for what really is in the story, never for something from a joke or comparison (no toasters, no cats). Use the real names (e.g. "Xie Na actress Hong Kong street photo", not "celebrity photo"). Never add filler words like key art, 16:9, 4k, press, official or screenshot unless the story is about that.
5. Pacing & Voice: write short, punchy sentences in Shaz's irreverent gaming commentary voice. Never sound like corporate PR.
6. Temporal grounding: All timeframes must be accurate relative to ${formattedToday}.
7. hashtags: 3-5 lowercase hashtags starting with #, tailored specifically to this story.
8. headline: ${HEADLINE_RULE}.
9. NAMES: say a person's, company's or place's name only when a casual American viewer already knows it, or the story makes no sense without it. Otherwise say who they are ("a K-pop singer", "a German health insurer", "the studio's boss"). Never more than one unfamiliar name in a script, and introduce it in a few words. The viewer must never think "who is that?".`;
}

/** The spoken words of the latest published videos, newest first, so the writer doesn't repeat itself. */
export async function loadRecentScripts({ ledgerPath, runDirectoryOf, count = 7 }) {
  const { entries } = await loadLedger(ledgerPath);
  const runIds = entries
    .filter((e) => e?.published?.runId && e.published.at)
    .sort((a, b) => Date.parse(b.published.at) - Date.parse(a.published.at))
    .slice(0, count)
    .map((e) => e.published.runId);
  const texts = await Promise.all(runIds.map(async (id) => {
    // Old run folders get cleaned up; a missing one just isn't in the list.
    const raw = await fs.readFile(path.join(runDirectoryOf(id), "script.json"), "utf8").catch((err) => {
      if (err.code === "ENOENT") return null;
      throw err;
    });
    return raw && compileDialogueText(JSON.parse(raw));
  }));
  return texts.filter(Boolean);
}

const AUTHOR_RECEIPT_SYMBOL = Symbol("shazAuthorReceipt");
const SCRIPT_ROOM_SYMBOL = Symbol("shazScriptRoom");

/** The script room record (drafts, judge verdict, runner-up) attached by authorShazScript, if any. */
export function getScriptRoom(script) {
  return script?.[SCRIPT_ROOM_SYMBOL] ?? null;
}

function buildRetrySuffix({ attempt, maxAttempts, errorMessage, previousPayload }) {
  const payloadPreview = previousPayload
    ? JSON.stringify(previousPayload, null, 2).slice(0, 3500)
    : "";
  return (
    `\n\nRETRY REVISION REQUIRED (ATTEMPT ${attempt}/${maxAttempts}):\n` +
    `Your previous script failed validation with this EXACT error:\n${errorMessage}\n` +
    (payloadPreview ? `\nPrevious JSON output to repair:\n${payloadPreview}\n` : "") +
    `Fix the error cleanly while keeping every grounding quote verbatim from SOURCE ARTICLE TEXT and total spoken words strictly ${SCRIPT_ROOM_DEFAULTS.minWords}–${SCRIPT_ROOM_DEFAULTS.hardMaxWords}.`
  );
}

/**
 * Authors an authentic 5-beat script using ONLY the pinned active operating agent (Rule 13).
 * Retries transient output/validation errors up to `cfg.maxScriptAttempts` (default 3) with exact error feedback.
 * Never falls back to a canned template script; aborts immediately on `AgentUnavailableError`.
 */
export async function authorShazScript(
  topic,
  {
    now = new Date(),
    article = null,
    config = null,
    askAgentFn = askActiveAgent,
    allowUngroundedCustomTopic = false,
    rooms = [],
    recentScripts = [],
  } = {},
) {
  const cfg = config || await loadStudioConfig();
  const requireGroundedClaims = !allowUngroundedCustomTopic;
  if (requireGroundedClaims && !article?.text) {
    throw new ScriptAuthorError(
      `Cannot author script for "${topic?.title || "topic"}" without fetched source article text.`,
      [],
    );
  }

  if (cfg.scriptFlow === "room") {
    const { script, receipt, room } = await runScriptRoom(topic, {
      article,
      now,
      config: cfg,
      askAgentFn,
      storyContext: buildStoryContext(topic, { now, article }),
      requireGroundedClaims,
      rooms,
    });
    Object.defineProperty(script, AUTHOR_RECEIPT_SYMBOL, { value: receipt, enumerable: false, configurable: true });
    Object.defineProperty(script, SCRIPT_ROOM_SYMBOL, { value: room, enumerable: false, configurable: true });
    return script;
  }

  const authoringStartedAt = Date.now();
  const basePrompt = buildAuthorPrompt(topic, { now, article, voiceGuide: await loadVoiceGuide(), recentScripts });
  const promptSha256 = crypto.createHash("sha256").update(basePrompt, "utf8").digest("hex");
  const attempts = [];
  let lastError = null;
  let lastPayload = null;

  for (let attempt = 1; attempt <= cfg.maxScriptAttempts; attempt += 1) {
    const startedAt = Date.now();
    const prompt = lastError
      ? `${basePrompt}${buildRetrySuffix({
        attempt,
        maxAttempts: cfg.maxScriptAttempts,
        errorMessage: lastError,
        previousPayload: lastPayload,
      })}`
      : basePrompt;

    let script;
    try {
      script = await askAgentFn(prompt, {
        ...writerCallOptions(cfg),
        timeoutMs: cfg.agentTimeoutMs,
        requireJson: true,
      });
    } catch (err) {
      attempts.push({
        attempt,
        ok: false,
        errorType: err?.name || "Error",
        error: err?.message || String(err),
        durationMs: Date.now() - startedAt,
      });
      if (err instanceof AgentUnavailableError) {
        throw err;
      }
      lastError = err?.message || String(err);
      lastPayload = null;
      console.warn(`  ⚠️ Script authoring attempt ${attempt}/${cfg.maxScriptAttempts} failed (${err?.name}): ${lastError}`);
      continue;
    }

    lastPayload = script;
    try {
      for (const part of [script?.hook, ...(script?.beats || []), script?.landing]) {
        if (part?.text) part.text = stripStageMarks(part.text);
      }
      checkOpening(script);
      checkClearStory(script);
      checkHeadline(script.headline);
      validateScript(script, {
        topic,
        now,
        minWords: SCRIPT_ROOM_DEFAULTS.minWords,
        maxWords: SCRIPT_ROOM_DEFAULTS.hardMaxWords,
        articleText: article?.text ?? null,
        requireGroundedClaims,
      });
      assertStoryImageQueries(script);
      const dialogueText = compileDialogueText(script);
      const durationMs = Date.now() - startedAt;
      attempts.push({ attempt, ok: true, durationMs });
      const receipt = {
        schemaVersion: 1,
        agent: cfg.writerAgent,
        writerAgent: cfg.writerAgent,
        writerModel: cfg.writerModel ?? null,
        finalAttempt: attempt,
        maxAttempts: cfg.maxScriptAttempts,
        finalWordCount: countWords(dialogueText),
        authoredAt: new Date().toISOString(),
        durationMs: Date.now() - authoringStartedAt,
        promptSha256,
        attempts,
        errors: attempts
          .filter((entry) => !entry.ok)
          .map((entry) => ({ attempt: entry.attempt, errorType: entry.errorType, error: entry.error })),
      };
      Object.defineProperty(script, AUTHOR_RECEIPT_SYMBOL, {
        value: receipt,
        enumerable: false,
        configurable: true,
      });
      return script;
    } catch (err) {
      lastError = err?.message || String(err);
      attempts.push({
        attempt,
        ok: false,
        errorType: "ValidationError",
        error: lastError,
        durationMs: Date.now() - startedAt,
      });
      console.warn(`  ⚠️ Script validation attempt ${attempt}/${cfg.maxScriptAttempts} failed: ${lastError}`);
    }
  }

  throw new ScriptAuthorError(
    `Failed authoring grounded script for "${topic?.title || "topic"}" after ${cfg.maxScriptAttempts} attempts: ${lastError}`,
    attempts,
  );
}

/**
 * The post text: the headline above the spoken script.
 */
export function buildPostCaption(script, spoken) {
  const headline = String(script?.headline || "").trim();
  return [headline, String(spoken ?? "").trim()].filter(Boolean).join("\n\n");
}

/**
 * Compiles full spoken voiceover text from a script structure.
 */
export function compileDialogueText(script) {
  const parts = [
    script.hook.text,
    ...script.beats.map((b) => b.text),
    script.landing.text,
  ];
  return parts.join(" ");
}

/**
 * Computes target visual image count from audio duration (~1 new image every 4 seconds, clamped [5, 10]).
 */
export function computeTargetImageCount(durationSeconds = 30) {
  const sec = Number.isFinite(durationSeconds) && durationSeconds > 0 ? durationSeconds : 30;
  return Math.max(5, Math.min(10, Math.round(sec / 4)));
}

/**
 * Computes a 64-bit 8x8 difference hash (dHash) hex string for perceptual image deduplication.
 */
export async function computeImageDHash(imageBuffer) {
  const { data } = await sharp(imageBuffer)
    .grayscale()
    .resize(9, 8, { fit: "fill" })
    .raw()
    .toBuffer({ resolveWithObject: true });

  let bits = 0n;
  for (let y = 0; y < 8; y += 1) {
    const rowOffset = y * 9;
    for (let x = 0; x < 8; x += 1) {
      bits = (bits << 1n) | (data[rowOffset + x] > data[rowOffset + x + 1] ? 1n : 0n);
    }
  }
  return bits.toString(16).padStart(16, "0");
}

/**
 * Returns the Hamming distance between two 64-bit hex dHash strings.
 */
export function dHashHammingDistance(hashA, hashB) {
  const a = BigInt(`0x${hashA}`);
  const b = BigInt(`0x${hashB}`);
  let x = a ^ b;
  let dist = 0;
  while (x > 0n) {
    dist += Number(x & 1n);
    x >>= 1n;
  }
  return dist;
}

function readWavDurationSeconds(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 44) return null;
  if (buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") {
    return null;
  }
  let offset = 12;
  let byteRate = 0;
  let dataSize = 0;
  while (offset + 8 <= buf.length) {
    const chunkId = buf.toString("ascii", offset, offset + 4);
    const chunkSize = buf.readUInt32LE(offset + 4);
    const dataStart = offset + 8;
    if (chunkId === "fmt " && dataStart + 12 <= buf.length) {
      byteRate = buf.readUInt32LE(dataStart + 8);
    } else if (chunkId === "data") {
      dataSize = chunkSize;
    }
    offset = dataStart + chunkSize + (chunkSize % 2);
  }
  if (byteRate > 0 && dataSize > 0) {
    return dataSize / byteRate;
  }
  return null;
}

/**
 * Measures WAV duration from the header. A missing voice file skips the story; a file that is not a
 * readable WAV (test stubs) falls back to a word-count estimate, with a loud warning.
 */
export async function measureAudioDurationSeconds(
  audioPath,
  { dialogueText = "", targetDurationSeconds = 30 } = {},
) {
  let buf;
  try {
    buf = await fs.readFile(audioPath);
  } catch (err) {
    throw new CandidateSkipError(
      `The voice file is missing or unreadable after voice synthesis said it succeeded: ${audioPath} (${err.message})`,
      { stage: "voice", cause: err },
    );
  }
  const wavSec = readWavDurationSeconds(buf);
  if (Number.isFinite(wavSec) && wavSec > 0) {
    return wavSec;
  }
  shoutFailure(
    `Reading the voice length from ${audioPath}`,
    new Error(`not a readable WAV header (${buf.length} bytes); guessing the length from the word count`),
    "The photo count for this video is a guess. If this shows up on a real run, the voice provider changed its audio format.",
  );
  const words = countWords(dialogueText);
  if (words > 0) {
    return Math.max(8, words / 2.6);
  }
  return Number.isFinite(targetDurationSeconds) && targetDurationSeconds > 0
    ? targetDurationSeconds
    : 30;
}

export const MIN_STORY_IMAGE_QUERIES = 5;

/** The writer's own image searches for this story: trimmed, at least 3 characters, no repeats. */
export function storyImageQueries(script = {}) {
  const seen = new Set();
  const out = [];
  for (const q of Array.isArray(script?.visualQueries) ? script.visualQueries : []) {
    const text = typeof q === "string" ? q.trim() : "";
    if (text.length < 3 || seen.has(text.toLowerCase())) continue;
    seen.add(text.toLowerCase());
    out.push(text);
  }
  return out;
}

/**
 * Photos must come from searches about THIS story. There is no generic fallback: the old
 * "<title> official announcement press key art 16:9" templates filled 1-2 photos a video with
 * gaming junk (6 of 8 videos, 2026-11-30..12-02), even for stories that were not about games.
 */
export function assertStoryImageQueries(script) {
  const n = storyImageQueries(script).length;
  if (n < MIN_STORY_IMAGE_QUERIES) {
    throw new Error(`visualQueries must list at least ${MIN_STORY_IMAGE_QUERIES} different image searches for this story (7 wanted); got ${n}`);
  }
}

/** The image searches for a story, in the writer's order. Throws when the writer gave too few. */
export function buildTargetedImageQueries(topicTitle = "", script = {}, { maxQueries = 8 } = {}) {
  const queries = storyImageQueries(script);
  if (queries.length < 2) {
    throw new CandidateSkipError(
      `\n================================================================================\n` +
      `❌ IMAGE SEARCH ERROR: the script for "${topicTitle || script?.title || "story"}" has ${queries.length} image search(es)\n` +
      `================================================================================\n` +
      `Photos are only searched with the writer's own story searches (script.visualQueries).\n` +
      `There is no generic fallback on purpose. Skipping this story rather than filling it with unrelated photos.\n` +
      `================================================================================\n`,
      { stage: "media-sourcing" },
    );
  }
  return queries.slice(0, maxQueries);
}

/**
 * Filters out low-res thumbnails, reddit screenshots, and social media watermarks.
 */
export function filterCandidateImages(candidates = [], { minW = 600, minH = 400 } = {}) {
  if (!Array.isArray(candidates)) return [];
  return candidates
    .filter((item) => {
      if (!item?.imageUrl) return false;
      const url = item.imageUrl.toLowerCase();
      const domain = (item.domain || "").toLowerCase();
      const title = (item.title || "").toLowerCase();

      if (
        domain.includes("instagram") ||
        domain.includes("reddit") ||
        domain.includes("pinterest") ||
        domain.includes("tiktok") ||
        domain.includes("facebook")
      ) {
        return false;
      }
      if (
        url.includes("lookaside") ||
        url.includes("preview.redd.it") ||
        url.includes("external-preview")
      ) {
        return false;
      }
      if (title.includes("empty box") || title.includes("box only") || title.includes("back of box")) {
        return false;
      }
      if (url.includes("360_store_merchant") || (url.includes("sierialto") && (!item.width || item.width < 800))) {
        return false;
      }
      if (item.width && item.width < minW) return false;
      if (item.height && item.height < minH) return false;
      return true;
    })
    .sort((a, b) => ((b.width || 0) * (b.height || 0)) - ((a.width || 0) * (a.height || 0)));
}

const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
const DHASH_DUPLICATE_THRESHOLD = 6;
// Article pages also carry pictures of their other stories: 6 of the 8 photos in the xQc video (2026-12-26) were
// about something else. The first few belong to the story; the rest wait until the searches have had their turn.
export const MAX_ARTICLE_PHOTOS_FIRST = 3;
// Vertical videos show story photos full-width (1080px). Search photos narrower than this are held
// back as reserves and only used when not enough full-width photos turn up.
export const PREFERRED_PHOTO_MIN_WIDTH = 1080;
// Full-size originals are kept next to the 1280x720 b-roll so vertical layouts can crop from the real photo.
export const ORIGINAL_MEDIA_DIR = "media/original";
const ORIGINAL_EXTENSIONS = { jpeg: "jpg", png: "png", webp: "webp", avif: "avif", gif: "gif", tiff: "tiff", heif: "heic" };

async function downloadAndValidateImage(candidate, { fetchFn = fetch, minW = 600, minH = 400 } = {}) {
  const res = await fetchFn(candidate.imageUrl, {
    headers: {
      "User-Agent": STUDIO_USER_AGENT,
      Accept: "image/avif,image/webp,image/png,image/jpeg,image/*,*/*;q=0.8",
    },
    redirect: "follow",
    signal: AbortSignal.timeout(7000),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  const contentType = String(res.headers?.get?.("content-type") || "").toLowerCase();
  if (contentType && (contentType.startsWith("text/") || contentType.includes("json") || contentType.includes("xml"))) {
    throw new Error(`Unexpected non-image content-type '${contentType}'`);
  }

  const rawBuf = Buffer.from(await res.arrayBuffer());
  if (rawBuf.length === 0 || rawBuf.length > MAX_IMAGE_BYTES) {
    throw new Error(`Invalid image byte size (${rawBuf.length})`);
  }

  const meta = await sharp(rawBuf).metadata();
  if (!meta.width || !meta.height || meta.width < minW || meta.height < minH) {
    throw new Error(`Image too small (${meta.width || 0}x${meta.height || 0} < ${minW}x${minH})`);
  }
  const extension = ORIGINAL_EXTENSIONS[meta.format];
  if (!extension) {
    throw new Error(`Unsupported image format '${meta.format || "unknown"}'`);
  }

  const rawSha = crypto.createHash("sha256").update(rawBuf).digest("hex");
  const dhash = await computeImageDHash(rawBuf);

  // EXIF-rotated photos (phone shots) report swapped width/height; record the size as displayed.
  const rotated = (meta.orientation ?? 1) >= 5;
  return {
    rawBuf,
    width: rotated ? meta.height : meta.width,
    height: rotated ? meta.width : meta.height,
    extension,
    rawSha,
    dhash,
  };
}

/**
 * Copies every full-size original listed in the staged media-sources.json into the run folder.
 * A listed original that is missing is a bug, so it throws instead of quietly skipping.
 */
export async function copyOriginalMedia({ stageDir, runDirectory }) {
  const receiptPath = path.join(stageDir, "media-sources.json");
  if (!fsSync.existsSync(receiptPath)) return [];
  const receipt = JSON.parse(await fs.readFile(receiptPath, "utf8"));
  const copied = [];
  for (const item of receipt.items ?? []) {
    if (!item.originalFile) continue;
    const src = path.join(stageDir, item.originalFile);
    if (!fsSync.existsSync(src)) {
      throw new Error(`Original photo listed in media-sources.json is missing: ${item.originalFile}`);
    }
    const dst = path.join(runDirectory, item.originalFile);
    await fs.mkdir(path.dirname(dst), { recursive: true });
    await fs.copyFile(src, dst);
    copied.push(item.originalFile);
  }
  return copied;
}

/**
 * Sources authentic high-res topic imagery (~1 new image every 4s, clamped 5..10):
 * uses the article's own editorial images first with honest headers, fills the rest via Google Images,
 * deduplicates via URL + SHA-256 + 8x8 dHash (Hamming <= 6), records provenance in `media-sources.json`,
 * allows spread non-adjacent repeats when 2 <= unique < target, and skips candidate when < 2 unique images.
 */
// Fan art, wallpapers and video thumbnails look real but are not: the first automatic test opened a GTA 6 story on
// somebody's ArtStation portrait of Lucia. They only get used when the real pictures run out.
const UNOFFICIAL_IMAGE_SITES = /artstation|deviantart|pinterest|pinimg|wallpaper|wallhaven|redbubble|etsy|ytimg|youtube|tiktok|civitai|midjourney/i;

export function isUnofficialImage(candidate) {
  return UNOFFICIAL_IMAGE_SITES.test(`${candidate?.domain ?? ""} ${candidate?.imageUrl ?? ""}`);
}

export async function sourceStoryMedia({
  topic,
  article = null,
  script = {},
  stageDir,
  durationSeconds = null,
  targetCount = null,
  searchFn = searchGoogleImages,
  fetchFn = fetch,
}) {
  const desiredCount = Number.isInteger(targetCount) && targetCount > 0
    ? targetCount
    : computeTargetImageCount(durationSeconds ?? script?.targetDurationSeconds ?? 30);

  const mediaDir = path.join(stageDir, "media");
  await fs.mkdir(mediaDir, { recursive: true });
  await fs.mkdir(path.join(stageDir, ORIGINAL_MEDIA_DIR), { recursive: true });

  const uniqueRecords = [];
  const seenUrls = new Set();
  const seenShas = new Set();
  const seenDhashes = [];
  let serperQueries = 0;
  let serperDownloads = 0;

  // Small search photos wait here; they only get used if full-width ones run out.
  const reserves = [];

  const isDuplicate = (checked) =>
    seenShas.has(checked.rawSha) ||
    seenDhashes.some((prev) => dHashHammingDistance(prev, checked.dhash) <= DHASH_DUPLICATE_THRESHOLD);

  const saveAccepted = async ({ candidate, origin, queryUsed, cleanUrl, checked }) => {
    const slotIndex = uniqueRecords.length + 1;
    const slotName = `broll-${String(slotIndex).padStart(2, "0")}`;
    const relPath = `media/${slotName}.png`;
    const originalRelPath = `${ORIGINAL_MEDIA_DIR}/${slotName}.${checked.extension}`;
    const normalized = await normalizeBrollMedia(checked.rawBuf);
    await fs.writeFile(path.join(stageDir, relPath), normalized);
    await fs.writeFile(path.join(stageDir, originalRelPath), checked.rawBuf);

    seenShas.add(checked.rawSha);
    seenDhashes.push(checked.dhash);
    uniqueRecords.push({
      file: relPath,
      originalFile: originalRelPath,
      origin,
      sourceUrl: cleanUrl,
      pageUrl: candidate.pageUrl || candidate.contextUrl || article?.url || null,
      query: queryUsed || null,
      width: checked.width,
      height: checked.height,
      sha256: checked.rawSha,
      dhash: checked.dhash,
      repeats: 0,
    });
    console.log(`  Saved ${origin} media [${slotIndex}/${desiredCount}]: ${relPath} (${checked.width}x${checked.height}) [${candidate.domain || "article"}]`);
  };

  const tryAcceptCandidate = async (candidate, origin, queryUsed) => {
    const cleanUrl = String(candidate?.imageUrl || "").trim();
    if (!cleanUrl || seenUrls.has(cleanUrl)) return false;
    seenUrls.add(cleanUrl);

    if (filterCandidateImages([candidate], { minW: 600, minH: 400 }).length === 0) {
      return false;
    }

    try {
      if (origin === "serper") serperDownloads += 1;
      const checked = await downloadAndValidateImage(candidate, { fetchFn });
      if (isDuplicate(checked)) return false;

      // The article's own photos are the real story, so they are always used. Search photos that are
      // too narrow for a full-width vertical frame wait as reserves.
      const unofficial = isUnofficialImage(candidate);
      if (origin === "serper" && (unofficial || checked.width < PREFERRED_PHOTO_MIN_WIDTH)) {
        reserves.push({ candidate, origin, queryUsed, cleanUrl, checked, unofficial });
        console.log(`    Holding ${unofficial ? "unofficial" : "small"} photo as reserve (${checked.width}x${checked.height}) [${candidate.domain || cleanUrl.slice(0, 60)}]`);
        return false;
      }

      await saveAccepted({ candidate, origin, queryUsed, cleanUrl, checked });
      return true;
    } catch (err) {
      console.warn(`    Skipped image candidate (${candidate.domain || cleanUrl.slice(0, 60)}): ${err.message}`);
      return false;
    }
  };

  // 1. Prioritize the article's own extracted editorial images first
  const articleCandidates = Array.isArray(article?.images)
    ? article.images
    : Array.isArray(article?.imageCandidates)
      ? article.imageCandidates
      : [];
  const useArticlePhotos = async (limit) => {
    for (const item of articleCandidates) {
      if (uniqueRecords.length >= limit) break;
      await tryAcceptCandidate(item, "article", null);
    }
  };
  // Without searches from the writer there is nothing to wait for.
  await useArticlePhotos(storyImageQueries(script).length >= 2 ? Math.min(desiredCount, MAX_ARTICLE_PHOTOS_FIRST) : desiredCount);

  // 2. Fill remaining slots via Serper Google Images
  if (uniqueRecords.length < desiredCount) {
    const queries = buildTargetedImageQueries(topic?.title, script, { maxQueries: 8 });
    const resultsByQuery = [];
    for (let qIdx = 0; qIdx < queries.length && uniqueRecords.length < desiredCount; qIdx += 1) {
      const query = queries[qIdx];
      console.log(`  Searching Google Images (${qIdx + 1}/${queries.length}): "${query}"...`);
      serperQueries += 1;
      const results = filterCandidateImages(await searchFn(query, { count: 10 })).slice(0, 10);
      resultsByQuery.push({ query, results });

      // One photo per search on the first pass, so the video covers every named thing.
      let pickedThisQuery = 0;
      for (const candidate of results) {
        if (uniqueRecords.length >= desiredCount || pickedThisQuery >= 1) break;
        const accepted = await tryAcceptCandidate(candidate, "serper", query);
        if (accepted) pickedThisQuery += 1;
      }
    }
    // Still short: take more photos from the same story searches (never from generic ones).
    for (const { query, results } of resultsByQuery) {
      for (const candidate of results) {
        if (uniqueRecords.length >= desiredCount) break;
        await tryAcceptCandidate(candidate, "serper", query);
      }
    }
  }

  // The rest of the article's photos, if the searches did not fill the video.
  await useArticlePhotos(desiredCount);

  // 3. Not enough full-width photos: fall back to the small ones we held back, in the order found.
  let reservesUsed = 0;
  for (const reserve of reserves.sort((a, b) => Number(a.unofficial) - Number(b.unofficial))) {
    if (uniqueRecords.length >= desiredCount) break;
    if (isDuplicate(reserve.checked)) continue;
    await saveAccepted(reserve);
    reservesUsed += 1;
  }

  if (uniqueRecords.length < 2) {
    throw new CandidateSkipError(
      `\n================================================================================\n` +
      `❌ IMAGE SOURCING ERROR: FEWER THAN 2 UNIQUE USABLE IMAGES (${uniqueRecords.length})\n` +
      `================================================================================\n` +
      `Topic "${topic?.title || script?.title || "story"}" yielded only ${uniqueRecords.length} usable >=600x400 image(s).\n` +
      `Per Phase 3 Q8c / Rule 12, skipping candidate rather than building an empty video.\n` +
      `================================================================================\n`,
      { stage: "media-sourcing" },
    );
  }

  // Spread repeats modularly so when 2 <= unique < desiredCount no two adjacent slots repeat
  const finalLength = Math.max(desiredCount, uniqueRecords.length);
  const sequence = [];
  const counts = new Map();
  for (let i = 0; i < finalLength; i += 1) {
    const rec = uniqueRecords[i % uniqueRecords.length];
    sequence.push(rec.file);
    counts.set(rec.file, (counts.get(rec.file) || 0) + 1);
  }
  for (const rec of uniqueRecords) {
    rec.repeats = Math.max(0, (counts.get(rec.file) || 1) - 1);
  }

  await fs.writeFile(
    path.join(stageDir, "media-sources.json"),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        targetCount: desiredCount,
        uniqueCount: uniqueRecords.length,
        repeatsAllowed: uniqueRecords.length < desiredCount,
        durationSeconds: Number((durationSeconds ?? script?.targetDurationSeconds ?? 30).toFixed?.(2) || 30),
        telemetry: {
          serperQueries,
          serperDownloads,
          reservesHeld: reserves.length,
          reservesUsed,
        },
        preferredMinWidth: PREFERRED_PHOTO_MIN_WIDTH,
        sequence,
        items: uniqueRecords,
      },
      null,
      2,
    )}\n`,
  );

  return sequence;
}

/**
 * Sends the judge's runner-up script under a candidate video, with feedback-only buttons.
 * A failure here never blocks the run (the video is already in Telegram); it is logged loudly.
 */
async function sendRunnerUpFeedback({ d, script, runId, candidateNumber = null, dryRun = false }) {
  const message = buildRunnerUpMessage({ room: getScriptRoom(script), runId, candidateNumber, dryRun });
  if (!message) return null;
  try {
    return await d.sendTelegramMessage({ text: message.text, replyMarkup: message.replyMarkup });
  } catch (err) {
    console.warn(`  ⚠️ Could not send the runner-up script for ${runId} (feedback only, run continues): ${err.message}`);
    return null;
  }
}

function makeScriptFeedbackHandler({ d, env, runs }) {
  const byRunId = new Map(runs.map((r) => [r.runId, r]));
  return async ({ vote, runId, at }) => {
    const run = byRunId.get(runId) || {};
    await d.appendScriptFeedback({ vote, runId, at, runDirectory: run.runDirectory ?? null, title: run.title ?? null, env });
    console.log(`  📝 Script feedback logged for ${runId}: ${vote}`);
  };
}

function resolveStudioDeps(deps = {}) {
  const hasMockTelegram =
    typeof deps.pollBatchDecision === "function" ||
    typeof deps.pollApprovalDecision === "function" ||
    typeof deps.sendApprovalVideo === "function" ||
    typeof deps.sendTelegramMessage === "function";

  return {
    loadStudioConfig,
    acquireStudioLock,
    assertFreeDiskSpace,
    statfsFn: undefined,
    findNextStory,
    findTopStories,
    fetchArticleForTopic,
    askAgentFn: askActiveAgent,
    authorShazScript,
    compileDialogueText,
    sourceStoryMedia,
    synthesizeShazVoice,
    // Isolated mock suites record fake audio: just "speak" the text, with no agent call and no transcriber.
    speakWithNames: typeof deps.synthesizeShazVoice === "function"
      ? async ({ dialogueText, outputPath, synthesize }) => {
          await synthesize({ text: dialogueText, outputPath, provider: "cartesia" });
          return { nameSounds: {}, heardFine: [], characters: dialogueText.length, calls: 1, error: null };
        }
      : speakWithNames,
    planStory: directStoryWithAgent,
    // Isolated mock suites never draw a gag unless they pass their own.
    practiceGag: typeof deps.resolveRunDirectory === "function" || hasMockTelegram ? async () => ({ status: "off" }) : practiceGag,
    execute,
    resolveRunDirectory,
    pruneOldRuns: typeof deps.resolveRunDirectory === "function"
      ? async () => ({ runsPruned: 0, filesDeleted: 0 })
      : pruneOldRuns,
    refreshPostStats: typeof deps.resolveRunDirectory === "function" || hasMockTelegram
      ? async () => null
      : refreshPostStats,
    // Isolated mock suites never read the real post-stats.json; they get a labelled test note.
    loadPerformanceNote: typeof deps.resolveRunDirectory === "function" || hasMockTelegram
      ? async () => ({ status: "test", promptText: "WHAT WORKED LATELY: (test run, real view numbers not read)", telegramLine: "" })
      : loadPerformanceNote,
    sha256,
    writeJson,
    assertScriptAligned,
    validateVerticalDeliverable,
    getTelegramCredentials: hasMockTelegram ? null : getTelegramCredentials,
    flushTelegramBacklog: hasMockTelegram ? async () => 0 : flushTelegramBacklog,
    editTelegramMessageCaption: hasMockTelegram ? async () => ({}) : editTelegramMessageCaption,
    sendApprovalVideo,
    pollApprovalDecision,
    pollBatchDecision,
    sendTelegramMessage,
    appendScriptFeedback: hasMockTelegram ? async () => null : appendScriptFeedback,
    uploadPublishVideo,
    deletePublishVideo,
    publishVideoToAllChannels,
    youtubePostsPerDay,
    getBufferPostsStatus,
    checkPublicVideoReachable: async (url) => {
      if (!url) return false;
      try {
        const res = await fetch(url, { method: "HEAD", signal: AbortSignal.timeout(10_000) });
        return res.ok;
      } catch {
        return false;
      }
    },
    loadRecentScripts: typeof deps.resolveRunDirectory === "function" || hasMockTelegram ? async () => [] : loadRecentScripts,
    roomChoices: typeof deps.resolveRunDirectory === "function" || hasMockTelegram ? async () => [] : roomChoices,
    recordShown,
    recordTopic,
    sleepFn: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    bufferPollMaxAttempts: 24,
    bufferPollIntervalMs: 10_000,
    ...deps,
  };
}

/**
 * Produces one grounded video candidate from story -> article -> grounded script -> media/voice -> render -> vertical MP4,
 * persisting `story.json`, `article.json`, `script.json`, `author-receipt.json`, `quality-report.json`, and `run-usage.json`.
 */
async function produceGroundedCandidateRun({
  story,
  runId,
  cfg,
  ledgerPath,
  isCustomTopic = false,
  newsMcpCalls = 0,
  earlierToday = [], // videos already made in this batch
  d,
}) {
  const runDirectory = d.resolveRunDirectory(root, runId);
  const stageDir = await fs.mkdtemp(path.join(os.tmpdir(), `wiggly-stage-${runId}-`));
  const usage = createRunUsageTracker({ runId, writerAgent: cfg.writerAgent, startedAt: new Date().toISOString() });
  if (newsMcpCalls > 0) usage.recordNewsMcp(newsMcpCalls);

  try {
    const article = isCustomTopic ? null : await d.fetchArticleForTopic(story.topic);
    if (!isCustomTopic) usage.recordArticleFetch(1);
    // Today's earlier videos are not published yet, so they are left out by hand: no two alike on the same day.
    const roomsToday = new Set(earlierToday.map((c) => c.script?.roomId));
    const rooms = (await d.roomChoices({ ledgerPath, runDirectoryOf: (id) => d.resolveRunDirectory(root, id) }))
      .filter((room) => !roomsToday.has(room.id));
    const script = await d.authorShazScript(story.topic, {
      article,
      config: cfg,
      askAgentFn: d.askAgentFn,
      allowUngroundedCustomTopic: isCustomTopic,
      rooms,
      recentScripts: [
        ...earlierToday.map((c) => c.dialogueText).reverse(),
        ...await d.loadRecentScripts({ ledgerPath, runDirectoryOf: (id) => d.resolveRunDirectory(root, id) }),
      ],
    });
    // The writer picks the room that fits the story; without a usable answer, the one unseen for longest.
    const room = rooms.find((r) => r.id === script.roomId) ?? rooms[0] ?? null;
    if (room) script.roomId = room.id;
    else delete script.roomId;
    console.log(`  🛋️ Room: ${room ? `${room.id} (${room.about})` : "the usual living room"}`);
    const dialogueText = d.compileDialogueText(script);
    const receipt = script?.[AUTHOR_RECEIPT_SYMBOL] || {
      schemaVersion: 1,
      agent: cfg.writerAgent,
      writerAgent: cfg.writerAgent,
      finalAttempt: 1,
      maxAttempts: cfg.maxScriptAttempts,
      finalWordCount: countWords(dialogueText),
      authoredAt: new Date().toISOString(),
      durationMs: 0,
      promptSha256: null,
      attempts: [{ attempt: 1, ok: true }],
      errors: [],
    };
    usage.recordAgentWriter({
      calls: Math.max(1, Array.isArray(receipt?.attempts) ? receipt.attempts.length : 1),
      attempts: Math.max(1, Array.isArray(receipt?.attempts) ? receipt.attempts.length : 1),
      agent: receipt?.writerAgent || cfg.writerAgent,
    });

    const storyRecord = {
      schemaVersion: 1,
      eventId: story.topic?.eventId ?? story.topic?.event_id ?? null,
      title: story.topic?.title || script.title,
      link: article?.url ?? story.topic?.link ?? null,
      sourceUrl: script.sourceUrl ?? article?.url ?? story.topic?.link ?? null,
      sources: Array.isArray(story.topic?.sources) ? story.topic.sources : [],
      source: story.source || null,
      pickReason: story.pickReason ?? null,
      // Kept so post-stats.json can tell which kinds of stories get views (run folders are pruned).
      area: story.area ?? story.topic?.area ?? null,
      franchise: story.franchise ?? null,
      conflict: story.conflict ?? null,
      ratings: story.topic?.ratings ?? null,
      score: story.topic?.score ?? null,
      newsrooms: story.topic?.newsrooms ?? null,
      writerAgent: cfg.writerAgent,
      runId,
    };
    const articleRecord = article
      ? {
          url: article.url,
          fetchedAt: article.fetchedAt,
          sha256: article.sha256,
          title: article.title,
          text: article.text,
          imageCandidates: Array.isArray(article.images) ? article.images : [],
        }
      : null;

    await d.writeJson(path.join(stageDir, "story.json"), storyRecord);
    if (articleRecord) {
      await d.writeJson(path.join(stageDir, "article.json"), articleRecord);
    }
    await d.writeJson(path.join(stageDir, "script.json"), script);
    await d.writeJson(path.join(stageDir, "author-receipt.json"), receipt);
    const scriptRoom = getScriptRoom(script);
    if (scriptRoom) {
      await d.writeJson(path.join(stageDir, "script-room.json"), scriptRoom);
    }

    const audioFile = path.join(stageDir, "user-audio.wav");
    // The voice gets exact sounds for hard names and is checked; captions and posts keep the real names.
    const voiced = await d.speakWithNames({
      script,
      dialogueText,
      article,
      outputPath: audioFile,
      config: cfg,
      synthesize: d.synthesizeShazVoice,
      askAgentFn: d.askAgentFn,
    });
    script.nameSounds = voiced.nameSounds;
    await d.writeJson(path.join(stageDir, "script.json"), script);
    usage.recordCartesia({ calls: voiced.calls, characters: voiced.characters });

    const durationSeconds = await measureAudioDurationSeconds(audioFile, {
      dialogueText,
      targetDurationSeconds: script.targetDurationSeconds,
    });
    const downloadedMediaList = await d.sourceStoryMedia({
      topic: story.topic,
      article,
      script,
      durationSeconds,
      stageDir,
    });

    // Layout B story video. The run starts as a talk-to-camera sequence (voice, transcript, lip-sync);
    // the story director then plans the shots and `render-story` makes the vertical video directly.
    const runnerPath = path.join(root, "runner.mjs");
    const inputJsonPath = path.join(stageDir, "input.json");
    await d.writeJson(inputJsonPath, {
      schemaVersion: "shaz-sequence-input-v1",
      title: script.headline || script.title || "Story",
      backgroundId: STORY_LAYOUT.backgroundId,
      sequencePreset: "talk-to-camera",
    });
    try {
      d.execute("node", [runnerPath, "init", `--run=${runId}`, `--input=${inputJsonPath}`, `--audio=${audioFile}`], { cwd: root });
    } catch (err) {
      if (!isJsCodeBug(err) && !(err instanceof RunStopError)) {
        throw new CandidateSkipError(err.message, { stage: "runner-init", cause: err });
      }
      throw err;
    }

    // Write traceability records into runDirectory ONLY after `runner.mjs init` creates it
    await fs.mkdir(runDirectory, { recursive: true });
    if (room) await fs.copyFile(room.file, path.join(runDirectory, STORY_ROOM_FILE));
    await d.writeJson(path.join(runDirectory, "story.json"), storyRecord);
    if (articleRecord) {
      await d.writeJson(path.join(runDirectory, "article.json"), articleRecord);
    }
    await d.writeJson(path.join(runDirectory, "script.json"), script);
    await d.writeJson(path.join(runDirectory, "author-receipt.json"), receipt);
    if (scriptRoom) {
      await d.writeJson(path.join(runDirectory, "script-room.json"), scriptRoom);
    }
    const stageMediaSources = path.join(stageDir, "media-sources.json");
    if (fsSync.existsSync(stageMediaSources)) {
      await fs.copyFile(stageMediaSources, path.join(runDirectory, "media-sources.json"));
    }

    if (downloadedMediaList.length > 0) {
      const runMediaDir = path.join(runDirectory, "media");
      await fs.mkdir(runMediaDir, { recursive: true });
      for (const rel of downloadedMediaList) {
        const src = path.join(stageDir, rel);
        const dst = path.join(runDirectory, rel);
        if (fsSync.existsSync(src) && !fsSync.existsSync(dst)) {
          await fs.copyFile(src, dst);
        }
      }
      await copyOriginalMedia({ stageDir, runDirectory });
    }

    const rawMasterVideo = path.join(runDirectory, STORY_OUTPUT_FILE);
    const transcriptPath = path.join(runDirectory, "transcript.json");
    const verticalVideoPath = path.join(runDirectory, "final-vertical.mp4");

    // Verify authored script aligns with staged Whisper transcript before spending GPU/CPU on render.
    let nameCheck = null;
    try {
      const transcriptData = fsSync.existsSync(transcriptPath)
        ? JSON.parse(await fs.readFile(transcriptPath, "utf8"))
        : null;
      const alignment = d.assertScriptAligned({ script, transcript: transcriptData });
      await d.writeJson(path.join(runDirectory, "script-alignment.json"), {
        schemaVersion: 1,
        coverage: alignment.coverage ?? 1,
        minCoverage: alignment.minCoverage ?? 0.9,
        matchedCount: alignment.matchedCount ?? 0,
        totalCount: alignment.totalCount ?? 0,
        unmatchedWords: alignment.unmatchedWords ?? [],
        segments: alignment.segments ?? [],
      });
      nameCheck = buildNameCheck(script, transcriptData, voiced);
      await d.writeJson(path.join(runDirectory, NAME_CHECK_FILE), { schemaVersion: 1, ...nameCheck });
    } catch (err) {
      if (err instanceof CandidateSkipError || err instanceof RunStopError || isJsCodeBug(err)) {
        throw err;
      }
      throw new CandidateSkipError(
        `Script-to-transcript alignment failed for ${runId}: ${err.message}`,
        { stage: "script-alignment", cause: err },
      );
    }

    let masterVideoSha256;
    let qualityReport;
    let verticalGate;
    let directorAttempts = 0;
    try {
      d.execute("node", [runnerPath, "validate", `--run=${runId}`], { cwd: root });
      const validation = JSON.parse(await fs.readFile(path.join(runDirectory, "validation-receipt.json"), "utf8"));
      if (!(validation.totalFrames > 0)) {
        throw new Error(`validation-receipt.json for ${runId} has no totalFrames`);
      }
      const transcriptData = JSON.parse(await fs.readFile(transcriptPath, "utf8"));
      const directed = await d.planStory({
        runDirectory,
        script,
        story: storyRecord,
        transcript: transcriptData,
        totalFrames: validation.totalFrames,
        config: cfg,
        askAgentFn: d.askAgentFn,
      });
      directorAttempts = directed.attempts.length;

      d.execute("node", [runnerPath, "render-story", `--run=${runId}`], { cwd: root, timeoutMs: STORY_RENDER_TIMEOUT_MS });
      qualityReport = JSON.parse(await fs.readFile(path.join(runDirectory, STORY_REPORT_FILE), "utf8"));
      if (qualityReport.status !== "pass") {
        throw new Error(`${STORY_REPORT_FILE} status is '${qualityReport.status}', expected 'pass'`);
      }
      // The story video is already 1080x1920 with captions: it is the deliverable (no letterbox step).
      await fs.copyFile(rawMasterVideo, verticalVideoPath);
      masterVideoSha256 = await d.sha256(rawMasterVideo);

      verticalGate = await d.validateVerticalDeliverable({
        verticalVideoPath,
        masterVideoPath: rawMasterVideo,
        masterDurationSeconds: durationSeconds,
        sha256Fn: d.sha256,
      });
    } catch (err) {
      if (err instanceof CandidateSkipError || err instanceof RunStopError || isJsCodeBug(err) || err instanceof AgentUnavailableError) {
        throw err;
      }
      throw new CandidateSkipError(err.message, { stage: "render", cause: err });
    }

    usage.recordStoryDirector(directorAttempts);
    usage.recordSerper(await readMediaSourcingUsage(runDirectory));
    await writeRunUsage(runDirectory, usage.snapshot(), { writeJsonFn: d.writeJson });

    return {
      runId,
      runDirectory,
      rawMasterVideo,
      verticalVideoPath,
      masterVideoSha256,
      qualityReport,
      verticalGate,
      script,
      article,
      receipt,
      dialogueText,
      story,
      nameWarnings: formatNameWarnings(nameCheck),
    };
  } finally {
    await fs.rm(stageDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Reads a JSON file from a run folder. Missing: null (or a stop when `required`). Broken JSON: a stop,
 * never a silent null.
 */
export async function readRunJson(file, { required = false } = {}) {
  let raw;
  try {
    raw = await fs.readFile(file, "utf8");
  } catch (err) {
    if (err?.code === "ENOENT" && !required) return null;
    throw new RunStopError(`Cannot read ${file}: ${err.message}`, {
      code: "RUN_FILE_UNREADABLE", stage: "resume-publish", headline: `Missing ${path.basename(file)}`, canAlert: false, cause: err,
    });
  }
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new RunStopError(`${file} is not valid JSON: ${err.message}`, {
      code: "RUN_FILE_CORRUPT", stage: "resume-publish", headline: `Broken ${path.basename(file)}`, canAlert: false, cause: err,
    });
  }
}

/**
 * Names the voice may have said wrong. Never stops the video (owner's call): a failure here is
 * shouted in the log and shown as a warning in the Telegram review message instead.
 */
export function buildNameCheck(script, transcript, { heardFine = [], error = null } = {}) {
  try {
    if (error) throw new Error(error);
    const checked = checkSpokenNames({ script, transcript });
    // Heard with another spelling but judged to sound right (see name-voice.mjs): not a warning.
    const fine = (f) => heardFine.some((h) => h.name === f.name && h.heard === f.heard);
    const result = { ...checked, flagged: checked.flagged.filter((f) => !fine(f)) };
    if (result.flagged.length > 0) {
      console.warn(`  ⚠️ NAME CHECK: ${formatNameWarnings(result).join(" | ")}`);
    }
    return result;
  } catch (err) {
    console.error(`\n❌ NAME CHECK FAILED (the video still gets made; the review message will say so): ${err.stack || err.message}\n`);
    return { checked: [], flagged: [], error: err.message };
  }
}

async function notifyFatalStudioAlert(sendTelegramMessageFn, headline, err, env = process.env) {
  let text;
  try {
    const safeMsg = redactSecrets(err?.message || String(err));
    text = `🚨 <b>Shaz Daily Studio stopped: ${escapeTelegramHtml(headline)}</b>\n\n<pre>${escapeTelegramHtml(safeMsg.slice(0, 2800))}</pre>`;
  } catch (buildErr) {
    shoutFailure("Building the studio-stopped alert", buildErr);
    text = "🚨 <b>Shaz Daily Studio stopped</b> (see the run log)";
  }
  // If Telegram is down too, the alert is saved and sent first thing next run.
  await sendNotice(sendTelegramMessageFn, { text }, { what: `Studio stopped: ${headline}`, env });
}

export function getPendingBatchPath(env = process.env) {
  return path.join(getDefaultStudioHome(env), "pending-batch.json");
}

function serializeCandidateForPendingBatch(c) {
  return {
    candidateNumber: c.candidateNumber,
    runId: c.runId,
    runDirectory: c.runDirectory,
    rawMasterVideo: c.rawMasterVideo,
    verticalVideoPath: c.verticalVideoPath,
    masterVideoSha256: c.masterVideoSha256 ?? null,
    qualityReport: c.qualityReport ?? null,
    verticalGate: c.verticalGate ?? null,
    script: c.script,
    dialogueText: c.dialogueText,
    story: c.story,
    approval: c.approval,
  };
}

const centralTime = (iso) => new Date(iso).toLocaleTimeString("en-US", { timeZone: "America/Chicago", hour: "numeric", minute: "2-digit" });

function formatChannelReceiptSummary(postResult) {
  const states = postResult?.channelStates;
  if (states && typeof states === "object") {
    const parts = [];
    for (const [key, entry] of Object.entries(states)) {
      const label = escapeTelegramHtml(
        key === "instagram" ? "Instagram" : key === "youtube" ? "YouTube" : key === "tiktok" ? "TikTok" : key,
      );
      if (entry?.status === "posted") parts.push(entry.dueAt ? `${label} 🗓️ ${centralTime(entry.dueAt)}` : `${label} ✓`);
      else if (entry?.status === "failed") parts.push(`${label} ❌`);
      else if (entry?.status === "unknown") parts.push(`${label} ❓`);
    }
    if (parts.length > 0) return parts.join(" · ");
  }
  const entries = Object.entries(postResult?.channels || {});
  if (entries.length === 0) return "none";
  return entries
    .map(([key, entry]) => {
      const raw = entry?.service || key;
      const label = raw === "instagram" ? "Instagram" : raw === "youtube" ? "YouTube" : raw === "tiktok" ? "TikTok" : raw;
      return `${escapeTelegramHtml(label)} ✓`;
    })
    .join(" · ");
}

async function publishWithCheckpointsAndLedger({
  runId,
  runDirectory,
  title,
  dialogueText,
  tags,
  story,
  media,
  publishState = null,
  retryUnknownWhenMissing = false,
  pickedMessageId = null,
  pickedChatId = null,
  noTelegram = false,
  ledgerPath,
  env = process.env,
  deps,
}) {
  const publishStatePath = path.join(runDirectory, "publish-state.json");
  const mediaReceiptPath = path.join(runDirectory, "publish-media.json");
  let ledgerChannelsSignature = "";

  const baseState = {
    schemaVersion: 1,
    ...(publishState || {}),
    runId,
    title,
    story,
    videoUrl: media.url,
    storageId: media.storageId || publishState?.storageId || null,
    channels: { ...(publishState?.channels || {}) },
    updatedAt: new Date().toISOString(),
  };

  const buildPostedMap = (channelsObj = {}) =>
    Object.fromEntries(
      Object.entries(channelsObj)
        .filter(([, entry]) => entry?.status === "posted" && entry?.postId)
        .map(([k, entry]) => [
          k,
          {
            success: true,
            service: k,
            channelId: entry.channelId,
            postId: entry.postId,
            status: entry.bufferStatus || entry.status,
          },
        ]),
    );

  const syncCheckpointAndLedger = async (snapshot) => {
    const merged = {
      ...baseState,
      ...snapshot,
      runId,
      title,
      story,
      storageId: media.storageId || baseState.storageId || null,
    };
    await deps.writeJson(publishStatePath, merged);

    const posted = buildPostedMap(merged.channels);
    if (Object.keys(posted).length > 0) {
      const sig = Object.entries(posted)
        .map(([k, v]) => `${k}:${v.postId}`)
        .sort()
        .join("|");
      if (sig !== ledgerChannelsSignature) {
        ledgerChannelsSignature = sig;
        await deps.recordTopic(story?.topic || { title }, {
          runId,
          channels: posted,
          ledgerPath,
          env,
        });
      }
    }
    return merged;
  };

  await deps.writeJson(publishStatePath, baseState);

  const postResult = await deps.publishVideoToAllChannels({
    videoUrl: media.url,
    title,
    caption: dialogueText,
    tags: tags || null,
    mode: "shareNow",
    spaceOutYouTube: true,
    checkpoint: baseState,
    retryUnknownWhenMissing,
    onCheckpoint: syncCheckpointAndLedger,
  });

  const bufferCreates = Number.isFinite(postResult?.telemetry?.creates)
    ? postResult.telemetry.creates
    : Object.keys(postResult?.channels || {}).length +
      (postResult?.failed?.length || 0) +
      (postResult?.unknown?.length || 0);
  const bufferStatusesFromPublish = Number.isFinite(postResult?.telemetry?.statuses)
    ? postResult.telemetry.statuses
    : 0;
  if (bufferCreates > 0 || bufferStatusesFromPublish > 0) {
    await updateRunUsage(
      runDirectory,
      (p) => {
        p.buffer.creates += bufferCreates;
        p.buffer.statuses += bufferStatusesFromPublish;
      },
      { writeJsonFn: deps.writeJson },
    ).catch(shoutOnFail("Recording API usage in run-usage.json"));
  }

  const finalChannelStates =
    postResult.channelStates ||
    Object.fromEntries(
      Object.entries(postResult.channels || {}).map(([k, v]) => [k, { status: "posted", ...v }]),
    );
  const finalState = await syncCheckpointAndLedger({
    ...baseState,
    channels: finalChannelStates,
    pending: postResult.pending || [],
  });

  // Fallback for mocked `publishVideoToAllChannels` returning custom channels without `channelStates`
  if (Object.keys(postResult.channels || {}).length > 0 && !ledgerChannelsSignature) {
    ledgerChannelsSignature = Object.entries(postResult.channels)
      .map(([k, v]) => `${k}:${v?.postId || ""}`)
      .sort()
      .join("|");
    await deps.recordTopic(story?.topic || { title }, {
      runId,
      channels: postResult.channels,
      ledgerPath,
      env,
    });
  }

  const failedList = postResult.failed || [];
  const unknownList = postResult.unknown || [];
  const hasIncomplete = failedList.length > 0 || unknownList.length > 0 || postResult.success === false;

  if (hasIncomplete) {
    const summaryHtml = formatChannelReceiptSummary({ ...postResult, channelStates: finalState.channels });
    await deps.writeJson(mediaReceiptPath, {
      ...media,
      cleanupStatus: "retained-for-resume",
      reason: "incomplete-channel-publish",
      failedChannels: failedList.map((f) => ({ service: f.service, error: f.lastError })),
      unknownChannels: unknownList.map((u) => ({ service: u.service, error: u.lastError })),
    }).catch(shoutOnFail(
      "Saving publish-media.json (the hosted video link for --resume-publish)",
      "Resume will re-upload the video instead of reusing it. Check the disk is not full.",
    ));

    if (!noTelegram) {
      if (pickedMessageId) {
        await sendNotice((a) => deps.editTelegramMessageCaption(a), {
          chatId: pickedChatId,
          messageId: pickedMessageId,
          caption:
            `⚠️ <b>Partial/Failed Publish:</b> ${summaryHtml}\n\n` +
            `<b>Title:</b> ${escapeTelegramHtml(title)}\n` +
            `Resume: <code>--resume-publish=${escapeTelegramHtml(runId)}</code>`,
        }, { what: "Partial/Failed Publish", env });
      }

      const detailLines = [
        ...failedList.map((f) => `• <b>${escapeTelegramHtml(f.service)}</b> failed: ${escapeTelegramHtml(f.lastError || "error")}`),
        ...unknownList.map((u) => `• <b>${escapeTelegramHtml(u.service)}</b> timed out (unknown state — will verify before retry)`),
      ].join("\n");

      await sendNotice((a) => deps.sendTelegramMessage(a), {
        text:
          `⚠️ <b>Buffer Publish Incomplete</b> (${summaryHtml})\n\n` +
          `<b>Title:</b> ${escapeTelegramHtml(title)}\n` +
          `${detailLines}\n\n` +
          `Convex video preserved. Resume safely (posted channels are skipped):\n` +
          `<code>node ops/shaz-daily-studio/studio-daily.mjs --resume-publish=${escapeTelegramHtml(runId)}</code>`,
      }, { what: "Buffer Publish Incomplete", env });
    }

    throw new RunStopError(
      `Buffer publish incomplete for ${runId} (${failedList.length} failed, ${unknownList.length} unknown). Re-run with --resume-publish=${runId}.`,
      {
        code: "PUBLISH_CHANNEL_INCOMPLETE",
        stage: "publish",
        headline: "Buffer Publish Incomplete",
        canAlert: false,
      },
    );
  }

  const cleanup = await deleteMediaAfterBufferSent({
    postResult,
    storageId: media.storageId,
    deps,
  });
  if ((cleanup?.bufferStatusCalls || 0) > 0 || (cleanup?.convexDeletes || 0) > 0) {
    await updateRunUsage(
      runDirectory,
      (p) => {
        p.buffer.statuses += cleanup.bufferStatusCalls || 0;
        p.convex.deletes += cleanup.convexDeletes || 0;
      },
      { writeJsonFn: deps.writeJson },
    ).catch(shoutOnFail("Recording API usage in run-usage.json"));
  }
  await deps.writeJson(mediaReceiptPath, { ...media, ...cleanup });

  return { postResult, cleanup, publishStatePath, state: finalState };
}

/** Top-ranked candidate (story picker order) that Shaz didn't pass on, or null. */
export function pickTopUnrejectedCandidate(candidates, rejectedRunIds = []) {
  const rejected = new Set(rejectedRunIds || []);
  return (candidates || []).find((c) => !rejected.has(c.runId)) || null;
}

async function completeBatchDecisionAndPublish({
  decision,
  candidates,
  skips = [],
  pendingBatchPath,
  ledgerPath,
  env,
  noTelegram = false,
  routineNotices = true, // false: Telegram only hears about problems
  noPickAction = "skip",
  d,
}) {
  if (pendingBatchPath) {
    await fs.unlink(pendingBatchPath).catch((err) => {
      if (err?.code !== "ENOENT") shoutFailure(`Deleting ${pendingBatchPath}`, err, "Delete it by hand, or the next run may re-open this finished batch.");
    });
  }

  // No pick by 8pm: post the top-ranked video Shaz didn't pass on, and mark it as an auto pick
  // ("deadline-auto-pick") so Shaz's real picks and the studio's own picks stay apart in the data.
  if (decision?.status === "no-pick" && noPickAction === "post-top") {
    const autoPick = pickTopUnrejectedCandidate(candidates, decision.rejectedRunIds);
    if (autoPick) {
      console.log(`  ⏱️ 8:00 PM Central deadline passed without a pick. Auto-posting the top video: #${autoPick.candidateNumber} ("${autoPick.script?.title}").`);
      if (!noTelegram) {
        await sendNotice((a) => d.sendTelegramMessage(a), {
          text:
            `⏱️ <b>No pick by 8:00 PM</b> — auto-posting the top video:\n` +
            `#${autoPick.candidateNumber} <b>${escapeTelegramHtml(autoPick.script?.title || "")}</b>`,
        }, { what: "No pick by 8:00 PM", env });
      }
      decision = {
        status: "approved",
        mode: "deadline-auto-pick",
        runId: autoPick.runId,
        messageId: autoPick.approval?.messageId ?? null,
        chatId: autoPick.approval?.chatId ?? null,
        telegramUserId: null,
        pickedAt: new Date().toISOString(),
      };
    }
  }

  if (decision?.status === "no-pick") {
    console.log("  ⏱️ 8:00 PM Central deadline passed without a pick. Nothing was posted.");
    if (!noTelegram) {
      await sendNotice((a) => d.sendTelegramMessage(a), {
        text: "⏱️ <b>No pick today</b> (8:00 PM Central deadline passed). Nothing was posted.",
      }, { what: "No pick today", env });
    }
    return { status: "no-pick", candidates, skips, decision };
  }

  if (decision?.status === "all-passed") {
    console.log("  🚫 Operator passed all candidates. Nothing will be posted today.");
    if (!noTelegram) {
      await sendNotice((a) => d.sendTelegramMessage(a), {
        text: "🚫 <b>All passed today</b> — nothing will be posted.",
      }, { what: "All passed today", env });
    }
    return { status: "all-passed", candidates, skips, decision };
  }

  const winner = candidates.find((c) => c.runId === decision?.runId) || candidates[0];
  console.log(`\n🏆 WINNER SELECTED: Candidate #${winner.candidateNumber} ("${winner.script.title}") [${winner.runId}]`);

  console.log("\n✍️  Recording Studio Delivery & Publishing Winner Deliverables...");
  const { postResult } = await finalizeUploadPublishAndCleanup({
    runId: winner.runId,
    runDirectory: winner.runDirectory,
    rawMasterVideo: winner.rawMasterVideo,
    verticalVideoPath: winner.verticalVideoPath,
    masterVideoSha256: winner.masterVideoSha256 ?? null,
    qualityReport: winner.qualityReport ?? null,
    verticalGate: winner.verticalGate ?? null,
    title: winner.script.title,
    dialogueText: buildPostCaption(winner.script, winner.dialogueText),
    tags: winner.script.hashtags || null,
    story: winner.story,
    mode: decision?.mode || "telegram-pick",
    pick: {
      telegramUserId: decision?.telegramUserId ?? null,
      chatId: decision?.chatId ?? winner.approval?.chatId ?? null,
      messageId: decision?.messageId ?? winner.approval?.messageId ?? null,
      pickedAt: decision?.pickedAt ?? new Date().toISOString(),
    },
    pickedMessageId: decision?.messageId || winner.approval?.messageId || null,
    pickedChatId: decision?.chatId || winner.approval?.chatId || null,
    noTelegram,
    ledgerPath,
    env,
    deps: d,
  });

  const publishedChannels = Object.keys(postResult.channels).join(", ");
  console.log(`  ✅ Handed to Buffer for: ${publishedChannels}`);
  if (postResult.pending.length > 0) {
    console.log(`  ℹ️ Pending channels: ${postResult.pending.map((p) => p.service).join(", ")}`);
  }
  console.log(`  Logged winner to published-topics.json`);

  const summaryHtml = formatChannelReceiptSummary(postResult);
  const pendingNote = postResult.pending?.length > 0
    ? `\n<i>Not connected in Buffer: ${escapeTelegramHtml(postResult.pending.map((p) => p.service).join(", "))}</i>`
    : "";
  if (!noTelegram && routineNotices && (decision?.messageId || winner.approval?.messageId)) {
    await sendNotice((a) => d.editTelegramMessageCaption(a), {
      chatId: winner.approval?.chatId,
      messageId: decision?.messageId || winner.approval?.messageId,
      caption:
        `✅ <b>Posted:</b> ${summaryHtml}\n\n` +
        `<b>Title:</b> ${escapeTelegramHtml(winner.script.title)}\n` +
        `Run ID: <code>${escapeTelegramHtml(winner.runId)}</code>`,
    }, { what: "Posted", env });
  }

  if (!noTelegram && routineNotices) {
    await sendNotice((a) => d.sendTelegramMessage(a), {
      text:
        `🎉 <b>DAILY POST LIVE!</b>${decision?.mode === "deadline-auto-pick" ? " (auto-picked: no pick by 8pm)" : decision?.mode === "ai-pick" ? " (AI pick)" : ""}\n\n` +
        `Candidate #${winner.candidateNumber} (<b>${escapeTelegramHtml(winner.script.title)}</b>) posted: ${summaryHtml}` +
        `${pendingNote}\n\n` +
        `Run ID: <code>${escapeTelegramHtml(winner.runId)}</code>`,
    }, { what: "DAILY POST LIVE!", env });
  }

  console.log("\n================================================================================");
  console.log("🎉 DAILY BATCH FINISHED SUCCESSFULLY!");
  console.log("================================================================================\n");

  return {
    status: "published",
    winnerRunId: winner.runId,
    winnerTitle: winner.script.title,
    postResult,
  };
}

/**
 * Posts the day's other videos, spread over the afternoon: always to Instagram and TikTok, and to YouTube for as many
 * as Buffer allows a day there (1 on its free plan, so only the top video; 3 on a paid plan, so all of them).
 * A video that fails is reported and does not hold back the next one.
 */
async function publishOtherVideos({ others, mode, noTelegram, ledgerPath, env, d }) {
  const posted = [];
  const youtubeSlots = await d.youtubePostsPerDay({}).catch((err) => {
    shoutFailure("Asking Buffer how many YouTube posts it allows", err, "Today's other videos go to Instagram and TikTok only. Check https://publish.buffer.com.");
    return 1;
  });
  for (const [index, video] of others.entries()) {
    const postAt = extraVideoSlot(index);
    const onYouTube = index + 1 < youtubeSlots;
    console.log(`\n➕ Also posting #${video.candidateNumber} ("${video.script.title}") to Instagram${onYouTube ? ", YouTube" : ""} and TikTok at ${centralTime(postAt.toISOString())}`);
    try {
      await finalizeUploadPublishAndCleanup({
        runId: video.runId,
        runDirectory: video.runDirectory,
        rawMasterVideo: video.rawMasterVideo,
        verticalVideoPath: video.verticalVideoPath,
        masterVideoSha256: video.masterVideoSha256 ?? null,
        qualityReport: video.qualityReport ?? null,
        verticalGate: video.verticalGate ?? null,
        title: video.script.title,
        dialogueText: buildPostCaption(video.script, video.dialogueText),
        tags: video.script.hashtags || null,
        story: video.story,
        mode,
        publishState: {
          postAt: postAt.toISOString(),
          channels: onYouTube ? {} : { youtube: { service: "youtube", status: "skipped" } },
        },
        noTelegram,
        ledgerPath,
        env,
        deps: d,
      });
      posted.push(video.runId);
    } catch (err) {
      const { canAlert, headline, error } = classifyRunError(err);
      shoutFailure(`Posting "${video.script.title}"`, error, `Retry: node ops/shaz-daily-studio/studio-daily.mjs --resume-publish=${video.runId}`);
      // A half-failed post has already sent its own message.
      if (canAlert && !noTelegram) await notifyFatalStudioAlert(d.sendTelegramMessage, headline, error, env);
    }
  }
  return posted;
}

/**
 * Waits for Buffer posts to finish fetching and reach `"sent"`, then deletes the temporary Convex blob.
 * Falls back safely to the 7-day Convex TTL failsafe if Buffer errors or remains `"sending"`.
 */
async function deleteMediaAfterBufferSent({ postResult, storageId, deps }) {
  const postIds = Object.values(postResult?.channels || {})
    .map((entry) => entry?.postId)
    .filter(Boolean);

  if (postIds.length === 0 || !storageId) {
    return { cleanupStatus: "deferred-to-7d-ttl", reason: "no-post-ids", bufferStatusCalls: 0, convexDeletes: 0 };
  }

  let bufferStatusCalls = 0;
  for (let attempt = 0; attempt < deps.bufferPollMaxAttempts; attempt += 1) {
    if (attempt > 0 && deps.bufferPollIntervalMs > 0) {
      await deps.sleepFn(deps.bufferPollIntervalMs);
    }

    try {
      bufferStatusCalls += 1;
      const statusResult = await deps.getBufferPostsStatus({ postIds });
      if (statusResult?.allSent) {
        await deps.deletePublishVideo(storageId);
        console.log(`  🗑️ Deleted temporary Convex media (${storageId}) after Buffer confirmed 'sent'.`);
        return {
          cleanupStatus: "deleted-after-sent",
          cleanedUpAt: new Date().toISOString(),
          bufferStatusCalls,
          convexDeletes: 1,
        };
      }
      if (statusResult?.hasError) {
        const refused = (statusResult.posts || []).filter((p) => p.status === "error").map((p) => {
          const service = Object.values(postResult.channels).find((entry) => entry?.postId === p.id)?.service ?? p.id;
          return `${service}: ${p.error || "no reason given"}`;
        });
        console.error(`  ❌ NOT PUBLISHED on ${refused.join(" | ") || "one channel"}\n     The alarm job (9:30, 12:30) sends this to Telegram with the fix. Convex media kept for 7 days.`);
        return { cleanupStatus: "deferred-to-7d-ttl", reason: "buffer-post-error", bufferStatusCalls, convexDeletes: 0 };
      }
      if (statusResult?.allSentOrScheduled) {
        console.log("  🗓️ The rest is scheduled in Buffer; leaving Convex media for 7-day auto-expiry.");
        return { cleanupStatus: "deferred-to-7d-ttl", reason: "scheduled-post", bufferStatusCalls, convexDeletes: 0 };
      }
    } catch (err) {
      console.warn(redactSecrets(`  ⚠️ Buffer status/cleanup check failed: ${err.message}; leaving for 7-day TTL.`));
      return { cleanupStatus: "deferred-to-7d-ttl", reason: "cleanup-check-error", bufferStatusCalls, convexDeletes: 0 };
    }
  }

  console.warn("  ⏳ Buffer posts still sending after poll window; leaving Convex media for 7-day auto-expiry.");
  return { cleanupStatus: "deferred-to-7d-ttl", reason: "poll-timeout", bufferStatusCalls, convexDeletes: 0 };
}

/**
 * Shared post-pick flow: verify master/vertical checksums -> Convex upload -> verify upload -> studio-delivery.json -> Buffer -> delete on sent.
 */
async function finalizeUploadPublishAndCleanup({
  runId,
  runDirectory,
  rawMasterVideo,
  verticalVideoPath,
  masterVideoSha256 = null,
  qualityReport = null,
  verticalGate = null,
  title,
  dialogueText,
  tags,
  story,
  mode = "telegram-pick",
  pick = null,
  pickedMessageId = null,
  pickedChatId = null,
  publishState = null, // e.g. { postAt, channels: { youtube: { status: "skipped" } } }
  noTelegram = false,
  ledgerPath,
  env = process.env,
  deps,
}) {
  const masterSha = masterVideoSha256 || (await deps.sha256(rawMasterVideo));
  let resolvedQuality = qualityReport;
  if (!resolvedQuality) {
    try {
      resolvedQuality = JSON.parse(await fs.readFile(path.join(runDirectory, "quality-report.json"), "utf8"));
    } catch (err) {
      shoutFailure(
        "Reading quality-report.json for the delivery record",
        err,
        "The video already passed its quality check at render time; only the delivery record is missing it.",
      );
      resolvedQuality = null;
    }
  }

  const resolvedVerticalGate = verticalGate || (await deps.validateVerticalDeliverable({
    verticalVideoPath,
    masterVideoPath: rawMasterVideo,
    sha256Fn: deps.sha256,
  }));
  const currentVerticalSha = await deps.sha256(verticalVideoPath);
  if (currentVerticalSha !== resolvedVerticalGate.sha256) {
    throw new RunStopError(
      `Vertical video on disk (${currentVerticalSha}) changed since Telegram approval (${resolvedVerticalGate.sha256}).`,
      {
        code: "MEDIA_CHECKSUM_MISMATCH",
        stage: "publish",
        headline: "Vertical Video Checksum Mismatch",
      },
    );
  }

  console.log("\n☁️ Uploading finalized vertical MP4 to Convex temporary host...");
  const media = await deps.uploadPublishVideo(verticalVideoPath);
  verifyUploadedMediaChecksum({
    uploadedSha256: media.sha256,
    expectedSha256: resolvedVerticalGate.sha256,
  });
  await updateRunUsage(
    runDirectory,
    (p) => {
      p.convex.uploads += 1;
    },
    { writeJsonFn: deps.writeJson },
  ).catch(shoutOnFail("Recording API usage in run-usage.json"));

  const deliveryRecord = buildStudioDeliveryRecord({
    mode,
    pick: {
      telegramUserId: pick?.telegramUserId ?? null,
      chatId: pick?.chatId ?? pickedChatId ?? null,
      messageId: pick?.messageId ?? pickedMessageId ?? null,
      pickedAt: pick?.pickedAt ?? new Date().toISOString(),
    },
    masterVideoPath: rawMasterVideo,
    masterVideoSha256: masterSha,
    verticalGate: resolvedVerticalGate,
    qualityReport: resolvedQuality,
    publishedMediaSha256: media.sha256,
  });
  await deps.writeJson(path.join(runDirectory, "studio-delivery.json"), deliveryRecord);

  const mediaReceiptPath = path.join(runDirectory, "publish-media.json");
  const mediaReceipt = {
    url: media.url,
    storageId: media.storageId,
    sha256: media.sha256,
    bytes: media.bytes,
    uploadedAt: new Date().toISOString(),
  };
  await deps.writeJson(mediaReceiptPath, mediaReceipt);

  console.log("\n🚀 Broadcasting Video to Social Channels via Buffer API...");
  const { postResult, cleanup, publishStatePath } = await publishWithCheckpointsAndLedger({
    runId,
    runDirectory,
    title,
    dialogueText,
    tags,
    story,
    media: mediaReceipt,
    publishState,
    pickedMessageId,
    pickedChatId,
    noTelegram,
    ledgerPath,
    env,
    deps,
  });

  return { media, postResult, cleanup, publishStatePath };
}

/**
 * Runs the full daily studio pipeline end-to-end.
 */
export async function runDailyStudio({
  dryRun = false,
  autoApprove = false,
  noTelegram = false,
  customTopic = null,
  ledgerPath,
  env = process.env,
  deps = {},
} = {}) {
  const d = resolveStudioDeps(deps);
  console.log("\n================================================================================");
  console.log("🎬 WIGGLY SHAZ DAILY CONTENT STUDIO (AUTONOMOUS RUN)");
  console.log("================================================================================\n");

  const runId = `daily-${new Date().toISOString().slice(0, 10)}-${Date.now().toString(36)}`;
  let lock = null;

  try {
    if (noTelegram && !dryRun && !autoApprove) {
      throw new RunStopError("--no-telegram can only be combined with --dry-run or --auto-approve.", {
        code: "INVALID_CLI_FLAGS",
        stage: "preflight",
        headline: "Invalid CLI Flags",
        canAlert: false,
      });
    }
    const cfg = await d.loadStudioConfig();
    lock = await d.acquireStudioLock({ env, mode: "single" });
    await d.assertFreeDiskSpace({ minFreeDiskMb: cfg.minFreeDiskMb, env, statfsFn: d.statfsFn });
    if (!noTelegram && !dryRun && !autoApprove) {
      d.getTelegramCredentials?.({ requireOperator: true, env });
    }
    const baselineUpdateId = (!noTelegram && !dryRun && !autoApprove)
      ? await d.flushTelegramBacklog({ env })
      : 0;

    console.log("📡 STEP 1: Scouting Breaking Topics & Content Ledger...");
    const isCustomTopic = Boolean(customTopic);
    let candidatePool;
    if (isCustomTopic) {
      candidatePool = [{ topic: { title: customTopic, snippet: customTopic }, source: "manual-override" }];
    } else if (deps.findNextStory && !deps.findTopStories) {
      const note = await readPerformanceNote(d, { env });
      const next = await d.findNextStory({ ledgerPath, env, performanceNote: note.promptText });
      candidatePool = next ? [next] : [];
    } else {
      const note = await readPerformanceNote(d, { env });
      candidatePool = await d.findTopStories({ count: 3, ledgerPath, env, config: cfg, performanceNote: note.promptText });
    }

    if (candidatePool.length === 0) {
      throw new RunStopError("No fresh stories available from NewsMCP today.", {
        code: "NO_FRESH_STORIES",
        headline: "No Fresh Stories Today",
      });
    }

    let produced = null;
    const skips = [];
    for (const story of candidatePool) {
      console.log(`  Selected Story: "${story.topic.title}" (${story.source})`);
      try {
        produced = await produceGroundedCandidateRun({
          ledgerPath,
          story,
          runId,
          cfg,
          isCustomTopic,
          d,
        });
        break;
      } catch (err) {
        const classified = classifyRunError(err);
        if (classified.kind === "skip") {
          skips.push({ title: story.topic.title, stage: classified.stage, reason: classified.error.message });
          console.warn(`  ⏭️ Skipping "${story.topic.title}" [${classified.stage}]: ${classified.error.message}`);
          continue;
        }
        throw classified.error;
      }
    }

    if (!produced) {
      const skipDetail = skips.map((s) => `• ${s.title} (${s.stage}): ${s.reason}`).join("\n");
      throw new RunStopError(`No usable candidate stories succeeded (${skips.length} skipped).\n${skipDetail}`, {
        code: "ALL_CANDIDATES_SKIPPED",
        headline: "All Candidates Skipped",
      });
    }

    const {
      runDirectory,
      rawMasterVideo,
      verticalVideoPath,
      masterVideoSha256,
      qualityReport,
      verticalGate,
      script,
      dialogueText,
      story,
    } = produced;
    console.log(`  Vertical video ready: ${verticalVideoPath}`);

    let approval = null;
    if (!noTelegram) {
      console.log("\n📱 STEP 6: Dispatching Preview to Telegram...");
      approval = await d.sendApprovalVideo({
        videoPath: verticalVideoPath,
        title: script.title,
        runId,
        captionText: dialogueText,
        warnings: produced.nameWarnings,
        dryRun,
      });
      await sendRunnerUpFeedback({ d, script, runId, dryRun });
      await updateRunUsage(
        runDirectory,
        (p) => {
          p.telegram.calls += 1;
        },
        { writeJsonFn: d.writeJson },
      ).catch(shoutOnFail("Recording API usage in run-usage.json"));
      console.log(`  Preview sent to Telegram Chat ${approval.chatId}`);
    }

    if (dryRun) {
      console.log("\n[DRY RUN COMPLETE] Staged run assets preserved at:", runDirectory);
      return { status: "dry-run-success", runDirectory, verticalVideoPath };
    }

    await d.recordShown(story.topic, { ledgerPath, env });

    let decision = "approved";
    let decisionMeta = null;
    if (!autoApprove) {
      console.log("  Waiting for operator approval on Telegram...");
      const polled = await d.pollApprovalDecision({
        runId,
        initialUpdateId: baselineUpdateId,
        env,
        onScriptFeedback: makeScriptFeedbackHandler({ d, env, runs: [{ runId, runDirectory, title: script.title }] }),
        onDecision: (meta) => {
          decisionMeta = meta;
        },
      });
      if (polled && typeof polled === "object") {
        decision = polled.status;
        decisionMeta = polled;
      } else {
        decision = polled;
      }
    }

    if (decision === "no-pick") {
      console.log("  ⏱️ 8:00 PM Central deadline passed without a pick. Publication aborted.");
      if (!noTelegram) {
        await sendNotice((a) => d.sendTelegramMessage(a), {
          text: "⏱️ <b>No pick today</b> (8:00 PM Central deadline passed). Nothing was posted.",
        }, { what: "No pick today", env });
      }
      await d.pruneOldRuns({ retentionDays: cfg.retentionDays }).catch(shoutOnFail("Deleting old runs (disk will fill up)"));
      return { status: "no-pick", runDirectory };
    }

    if (decision !== "approved") {
      console.log("  ❌ Video passed by operator. Publication aborted.");
      if (!noTelegram) {
        await sendNotice((a) => d.sendTelegramMessage(a), {
          text: "🚫 <b>Passed today</b> — nothing will be posted.",
        }, { what: "Passed today", env });
      }
      await d.pruneOldRuns({ retentionDays: cfg.retentionDays }).catch(shoutOnFail("Deleting old runs (disk will fill up)"));
      return { status: "rejected", runDirectory };
    }

    console.log("\n✍️  STEP 7: Recording Studio Delivery & Publishing Deliverables...");
    const { postResult } = await finalizeUploadPublishAndCleanup({
      runId,
      runDirectory,
      rawMasterVideo,
      verticalVideoPath,
      masterVideoSha256,
      qualityReport,
      verticalGate,
      title: script.title,
      dialogueText: buildPostCaption(script, dialogueText),
      tags: script.hashtags || null,
      story,
      mode: autoApprove ? "auto-approve" : "telegram-pick",
      pick: {
        telegramUserId: decisionMeta?.telegramUserId ?? null,
        chatId: decisionMeta?.chatId ?? approval?.chatId ?? null,
        messageId: decisionMeta?.messageId ?? approval?.messageId ?? null,
        pickedAt: decisionMeta?.pickedAt ?? new Date().toISOString(),
      },
      pickedMessageId: decisionMeta?.messageId ?? approval?.messageId ?? null,
      pickedChatId: decisionMeta?.chatId ?? approval?.chatId ?? null,
      noTelegram,
      ledgerPath,
      env,
      deps: d,
    });
    const publishedChannels = Object.keys(postResult.channels).join(", ");
    console.log(`  ✅ Handed to Buffer for: ${publishedChannels}`);
    if (postResult.pending.length > 0) {
      console.log(`  ℹ️ Pending channels: ${postResult.pending.map((p) => p.service).join(", ")}`);
    }
    console.log(`  Logged to published-topics.json`);
    await d.pruneOldRuns({ retentionDays: cfg.retentionDays }).catch(shoutOnFail("Deleting old runs (disk will fill up)"));

    console.log("\n================================================================================");
    console.log("🎉 DAILY STUDIO RUN FINISHED SUCCESSFULLY!");
    console.log("================================================================================\n");

    return {
      status: "published",
      runId,
      postResult,
      verticalVideoPath,
    };
  } catch (err) {
    const classified = classifyRunError(err);
    if (classified.canAlert) {
      await notifyFatalStudioAlert(d.sendTelegramMessage, classified.headline, classified.error, env);
    }
    throw classified.error;
  } finally {
    await lock?.release().catch(() => {});
  }
}

/**
 * Runs a daily batch of N candidate videos, dispatches each to Telegram,
 * waits for the operator to select their favorite, and posts the winner across
 * all studio channels (Instagram Reels, YouTube Shorts, and TikTok).
 *
 * @param {Object} options
 * @param {number} [options.count=3] - Number of candidate videos to generate
 * @param {boolean} [options.dryRun=false]
 * @param {boolean} [options.autoApprove=false]
 * @param {Array} [options.customTopics=null]
 */
/**
 * Audience data loop: before making today's videos, pull how every past video
 * is doing (views, watch time, likes per channel) into post-stats.json.
 *
 * A failure here is shouted with fix steps, but today's videos still get made:
 * the stats are a record for learning, not part of the video. Nothing fake or
 * partial is ever written; the old post-stats.json stays as it was.
 */
export async function refreshAudienceStats(d) {
  try {
    const result = await d.refreshPostStats();
    if (!result) return { status: "skipped" };
    console.log("📊 Audience stats refreshed (" + getDefaultPostStatsPath() + "):");
    console.log(formatScoreboard(result.stats));
    return { status: "ok", videos: result.stats.videos.length };
  } catch (err) {
    console.error(redactSecrets(
      "\n================================================================================\n" +
      "❌ AUDIENCE STATS FAILED: could not read post numbers from Buffer\n" +
      "================================================================================\n" +
      `${err.message}\n\n` +
      "Today's videos will still be made, but yesterday's views were NOT recorded.\n" +
      "Baby steps to fix:\n" +
      "1. Open https://publish.buffer.com and check you are signed in and your plan is active.\n" +
      "2. Under Channels, check TikTok, Instagram and YouTube are all connected (reconnect any that show a warning).\n" +
      "3. If the error says the key is missing or not authorized: open secrets.env at the repo root and check the BUFFER_API_KEY line\n" +
      "   (new key: https://developers.buffer.com/ → Public API Access Token).\n" +
      "4. Retry by hand: node ops/shaz-daily-studio/post-stats.mjs\n" +
      "================================================================================\n",
    ));
    return { status: "failed", error: err.message };
  }
}

/**
 * "What worked lately" for the story picker, from post-stats.json.
 * Missing, broken or stale numbers are shouted with fix steps (Rule 12) and the picker
 * is told plainly "no view numbers today". No number is ever made up.
 */
export async function readPerformanceNote(d, { env = process.env } = {}) {
  try {
    const note = await d.loadPerformanceNote({ env });
    console.log("\n📊 What worked lately (sent to the story picker):\n" + note.promptText + "\n");
    return note;
  } catch (err) {
    if (!(err instanceof PerformanceStatsError)) throw err;
    console.error(redactSecrets(
      "\n================================================================================\n" +
      "❌ NO VIEW NUMBERS FOR THE STORY PICKER TODAY\n" +
      "================================================================================\n" +
      `${err.message}\n\n` +
      "Today's stories will be picked on the news alone; the picker is told there are no numbers.\n" +
      "Baby steps to fix:\n" +
      "1. Run by hand: node ops/shaz-daily-studio/post-stats.mjs\n" +
      "2. If it prints a Buffer error, follow the steps it prints (https://publish.buffer.com → Channels).\n" +
      `3. If it says the file is broken, open ${getDefaultPostStatsPath(env)} and check it is valid JSON;\n` +
      "   moving it away and running step 1 again rebuilds it from Buffer.\n" +
      "================================================================================\n",
    ));
    return {
      status: "missing",
      reason: err.message,
      promptText: noNumbersPromptText(err.message),
      telegramLine: `⚠️ NO VIEW NUMBERS TODAY: ${err.message} Stories were picked on the news alone. Fix: run node ops/shaz-daily-studio/post-stats.mjs and follow its steps.`,
    };
  }
}

export async function runDailyBatch({
  count,
  dryRun = false,
  autoApprove = false,
  noTelegram = false,
  customTopics = null,
  ledgerPath,
  env = process.env,
  deps = {},
} = {}) {
  const d = resolveStudioDeps(deps);
  let lock = null;

  try {
    if (noTelegram && !dryRun && !autoApprove) {
      throw new RunStopError("--no-telegram can only be combined with --dry-run or --auto-approve.", {
        code: "INVALID_CLI_FLAGS",
        stage: "preflight",
        headline: "Invalid CLI Flags",
        canAlert: false,
      });
    }

    const cfg = await d.loadStudioConfig();
    // --auto-approve (CLI) or pickMode "ai-now" (config): no waiting for a Telegram pick.
    const aiPicksNow = autoApprove || cfg.pickMode === "ai-now";
    // Nobody picks, so nobody needs previews or "it's live" messages. Telegram only hears about problems, and a
    // Telegram hiccup while sending a preview can no longer stop the day's post.
    const routineNotices = !noTelegram && (dryRun || !aiPicksNow);
    lock = await d.acquireStudioLock({ env, mode: "batch" });
    await d.assertFreeDiskSpace({ minFreeDiskMb: cfg.minFreeDiskMb, env, statfsFn: d.statfsFn });

    if (!noTelegram && !dryRun && !aiPicksNow) {
      d.getTelegramCredentials?.({ requireOperator: true, env });
    }
    const baselineUpdateId = (!noTelegram && !dryRun && !aiPicksNow)
      ? await d.flushTelegramBacklog({ env })
      : 0;

    // Anything Telegram failed to deliver last time (half-failed posts, crash alerts) is sent first.
    if (!noTelegram && !dryRun) {
      await flushMissedNotices(d.sendTelegramMessage, { env });
    }

    if (!dryRun) {
      await refreshAudienceStats(d);
    }

    const targetCount = count ?? cfg.batchSize;

    console.log("\n================================================================================");
    console.log(`🎬 WIGGLY ANIMATE SHAZ DAILY STUDIO: BATCH MODE (${targetCount} CANDIDATES)`);
    console.log("================================================================================\n");

    const isCustomTopics = Array.isArray(customTopics) && customTopics.length > 0;
    const performanceNote = isCustomTopics ? null : await readPerformanceNote(d, { env });
    const candidatePool = isCustomTopics
      ? customTopics.map((t) => ({ topic: typeof t === "string" ? { title: t } : t, source: "custom" }))
      : await d.findTopStories({ count: targetCount, ledgerPath, env, config: cfg, performanceNote: performanceNote.promptText });

    if (candidatePool.length === 0) {
      throw new RunStopError("No fresh stories available from NewsMCP today.", {
        code: "NO_FRESH_STORIES",
        headline: "No Fresh Stories Today",
      });
    }

    console.log(`Found ${candidatePool.length} ranked candidate stories (target ${targetCount}):`);
    candidatePool.forEach((s, idx) => {
      console.log(`  ${idx + 1}. [${s.source}] ${s.topic.title}`);
    });

    const candidates = [];
    const skips = [];

    for (const story of candidatePool) {
      if (candidates.length >= targetCount) break;
      const candidateNumber = candidates.length + 1;
      console.log(`\n--------------------------------------------------------------------------------`);
      console.log(`🛠️  PRODUCING CANDIDATE ${candidateNumber}/${targetCount}: "${story.topic.title}"`);
      console.log(`--------------------------------------------------------------------------------`);

      const runId = `daily-${new Date().toISOString().slice(0, 10)}-${Math.random().toString(36).slice(2, 10)}`;
      let produced;
      try {
        produced = await produceGroundedCandidateRun({
          ledgerPath,
          story,
          runId,
          cfg,
          isCustomTopic: isCustomTopics,
          newsMcpCalls: candidates.length === 0 ? 1 : 0,
          earlierToday: candidates,
          d,
        });
      } catch (err) {
        const classified = classifyRunError(err);
        if (classified.kind === "skip") {
          skips.push({ title: story.topic.title, stage: classified.stage, reason: classified.error.message });
          console.warn(`  ⏭️ Skipping "${story.topic.title}" [${classified.stage}]: ${classified.error.message}`);
          continue;
        }
        throw classified.error;
      }

      let approval = null;
      if (routineNotices) {
        console.log(`  Dispatching Candidate ${candidateNumber} to Telegram...`);
        approval = await d.sendApprovalVideo({
          videoPath: produced.verticalVideoPath,
          title: produced.script.title,
          runId,
          captionText: produced.dialogueText,
          warnings: produced.nameWarnings,
          candidateNumber,
          totalCandidates: targetCount,
          pickButtons: !aiPicksNow,
          dryRun,
        });
        await sendRunnerUpFeedback({ d, script: produced.script, runId, candidateNumber, dryRun });
        await updateRunUsage(
          produced.runDirectory,
          (p) => {
            p.telegram.calls += 1;
          },
          { writeJsonFn: d.writeJson },
        ).catch(shoutOnFail("Recording API usage in run-usage.json"));
        console.log(`  ✅ Candidate ${candidateNumber} dispatched to Telegram.`);
      }

      if (!dryRun) {
        await d.recordShown(story.topic, { ledgerPath, env });
      }

      candidates.push({
        candidateNumber,
        ...produced,
        approval,
      });
    }

    if (candidates.length === 0) {
      const skipDetail = skips.map((s) => `• ${s.title} (${s.stage}): ${s.reason}`).join("\n");
      throw new RunStopError(`No usable candidates produced today (${skips.length} skipped):\n${skipDetail}`, {
        code: "ALL_CANDIDATES_SKIPPED",
        headline: "All Candidates Skipped",
      });
    }

    const batchId = `batch-${new Date().toISOString().slice(0, 10)}-${Math.random().toString(36).slice(2, 8)}`;

    if (routineNotices) {
      try {
        const countLabel = candidates.length === 1 ? "CANDIDATE" : "CANDIDATES";
        const shortfallNote = candidates.length < targetCount
          ? `\n\nℹ️ Only ${candidates.length}/${targetCount} fresh distinct stories succeeded today.`
          : "";
        const skipNote = skips.length > 0
          ? `\n\n⏭️ <b>Skipped ${skips.length} candidate${skips.length === 1 ? "" : "s"}:</b>\n` +
            skips.map((s) => `• <i>${escapeTelegramHtml(s.title)}</i> (${escapeTelegramHtml(s.stage)})`).join("\n")
          : "";
        const dryPrefix = dryRun ? "🧪 <b>DRY RUN — won't post</b>\n" : "";
        const actionLine = dryRun
          ? "Preview only (dry-run mode — no buttons attached, ledger &amp; publishing skipped)."
          : aiPicksNow
            ? `🤖 The AI is posting the top video now: #1 <b>${escapeTelegramHtml(candidates[0].script?.title || "")}</b>. No pick needed.`
            : "Watch each cut above and tap <b>🚀 Pick &amp; Post</b> on your favorite, or pass all below.";
        await sendNotice((a) => d.sendTelegramMessage(a), {
          text:
            `${dryPrefix}🌅 <b>${candidates.length} DAILY ${countLabel} READY FOR REVIEW</b>\n` +
            `Writer: <code>${escapeTelegramHtml(cfg.writerAgent)}</code> · Voice: <code>cartesia</code>\n\n` +
            `Hey Shaz! Above are your ${candidates.length} daily candidate videos for today.\n\n` +
            actionLine +
            (performanceNote?.telegramLine ? `\n\n${escapeTelegramHtml(performanceNote.telegramLine)}` : "") +
            shortfallNote +
            skipNote,
          ...(!dryRun && !aiPicksNow
            ? {
                replyMarkup: {
                  inline_keyboard: [
                    [{ text: "🚫 Pass All", callback_data: `pass_all:${batchId}` }],
                  ],
                },
              }
            : {}),
        }, { what: "Daily batch ready for review (with the Pass All button)", env });
      } catch (err) {
        shoutFailure("Building the batch summary message", err);
      }
    }

    if (dryRun) {
      console.log("\n[DRY RUN COMPLETE] Staged candidates preserved.");
      return { status: "dry-run-success", candidates, skips };
    }

    const pendingBatchPath = getPendingBatchPath(env);
    let decision = {
      status: "approved",
      // "ai-pick" keeps the AI's own picks apart from Shaz's picks in the data.
      mode: autoApprove ? "auto-approve" : "ai-pick",
      runId: candidates[0].runId,
      chosen: candidates[0],
      messageId: candidates[0].approval?.messageId ?? null,
      chatId: candidates[0].approval?.chatId ?? null,
      pickedAt: new Date().toISOString(),
    };

    if (!aiPicksNow) {
      const deadline = computeChicagoDeadline();
      const pendingPayload = {
        schemaVersion: 1,
        batchId,
        createdAt: new Date().toISOString(),
        deadlineIso: deadline.toISOString(),
        baselineUpdateId,
        targetCount,
        rejectedRunIds: [],
        skips,
        candidates: candidates.map(serializeCandidateForPendingBatch),
      };
      await d.writeJson(pendingBatchPath, pendingPayload);

      console.log("\n📱 Waiting for operator to tap 'Pick & Post' on their favorite candidate in Telegram...");
      decision = await d.pollBatchDecision({
        batchId,
        deadline,
        initialUpdateId: baselineUpdateId,
        env,
        candidates: candidates.map((c) => ({
          runId: c.runId,
          title: c.script.title,
          messageId: c.approval?.messageId,
        })),
        onScriptFeedback: makeScriptFeedbackHandler({
          d,
          env,
          runs: candidates.map((c) => ({ runId: c.runId, runDirectory: c.runDirectory, title: c.script?.title })),
        }),
        onCandidateRejected: async (_rejectedId, rejectedList) => {
          pendingPayload.rejectedRunIds = rejectedList;
          await d.writeJson(pendingBatchPath, pendingPayload).catch(shoutOnFail(
            "Saving the rejected video to pending-batch.json",
            "If the studio restarts before you pick, the rejected video will show up again. Check the disk is not full.",
          ));
        },
      });
    }

    const others = aiPicksNow && cfg.postAll ? candidates.filter((c) => c.runId !== decision.runId) : [];
    let batchOutcome = null;
    let winnerError = null;
    try {
      batchOutcome = await completeBatchDecisionAndPublish({
        decision,
        candidates,
        skips,
        pendingBatchPath,
        ledgerPath,
        env,
        noTelegram,
        routineNotices,
        noPickAction: cfg.noPickAction,
        d,
      });
    } catch (err) {
      // One channel said no: the other videos can still go out. Anything bigger (no upload, bad key) stops here.
      if (!others.length || err?.code !== "PUBLISH_CHANNEL_INCOMPLETE") throw err;
      winnerError = err;
    }
    if (others.length) {
      const alsoPosted = await publishOtherVideos({ others, mode: decision.mode, noTelegram, ledgerPath, env, d });
      if (batchOutcome) batchOutcome.alsoPosted = alsoPosted;
    }
    // Everything that goes out today is out. practiceGag never throws and never touches a finished video.
    await d.practiceGag({ runDirectories: candidates.map((c) => c.runDirectory), config: cfg, env });
    if (winnerError) throw winnerError;
    await d.pruneOldRuns({ retentionDays: cfg.retentionDays }).catch(shoutOnFail("Deleting old runs (disk will fill up)"));
    return batchOutcome;
  } catch (err) {
    const classified = classifyRunError(err);
    if (classified.canAlert && !noTelegram) {
      await notifyFatalStudioAlert(d.sendTelegramMessage, classified.headline, classified.error, env);
    }
    throw classified.error;
  } finally {
    await lock?.release().catch(() => {});
  }
}

/**
 * Resumes polling Telegram from an interrupted `<studioHome>/pending-batch.json` session
 * without regenerating or re-dispatching the candidate videos.
 */
export async function resumePendingBatchPoll({
  ledgerPath,
  env = process.env,
  deps = {},
} = {}) {
  const d = resolveStudioDeps(deps);
  const pendingBatchPath = getPendingBatchPath(env);
  let lock = null;

  try {
    let raw;
    try {
      raw = await fs.readFile(pendingBatchPath, "utf8");
    } catch {
      throw new RunStopError(`No pending batch state found at ${pendingBatchPath}.`, {
        code: "NO_PENDING_BATCH",
        stage: "resume-poll",
        headline: "No Pending Batch",
        canAlert: false,
      });
    }
    const pending = JSON.parse(raw);
    const candidates = Array.isArray(pending?.candidates) ? pending.candidates : [];
    if (candidates.length === 0) {
      throw new RunStopError(`Pending batch at ${pendingBatchPath} contains 0 candidates.`, {
        code: "INVALID_PENDING_BATCH",
        stage: "resume-poll",
        headline: "Invalid Pending Batch",
        canAlert: false,
      });
    }

    lock = await d.acquireStudioLock({ env, mode: "resume-poll" });
    const deadline = pending.deadlineIso ? new Date(pending.deadlineIso) : computeChicagoDeadline();

    const decision = await d.pollBatchDecision({
      batchId: pending.batchId || null,
      deadline,
      initialUpdateId: pending.baselineUpdateId || 0,
      initialRejectedRunIds: Array.isArray(pending.rejectedRunIds) ? pending.rejectedRunIds : [],
      env,
      candidates: candidates.map((c) => ({
        runId: c.runId,
        title: c.script?.title || c.title,
        messageId: c.approval?.messageId,
      })),
      onScriptFeedback: makeScriptFeedbackHandler({
        d,
        env,
        runs: candidates.map((c) => ({ runId: c.runId, runDirectory: c.runDirectory, title: c.script?.title || c.title })),
      }),
      onCandidateRejected: async (_rejectedId, rejectedList) => {
        pending.rejectedRunIds = rejectedList;
        await d.writeJson(pendingBatchPath, pending).catch(shoutOnFail(
          "Saving the rejected video to pending-batch.json",
          "If the studio restarts before you pick, the rejected video will show up again. Check the disk is not full.",
        ));
      },
    });

    return await completeBatchDecisionAndPublish({
      decision,
      candidates,
      skips: pending.skips || [],
      pendingBatchPath,
      ledgerPath,
      env,
      noTelegram: false,
      noPickAction: (await d.loadStudioConfig()).noPickAction,
      d,
    });
  } catch (err) {
    const classified = classifyRunError(err);
    if (classified.canAlert) {
      await notifyFatalStudioAlert(d.sendTelegramMessage, classified.headline, classified.error, env);
    }
    throw classified.error;
  } finally {
    await lock?.release().catch(() => {});
  }
}

/**
 * Resumes an incomplete or interrupted Buffer publish from `<runDirectory>/publish-state.json`.
 * Never reposts channels already marked `"posted"`, verifies `"unknown"` timeout channels via Buffer's
 * recent-posts API before retrying, re-uploads to Convex if expired, cleans up storage, and updates ledger.
 */
export async function resumePublishForRun({
  runId,
  noTelegram = false,
  ledgerPath,
  env = process.env,
  deps = {},
} = {}) {
  if (!runId || !String(runId).trim()) {
    throw new RunStopError("Missing runId for --resume-publish=<runId>.", {
      code: "INVALID_CLI_FLAGS",
      stage: "resume-publish",
      headline: "Invalid Resume Publish Run ID",
      canAlert: false,
    });
  }

  const d = resolveStudioDeps(deps);
  let lock = null;

  try {
    lock = await d.acquireStudioLock({ env, mode: "resume-publish" });
    const runDirectory = d.resolveRunDirectory(root, runId);
    const publishStatePath = path.join(runDirectory, "publish-state.json");

    let state;
    try {
      state = JSON.parse(await fs.readFile(publishStatePath, "utf8"));
    } catch {
      throw new RunStopError(`No publish-state.json found for run '${runId}' at ${publishStatePath}.`, {
        code: "NO_PUBLISH_STATE",
        stage: "resume-publish",
        headline: "Missing publish-state.json",
        canAlert: false,
      });
    }

    // The post caption and hashtags come from script.json: never post a title-only caption silently.
    const scriptJson = await readRunJson(path.join(runDirectory, "script.json"), { required: true });
    const storyJson = await readRunJson(path.join(runDirectory, "story.json"));

    const title = state.title || scriptJson?.title || storyJson?.title || runId;
    const story = state.story || (storyJson ? { topic: storyJson } : { topic: { title } });
    const dialogueText = scriptJson ? buildPostCaption(scriptJson, d.compileDialogueText(scriptJson)) : (state.dialogueText || title);
    const tags = scriptJson?.hashtags || state.tags || null;
    const verticalVideoPath = path.join(runDirectory, "final-vertical.mp4");

    let media = {
      url: state.videoUrl || null,
      storageId: state.storageId || null,
      uploadedAt: state.uploadedAt || new Date().toISOString(),
    };

    const reachable = media.url ? await d.checkPublicVideoReachable(media.url) : false;
    if (!reachable) {
      console.log(`☁️ Hosted Convex video missing or expired; re-uploading ${verticalVideoPath}...`);
      const deliveryJson = await readRunJson(path.join(runDirectory, "studio-delivery.json"));
      if (!deliveryJson) {
        shoutFailure("Finding the approved video's checksum", new Error("studio-delivery.json is missing"), "The re-uploaded video cannot be checked against the approved one.");
      }
      const expectedSha = deliveryJson?.publishedMediaSha256 || deliveryJson?.verticalVideo?.sha256 || null;
      const reuploaded = await d.uploadPublishVideo(verticalVideoPath);
      if (expectedSha) {
        verifyUploadedMediaChecksum({ uploadedSha256: reuploaded.sha256, expectedSha256: expectedSha });
      }
      media = {
        url: reuploaded.url,
        storageId: reuploaded.storageId,
        sha256: reuploaded.sha256,
        bytes: reuploaded.bytes,
        uploadedAt: new Date().toISOString(),
      };
      state.videoUrl = media.url;
      state.storageId = media.storageId;
      await d.writeJson(path.join(runDirectory, "publish-media.json"), media);
      await updateRunUsage(
        runDirectory,
        (p) => {
          p.convex.uploads += 1;
        },
        { writeJsonFn: d.writeJson },
      ).catch(shoutOnFail("Recording API usage in run-usage.json"));
    }

    const { postResult, cleanup } = await publishWithCheckpointsAndLedger({
      runId,
      runDirectory,
      title,
      dialogueText,
      tags,
      story,
      media,
      publishState: state,
      retryUnknownWhenMissing: true,
      noTelegram,
      ledgerPath,
      env,
      deps: d,
    });

    const summaryHtml = formatChannelReceiptSummary(postResult);
    if (!noTelegram) {
      await sendNotice((a) => d.sendTelegramMessage(a), {
        text:
          `🎉 <b>RESUME PUBLISH COMPLETE!</b>\n\n` +
          `<b>${escapeTelegramHtml(title)}</b>: ${summaryHtml}\n\n` +
          `Run ID: <code>${escapeTelegramHtml(runId)}</code>`,
      }, { what: "RESUME PUBLISH COMPLETE!", env });
    }

    return {
      status: "published",
      runId,
      postResult,
      cleanup,
    };
  } catch (err) {
    const classified = classifyRunError(err);
    if (classified.canAlert && !noTelegram) {
      await notifyFatalStudioAlert(d.sendTelegramMessage, classified.headline, classified.error, env);
    }
    throw classified.error;
  } finally {
    await lock?.release().catch(() => {});
  }
}

// CLI Execution entrypoint
const isDirectRun = process.argv[1] && (() => {
  try {
    const argPath = path.resolve(process.argv[1]);
    const selfPath = path.resolve(fileURLToPath(import.meta.url));
    if (argPath === selfPath) return true;
    return fsSync.realpathSync(argPath) === fsSync.realpathSync(selfPath);
  } catch {
    return false;
  }
})();
if (isDirectRun) {
  const rawArgs = process.argv.slice(2);
  const isDryRun = rawArgs.includes("--dry-run") || rawArgs.includes("--dry-run=true");
  const isAutoApprove = rawArgs.includes("--auto-approve") || rawArgs.includes("--auto-approve=true");
  const isNoTelegram = rawArgs.includes("--no-telegram");
  const isResumePoll = rawArgs.includes("--resume-poll");
  const isPruneOnly = rawArgs.includes("--prune-only");
  const isPruneDryRun = rawArgs.includes("--prune-dry-run");
  const resumePublishArg = rawArgs.find((a) => a.startsWith("--resume-publish="))?.split("=").slice(1).join("=");
  const isSingle = rawArgs.includes("--single");
  const batchArg = rawArgs.find((a) => a.startsWith("--batch="))?.split("=")[1];
  const parsedBatch = batchArg ? parseInt(batchArg, 10) : Number.NaN;
  const count = Number.isNaN(parsedBatch) ? undefined : parsedBatch;
  const topicArg = rawArgs.find((a) => a.startsWith("--topic="))?.split("=").slice(1).join("=");

  if (isPruneOnly || isPruneDryRun) {
    loadStudioConfig()
      .then((cfg) => pruneOldRuns({ retentionDays: cfg.retentionDays, dryRun: isPruneDryRun }))
      .then((summary) => {
        console.log(JSON.stringify(summary, null, 2));
      })
      .catch((err) => {
        console.error(redactSecrets(`\n❌ Fatal Prune Error: ${err.message}\n`), redactSecrets(err.stack || ""));
        process.exit(1);
      });
  } else if (resumePublishArg) {
    resumePublishForRun({
      runId: resumePublishArg,
      noTelegram: isNoTelegram,
    }).catch((err) => {
      console.error(redactSecrets(`\n❌ Fatal Resume Publish Error: ${err.message}\n`), redactSecrets(err.stack || ""));
      process.exit(1);
    });
  } else if (isResumePoll) {
    resumePendingBatchPoll().catch((err) => {
      console.error(redactSecrets(`\n❌ Fatal Resume Poll Error: ${err.message}\n`), redactSecrets(err.stack || ""));
      process.exit(1);
    });
  } else if (isSingle) {
    runDailyStudio({
      dryRun: isDryRun,
      autoApprove: isAutoApprove,
      noTelegram: isNoTelegram,
      customTopic: topicArg || null,
    }).catch((err) => {
      console.error(redactSecrets(`\n❌ Fatal Studio Error: ${err.message}\n`), redactSecrets(err.stack || ""));
      process.exit(1);
    });
  } else {
    runDailyBatch({
      count,
      dryRun: isDryRun,
      autoApprove: isAutoApprove,
      noTelegram: isNoTelegram,
      customTopics: topicArg ? [topicArg] : null,
    }).catch((err) => {
      console.error(redactSecrets(`\n❌ Fatal Batch Studio Error: ${err.message}\n`), redactSecrets(err.stack || ""));
      process.exit(1);
    });
  }
}
