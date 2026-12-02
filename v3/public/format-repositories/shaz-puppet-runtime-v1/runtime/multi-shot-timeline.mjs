import crypto from "node:crypto";
import path from "node:path";
import { deriveChibiRoutine } from "./chibi-choreography.mjs";
import { getApprovedPerformancePoses, loadPerformanceApprovalsSync } from "./pose-approvals.mjs";
import { alignScriptToTranscript } from "./script-alignment.mjs";
import { doesPoseReachEnterRect, loadGestureReachMapSync } from "./gesture-reach.mjs";
import { OTS_HEADLINE_BOX } from "./ots-card-renderer.mjs";

const MULTI_SHOT_SCHEMA = "shaz-multi-shot-v1";
const SHOT_ID = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
const MAX_SHOTS = 64;
const MAX_OUTPUT_FRAMES = 1800;

function exactKeys(value, allowed, context) {
  const extras = Object.keys(value).filter((key) => !allowed.includes(key));
  if (extras.length > 0) {
    throw new Error(`${context} contains unsupported key(s): ${extras.join(", ")}`);
  }
}

/**
 * Resolves semantic alias pose IDs to their registered recipe identifiers.
 * E.g. "chin-stroke" -> "chin-stroke-swagger" (the prop-free swagger chin-stroke pose)
 */
/**
 * Maps authored script `hook`, `beats[]`, and `landing` card headlines/badges onto transcript beats
 * by aligned audio time-span overlap rather than brittle array indices.
 */
function attachAuthoredBeatMetadata(beats, transcript, script) {
  if (!script || (!script.hook && !Array.isArray(script.beats) && !script.landing && !Array.isArray(script.lines))) {
    return;
  }
  const alignment = alignScriptToTranscript({ script, transcript, minCoverage: 0 });
  const timedSegments = alignment.segments.filter((s) => s.endMs > s.startMs && s.matchedCount > 0);
  if (timedSegments.length === 0) {
    // Card-only synthetic stubs (without `.text` fields on script beats) map 1:1 by index
    const rawAuthored = [
      script.hook,
      ...(Array.isArray(script.beats) ? script.beats : []),
      script.landing,
    ].filter(Boolean);
    const hasAnyText = rawAuthored.some((seg) => typeof seg?.text === "string" && seg.text.trim().length > 0);
    if (!hasAnyText && rawAuthored.length > 0) {
      for (let i = 0; i < beats.length; i += 1) {
        const authored = rawAuthored[Math.min(i, rawAuthored.length - 1)];
        if (!beats[i].cardHeadline && authored?.cardHeadline !== undefined) {
          beats[i].cardHeadline = authored.cardHeadline;
        }
        if (!beats[i].cardBadge && authored?.cardBadge !== undefined) {
          beats[i].cardBadge = authored.cardBadge;
        }
      }
    }
    return;
  }

  for (const beat of beats) {
    let best = null;
    let bestOverlap = 0;
    for (const seg of timedSegments) {
      const overlap = Math.min(beat.endMs, seg.endMs) - Math.max(beat.startMs, seg.startMs);
      if (overlap > bestOverlap) {
        bestOverlap = overlap;
        best = seg;
      }
    }
    // Small inter-word pause fallback: attach to adjacent segment within 400ms
    if (!best) {
      const beatMid = (beat.startMs + beat.endMs) / 2;
      let minDist = Infinity;
      for (const seg of timedSegments) {
        const dist = beatMid < seg.startMs ? seg.startMs - beatMid : beatMid > seg.endMs ? beatMid - seg.endMs : 0;
        if (dist < minDist) {
          minDist = dist;
          best = seg;
        }
      }
      if (minDist > 400) best = null;
    }
    if (best) {
      if (!beat.cardHeadline && best.cardHeadline) beat.cardHeadline = best.cardHeadline;
      if (!beat.cardBadge && best.cardBadge) beat.cardBadge = best.cardBadge;
    }
  }
}

/**
 * Checks whether a pose's measured pixel reach enters `[OTS_HEADLINE_BOX ± 16px]`
 * so OTS cards with top headlines are skipped/deferred onto clear shots.
 */
function poseBlocksOtsHeadline(poseId) {
  const reachMap = loadGestureReachMapSync();
  const resolved = resolvePuppetPoseId(poseId);
  const entry = reachMap?.[resolved];
  if (!entry) return false;
  return doesPoseReachEnterRect(entry, OTS_HEADLINE_BOX, { padding: 16 });
}

/**
 * Returns the canonical puppet pose ID directly without silent pose substitution so
 * unapproved, mistyped, or legacy pose names fail loudly in validation.
 */
export function resolvePuppetPoseId(poseId) {
  return poseId;
}

/**
 * Validates a multi-shot plan against measured audio, approved poses, and background assets.
 */
export function validateMultiShotPlan(
  input,
  { audioDurationSeconds, defaultBackgroundId, assets, poseRegistry, transcript, allowUnapprovedPoses = false, approvals = null },
) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("multi-shot input must be an object");
  }

  exactKeys(input, [
    "schemaVersion",
    "title",
    "audioFile",
    "totalDurationFrames",
    "planningTranscriptSha256",
    "transcript",
    "lipSync",
    "shots",
  ], "multi-shot input");

  if (input.schemaVersion !== MULTI_SHOT_SCHEMA) {
    throw new Error(`unsupported schemaVersion ${input.schemaVersion}, expected ${MULTI_SHOT_SCHEMA}`);
  }

  if (typeof input.title !== "string" || input.title.trim().length < 1 || input.title.length > 120) {
    throw new Error("input.title must contain 1-120 characters");
  }

  const expectedTotalFrames = Math.max(1, Math.round(audioDurationSeconds * 24));
  if (input.totalDurationFrames !== expectedTotalFrames) {
    throw new Error(
      `input.totalDurationFrames (${input.totalDurationFrames}) must match measured audio frames (${expectedTotalFrames})`,
    );
  }

  if (expectedTotalFrames > MAX_OUTPUT_FRAMES) {
    throw new Error(`multi-shot sequence produces ${expectedTotalFrames} frames; maximum is ${MAX_OUTPUT_FRAMES}`);
  }

  if (!Array.isArray(input.shots) || input.shots.length === 0 || input.shots.length > MAX_SHOTS) {
    throw new Error(`input.shots must contain 1-${MAX_SHOTS} shots`);
  }

  const registeredBackgroundIds = new Set((assets.backgrounds ?? []).map(({ id }) => id));
  const resolvedApprovals = !allowUnapprovedPoses ? (approvals || loadPerformanceApprovalsSync()) : null;

  let currentFrame = 0;
  const validatedShots = [];

  for (let index = 0; index < input.shots.length; index += 1) {
    const shot = input.shots[index];
    exactKeys(shot, [
      "id",
      "shotType",
      "startFrame",
      "endFrameExclusive",
      "backgroundId",
      "poseId",
      "text",
      "highlights",
      "chibiPose",
      "chibiRoutine",
      "topicMedia",
      "brollMedia",
      "motion",
      "card",
      "otsGraphic",
      "rationale",
    ], `shots[${index}]`);

    if (!SHOT_ID.test(shot.id ?? "")) {
      throw new Error(`shots[${index}].id must be a valid lowercase identifier`);
    }

    if (!["talk-to-camera", "text-card", "chibi-commentary", "b-roll"].includes(shot.shotType)) {
      throw new Error(`shots[${index}].shotType must be 'talk-to-camera', 'text-card', 'chibi-commentary', or 'b-roll'`);
    }

    if (shot.startFrame !== currentFrame) {
      throw new Error(
        `shots[${index}].startFrame (${shot.startFrame}) must equal preceding shot end frame (${currentFrame}); no gaps or overlaps allowed`,
      );
    }

    if (!Number.isInteger(shot.endFrameExclusive) || shot.endFrameExclusive <= shot.startFrame) {
      throw new Error(`shots[${index}].endFrameExclusive must be greater than startFrame`);
    }

    const durationFrames = shot.endFrameExclusive - shot.startFrame;
    const backgroundId = shot.backgroundId ?? defaultBackgroundId ?? "sisters-room";
    if (!registeredBackgroundIds.has(backgroundId)) {
      throw new Error(`shots[${index}].backgroundId '${backgroundId}' is not a registered background`);
    }

    if (shot.shotType === "talk-to-camera") {
      const resolvedPoseId = resolvePuppetPoseId(shot.poseId ?? "neutral-listening");
      if (poseRegistry?.byId && !poseRegistry.byId.has(resolvedPoseId)) {
        throw new Error(`shots[${index}].poseId '${shot.poseId}' is not a registered puppet pose`);
      }
      if (resolvedApprovals && !resolvedApprovals.approvedSet.has(resolvedPoseId)) {
        const entry = resolvedApprovals.byId.get(resolvedPoseId);
        const decision = entry ? entry.decision : "unregistered";
        throw new Error(
          `shots[${index}].poseId '${shot.poseId}' is not approved for performance auto-pick (status: ${decision})`,
        );
      }
      if (shot.otsGraphic !== undefined) {
        if (typeof shot.otsGraphic !== "object" || shot.otsGraphic === null) {
          throw new Error(`shots[${index}].otsGraphic must be an object`);
        }
        exactKeys(
          shot.otsGraphic,
          ["badge", "headline", "image", "image2", "swapAtFrame", "subtext", "entranceDelayFrames", "durationFrames"],
          `shots[${index}].otsGraphic`,
        );
        if (shot.otsGraphic.headline !== undefined && typeof shot.otsGraphic.headline !== "string") {
          throw new Error(`shots[${index}].otsGraphic.headline must be a string`);
        }
        if (shot.otsGraphic.badge !== undefined && typeof shot.otsGraphic.badge !== "string") {
          throw new Error(`shots[${index}].otsGraphic.badge must be a string`);
        }
        if (shot.otsGraphic.image2 !== undefined && typeof shot.otsGraphic.image2 !== "string") {
          throw new Error(`shots[${index}].otsGraphic.image2 must be a string`);
        }
        if (
          shot.otsGraphic.swapAtFrame !== undefined &&
          (!Number.isInteger(shot.otsGraphic.swapAtFrame) || shot.otsGraphic.swapAtFrame < 1)
        ) {
          throw new Error(`shots[${index}].otsGraphic.swapAtFrame must be an integer >= 1`);
        }
      }
    }

    if (shot.shotType === "chibi-commentary") {
      const allowedChibiPoses = new Set([
        ...(assets.chibiFrames?.poses ?? []).map((p) => p.id),
        "talk-gesture",
        "present-card",
        "think-chin",
        "shrug-open",
        "point-emphasis",
      ]);
      if (shot.chibiPose && !allowedChibiPoses.has(shot.chibiPose)) {
        throw new Error(`shots[${index}].chibiPose '${shot.chibiPose}' is not a registered chibi pose`);
      }
      if (shot.chibiRoutine !== undefined) {
        if (!Array.isArray(shot.chibiRoutine) || shot.chibiRoutine.length === 0) {
          throw new Error(`shots[${index}].chibiRoutine must be a non-empty array of pose IDs`);
        }
        for (const pose of shot.chibiRoutine) {
          if (!allowedChibiPoses.has(pose)) {
            throw new Error(`shots[${index}].chibiRoutine pose '${pose}' is not a valid chibi hold pose`);
          }
        }
      }
      if (shot.card !== undefined) {
        if (typeof shot.card !== "object" || shot.card === null) {
          throw new Error(`shots[${index}].card must be an object`);
        }
        exactKeys(shot.card, ["badge", "headline", "quote", "theme", "icon", "image"], `shots[${index}].card`);
        if (typeof shot.card.badge !== "string" || shot.card.badge.trim().length < 1) {
          throw new Error(`shots[${index}].card.badge must be a non-empty string`);
        }
        if (typeof shot.card.headline !== "string" || shot.card.headline.trim().length < 1) {
          throw new Error(`shots[${index}].card.headline must be a non-empty string`);
        }
      }
    }

    if (shot.shotType === "text-card") {
      if (typeof shot.text !== "string" || shot.text.trim().length < 1) {
        throw new Error(`shots[${index}] of type 'text-card' requires a non-empty text string`);
      }
      if (shot.highlights !== undefined) {
        if (!Array.isArray(shot.highlights)) {
          throw new Error(`shots[${index}].highlights must be an array`);
        }
        for (let hIndex = 0; hIndex < shot.highlights.length; hIndex += 1) {
          const hl = shot.highlights[hIndex];
          exactKeys(hl, ["phrase", "color"], `shots[${index}].highlights[${hIndex}]`);
          if (typeof hl.phrase !== "string" || !hl.phrase) {
            throw new Error(`shots[${index}].highlights[${hIndex}].phrase must be a non-empty string`);
          }
          if (!HEX_COLOR.test(hl.color ?? "")) {
            throw new Error(`shots[${index}].highlights[${hIndex}].color must be a 6-digit hex color like #00b4d8`);
          }
        }
      }
    }

    if (shot.shotType === "b-roll") {
      if (shot.motion !== undefined) {
        const allowedMotions = ["zoom-in", "zoom-out", "pan-left", "pan-right", "pan-up", "pan-down"];
        if (!allowedMotions.includes(shot.motion)) {
          throw new Error(`shots[${index}].motion must be one of: ${allowedMotions.join(", ")}`);
        }
      }
    }

    currentFrame = shot.endFrameExclusive;

    validatedShots.push({
      index,
      id: shot.id,
      shotType: shot.shotType,
      startFrame: shot.startFrame,
      endFrameExclusive: shot.endFrameExclusive,
      durationFrames,
      backgroundId,
      poseId: shot.shotType === "talk-to-camera" ? resolvePuppetPoseId(shot.poseId ?? "neutral-listening") : null,
      text: shot.text ?? null,
      highlights: shot.highlights ?? [],
      chibiPose: shot.chibiPose ?? "present-card",
      chibiRoutine: Array.isArray(shot.chibiRoutine) && shot.chibiRoutine.length > 1
        ? shot.chibiRoutine
        : deriveChibiRoutine(shot.chibiRoutine?.[0] ?? shot.chibiPose ?? "present-card", durationFrames),
      topicMedia: shot.topicMedia ?? null,
      brollMedia: shot.brollMedia ?? null,
      motion: shot.motion ?? "zoom-in",
      card: shot.card ?? null,
      otsGraphic: shot.otsGraphic ?? null,
      rationale: shot.rationale ?? null,
    });
  }

  if (currentFrame !== expectedTotalFrames) {
    throw new Error(
      `shots timeline ends at frame ${currentFrame}, but measured audio requires ${expectedTotalFrames} frames`,
    );
  }

  return {
    schemaVersion: MULTI_SHOT_SCHEMA,
    totalFrames: expectedTotalFrames,
    durationSeconds: expectedTotalFrames / 24,
    audioDurationSeconds,
    shots: validatedShots,
  };
}

/**
 * Heuristically detects semantic themes, badges, icons, and chibi reaction poses
 * from a phrase or sentence text.
 */
export function analyzeSentenceSemantics(text) {
  const lower = text.toLowerCase();

  let theme = "warm-red";
  let icon = "star";
  let chibiPose = "present-open";
  let badge = "KEY POINT";

  if (/\b(price|cost|dollar|money|expensive|charge|fee|wallet|retail|msrp|tag|discount|deal|sales)\b/i.test(lower)) {
    theme = "cold-blue";
    icon = "trophy";
    badge = "PRICE TAG";
    chibiPose = "think-chin";
  } else if (/\b(catch|ruin|tradeoff|warning|beware|trap|fine print|worst-case|clickbait|fake|scam)\b/i.test(lower)) {
    theme = "warm-red";
    icon = "star";
    badge = "THE CATCH";
    chibiPose = "shrug-open";
  } else if (/\b(leak|leaks|rumor|insider|report|sources|scoop|unconfirmed)\b/i.test(lower)) {
    theme = "energy-orange";
    icon = "clash";
    badge = "INSIDER SCOOP";
    chibiPose = "point-emphasis";
  } else if (/\b(food|eat|eating|dinner|cook|cooking|greet|burger|burgers|snack|pizza|mom|kitchen)\b/i.test(lower)) {
    theme = "warm-red";
    icon = "burger";
    badge = "HOMEMADE";
    chibiPose = "talk-gesture";
  } else if (/\b(love|thank|thanks|heart|favorite|sweet|grateful)\b/i.test(lower)) {
    theme = "sunburst-gold";
    icon = "heart-paw";
    badge = "THE BEST";
    chibiPose = "present-card";
  } else if (/\b(rule|rules|train|training|discipline|disciplined|champion|trophy|win|best|master)\b/i.test(lower)) {
    theme = "emerald-green";
    icon = "trophy";
    badge = "THE GOLDEN RULE";
    chibiPose = "point-emphasis";
  } else if (/\b(chaos|clash|clashes|different|fight|versus|argue|disagree|styles)\b/i.test(lower)) {
    theme = "energy-orange";
    icon = "clash";
    badge = "THE CLASH";
    chibiPose = "shrug-open";
  } else if (/\b(puppy|puppies|dog|dogs|pet|pets|cat|cats|animal|animals|bark)\b/i.test(lower)) {
    theme = "cold-blue";
    icon = "puppy";
    badge = "REALITY CHECK";
    chibiPose = "think-chin";
  } else if (/\b(confused|confusion|why|what|how|lost|question|unsure)\b/i.test(lower)) {
    theme = "deep-purple";
    icon = "question";
    badge = "TOTAL CONFUSION";
    chibiPose = "think-chin";
  } else if (/\b(idea|ideas|think|thought|realize|discovery|aha)\b/i.test(lower)) {
    theme = "sunburst-gold";
    icon = "idea";
    badge = "BIG IDEA";
    chibiPose = "point-emphasis";
  }

  // Derive a punchy 2-4 word uppercase headline by filtering out weak stop words
  const STOP_WORDS = new Set([
    "a", "an", "the", "with", "to", "of", "and", "in", "for", "on", "is", "are",
    "just", "from", "that", "this", "they", "you", "we", "our", "your", "it", "its",
    "be", "been", "being", "have", "has", "had", "do", "does", "did", "but", "if",
    "or", "because", "as", "until", "while", "by", "about", "into", "through", "during",
    "before", "after", "above", "below", "between", "under", "then", "once", "here",
    "there", "when", "where", "why", "how", "all", "any", "both", "each", "few", "more",
    "most", "other", "some", "such", "no", "nor", "not", "only", "own", "same", "so",
    "than", "too", "very", "can", "will", "should", "now", "everyone", "nobody", "already"
  ]);

  const cleanWords = text.replace(/[^\w\s]/g, "").split(/\s+/).filter(Boolean);
  const meaningfulWords = cleanWords.filter((w) => !STOP_WORDS.has(w.toLowerCase()));
  const chosenWords = meaningfulWords.length >= 2 ? meaningfulWords : cleanWords;
  const headline = chosenWords.slice(0, Math.min(4, chosenWords.length)).join(" ").toUpperCase() || "TAKEAWAY";

  return { theme, icon, badge, headline, chibiPose };
}

/**
 * Groups transcript words into natural sentence/clause beats.
 */
export function groupTranscriptIntoBeats(words) {
  if (!Array.isArray(words) || words.length === 0) return [];
  const beats = [];
  let currentWords = [];

  for (let i = 0; i < words.length; i += 1) {
    const w = words[i];
    currentWords.push(w);

    const isLastWord = i === words.length - 1;
    const endsWithPunctuation = /[.!?]$/.test(w.text.trim());
    const durationMs = currentWords.at(-1).endMs - currentWords[0].startMs;
    const nextGapMs = !isLastWord ? words[i + 1].startMs - w.endMs : 0;

    // Break on sentence punctuation, a significant natural audio pause (> 350ms),
    // or when the clause reaches 3.5 - 6 seconds.
    if (isLastWord || ((endsWithPunctuation || nextGapMs >= 350 || durationMs >= 3500) && durationMs >= 1800)) {
      beats.push({
        text: currentWords.map((item) => item.text).join(" ").trim(),
        startMs: currentWords[0].startMs,
        endMs: currentWords.at(-1).endMs,
        words: [...currentWords],
      });
      currentWords = [];
    }
  }

  return beats;
}

const LONG_SHOT_SPLIT_FRAMES = 120; // > ~5s at 24fps triggers visual refresh / split cut
const BROLL_MOTIONS = ["zoom-in", "pan-right", "zoom-out", "pan-left"];

function createMediaCycler(brollMediaList = []) {
  const list = Array.isArray(brollMediaList) ? brollMediaList.filter(Boolean) : [];
  const uniqueCount = new Set(list).size;
  let cursor = 0;
  let lastUsed = null;
  return {
    hasMedia: list.length > 0,
    uniqueCount,
    next(avoidItem = null) {
      if (list.length === 0) return null;
      const forbid = avoidItem ?? lastUsed;
      let picked = list[cursor % list.length];
      cursor += 1;
      if (uniqueCount > 1 && picked === forbid) {
        for (let offset = 0; offset < list.length; offset += 1) {
          const alt = list[(cursor + offset) % list.length];
          if (alt !== forbid) {
            picked = alt;
            cursor += offset + 1;
            break;
          }
        }
      }
      lastUsed = picked;
      return picked;
    },
  };
}

function buildOtsGraphic({ badge, headline, text, shotDuration, mediaCycler }) {
  if (!mediaCycler.hasMedia) return undefined;
  const image = mediaCycler.next();
  const graphic = {
    badge,
    headline,
    image,
    subtext: text.length > 45 ? text.slice(0, 42) + "..." : text,
    entranceDelayFrames: 4,
    durationFrames: Math.max(1, shotDuration - 4),
  };
  if (shotDuration > LONG_SHOT_SPLIT_FRAMES && mediaCycler.uniqueCount >= 2) {
    const secondImage = mediaCycler.next(image);
    if (secondImage && secondImage !== image) {
      graphic.image2 = secondImage;
      graphic.swapAtFrame = Math.max(8, Math.floor(shotDuration / 2));
    }
  }
  return graphic;
}

function buildBrollShots({
  shotId,
  startFrame,
  endFrame,
  defaultBackgroundId,
  mediaCycler,
  preferredMotion = null,
  brollCountStart = 0,
  canSplit = true,
}) {
  const shotDuration = endFrame - startFrame;
  let brollCount = brollCountStart;

  if (canSplit && shotDuration > LONG_SHOT_SPLIT_FRAMES && mediaCycler.uniqueCount >= 2) {
    const midFrame = startFrame + Math.floor(shotDuration / 2);
    const firstMedia = mediaCycler.next();
    brollCount += 1;
    const firstMotion = preferredMotion || BROLL_MOTIONS[brollCount % BROLL_MOTIONS.length];

    const secondMedia = mediaCycler.next(firstMedia);
    brollCount += 1;
    const secondMotion = BROLL_MOTIONS.find((m) => m !== firstMotion) || BROLL_MOTIONS[brollCount % BROLL_MOTIONS.length];

    return {
      brollCount,
      shots: [
        {
          id: `${shotId}-a`,
          shotType: "b-roll",
          startFrame,
          endFrameExclusive: midFrame,
          backgroundId: defaultBackgroundId,
          brollMedia: firstMedia,
          motion: firstMotion,
        },
        {
          id: `${shotId}-b`,
          shotType: "b-roll",
          startFrame: midFrame,
          endFrameExclusive: endFrame,
          backgroundId: defaultBackgroundId,
          brollMedia: secondMedia,
          motion: secondMotion,
        },
      ],
    };
  }

  const brollMedia = mediaCycler.next();
  brollCount += 1;
  return {
    brollCount,
    shots: [
      {
        id: shotId,
        shotType: "b-roll",
        startFrame,
        endFrameExclusive: endFrame,
        backgroundId: defaultBackgroundId,
        brollMedia,
        motion: preferredMotion || BROLL_MOTIONS[brollCount % BROLL_MOTIONS.length],
      },
    ],
  };
}

/**
 * Automatically derives an intelligent, rhythmic multi-shot plan
 * from a word-timestamped transcript.
 */
export function deriveMultiShotPlan({
  transcript,
  audioDurationSeconds,
  defaultBackgroundId = "sisters-room",
  brollMediaList = [],
  script = null,
}) {
  const totalFrames = Math.max(1, Math.round(audioDurationSeconds * 24));

  if (!transcript || !Array.isArray(transcript.words) || transcript.words.length === 0) {
    return {
      schemaVersion: MULTI_SHOT_SCHEMA,
      title: "Automatic Video",
      totalDurationFrames: totalFrames,
      shots: [
        {
          id: "shot-01",
          shotType: "talk-to-camera",
          startFrame: 0,
          endFrameExclusive: totalFrames,
          backgroundId: defaultBackgroundId,
          poseId: "neutral-listening",
        },
      ],
    };
  }

  const beats = groupTranscriptIntoBeats(transcript.words);
  if (beats.length === 0) {
    return {
      schemaVersion: MULTI_SHOT_SCHEMA,
      title: transcript.text ? transcript.text.slice(0, 60) : "Automatic Video",
      totalDurationFrames: totalFrames,
      shots: [
        {
          id: "shot-01",
          shotType: "talk-to-camera",
          startFrame: 0,
          endFrameExclusive: totalFrames,
          backgroundId: defaultBackgroundId,
          poseId: "neutral-listening",
        },
      ],
    };
  }

  // Attach authored script headlines and badges to transcript beats by aligned time span
  attachAuthoredBeatMetadata(beats, transcript, script);

  // Plan shots from beats with natural video commentary pacing:
  // - talk-to-camera is the primary anchor (~75% of runtime)
  // - neutral-listening is the home baseline, alternating with active punctuation
  // - Chibi commentary is used at most 1-2 times as comedic cutaway
  // - Text card is used at most once for key quote/stat (unless b-roll is supplied)
  const shots = [];
  let currentFrame = 0;
  let lastPoseId = null;

  // Decide cutaway indices for deterministic fallback
  const chibiIndices = new Set();
  const textCardIndices = new Set();
  const brollIndices = new Set();

  if (beats.length >= 3) {
    // Single chibi cutaway around 35-40% through video
    chibiIndices.add(Math.floor(beats.length * 0.35));
  }
  if (beats.length >= 7) {
    // Optional second chibi cutaway around 70% if video is long
    chibiIndices.add(Math.floor(beats.length * 0.7));
  }
  if (brollMediaList && brollMediaList.length > 0) {
    // Distribute b-roll cutaways across the video so all media is showcased
    if (beats.length >= 7) {
      const broll1 = Math.floor(beats.length * 0.22);
      const broll2 = Math.floor(beats.length * 0.55);
      if (broll1 > 0 && !chibiIndices.has(broll1)) brollIndices.add(broll1);
      if (broll2 > 0 && !chibiIndices.has(broll2) && broll2 < beats.length - 1) brollIndices.add(broll2);
      if ((beats.length >= 9 && brollMediaList.length >= 3) || (beats.length >= 8 && brollMediaList.length >= 5)) {
        const broll3 = Math.floor(beats.length * 0.80);
        if (broll3 > 0 && !chibiIndices.has(broll3) && broll3 < beats.length - 1) brollIndices.add(broll3);
      }
    } else if (beats.length >= 4) {
      const broll1 = Math.floor(beats.length * 0.55);
      if (broll1 > 0 && !chibiIndices.has(broll1)) brollIndices.add(broll1);
      if (beats.length >= 5 && brollMediaList.length >= 2) {
        const broll2 = Math.floor(beats.length * 0.75);
        if (broll2 > 0 && !chibiIndices.has(broll2) && broll2 < beats.length - 1) brollIndices.add(broll2);
      }
    } else {
      const broll1 = 1;
      if (!chibiIndices.has(broll1) && broll1 < beats.length - 1) brollIndices.add(broll1);
    }
  } else if (beats.length >= 5) {
    const textIdx = Math.floor(beats.length * 0.55);
    if (!chibiIndices.has(textIdx)) textCardIndices.add(textIdx);
  }

  const approvedPoses = getApprovedPerformancePoses();
  const activePoses = approvedPoses.filter((poseId) => poseId !== "neutral-listening");
  if (activePoses.length === 0) activePoses.push("neutral-listening");
  let activePoseIndex = 0;
  let brollCount = 0;
  const mediaCycler = createMediaCycler(brollMediaList);

  for (let bIndex = 0; bIndex < beats.length; bIndex += 1) {
    const beat = beats[bIndex];
    const isFirst = bIndex === 0;
    const isLast = bIndex === beats.length - 1;

    let endFrame = isLast ? totalFrames : Math.round((beat.endMs / 1000) * 24);
    if (endFrame <= currentFrame) endFrame = currentFrame + 24;
    if (isLast) endFrame = totalFrames;

    const shotId = `shot-${String(bIndex + 1).padStart(2, "0")}`;
    const semantics = analyzeSentenceSemantics(beat.text);

    let shotType = "talk-to-camera";
    if (isFirst || isLast) {
      shotType = "talk-to-camera";
    } else if (chibiIndices.has(bIndex)) {
      shotType = "chibi-commentary";
    } else if (brollIndices.has(bIndex)) {
      shotType = "b-roll";
    } else if (textCardIndices.has(bIndex)) {
      shotType = "text-card";
    }

    if (shotType === "talk-to-camera") {
      let chosenPose = "neutral-listening";
      // Natural cadence: if previous was active gesture, return to neutral baseline.
      if (lastPoseId && lastPoseId !== "neutral-listening") {
        chosenPose = "neutral-listening";
      } else if (!isFirst && bIndex % 2 === 1) {
        chosenPose = activePoses[activePoseIndex % activePoses.length];
        activePoseIndex += 1;
      }
      lastPoseId = chosenPose;

      // Attach OTS graphic to talk-to-camera shots when media is available & pose clears headline box
      let otsGraphic = undefined;
      const prevWasOts = Boolean(shots.at(-1)?.otsGraphic);
      const effectiveHeadline = beat.cardHeadline?.trim()?.toUpperCase() || semantics.headline;
      const effectiveBadge = beat.cardBadge?.trim()?.toUpperCase() || semantics.badge;
      const headlineBlocked = Boolean(effectiveHeadline && poseBlocksOtsHeadline(chosenPose));
      if (!isFirst && !isLast && mediaCycler.hasMedia && !prevWasOts && !headlineBlocked) {
        otsGraphic = buildOtsGraphic({
          badge: effectiveBadge || "KEY POINT",
          headline: effectiveHeadline,
          text: beat.text,
          shotDuration: endFrame - currentFrame,
          mediaCycler,
        });
      }

      shots.push({
        id: shotId,
        shotType: "talk-to-camera",
        startFrame: currentFrame,
        endFrameExclusive: endFrame,
        backgroundId: defaultBackgroundId,
        poseId: chosenPose,
        ...(otsGraphic ? { otsGraphic } : {}),
      });
    } else if (shotType === "chibi-commentary") {
      lastPoseId = null;
      const shotDuration = endFrame - currentFrame;
      const cardMedia = mediaCycler.next();
      const effectiveHeadline = beat.cardHeadline?.trim()?.toUpperCase() || semantics.headline;
      const effectiveBadge = beat.cardBadge?.trim()?.toUpperCase() || semantics.badge;

      shots.push({
        id: shotId,
        shotType: "chibi-commentary",
        startFrame: currentFrame,
        endFrameExclusive: endFrame,
        backgroundId: defaultBackgroundId,
        chibiPose: semantics.chibiPose,
        chibiRoutine: deriveChibiRoutine(semantics.chibiPose, shotDuration),
        card: {
          badge: effectiveBadge,
          headline: effectiveHeadline,
          quote: beat.text.length > 60 ? beat.text.slice(0, 57) + "..." : beat.text,
          theme: semantics.theme,
          icon: semantics.icon,
          ...(cardMedia ? { image: cardMedia } : {}),
        },
      });
    } else if (shotType === "b-roll") {
      lastPoseId = null;
      const canSplit = shots.length + (beats.length - bIndex) < MAX_SHOTS - 1;
      const built = buildBrollShots({
        shotId,
        startFrame: currentFrame,
        endFrame,
        defaultBackgroundId,
        mediaCycler,
        brollCountStart: brollCount,
        canSplit,
      });
      brollCount = built.brollCount;
      shots.push(...built.shots);
    } else if (shotType === "text-card") {
      lastPoseId = null;
      const words = beat.text.split(/\s+/);
      const highlightPhrase = words.slice(Math.max(0, words.length - 3)).join(" ");
      shots.push({
        id: shotId,
        shotType: "text-card",
        startFrame: currentFrame,
        endFrameExclusive: endFrame,
        backgroundId: defaultBackgroundId,
        text: beat.text,
        highlights: [
          { phrase: highlightPhrase, color: semantics.theme === "cold-blue" ? "#00b4d8" : "#f77f00" },
        ],
      });
    }

    currentFrame = endFrame;
  }

  if (shots.length > 0 && currentFrame < totalFrames) {
    shots.at(-1).endFrameExclusive = totalFrames;
  }

  return {
    schemaVersion: MULTI_SHOT_SCHEMA,
    title: transcript.text ? transcript.text.slice(0, 60) : "Automatic Video",
    totalDurationFrames: totalFrames,
    shots,
  };
}


export { MULTI_SHOT_SCHEMA };


