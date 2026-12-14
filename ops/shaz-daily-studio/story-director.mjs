// The story director: the operating agent looks at the run's photos and the timed words, then
// writes the layout B shot plan (story-plan.json). Rule 13: the agent is the author; this file only
// prepares what it needs to see, checks its plan against the hard rules, and fails loudly.
import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { AgentOutputError, AgentUnavailableError, askActiveAgent } from "../../v3/lib/agent-bridge.ts";
import { CandidateSkipError } from "./errors.mjs";
import sharp from "../../v3/public/format-repositories/shaz-puppet-runtime-v1/runtime/sharp.mjs";
import { CHIBI_HOLDS } from "../../v3/public/format-repositories/shaz-puppet-runtime-v1/runtime/chibi-choreography.mjs";
import { CLOSEUP_LAYOUTS, CLOSEUP_LOOKS } from "../../v3/public/format-repositories/shaz-puppet-runtime-v1/runtime/chibi-closeup.mjs";
import { FACE_EXPRESSIONS, GAZE_DIRECTIONS } from "../../v3/public/format-repositories/shaz-puppet-runtime-v1/runtime/face-layer.mjs";
import { loadPerformanceApprovalsSync } from "../../v3/public/format-repositories/shaz-puppet-runtime-v1/runtime/pose-approvals.mjs";
import {
  CARD_ICONS,
  CARD_THEMES,
  CLOSING_POSES,
  MAX_ACTING_FRAMES,
  MAX_SHOT_FRAMES,
  MIN_ACTING_FRAMES,
  MIN_DISTINCT_PHOTOS,
  MIN_FACE_FRAMES,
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

const STUDIO_ROOT = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_KIT_ROOT = path.resolve(STUDIO_ROOT, "../../v3/public/format-repositories/shaz-puppet-runtime-v1");
export const DIRECTOR_DIR = "director";
export const PHOTO_SHEET_FILE = "photo-sheet.png";
export const STORY_DIRECTOR_RECEIPT = "story-director-receipt.json";

// What each approved pose looks like, so the agent can match Shaz's body to the line.
export const POSE_NOTES = Object.freeze({
  "neutral-listening": "calm, hands down, just talking (the resting pose between gestures)",
  present: "open hand held out, presenting something (intros, explaining a fact)",
  think: "hand on chin, thinking (doubt, a question, weighing it up)",
  aha: "index finger raised, realising something (the twist, the key insight)",
  point: "points straight at the viewer (a strong claim, 'you')",
  confident: "hands on hips, sure of himself (a bold statement)",
  shrug: "shoulders up, palms out (disbelief, 'who knows', a question)",
  "excited-celebration": "arms up cheering (ONLY genuinely good, exciting news, never bad news)",
  "point-at-screen": "points off to the side (calling out a detail)",
});

export class StoryDirectorError extends CandidateSkipError {
  constructor(message, attempts = [], options) {
    super(message, { stage: "story-director", cause: options?.cause });
    this.name = "StoryDirectorError";
    this.attempts = attempts;
  }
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
  approvedPoses,
  recentPlans = [],
}) {
  const { lines } = wordTimeline(words, totalFrames);
  const needPhotos = Math.min(MIN_DISTINCT_PHOTOS, media.length);
  const poseLines = approvedPoses.map((p) => `  - ${p}: ${POSE_NOTES[p] ?? "approved gesture"}`);
  const faceLines = Object.entries(FACE_EXPRESSIONS).map(([id, spec]) => `  - ${id}: ${spec.note}`);
  const gazeLines = Object.entries(GAZE_DIRECTIONS).map(([id, spec]) => `  - ${id}: ${spec.note}`);
  const photoLines = media.map((m, i) => {
    const note = mediaNotes[m];
    return `  ${i + 1}. ${m}  -> ${photoPaths[i]}${note ? `  (search: "${note}")` : ""}`;
  });
  const recentSection = recentPlans.length > 0
    ? [
        "",
        "RECENT VIDEOS ALREADY PUBLISHED (DO NOT REPEAT THE SAME OPENER OR RHYTHM):",
        ...recentPlans.map((summary) => `  - ${summary}`),
        "Vary the opening body pose, opening facial expression, beat pacing, and closing pose from the runs above.",
      ]
    : [];
  return [
    "You are the director of a 9:16 YouTube Short starring Shaz, a cartoon news commentator.",
    "Layout: the story PHOTO fills the top half of the screen; Shaz is always below it, talking (lip-sync is automatic);",
    "captions run across the seam. Like a real animator, you direct THREE independent layers:",
    "  1. 'shots'  — what is on top (photos or, at most once, a chibi card) + camera framing and motion.",
    "  2. 'acting' — Shaz's body pose choreography on its OWN emotional timing (unrelated to B-roll cuts).",
    "  3. 'face'   — Shaz's eyebrows, eyelids, pupils, and gaze direction (micro-reactions and eye darts).",
    "",
    "FIRST, LOOK AT THE PHOTOS. Open this contact sheet with your Read tool:",
    `  ${photoSheetPath}`,
    "Then open any full-size photo you need to check (text burned into it, who is in it, where the subject is):",
    ...photoLines,
    "Never pick a photo by its file order or its name. Pick it by what it SHOWS, matched to the words said over it.",
    "",
    `Story: ${story.title || script?.title || ""}`,
    `Total length: ${totalFrames} frames at 24 fps (${(totalFrames / 24).toFixed(2)}s).`,
    ...recentSection,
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
    "   Because 'acting' owns Shaz's body pose, omit 'pose' from shots[] when directing all 3 tracks.",
    "2. First and last shot must be photos (no card first or last). The closing section shows a photo while Shaz wraps up or asks the closing question.",
    `3. Use at least ${needPhotos} different photos. Never the same photo back to back. A photo may be reused, but not leaned on.`,
    `4. Camera move per photo shot, one of: ${STORY_MOTIONS.join(", ")}. Never the same move on two photo shots in a row.`,
    "   Pick the move that suits the photo: zoom-in on a face or detail, pan across a wide scene or a row of things, zoom-out to reveal.",
    "5. Framing: top.focus {x,y} (0-1, from the photo's top-left) is the point the top slot centres on; top.zoom (1-2.5) crops tighter.",
    "   The slot is wider than tall (1080x860). Frame the subject. Crop out any text, logos, watermarks or banners burned into the photo.",
    "6. Every photo shot needs 'why': one short line saying what in the photo matches the words spoken over that shot.",
    "   If no photo fits some words, use the photo that best fits the story at that moment and say so honestly in 'why'.",
    `7. 'acting' is contiguous from 0 to ${totalFrames}, each beat ${MIN_ACTING_FRAMES}-${MAX_ACTING_FRAMES} frames (${(MIN_ACTING_FRAMES / 24).toFixed(2)}-${MAX_ACTING_FRAMES / 24}s), cut only at listed word cut frames.`,
    "   Approved poses:",
    ...poseLines,
    "   Do NOT change body pose on every photo cut! Hold a pose for 2-6 seconds across multiple photos, OR hit a sharp gesture right on a punchline word.",
    "   You do NOT have to return to neutral-listening between gestures: transition straight from gesture to gesture (e.g. think -> aha -> point) when natural, or hold neutral-listening while the 'face' layer carries dry delivery.",
    "   Never repeat the exact same pose in two back-to-back 'acting' entries. Vary your opener: match the hook's attitude instead of always starting on present.",
    `   The last acting beat must end on one of: ${CLOSING_POSES.join(", ")}.`,
    `8. 'face' is contiguous from 0 to ${totalFrames}, each cue at least ${MIN_FACE_FRAMES} frames (no max length), cut only at listed word cut frames.`,
    "   Approved facial attitudes ('expression'):",
    ...faceLines,
    "   Approved eye gaze ('gaze'):",
    ...gazeLines,
    "   Use 'up-photo' when Shaz refers to or reacts to what is on the top photo; use 'left'/'right' for quick side-eye asides.",
    "   Restraint keeps Shaz charismatic and on-model: hold each face cue ~1.5-4s (not rapid-fire swaps every 0.5s),",
    "   keep clean open-eye expressions (neutral, skeptic, smug, annoyed, worried) for ~85% of the video,",
    "   and save 'deadpan' (half-lidded) or 'shocked'/'hyped' (wide eyes) sparingly for major punchlines or reveals.",
    "   Never repeat the exact same (expression, gaze) cue back to back.",
    "9. Optional, at most ONE card shot (never first or last): a cartoon explainer card instead of a photo, for a key number or rule",
    "   that no photo shows. Card text must be clean, readable English, not chopped keywords.",
    `   top = {"type":"card","card":{"badge":"<=16 chars","headline":"<=28 chars","quote":"<=140 chars","theme":"${CARD_THEMES.join('"|"')}","icon":"${CARD_ICONS.join('"|"')}"},"chibiPose":"${Object.keys(CHIBI_HOLDS).join('"|"')}","closeup":{"look":"<look id>","layout":"<layout id>"}}`,
    "   The card shot cuts to a full-screen chibi close-up. Pick the look whose mood fits the story:",
    ...CLOSEUP_LOOKS.map((l) => `     ${l.id}: ${l.mood}`),
    "   and the layout: classic (chibi's whole gesture, arms in frame; the usual choice) or punch-in (his face fills",
    "   the frame, arms off screen; only for a big shocked or excited reaction).",
    "",
    "Return ONLY this JSON object, no markdown fences, no commentary:",
    "{",
    `  "schemaVersion": "${STORY_PLAN_SCHEMA}",`,
    '  "shots": [',
    '    { "id": "shot-01", "startFrame": 0, "endFrameExclusive": 88,',
    '      "top": { "type": "photo", "media": "media/broll-03.png", "motion": "zoom-in", "focus": { "x": 0.45, "y": 0.4 }, "zoom": 1.2 },',
    '      "why": "the brother climbing through the window, matches \'breaking in through a window\'" }',
    "  ],",
    '  "acting": [',
    '    { "id": "act-01", "startFrame": 0, "endFrameExclusive": 132, "pose": "confident" },',
    `    { "id": "act-02", "startFrame": 132, "endFrameExclusive": ${totalFrames}, "pose": "shrug" }`,
    "  ],",
    '  "face": [',
    '    { "startFrame": 0, "endFrameExclusive": 64, "expression": "skeptic", "gaze": "up-photo" },',
    `    { "startFrame": 64, "endFrameExclusive": ${totalFrames}, "expression": "smug", "gaze": "camera" }`,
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
 * Reads up to `limit` sibling runs' `story-plan.json` files so the director remembers what patterns
 * it recently used (opening pose, expression sequence, acting rhythm) and avoids cookie-cutter repetition.
 */
export function readRecentPlanSummaries(runDirectory, limit = 4) {
  const parent = path.dirname(runDirectory);
  const currentName = path.basename(runDirectory);
  if (!fsSync.existsSync(parent)) return [];
  let entries;
  try {
    entries = fsSync.readdirSync(parent, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name !== currentName)
      .map((entry) => entry.name)
      .sort()
      .reverse();
  } catch {
    return [];
  }
  const summaries = [];
  for (const name of entries) {
    if (summaries.length >= limit) break;
    const planPath = path.join(parent, name, STORY_PLAN_FILE);
    if (!fsSync.existsSync(planPath)) continue;
    try {
      const plan = JSON.parse(fsSync.readFileSync(planPath, "utf8"));
      const actingSeq = Array.isArray(plan.acting) && plan.acting.length > 0
        ? plan.acting.map((b) => b.pose)
        : Array.isArray(plan.shots) ? plan.shots.map((s) => s.pose).filter(Boolean) : [];
      const faceSeq = Array.isArray(plan.face) && plan.face.length > 0
        ? plan.face.map((c) => `${c.expression}/${c.gaze ?? "camera"}`)
        : [];
      if (actingSeq.length === 0) continue;
      const opener = actingSeq[0];
      const openerFace = faceSeq[0] ?? "neutral/camera";
      const closer = actingSeq.at(-1);
      const facePart = faceSeq.length > 0 ? `; face: ${faceSeq.slice(0, 6).join(" -> ")}` : "";
      summaries.push(`${name}: opener=${opener} (${openerFace}), closer=${closer}; acting: ${actingSeq.slice(0, 8).join(" -> ")}${facePart}`);
    } catch {
      // Ignore unreadable or half-written sibling plans.
    }
  }
  return summaries;
}

/**
 * Asks the operating agent for the story plan, checks it, retries with the exact problems,
 * and writes <run>/story-plan.json. Throws StoryDirectorError after maxAttempts.
 */
export async function planStoryWithAgent({
  runDirectory,
  kitRoot = DEFAULT_KIT_ROOT,
  script = null,
  story = {},
  transcript,
  totalFrames,
  config = {},
  maxAttempts = 3,
  recentPlans = null,
  askAgentFn = askActiveAgent,
}) {
  if (!transcript?.words?.length) throw new StoryDirectorError("story director needs a timed transcript with words.");
  if (!Number.isInteger(totalFrames) || totalFrames <= 0) throw new StoryDirectorError("story director needs totalFrames.");
  const media = listStoryMedia(runDirectory);
  if (media.length < 2) {
    throw new StoryDirectorError(`story director needs photos; found ${media.length} in ${path.join(runDirectory, "media")}`);
  }
  const approvedPoses = loadPerformanceApprovalsSync({ root: kitRoot }).approvedPoseIds;
  const chibiPoses = Object.keys(CHIBI_HOLDS);
  const directorDir = path.join(runDirectory, DIRECTOR_DIR);
  const photoSheetPath = await buildPhotoSheet({ runDirectory, media, outputPath: path.join(directorDir, PHOTO_SHEET_FILE) });
  const photoPaths = media.map((m) => storyPhotoSource(runDirectory, m));
  const resolvedRecentPlans = Array.isArray(recentPlans) ? recentPlans : readRecentPlanSummaries(runDirectory);
  const basePrompt = buildStoryDirectorPrompt({
    script,
    story,
    words: transcript.words,
    totalFrames,
    media,
    mediaNotes: readMediaNotes(runDirectory),
    photoSheetPath,
    photoPaths,
    approvedPoses,
    recentPlans: resolvedRecentPlans,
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
      const plan = validateStoryPlan(raw, {
        totalFrames, words: transcript.words, media, approvedPoses, chibiPoses,
        closeupLooks: CLOSEUP_LOOKS.map((l) => l.id), closeupLayouts: Object.keys(CLOSEUP_LAYOUTS),
      });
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
