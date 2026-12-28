// The story director: the operating agent looks at the run's photos and the timed words, then
// writes the layout B shot plan (story-plan.json). Shaz's acting is planned next, in acting-director.mjs. Rule 13: the agent is the author; this file only
// prepares what it needs to see, checks its plan against the hard rules, and fails loudly.
import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";

import { AgentOutputError, AgentUnavailableError, askActiveAgent } from "../../v3/lib/agent-bridge.ts";
import { CandidateSkipError } from "./errors.mjs";
import { AWARD_NAME } from "./script-room.mjs";
import sharp from "../../v3/public/format-repositories/shaz-puppet-runtime-v1/runtime/sharp.mjs";
import { CHIBI_HOLDS } from "../../v3/public/format-repositories/shaz-puppet-runtime-v1/runtime/chibi-choreography.mjs";
import { CLOSEUP_LAYOUTS, CLOSEUP_LOOKS } from "../../v3/public/format-repositories/shaz-puppet-runtime-v1/runtime/chibi-closeup.mjs";
import {
  MAX_SHOT_FRAMES,
  MIN_DISTINCT_PHOTOS,
  MIN_SHOT_FRAMES,
  STORY_MOTIONS,
  STORY_PLAN_SCHEMA,
  StoryPlanError,
  buildCutPoints,
  validateStoryPlan,
} from "../../v3/public/format-repositories/shaz-puppet-runtime-v1/runtime/story-plan.mjs";
import {
  STORY_PLAN_FILE,
  listStoryMedia,
  storyPhotoSource,
} from "../../v3/public/format-repositories/shaz-puppet-runtime-v1/runtime/render-story.mjs";

export const DIRECTOR_DIR = "director";
export const PHOTO_SHEET_FILE = "photo-sheet.png";
export const STORY_DIRECTOR_RECEIPT = "story-director-receipt.json";

export class StoryDirectorError extends CandidateSkipError {
  constructor(message, attempts = [], options) {
    super(message, { stage: "story-director", cause: options?.cause });
    this.name = "StoryDirectorError";
    this.attempts = attempts;
  }
}

// The full-screen Chibi Shaz has one job: handing out the award near the end of every video, so people learn to wait
// for it (user decision, 2026-12-28). Before, he turned up in 50 of 57 videos, mostly repeating a fact.
export const AWARD_CARD = Object.freeze({ badge: "TODAY'S WINNER", headline: AWARD_NAME.toUpperCase(), icon: "trophy" });
// His routine has to end on a happy pose. "present-card" and "think-chin" end with his head down.
export const AWARD_POSES = Object.freeze(["talk-gesture", "shrug-open", "point-emphasis"]);

const plain = (text) => String(text ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");

/** The frame on which Shaz says the award's name, or null when this script has no award. */
export function awardFrame(script, words) {
  const spoken = [script?.hook, ...(script?.beats ?? []), script?.landing].map((part) => part?.text ?? "").join(" ");
  if (!spoken.toLowerCase().includes(AWARD_NAME.toLowerCase())) return null;
  const [first, second] = AWARD_NAME.toLowerCase().split(" ");
  const i = words.findLastIndex((w, k) => plain(w.text) === first || (plain(w.text) === second && k > words.length / 2));
  if (i < 0) throw new StoryDirectorError(`the script says "${AWARD_NAME}" but the voice recording's words do not have it`);
  return Math.round((words[i].startMs / 1000) * 24);
}

/** Puts the words the show decides on (headline, award card) into the agent's plan, so they are never misspelled. */
export function dressPlan(raw, { headline, award }) {
  if (!Array.isArray(raw?.shots)) return raw;
  return {
    ...raw,
    shots: raw.shots.map((shot, i) => {
      if (i === 0 && headline && shot?.top?.type === "photo") return { ...shot, top: { ...shot.top, headline } };
      if (award !== null && shot?.top?.type === "card") return { ...shot, top: { ...shot.top, card: { theme: "warm-red", ...AWARD_CARD } } };
      return shot;
    }),
  };
}

/** The award rules the kit does not know about. */
export function awardProblems(plan, award) {
  const cards = plan.shots.filter((s) => s.top.type === "card");
  if (award === null) return cards.length ? ["this script has no award, so use no card shot"] : [];
  if (!cards.some((s) => award >= s.startFrame && award < s.endFrameExclusive)) {
    return [`the award card must be on screen at frame ${award}, when he says "${AWARD_NAME}"`];
  }
  if (!AWARD_POSES.includes(cards[0].top.chibiPose)) return [`the award card's chibiPose must be one of ${AWARD_POSES.join(", ")}`];
  return [];
}

/**
 * One labelled image of every photo (number + file name), so the agent sees them all at once.
 * The agent can still open each full-size photo.
 */
export async function buildPhotoSheet({ runDirectory, media, outputPath, tileWidth = 480 }) {
  const tileHeight = Math.round(tileWidth * 0.75);
  const labelHeight = 44;
  const cols = 3;
  const rows = Math.ceil(media.length / cols);
  const tiles = [];
  for (let i = 0; i < media.length; i += 1) {
    const file = storyPhotoSource(runDirectory, media[i]);
    const img = await sharp(file).rotate().resize(tileWidth, tileHeight, { fit: "contain", background: "#111" }).png().toBuffer();
    const label = Buffer.from(`<svg width="${tileWidth}" height="${labelHeight}" xmlns="http://www.w3.org/2000/svg">
      <rect width="100%" height="100%" fill="#000"/>
      <text x="12" y="31" font-family="Arial, Helvetica, sans-serif" font-size="26" font-weight="bold" fill="#FFE600">${i + 1}. ${media[i]}</text>
    </svg>`);
    const x = (i % cols) * tileWidth;
    const y = Math.floor(i / cols) * (tileHeight + labelHeight);
    tiles.push({ input: label, left: x, top: y }, { input: img, left: x, top: y + labelHeight });
  }
  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  await sharp({
    create: { width: cols * tileWidth, height: Math.max(1, rows) * (tileHeight + labelHeight), channels: 3, background: "#111" },
  }).composite(tiles).png().toFile(outputPath);
  return outputPath;
}

function wordTimeline(words, totalFrames) {
  const points = buildCutPoints(words, totalFrames);
  const after = new Map(points.map((p) => [p.afterIndex, p]));
  // One line per word: "<start frame>  word", then the cut point that follows it (if any).
  const lines = words.map((w, i) => {
    const p = after.get(i);
    const mark = p ? (p.phraseEnd ? `   | CUT ${p.frame} (phrase end)` : `   | cut ${p.frame}`) : "";
    return `${String(Math.round((w.startMs / 1000) * 24)).padStart(4)}  ${w.text}${mark}`;
  });
  return { lines, points };
}

export function buildStoryDirectorPrompt({
  script,
  story = {},
  words,
  totalFrames,
  media,
  mediaNotes = {},
  photoSheetPath,
  photoPaths,
  headline = null,
  award = null,
}) {
  const { lines } = wordTimeline(words, totalFrames);
  const needPhotos = Math.min(MIN_DISTINCT_PHOTOS, media.length);
  const photoLines = media.map((m, i) => {
    const note = mediaNotes[m];
    return `  ${i + 1}. ${m}  -> ${photoPaths[i]}${note ? `  (search: "${note}")` : ""}`;
  });
  return [
    "You are the director of a 9:16 YouTube Short starring Shaz, a cartoon news commentator.",
    "Layout: the story PHOTO fills the top half of the screen; Shaz is always below it, talking (lip-sync is automatic);",
    "captions run across the seam. You choose the 'shots': what is on top (photos, and the award card near the end),",
    "with camera framing and motion. Shaz's own acting is directed separately, after you.",
    "",
    "FIRST, LOOK AT THE PHOTOS. Open this contact sheet with your Read tool:",
    `  ${photoSheetPath}`,
    "Then open any full-size photo you need to check (text burned into it, who is in it, where the subject is):",
    ...photoLines,
    "Never pick a photo by its file order or its name. Pick it by what it SHOWS, matched to the words said over it.",
    "",
    `Story: ${story.title || script?.title || ""}`,
    `Total length: ${totalFrames} frames at 24 fps (${(totalFrames / 24).toFixed(2)}s).`,
    "",
    "Timed words (frame each word starts, then the word). '| cut N' = a legal cut frame after that word;",
    "'| CUT N (phrase end)' = a sentence or phrase ends there.",
    ...lines,
    "",
    "HARD RULES (a plan that breaks any of these is rejected):",
    `1. 'shots' are back to back from startFrame 0 to endFrameExclusive ${totalFrames}. Every shot lasts ${MIN_SHOT_FRAMES}-${MAX_SHOT_FRAMES} frames (1.5-4s).`,
    "   Every cut (each shot's startFrame after the first) must be one of the listed cut frames. Never cut inside a word.",
    "   When a phrase-end CUT is within reach (1.5-4s after the previous cut), you must cut on a phrase end, not mid-phrase.",
    "   Only a long sentence with no phrase end in reach may be split at a plain 'cut'.",
    "2. First and last shot must be photos. The last shot shows the thing or people the closing question is about, side by side when it is a choice between two.",
    `3. Use at least ${needPhotos} different photos. Never the same photo back to back. A photo may be reused, but not leaned on.`,
    `4. Camera move per photo shot, one of: ${STORY_MOTIONS.join(", ")}. Never the same move on two photo shots in a row.`,
    "   Pick the move that suits the photo: zoom-in on a face or detail, pan across a wide scene or a row of things, zoom-out to reveal.",
    "5. Framing: top.focus {x,y} (0-1, from the photo's top-left) is the point the top slot centres on; top.zoom (1-2.5) crops tighter.",
    "   The slot is wider than tall (1080x860). Frame the subject. Crop out any text, logos, watermarks or banners burned into the photo.",
    "6. Every photo shot needs 'why': one short line saying what in the photo matches the words spoken over that shot.",
    "   If no photo fits some words, use the photo that best fits the story at that moment and say so honestly in 'why'.",
    "   THE FIRST SHOT DECIDES WHO STAYS: open on the most striking photo of the thing the first sentence names, framed tight,",
    "   so a stranger with the sound off knows what this is about. Never open on a building, a plain logo or a wall of text",
    "   if any photo shows the real thing.",
    ...(headline ? [
      `   A big headline, "${headline}", is added under this photo from the first frame, so its slot is wider and flatter`,
      "   (1080x610): pick a focus and zoom that keep the subject whole in it. End this shot at the end of the first sentence.",
    ] : []),
    "   SIDE BY SIDE: any photo shot may show a second photo in its right half:",
    '   "beside": {"media":"media/broll-05.png","focus":{"x":0.5,"y":0.5},"zoom":1.3}. Each half is narrow (about 530 wide), so frame one',
    "   clear subject in each. It is the best opening when the story is someone doing something to something: who did it on the left,",
    "   what it happened to on the right. Use it at most three times, and only when both photos show exactly what the words say.",
    "   Never put two unrelated photos side by side.",
    "   VARIETY: never two close-ups of the same face in a row, and at most three shots of one face in the whole video.",
    "   Never open on a picture that looks like fan art or a video thumbnail when a real one shows the same thing.",
    ...(award !== null ? [
      `7. THE AWARD CARD, exactly one card shot. Near the end Shaz gives out today's ${AWARD_NAME}: at frame ${award} he says its name.`,
      "   That whole sentence (from its first word to its last) is a full-screen cartoon Shaz instead of a photo. No other card anywhere.",
      `   top = {"type":"card","chibiPose":"${AWARD_POSES.join('"|"')}","closeup":{"look":"<look id>","layout":"classic"}}. Its text is added for you.`,
      "   Pick the look whose mood fits the story:",
      ...CLOSEUP_LOOKS.map((l) => `     ${l.id}: ${l.mood}`),
    ] : ["7. Photos only: no card shots."]),
    "",
    "Return ONLY this JSON object, no markdown fences, no commentary:",
    "{",
    `  "schemaVersion": "${STORY_PLAN_SCHEMA}",`,
    '  "shots": [',
    '    { "id": "shot-01", "startFrame": 0, "endFrameExclusive": 88,',
    '      "top": { "type": "photo", "media": "media/broll-03.png", "motion": "zoom-in", "focus": { "x": 0.45, "y": 0.4 }, "zoom": 1.2 },',
    '      "why": "the brother climbing through the window, matches \'breaking in through a window\'" }',
    "  ]",
    "}",
  ].join("\n");
}

function retrySuffix({ attempt, maxAttempts, problems, previousPayload }) {
  return [
    "",
    `YOUR PREVIOUS PLAN (attempt ${attempt - 1}/${maxAttempts}) WAS REJECTED. Fix every problem below and return the whole corrected plan:`,
    ...problems.map((p) => `- ${p}`),
    previousPayload ? `Previous plan: ${JSON.stringify(previousPayload).slice(0, 4000)}` : "Previous output was not valid JSON.",
  ].join("\n");
}

function readMediaNotes(runDirectory) {
  const file = path.join(runDirectory, "media-sources.json");
  if (!fsSync.existsSync(file)) return {};
  try {
    const parsed = JSON.parse(fsSync.readFileSync(file, "utf8"));
    return Object.fromEntries((parsed.items ?? []).filter((it) => it.query).map((it) => [it.file, it.query]));
  } catch {
    return {};
  }
}

/**
 * Asks the operating agent for the story plan, checks it, retries with the exact problems,
 * and writes <run>/story-plan.json. Throws StoryDirectorError after maxAttempts.
 */
export async function planStoryWithAgent({
  runDirectory,
  script = null,
  story = {},
  transcript,
  totalFrames,
  config = {},
  maxAttempts = 3,
  askAgentFn = askActiveAgent,
}) {
  if (!transcript?.words?.length) throw new StoryDirectorError("story director needs a timed transcript with words.");
  if (!Number.isInteger(totalFrames) || totalFrames <= 0) throw new StoryDirectorError("story director needs totalFrames.");
  const media = listStoryMedia(runDirectory);
  if (media.length < 2) {
    throw new StoryDirectorError(`story director needs photos; found ${media.length} in ${path.join(runDirectory, "media")}`);
  }
  const chibiPoses = Object.keys(CHIBI_HOLDS);
  const directorDir = path.join(runDirectory, DIRECTOR_DIR);
  const photoSheetPath = await buildPhotoSheet({ runDirectory, media, outputPath: path.join(directorDir, PHOTO_SHEET_FILE) });
  const photoPaths = media.map((m) => storyPhotoSource(runDirectory, m));
  const headline = script?.headline?.trim() || null;
  const award = awardFrame(script, transcript.words);
  const basePrompt = buildStoryDirectorPrompt({
    headline,
    award,
    script,
    story,
    words: transcript.words,
    totalFrames,
    media,
    mediaNotes: readMediaNotes(runDirectory),
    photoSheetPath,
    photoPaths,
  });
  const readDirs = [...new Set([directorDir, ...photoPaths.map((p) => path.dirname(p))])];

  const directorAgent = config.directorAgent || config.writerAgent || "agy";
  const directorModel = config.directorModel !== undefined
    ? config.directorModel
    : (directorAgent === "claude" ? config.judgeModel : undefined);

  const attempts = [];
  let problems = null;
  let lastPayload = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const startedAt = Date.now();
    const prompt = problems ? `${basePrompt}${retrySuffix({ attempt, maxAttempts, problems, previousPayload: lastPayload })}` : basePrompt;
    let raw;
    try {
      raw = await askAgentFn(prompt, {
        agent: directorAgent,
        ...(directorModel ? { model: directorModel } : {}),
        effort: config.directorEffort || "high",
        timeoutMs: config.agentTimeoutMs || 600_000,
        requireJson: true,
        readDirs,
      });
    } catch (err) {
      attempts.push({ attempt, ok: false, error: err?.message || String(err), durationMs: Date.now() - startedAt });
      if (err instanceof AgentUnavailableError || err?.name === "AgentUnavailableError") throw err;
      problems = [err instanceof AgentOutputError ? "your output was not one valid JSON object" : (err?.message || String(err))];
      lastPayload = null;
      continue;
    }
    lastPayload = raw;
    try {
      const plan = validateStoryPlan({ ...dressPlan(raw, { headline, award }), performed: true }, {
        totalFrames, words: transcript.words, media, chibiPoses,
        closeupLooks: CLOSEUP_LOOKS.map((l) => l.id), closeupLayouts: Object.keys(CLOSEUP_LAYOUTS),
      });
      const awards = awardProblems(plan, award);
      if (awards.length) throw new StoryPlanError(awards);
      attempts.push({ attempt, ok: true, durationMs: Date.now() - startedAt });
      await fs.writeFile(path.join(runDirectory, STORY_PLAN_FILE), `${JSON.stringify(plan, null, 2)}\n`);
      await fs.writeFile(path.join(runDirectory, STORY_DIRECTOR_RECEIPT), `${JSON.stringify({
        schemaVersion: 1,
        director: "story-agent",
        agent: directorAgent,
        model: directorModel ?? null,
        attempts,
      }, null, 2)}\n`);
      return { plan, attempts };
    } catch (err) {
      problems = err instanceof StoryPlanError ? err.problems : [err?.message || String(err)];
      attempts.push({ attempt, ok: false, problems, durationMs: Date.now() - startedAt });
    }
  }
  throw new StoryDirectorError(
    `Story director failed after ${maxAttempts} attempt(s). Last problems:\n- ${(problems ?? ["unknown"]).join("\n- ")}`,
    attempts,
  );
}
