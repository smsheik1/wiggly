// The acting director: once the shots are planned, the operating agent reads the timed words and decides, phrase by
// phrase, what Shaz is DOING to the viewer (performance.json). Rule 13: the agent is the author; this file only gives
// it the method, the vocabulary and the words, checks its answer against the hard rules, and fails loudly.
import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";

import { AgentOutputError, AgentUnavailableError, askActiveAgent } from "../../v3/lib/agent-bridge.ts";
import { STORY_PLAN_FILE } from "../../v3/public/format-repositories/shaz-puppet-runtime-v1/runtime/render-story.mjs";
import {
  CLOSING_FACES,
  FACES,
  FRAMES_PER_MOVE,
  HANDS,
  LEANS,
  MAX_GLANCES,
  MAX_STILL_FRAMES,
  MAX_UPSET_FRAMES,
  MIN_BIG_GAP_FRAMES,
  MOVES,
  OPENING_TURN_FRAMES,
  PERFORMANCE_FILE,
  PERFORMANCE_SCHEMA,
  PerformanceError,
  validatePerformance,
  wordFrames,
} from "../../v3/public/format-repositories/shaz-puppet-runtime-v1/runtime/performance.mjs";
import { FPS } from "../../v3/public/format-repositories/shaz-puppet-runtime-v1/runtime/story-plan.mjs";
import { StoryDirectorError, planStoryWithAgent } from "./story-director.mjs";

export const ACTING_RECEIPT_FILE = "acting-director-receipt.json";

export class ActingDirectorError extends StoryDirectorError {
  constructor(message, attempts = [], options) {
    super(message, attempts, options);
    this.name = "ActingDirectorError";
  }
}

// The take the user approved on 2026-12-23 ("so much better"), as a worked example of the method.
const WORKED_EXAMPLE = [
  ['"Tesla\'s first privately owned Cybercab"', "nosy: listens in, he can't believe his ears", "hit / listen / very-close / curious"],
  ['"drove itself home,"', "the turn: it did WHAT? thrown back, loving it", "hit / open / far-back / delighted"],
  ['"then needed a touchscreen"', "holds us up: but wait", "hit / finger / close / curious"],
  ['"joystick to reach the driveway"', "smile drops, deadpan", "ease / finger / center / flat"],
  ['"So Matt Holm"', "settles into storytelling, other hand", "hit / tell / back / happy"],
  ['"like a mobile game character"', "plays the character, rocking side to side (3 small moves)", "hit / float / far-back / happy, then ease / float / forward, ease / float / back"],
  ['"at walking speed."', "creeps forward as slowly as the car", "slow / float / very-close / happy"],
  ['"and you can\'t even resell it"', "pleads with us", "hit / open / close / worried"],
  ['"Marques Brownlee bet"', "leans in to gossip", "hit / hip / very-close / happy"],
  ['"his hair"', "points at his own hair", "hit / temple / back / happy"],
  ['"So he just posted a gold trimmer."', "enjoys the punchline", "pop / open / very-close / smug"],
  ['"Would you trust a car with no normal controls?"', "really asks us, very still", "slow / heart / close / sincere"],
  ['"Or are you keeping your steering wheel?"', "bounces back, turning a pretend wheel (3 small moves)", "hit / hold / back / delighted, then ease / hold / forward, ease / hold / back"],
];

const table = (entries) => Object.entries(entries).map(([id, spec]) => `  - ${id}: ${spec.note}`);

/** The timed words, with pauses and what is on the screen above him. */
function wordLines(words, totalFrames, shots) {
  const starts = wordFrames(words);
  const lines = [];
  let shotIndex = -1;
  words.forEach((w, i) => {
    const now = shots.findIndex((s) => starts[i] >= s.startFrame && starts[i] < s.endFrameExclusive);
    if (now !== shotIndex && now >= 0) {
      shotIndex = now;
      const s = shots[now];
      lines.push(s.top?.type === "card"
        ? `      [${s.startFrame}-${s.endFrameExclusive}: a full-screen card covers him; nothing he does here is seen]`
        : `      [${s.startFrame}-${s.endFrameExclusive} photo above him: ${s.why ?? ""}]`);
    }
    const gap = Math.round((((words[i + 1]?.startMs ?? (totalFrames / FPS) * 1000) - w.endMs) / 1000) * FPS);
    lines.push(`${String(starts[i]).padStart(4)}  ${w.text}${gap >= 5 ? `   (pause, ${gap} frames)` : ""}`);
  });
  return lines;
}

export function buildActingPrompt({ story = {}, script = null, words, totalFrames, shots = [], recent = [], recentOpenings = [] }) {
  const budget = Math.max(4, Math.floor(totalFrames / FRAMES_PER_MOVE));
  return [
    "You are the character animator for Shaz, a cartoon boy who tells news stories to kids and teens in a 9:16 short.",
    "He stands in the bottom half of the screen, seen from the waist up, talking straight to the viewer. Lip-sync, blinks,",
    "wind-ups, settles and follow-through are automatic. You decide the ACTING.",
    "",
    "WHO HE IS: shameless, playful and light-hearted. He says cheeky things with an easy smile, as if it's nothing.",
    "Never a villain, never scheming, never truly guilty or gloomy.",
    "",
    "THE METHOD (this is what makes it good):",
    "1. Read the whole script as if you heard it. Split it into phrases.",
    "2. For each phrase decide what he is DOING TO THE VIEWER: showing off, holding us up ('but wait'), confiding, gossiping,",
    "   pleading, warning, teasing, acting something out, really asking. Not a general mood, and not an illustration of the loudest word.",
    "3. Pick the ONE pose that does that. If the line says an action his body can really do (creeping slowly,",
    "   pointing at his hair), act it out. Never mime an object: his hands are empty, so a pretend puppy, box, phone or game",
    "   controller only looks like hands in the air. Test it: with the sound off, would we know what he is doing?",
    "4. Give every phrase a DIFFERENT feeling from the one before. The switch is what keeps people watching.",
    "   Be serious or honest for one to three seconds only, then go back to being happy. Always end happy and confident.",
    "5. Contrast the movement too: after a busy phrase, a still one. Right before a joke lands, stillness is funnier than a gesture.",
    "   Inside a phrase use nothing, or one or two small 'ease' moves. He should be still for about a second between moves.",
    "",
    "THE OPENING (the first 3 seconds decide whether people stay or scroll, so plan these before anything else):",
    "- His first pose is what THIS news does to HIM. Read the first words and choose from the whole vocabulary: outraged (claws), nosy",
    "  (listen), refusing (stop), heartbroken (heart), showing off (hips), sly approval (thumb), a secret thought (temple), a warning",
    "  (finger), amazed (open), caught out (down), cheering (fists). Do not reach for cheering by default: most news is not a party.",
    "  Never present the photo; it is already on the screen. The engine snaps him into it from the opposite pose, so choose a strong, clear shape.",
    `- Find the surprising word in the opening line. On it, by frame ${OPENING_TURN_FRAMES}, he turns: a big move into different hands and the`,
    "  OPPOSITE feeling. Proud, then 'banned': caught out. Outraged, then 'free': sly approval. The flip is the hook.",
    "- With the sound off, the two poses alone should make someone wonder what just happened.",
    "",
    "WHAT GOOD LOOKS LIKE (a finished video; move / hands / lean / face). Learn the thinking; do not copy the sequence:",
    ...WORKED_EXAMPLE.map(([line, doing, pick]) => `  ${line}: ${doing} -> ${pick}`),
    "",
    `Story: ${story.title || script?.title || ""}`,
    `Length: ${totalFrames} frames at ${FPS} fps (${(totalFrames / FPS).toFixed(1)}s).`,
    "Words, each with the frame it starts on:",
    ...wordLines(words, totalFrames, shots),
    "",
    "VOCABULARY",
    "move (how he gets into the pose):",
    ...table(MOVES),
    "hands:",
    ...table(HANDS),
    "lean (whole body):",
    ...table(LEANS),
    "face (his eyes stay on the viewer):",
    ...table(FACES),
    `glance: optional true on a move: his eyes flick up to the photo for a moment. At most ${MAX_GLANCES} in the video, only where he refers to it.`,
    ...(recentOpenings.length ? [`The last videos opened with ${[...new Set(recentOpenings)].join(", ")}: this one must open with something else.`] : []),
    ...(recent.length ? ["", "HIS LAST VIDEOS. Open differently, and do not repeat their run of gestures:", ...recent.map((r) => `  - ${r}`)] : []),
    "",
    "HARD RULES (an answer that breaks one is rejected):",
    "1. The first move is at 0. Every other move is at the start frame of the word it belongs to; the engine starts him slightly early so the pose lands on the word.",
    `2. At most ${budget} moves in total, small ones included. Big moves (hit, pop, drop) at least ${MIN_BIG_GAP_FRAMES} frames apart.`,
    `   Leave each move time to finish: ${Object.entries(MOVES).map(([id, m]) => `${id} ${m.settle + 2}`).join(", ")} frames before the next one.`,
    "3. A big move goes into different hands from the ones he has. An 'ease' or 'slow' must change hands or lean.",
    "   A face change needs a move, so put it on the move that starts the phrase.",
    `4. No stretch longer than ${MAX_STILL_FRAMES} frames without any move.`,
    `5. Upset faces (${Object.entries(FACES).filter(([, f]) => f.upset).map(([id]) => id).join(", ")}) for at most ${MAX_UPSET_FRAMES} frames in a row.`,
    `6. The last face is one of: ${CLOSING_FACES.join(", ")}. The last move leaves at least 12 frames to land.`,
    "7. Never celebrate bad news or joke with his body about someone being hurt.",
    "",
    "Return ONLY this JSON object, no markdown fences, no commentary:",
    "{",
    `  "schemaVersion": "${PERFORMANCE_SCHEMA}",`,
    '  "moves": [',
    '    { "at": 0, "words": "the phrase it covers", "doing": "what he is doing to the viewer", "move": "...", "hands": "...", "lean": "...", "face": "..." },',
    '    { "at": 66, "words": "...", "doing": "...", "move": "...", "hands": "...", "lean": "...", "face": "...", "glance": true }',
    "  ]",
    "}",
  ].join("\n");
}

/** The moves of the last few videos, newest first. */
function readRecentMoves(runDirectory, limit) {
  const parent = path.dirname(runDirectory);
  if (!fsSync.existsSync(parent)) return [];
  const names = fsSync.readdirSync(parent, { withFileTypes: true })
    .filter((e) => e.isDirectory() && e.name !== path.basename(runDirectory) && fsSync.existsSync(path.join(parent, e.name, PERFORMANCE_FILE)))
    .map((e) => e.name).sort().reverse();
  const out = [];
  for (const name of names) {
    if (out.length >= limit) break;
    try {
      const { moves } = JSON.parse(fsSync.readFileSync(path.join(parent, name, PERFORMANCE_FILE), "utf8"));
      if (moves[0].hands) out.push(moves);
    } catch {
      // A half-written sibling run says nothing about what was published.
    }
  }
  return out;
}

/** How the last few videos were acted, so the next one does not repeat them. */
export function readRecentPerformances(runDirectory, limit = 4) {
  return readRecentMoves(runDirectory, limit).map((moves) => {
    const hands = moves.map((m) => m.hands).filter((h, i, list) => h !== list[i - 1]);
    return `opens ${moves[0].hands}/${moves[0].face}, closes ${moves.at(-1).hands}/${moves.at(-1).face}; hands: ${hands.join(" > ")}`;
  });
}

/** The gesture each of the last few videos opened with. */
export const readRecentOpenings = (runDirectory, limit = 3) => readRecentMoves(runDirectory, limit).map(([first]) => first.hands);

/** Asks the operating agent for the acting, checks it, retries with the exact problems, and writes performance.json. */
export async function planPerformanceWithAgent({
  runDirectory, script = null, story = {}, transcript, totalFrames, plan, config = {}, maxAttempts = 3, recent = null,
  recentOpenings = readRecentOpenings(runDirectory), askAgentFn = askActiveAgent,
}) {
  const words = transcript?.words;
  if (!words?.length) throw new ActingDirectorError("acting director needs a timed transcript with words.");
  const basePrompt = buildActingPrompt({
    story, script, words, totalFrames, shots: plan.shots, recent: recent ?? readRecentPerformances(runDirectory), recentOpenings,
  });
  const agent = config.directorAgent || config.writerAgent || "agy";
  const model = config.directorModel !== undefined ? config.directorModel : (agent === "claude" ? config.judgeModel : undefined);
  const attempts = [];
  let problems = null;
  let last = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const startedAt = Date.now();
    const prompt = problems
      ? [
          basePrompt,
          "",
          `YOUR PREVIOUS ANSWER (attempt ${attempt - 1}/${maxAttempts}) WAS REJECTED. Fix every problem and return the whole corrected JSON:`,
          ...problems.map((p) => `- ${p}`),
          last ? `Previous answer: ${JSON.stringify(last).slice(0, 8000)}` : "Previous output was not valid JSON.",
        ].join("\n")
      : basePrompt;
    try {
      last = null;
      last = await askAgentFn(prompt, {
        agent,
        ...(model ? { model } : {}),
        effort: config.directorEffort || "high",
        timeoutMs: config.agentTimeoutMs || 600_000,
        requireJson: true,
      });
      const performance = validatePerformance(last, { totalFrames, words, shots: plan.shots, recentOpenings });
      attempts.push({ attempt, ok: true, durationMs: Date.now() - startedAt });
      await fs.writeFile(path.join(runDirectory, PERFORMANCE_FILE), `${JSON.stringify(performance, null, 2)}\n`);
      await fs.writeFile(path.join(runDirectory, ACTING_RECEIPT_FILE), `${JSON.stringify({
        schemaVersion: 1, director: "acting-agent", agent, model: model ?? null, attempts,
      }, null, 2)}\n`);
      return { performance, attempts };
    } catch (err) {
      if (err instanceof AgentUnavailableError || err?.name === "AgentUnavailableError") throw err;
      problems = err instanceof PerformanceError ? err.problems
        : [err instanceof AgentOutputError ? "your output was not one valid JSON object" : (err?.message || String(err))];
      attempts.push({ attempt, ok: false, problems, durationMs: Date.now() - startedAt });
    }
  }
  throw new ActingDirectorError(
    `Acting director failed after ${maxAttempts} attempt(s). Last problems:\n- ${(problems ?? ["unknown"]).join("\n- ")}`,
    attempts,
  );
}

/** The whole direction of one video: the shots first, then Shaz's acting over them. */
export async function directStoryWithAgent(options) {
  const shots = await planStoryWithAgent(options);
  try {
    const acting = await planPerformanceWithAgent({ ...options, plan: shots.plan });
    return { plan: shots.plan, performance: acting.performance, attempts: [...shots.attempts, ...acting.attempts] };
  } catch (err) {
    // Shots without acting cannot be rendered; do not leave a half-directed run behind.
    await fs.rm(path.join(options.runDirectory, STORY_PLAN_FILE), { force: true });
    throw err;
  }
}
