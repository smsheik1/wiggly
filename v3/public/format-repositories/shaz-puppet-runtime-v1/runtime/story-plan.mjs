// The layout B shot plan ("story plan"): photo full-width on top, Shaz below, captions on the seam.
// The director agent writes this plan; this file only checks it. Every rule here is a hard rule:
// a plan that breaks one is rejected with every problem listed, so the agent can fix it (Rule 12/13).

import { MAX_HEADLINE_LENGTH } from "./story-headline.mjs";
import { FACE_EXPRESSION_IDS, GAZE_DIRECTION_IDS, normalizeFaceCue } from "./face-layer.mjs";

export const STORY_PLAN_SCHEMA = "shaz-story-plan-v1";
export const FPS = 24;

// Shot length: long enough to read, short enough that something changes every few seconds.
export const MIN_SHOT_FRAMES = 36; // 1.5s
export const MAX_SHOT_FRAMES = 96; // 4.0s
export const MIN_ACTING_FRAMES = 18; // 0.75s
export const MAX_ACTING_FRAMES = 192; // 8.0s
export const MIN_FACE_FRAMES = 8; // 0.33s
export const MIN_DISTINCT_PHOTOS = 5;
export const MAX_CARD_SHOTS = 1;

export const STORY_MOTIONS = Object.freeze(["zoom-in", "zoom-out", "pan-left", "pan-right", "pan-up", "pan-down"]);
// Poses Shaz may end on: legacy shot-coupled plans keep QUESTION_POSES; decoupled acting allows richer endings.
export const QUESTION_POSES = Object.freeze(["think", "shrug", "present"]);
export const CLOSING_POSES = Object.freeze(["think", "shrug", "present", "point", "confident", "neutral-listening"]);
export const CARD_THEMES = Object.freeze(["warm-red", "cold-blue"]);
export const CARD_ICONS = Object.freeze(["star", "trophy", "lightning"]);
export const MIN_ZOOM = 1;
export const MAX_ZOOM = 2.5;

const PHRASE_END = /[.,!?;:]["')\]]*$/;
const SENTENCE_END = /[.!?]["')\]]*$/;
const PHRASE_PAUSE_MS = 200;
const WORD_EDGE_SLACK_MS = 40;

export class StoryPlanError extends Error {
  constructor(problems) {
    super(`Story plan broke ${problems.length} rule(s):\n- ${problems.join("\n- ")}`);
    this.name = "StoryPlanError";
    this.problems = problems;
  }
}

export function frameToMs(frame) {
  return (frame / FPS) * 1000;
}

/**
 * Every frame where a cut is allowed: between two words, never inside one.
 * phraseEnd marks the places where a sentence or phrase finishes (punctuation or a real pause).
 */
export function buildCutPoints(words, totalFrames) {
  const points = [];
  const seen = new Set();
  for (let i = 0; i < words.length - 1; i += 1) {
    const word = words[i];
    const next = words[i + 1];
    const text = String(word.text ?? "").trim();
    const gapMs = next.startMs - word.endMs;
    const frame = Math.round(((word.endMs + Math.max(word.endMs, next.startMs)) / 2 / 1000) * FPS);
    if (frame <= 0 || frame >= totalFrames || seen.has(frame)) continue;
    if (!isBetweenWords(frame, words)) continue;
    seen.add(frame);
    points.push({
      frame,
      afterIndex: i,
      afterWord: text,
      phraseEnd: PHRASE_END.test(text) || gapMs >= PHRASE_PAUSE_MS,
      sentenceEnd: SENTENCE_END.test(text),
    });
  }
  return points;
}

function isBetweenWords(frame, words) {
  const ms = frameToMs(frame);
  return !words.some((w) => ms > w.startMs + WORD_EDGE_SLACK_MS && ms < w.endMs - WORD_EDGE_SLACK_MS);
}

/** The words spoken during [startFrame, endFrameExclusive). */
export function wordsInRange(words, startFrame, endFrameExclusive) {
  const start = frameToMs(startFrame);
  const end = frameToMs(endFrameExclusive);
  return words.filter((w) => w.startMs >= start - WORD_EDGE_SLACK_MS && w.startMs < end - WORD_EDGE_SLACK_MS);
}

function isObject(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function inRange(n, lo, hi) {
  return typeof n === "number" && Number.isFinite(n) && n >= lo && n <= hi;
}

function validateContiguousTrack(items, label, {
  totalFrames,
  cutByFrame,
  minFrames,
  maxFrames = Infinity,
  problems,
}) {
  if (!Array.isArray(items) || items.length === 0) {
    problems.push(`${label} must be a non-empty array`);
    return;
  }
  if (items[0]?.startFrame !== 0) problems.push(`${label}[0].startFrame must be 0`);
  const lastEnd = items.at(-1)?.endFrameExclusive;
  if (lastEnd !== totalFrames) {
    problems.push(`last ${label} entry must end at endFrameExclusive=${totalFrames} (the end of the voice), got ${lastEnd}`);
  }
  items.forEach((item, i) => {
    const tag = `${label}[${i}]`;
    if (!isObject(item)) { problems.push(`${tag} must be an object`); return; }
    if (!Number.isInteger(item.startFrame) || !Number.isInteger(item.endFrameExclusive)) {
      problems.push(`${tag} startFrame/endFrameExclusive must be integers`);
      return;
    }
    if (i > 0 && items[i - 1]?.endFrameExclusive !== item.startFrame) {
      problems.push(`${tag}.startFrame ${item.startFrame} must equal ${label}[${i - 1}].endFrameExclusive ${items[i - 1]?.endFrameExclusive}`);
    }
    const len = item.endFrameExclusive - item.startFrame;
    const minReq = items.length === 1 ? Math.min(minFrames, totalFrames) : minFrames;
    if (len < minReq) problems.push(`${tag} is ${len} frames; minimum is ${minReq}`);
    if (Number.isFinite(maxFrames) && len > maxFrames) {
      problems.push(`${tag} is ${len} frames; maximum is ${maxFrames}. Split it at a cut point.`);
    }
    if (i > 0) {
      const cut = item.startFrame;
      const point = cutByFrame.get(cut) ?? cutByFrame.get(cut - 1) ?? cutByFrame.get(cut + 1);
      if (!point) {
        problems.push(`${label} cut at frame ${cut} (before ${tag}) is not between two words; pick a frame from the cut point list`);
      }
    }
  });
}

function actingPoseAtFrame(acting, frame) {
  const beat = acting.find((entry) => frame >= entry.startFrame && frame < entry.endFrameExclusive);
  return beat?.pose ?? acting[0]?.pose ?? "neutral-listening";
}

function deriveActingFromShots(shots) {
  const merged = [];
  for (const shot of shots) {
    const prev = merged.at(-1);
    if (prev && prev.pose === shot.pose) {
      prev.endFrameExclusive = shot.endFrameExclusive;
    } else {
      merged.push({ startFrame: shot.startFrame, endFrameExclusive: shot.endFrameExclusive, pose: shot.pose });
    }
  }
  return merged;
}

/**
 * Checks a story plan against every hard rule. Supports both legacy shot-coupled plans and
 * decoupled 3-track plans (`shots` + `acting` + `face`). A plan with `performed: true` holds the shots only: Shaz's
 * acting is its own file (performance.json, runtime/performance.mjs). Returns normalized plan or throws StoryPlanError.
 */
export function validateStoryPlan(plan, {
  totalFrames,
  words,
  media,
  approvedPoses,
  chibiPoses,
  closeupLooks = [],
  closeupLayouts = [],
}) {
  const problems = [];
  if (!isObject(plan)) throw new StoryPlanError(["plan must be a JSON object with a 'shots' array"]);
  if (!Array.isArray(plan.shots) || plan.shots.length === 0) {
    throw new StoryPlanError(["plan.shots must be a non-empty array"]);
  }
  const shots = plan.shots;
  const performed = plan.performed === true;
  const hasDecoupledActing = !performed && plan.acting !== undefined;
  const cutPoints = buildCutPoints(words, totalFrames);
  const cutByFrame = new Map(cutPoints.map((p) => [p.frame, p]));
  const mediaSet = new Set(media);

  // Timing: contiguous, from 0 to the end of the voice, every shot 1.5s-4s.
  if (shots[0]?.startFrame !== 0) problems.push("shots[0].startFrame must be 0");
  const lastEnd = shots.at(-1)?.endFrameExclusive;
  if (lastEnd !== totalFrames) problems.push(`last shot must end at endFrameExclusive=${totalFrames} (the end of the voice), got ${lastEnd}`);
  shots.forEach((shot, i) => {
    const label = `shots[${i}]`;
    if (!isObject(shot)) { problems.push(`${label} must be an object`); return; }
    if (!Number.isInteger(shot.startFrame) || !Number.isInteger(shot.endFrameExclusive)) {
      problems.push(`${label} startFrame/endFrameExclusive must be integers`);
      return;
    }
    if (i > 0 && shots[i - 1]?.endFrameExclusive !== shot.startFrame) {
      problems.push(`${label}.startFrame ${shot.startFrame} must equal shots[${i - 1}].endFrameExclusive ${shots[i - 1]?.endFrameExclusive}`);
    }
    const len = shot.endFrameExclusive - shot.startFrame;
    if (len < MIN_SHOT_FRAMES) problems.push(`${label} is ${len} frames; minimum is ${MIN_SHOT_FRAMES} (1.5s)`);
    if (len > MAX_SHOT_FRAMES) problems.push(`${label} is ${len} frames; maximum is ${MAX_SHOT_FRAMES} (4s). Split it at a cut point.`);
  });

  // Cuts: only between words, and on a phrase end whenever one is in reach.
  for (let i = 1; i < shots.length; i += 1) {
    const cut = shots[i]?.startFrame;
    const prev = shots[i - 1]?.startFrame;
    if (!Number.isInteger(cut) || !Number.isInteger(prev)) continue;
    const point = cutByFrame.get(cut) ?? cutByFrame.get(cut - 1) ?? cutByFrame.get(cut + 1);
    if (!point) {
      problems.push(`cut at frame ${cut} (before shots[${i}]) is not between two words; pick a frame from the cut point list`);
      continue;
    }
    const lo = prev + MIN_SHOT_FRAMES;
    const hi = Math.min(prev + MAX_SHOT_FRAMES, totalFrames - MIN_SHOT_FRAMES);
    const phraseChoices = cutPoints.filter((p) => p.phraseEnd && p.frame >= lo && p.frame <= hi);
    if (!point.phraseEnd && phraseChoices.length > 0) {
      problems.push(
        `cut at frame ${cut} (after "${point.afterWord}") is mid-phrase; a phrase ends at frame ${phraseChoices.map((p) => `${p.frame} ("${p.afterWord}")`).join(", ")}`,
      );
    }
  }

  // What is on top: photos (most shots) or at most one cartoon card. First shot opens on a photo.
  const normalizedShots = shots.map((shot, i) => {
    if (!isObject(shot)) return shot;
    const label = `shots[${i}]`;
    const top = shot.top;
    if (!isObject(top) || (top.type !== "photo" && top.type !== "card")) {
      problems.push(`${label}.top must be {"type":"photo",...} or {"type":"card",...}`);
      return shot;
    }
    if (!performed && (!hasDecoupledActing || shot.pose !== undefined)) {
      if (typeof shot.pose !== "string" || !approvedPoses.includes(shot.pose)) {
        problems.push(`${label}.pose '${shot.pose}' is not an approved pose (${approvedPoses.join(", ")})`);
      }
    }
    if (top.type === "photo") {
      if (!mediaSet.has(top.media)) problems.push(`${label}.top.media '${top.media}' is not one of the run's photos`);
      if (!STORY_MOTIONS.includes(top.motion)) problems.push(`${label}.top.motion '${top.motion}' must be one of ${STORY_MOTIONS.join(", ")}`);
      const focus = top.focus ?? { x: 0.5, y: 0.5 };
      if (!isObject(focus) || !inRange(focus.x, 0, 1) || !inRange(focus.y, 0, 1)) {
        problems.push(`${label}.top.focus must be {x,y} with both between 0 and 1`);
      }
      const zoom = top.zoom ?? 1;
      if (!inRange(zoom, MIN_ZOOM, MAX_ZOOM)) problems.push(`${label}.top.zoom must be between ${MIN_ZOOM} and ${MAX_ZOOM}`);
      if (typeof shot.why !== "string" || !shot.why.trim()) {
        problems.push(`${label}.why must say what in this photo matches the words spoken over it`);
      }
      // Optional: a second photo next to the first one, each in half of the slot.
      let beside;
      if (top.beside !== undefined) {
        const b = isObject(top.beside) ? top.beside : {};
        const besideFocus = b.focus ?? { x: 0.5, y: 0.5 };
        const besideZoom = b.zoom ?? 1;
        if (!mediaSet.has(b.media)) problems.push(`${label}.top.beside.media '${b.media}' is not one of the run's photos`);
        else if (b.media === top.media) problems.push(`${label}.top.beside must be a different photo from top.media`);
        if (!isObject(besideFocus) || !inRange(besideFocus.x, 0, 1) || !inRange(besideFocus.y, 0, 1)) problems.push(`${label}.top.beside.focus must be {x,y} with both between 0 and 1`);
        if (!inRange(besideZoom, MIN_ZOOM, MAX_ZOOM)) problems.push(`${label}.top.beside.zoom must be between ${MIN_ZOOM} and ${MAX_ZOOM}`);
        beside = { media: b.media, focus: besideFocus, zoom: besideZoom };
      }
      // Optional: a big headline under the opening photo, on screen from the first frame.
      const { headline } = top;
      if (headline !== undefined) {
        if (i !== 0) problems.push(`${label}.top.headline: only the opening shot may have a headline`);
        if (typeof headline !== "string" || !headline.trim() || headline.trim().length > MAX_HEADLINE_LENGTH) {
          problems.push(`${label}.top.headline must be 1-${MAX_HEADLINE_LENGTH} characters`);
        }
      }
      return {
        ...shot,
        top: { type: "photo", media: top.media, motion: top.motion, focus, zoom, ...(beside ? { beside } : {}), ...(typeof headline === "string" ? { headline: headline.trim() } : {}) },
      };
    }
    const card = top.card;
    if (!isObject(card)) {
      problems.push(`${label}.top.card is required for a card shot`);
      return shot;
    }
    if (typeof card.headline !== "string" || !card.headline.trim() || card.headline.length > 28) {
      problems.push(`${label}.top.card.headline must be 1-28 characters`);
    }
    if (card.badge !== undefined && (typeof card.badge !== "string" || card.badge.length > 16)) {
      problems.push(`${label}.top.card.badge must be at most 16 characters`);
    }
    if (card.quote !== undefined && (typeof card.quote !== "string" || card.quote.length > 140)) {
      problems.push(`${label}.top.card.quote must be at most 140 characters`);
    }
    if (!CARD_THEMES.includes(card.theme)) problems.push(`${label}.top.card.theme must be one of ${CARD_THEMES.join(", ")}`);
    if (!CARD_ICONS.includes(card.icon)) problems.push(`${label}.top.card.icon must be one of ${CARD_ICONS.join(", ")}`);
    if (!chibiPoses.includes(top.chibiPose)) problems.push(`${label}.top.chibiPose must be one of ${chibiPoses.join(", ")}`);
    // Optional: the director picks the chibi close-up's look and layout to fit the story.
    if (top.closeup !== undefined) {
      if (!isObject(top.closeup)) problems.push(`${label}.top.closeup must be {"look":"<id>","layout":"<id>"}`);
      else {
        if (top.closeup.look !== undefined && !closeupLooks.includes(top.closeup.look)) problems.push(`${label}.top.closeup.look must be one of ${closeupLooks.join(", ")}`);
        if (top.closeup.layout !== undefined && !closeupLayouts.includes(top.closeup.layout)) problems.push(`${label}.top.closeup.layout must be one of ${closeupLayouts.join(", ")}`);
      }
    }
    return shot;
  });

  const tops = shots.map((s) => (isObject(s) && isObject(s.top) ? s.top : {}));
  if (tops[0]?.type !== "photo") problems.push("shots[0] must open on a photo (the hook needs a picture from frame 1)");
  const cardIdx = tops.map((t, i) => (t.type === "card" ? i : -1)).filter((i) => i >= 0);
  if (cardIdx.length > MAX_CARD_SHOTS) problems.push(`at most ${MAX_CARD_SHOTS} card shot allowed, got ${cardIdx.length}`);
  if (cardIdx.includes(shots.length - 1)) problems.push("the last shot must be a photo, not a card");

  // Photos: use plenty, never the same one twice in a row, never lean on one photo.
  const photoTops = tops.filter((t) => t.type === "photo" && mediaSet.has(t.media));
  const distinct = new Set(photoTops.flatMap((t) => [t.media, t.beside?.media]).filter((m) => mediaSet.has(m)));
  const needDistinct = Math.min(MIN_DISTINCT_PHOTOS, media.length);
  if (distinct.size < needDistinct) {
    problems.push(`use at least ${needDistinct} different photos; this plan uses ${distinct.size} of ${media.length}`);
  }
  const maxUses = Math.max(2, Math.ceil(shots.length / Math.max(1, media.length)));
  const uses = new Map();
  for (const t of photoTops) uses.set(t.media, (uses.get(t.media) ?? 0) + 1);
  for (const [m, n] of uses) {
    if (n > maxUses) problems.push(`${m} is used ${n} times; at most ${maxUses}`);
  }
  for (let i = 1; i < tops.length; i += 1) {
    const a = tops[i - 1];
    const b = tops[i];
    if (a.type === "photo" && b.type === "photo") {
      if (a.media === b.media) problems.push(`shots[${i - 1}] and shots[${i}] show the same photo back to back`);
      if (a.motion === b.motion) problems.push(`shots[${i - 1}] and shots[${i}] use the same camera move '${a.motion}' back to back`);
    }
  }

  if (performed) {
    if (problems.length > 0) throw new StoryPlanError(problems);
    return {
      schemaVersion: STORY_PLAN_SCHEMA,
      totalFrames,
      performed: true,
      shots: normalizedShots.map((s, i) => ({
        id: typeof s.id === "string" && s.id ? s.id : `shot-${String(i + 1).padStart(2, "0")}`,
        startFrame: s.startFrame,
        endFrameExclusive: s.endFrameExclusive,
        top: s.top,
        ...(typeof s.why === "string" ? { why: s.why.trim() } : {}),
      })),
    };
  }

  let normalizedActing;
  if (hasDecoupledActing) {
    validateContiguousTrack(plan.acting, "acting", {
      totalFrames,
      cutByFrame,
      minFrames: MIN_ACTING_FRAMES,
      maxFrames: MAX_ACTING_FRAMES,
      problems,
    });
    if (Array.isArray(plan.acting)) {
      plan.acting.forEach((beat, i) => {
        if (!isObject(beat)) return;
        if (typeof beat.pose !== "string" || !approvedPoses.includes(beat.pose)) {
          problems.push(`acting[${i}].pose '${beat.pose}' is not an approved pose (${approvedPoses.join(", ")})`);
        }
        if (i > 0 && beat.pose && plan.acting[i - 1]?.pose === beat.pose) {
          problems.push(`acting[${i - 1}] and acting[${i}] repeat the pose '${beat.pose}' back to back; keep one longer hold instead`);
        }
      });
      const lastActingPose = plan.acting.at(-1)?.pose;
      if (!CLOSING_POSES.includes(lastActingPose)) {
        problems.push(`last acting beat must end on one of ${CLOSING_POSES.join(", ")}, got '${lastActingPose}'`);
      }
      normalizedActing = plan.acting.map((beat, i) => ({
        id: typeof beat.id === "string" && beat.id ? beat.id : `act-${String(i + 1).padStart(2, "0")}`,
        startFrame: beat.startFrame,
        endFrameExclusive: beat.endFrameExclusive,
        pose: beat.pose,
      }));
    } else {
      normalizedActing = [];
    }
  } else {
    // Legacy shot-coupled rules preserved verbatim for pre-decoupled plans and tests.
    for (let i = 1; i < shots.length; i += 1) {
      const a = shots[i - 1]?.pose;
      const b = shots[i]?.pose;
      if (a && a === b && a !== "neutral-listening") {
        problems.push(`shots[${i - 1}] and shots[${i}] repeat the pose '${a}' back to back`);
      }
    }
    const lastPose = shots.at(-1)?.pose;
    if (!QUESTION_POSES.includes(lastPose)) {
      problems.push(`the last shot is Shaz asking the question: its pose must be one of ${QUESTION_POSES.join(", ")}, got '${lastPose}'`);
    }
    normalizedActing = deriveActingFromShots(shots);
  }

  let normalizedFace;
  if (plan.face !== undefined) {
    validateContiguousTrack(plan.face, "face", {
      totalFrames,
      cutByFrame,
      minFrames: MIN_FACE_FRAMES,
      problems,
    });
    if (Array.isArray(plan.face)) {
      plan.face.forEach((cue, i) => {
        if (!isObject(cue)) return;
        if (!FACE_EXPRESSION_IDS.includes(cue.expression)) {
          problems.push(`face[${i}].expression '${cue.expression}' must be one of ${FACE_EXPRESSION_IDS.join(", ")}`);
        }
        if (cue.gaze !== undefined && !GAZE_DIRECTION_IDS.includes(cue.gaze)) {
          problems.push(`face[${i}].gaze '${cue.gaze}' must be one of ${GAZE_DIRECTION_IDS.join(", ")}`);
        }
        if (i > 0) {
          const prevNorm = normalizeFaceCue(plan.face[i - 1]);
          const currNorm = normalizeFaceCue(cue);
          if (prevNorm.expression === currNorm.expression && prevNorm.gaze === currNorm.gaze) {
            problems.push(`face[${i - 1}] and face[${i}] repeat the same face cue (${currNorm.expression}, ${currNorm.gaze}) back to back`);
          }
        }
      });
      normalizedFace = plan.face.map((cue) => ({
        startFrame: cue.startFrame,
        endFrameExclusive: cue.endFrameExclusive,
        ...normalizeFaceCue(cue),
      }));
    } else {
      normalizedFace = [{ startFrame: 0, endFrameExclusive: totalFrames, expression: "neutral", gaze: "camera" }];
    }
  } else {
    normalizedFace = [{ startFrame: 0, endFrameExclusive: totalFrames, expression: "neutral", gaze: "camera" }];
  }

  if (problems.length > 0) throw new StoryPlanError(problems);
  return {
    schemaVersion: STORY_PLAN_SCHEMA,
    totalFrames,
    shots: normalizedShots.map((s, i) => ({
      id: typeof s.id === "string" && s.id ? s.id : `shot-${String(i + 1).padStart(2, "0")}`,
      startFrame: s.startFrame,
      endFrameExclusive: s.endFrameExclusive,
      pose: s.pose ?? actingPoseAtFrame(normalizedActing, Math.floor((s.startFrame + s.endFrameExclusive) / 2)),
      top: s.top,
      ...(typeof s.why === "string" ? { why: s.why.trim() } : {}),
    })),
    acting: normalizedActing,
    face: normalizedFace,
  };
}
