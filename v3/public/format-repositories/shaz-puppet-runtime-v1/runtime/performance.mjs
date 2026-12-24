// Shaz's acting for one video. The acting agent decides what he is DOING to the viewer in each phrase and picks from
// the vocabulary below (performance.json); this file turns those choices into one full set of rig values per frame:
// wind-ups and settles, hands that trail the arm, blinks that hide face changes, and a mouth that fits the mood.
// Every number here comes from takes the user approved (closet line and Tesla short, 2026-12-23), which were built from
// the artist's own keys in ShazEp05_v3.xstage. Passive: it never chooses a move, a pose or a feeling.
import { FPS } from "./story-plan.mjs";

export const PERFORMANCE_SCHEMA = "shaz-performance-v1";
export const PERFORMANCE_FILE = "performance.json";

const HIP_RIGHT = { ra: 16, rf: -98, R: 9 };
const HIP_LEFT = { la: -46, lf: 102, L: 9 };
const DOWN_LEFT = { la: 4, lf: 4, L: 1 };
const DOWN_RIGHT = { ra: -26, rf: -4, R: 1 };

/** Both arms and hand drawings of every gesture. "Left" and "right" are the viewer's. All fit the phone frame. */
export const HANDS = Object.freeze({
  show: { la: -12, lf: -108, L: 2, ...HIP_RIGHT, note: "left palm out, other hand on hip: showing or presenting something" },
  "show-right": { ...HIP_LEFT, ra: -4, rf: 108, R: 2, note: "right palm out, other hand on hip: telling the next part" },
  tell: { ...DOWN_LEFT, ra: -4, rf: 108, R: 2, note: "right palm out, other arm loose: relaxed storytelling" },
  open: { la: -12, lf: -106, L: 2, ra: -4, rf: 106, R: 2, note: "both palms open: impressed, pleading, or a big easy shrug" },
  finger: { la: -16, lf: -126, L: 7, ...HIP_RIGHT, note: "one finger up: 'but wait', a catch, a warning, a sure prediction" },
  "finger-right": { ...DOWN_LEFT, ra: -6, rf: 122, R: 3, note: "the other finger up: a second point, 'and another thing'" },
  hips: { ...HIP_LEFT, ...HIP_RIGHT, note: "both hands on hips: bragging, unbothered, a joke said with only his face" },
  hip: { ...DOWN_LEFT, ...HIP_RIGHT, note: "one hand on hip, other arm down: gossip, leaning in to tell us something" },
  down: { ...DOWN_LEFT, ...DOWN_RIGHT, note: "arms down: frozen, caught out, a flat honest moment" },
  heart: { ...DOWN_LEFT, ra: 4, rf: -125, R: 1, note: "hand on his heart: sincere, touched, really asking" },
  temple: { la: -34, lf: -138, L: 7, ...HIP_RIGHT, tilt: -3, note: "points at his own head: hair, brains, an idea, 'think about it'" },
  listen: { ...DOWN_LEFT, ra: -4, rf: 126, R: 7, note: "hand cupped by his ear: 'sorry, what?', waiting for our answer, eavesdropping" },
  float: { la: -6, lf: -114, L: 1, ra: -10, rf: 108, R: 1, note: "both hands floating palms down: acting out something that glides, hovers or creeps" },
  hold: { la: -7, lf: -122, L: 1, ra: -9, rf: 124, R: 1, note: "ONLY for turning a steering wheel, while he says steering, wheel or driving, and with an 'ease' to another lean so he really turns it. Never for any other object: the hands are empty, so it just looks like hands in the air" },
  claws: { la: -14, lf: -106, L: 12, ra: -4, rf: 112, R: 11, note: "fingers spread and tense: outrage, 'can you believe this?!'" },
  fists: { la: -12, lf: -112, L: 11, ra: -6, rf: 118, R: 10, note: "both fists up: excited, cheering, determined" },
  stop: { la: -13, lf: -110, L: 5, ...HIP_RIGHT, note: "flat hand up: 'hold on', 'no way', keeping us back" },
  thumb: { la: -10, lf: -116, L: 10, turnLeft: 38, ...HIP_RIGHT, note: "thumb up: cheeky approval, 'nice one'" },
});

/** Whole-body leans. Negative m tips him back, positive m brings him towards the viewer; the head goes with it. */
export const LEANS = Object.freeze({
  "far-back": { m: -5, note: "swept back: impressed, amazed" },
  back: { m: -3, note: "easy and proud: showing something off" },
  center: { m: 1, hy: 0.06, note: "upright: plain, steady" },
  forward: { m: 3, hy: 0.1, note: "a little towards us: friendly, sure" },
  close: { m: 5, hr: 2, hy: 0.17, note: "in close: warning, pleading, asking" },
  "very-close": { m: 6, hr: 2, hy: 0.2, note: "right up to us: gossip, a secret, relishing it" },
});

// Mouth shape for each lip-sync sound, for happy and for upset faces.
const HAPPY_MOUTH = { X: 1, A: 1, B: 4, C: 5, D: 2, E: 3, F: 3, G: 5, H: 5, I: 5, J: 4, K: 5 };
const UPSET_MOUTH = { X: 6, A: 6, B: 8, C: 7, D: 7, E: 3, F: 3, G: 8, H: 7, I: 8, J: 8, K: 7 };

/** Faces: eyelids (E), brows (B, height by), pupils (P) and which mouths he talks with. Eyes stay on the viewer. */
export const FACES = Object.freeze({
  happy: { E: 1, B: 9, by: 0.1, note: "friendly, smiling" },
  delighted: { E: 1, B: 9, by: 0.15, note: "brows right up: impressed, loving it" },
  smug: { E: 3, B: 9, by: 0.13, note: "smiling eyes: cheeky, shameless, enjoying the punchline" },
  curious: { E: 1, B: 1, by: 0.15, note: "level brows up, still smiling: 'but wait...'" },
  flat: { E: 1, B: 1, by: 0.07, upset: true, note: "smile gone: deadpan, unimpressed" },
  worried: { E: 1, B: 3, by: 0.12, upset: true, note: "worried brows: bad news, pleading" },
  sincere: { E: 1, B: 3, by: 0.09, upset: true, note: "soft and honest: really asking" },
  disbelief: { E: 1, B: 5, by: 0.1, upset: true, note: "'are you serious?'" },
  shocked: { E: 1, B: 1, by: 0.17, P: 4, upset: true, note: "tiny pupils, frozen: one big surprise at most" },
});
export const CLOSING_FACES = Object.freeze(["happy", "delighted", "smug"]);

const all = (curve) => ({ body: curve, upper: curve, fore: curve, head: curve });
const DIP_BIG = { hr: [10, 7, 2.5], dy: [-0.4, -0.5, -0.25], hy: [0.24, 0.15, -0.17] };
const DIP_SMALL = { hr: [5, 4, 1.5], dy: [-0.2, -0.25, -0.12], hy: [0.12, 0.08, -0.08] };
const HIT_CURVE = {
  body: [0.4, 0.51, 0.62, 0.81, 0.98, 1],
  upper: [0.03, 0.3, 0.75, 0.93, 0.99, 1],
  fore: [-0.04, 0.19, 0.67, 0.86, 0.98, 1],
  head: [0, 0.05, 0.3, 0.62, 0.96, 1],
};
/**
 * How he gets there, one value per drawing (2 frames). `lead`: frames he starts before the word, so the pose lands on it.
 * `settle`: frames until he is still again.
 */
export const MOVES = Object.freeze({
  pop: { curve: HIT_CURVE, dip: DIP_BIG, lead: 4, settle: 14, big: true, note: "deep dip, then bursts into the pose: the biggest moments only" },
  hit: { curve: HIT_CURVE, dip: DIP_SMALL, lead: 4, settle: 14, big: true, note: "small dip, then a crisp new pose: a new thought" },
  ease: { curve: all([0.1, 0.45, 0.8, 0.94, 1]), dip: null, lead: 2, settle: 12, note: "small smooth shift inside the same thought: a settle, a sway, a lean" },
  slow: { curve: all([0.04, 0.14, 0.3, 0.5, 0.69, 0.84, 0.94, 0.99, 1]), dip: null, lead: 6, settle: 20, note: "slow and gentle: turning sincere, or creeping along" },
  drop: {
    curve: { body: [0.3, 0.8, 1.06, 1], upper: [0.25, 0.8, 1.04, 1], fore: [0.15, 0.65, 1.06, 1], head: [0.15, 0.7, 1.08, 1] },
    dip: null, lead: 2, settle: 10, big: true, note: "arms fall at once: frozen, caught out",
  },
});

// Limits the agent's plan must respect.
export const MIN_BIG_GAP_FRAMES = 26; // at least ~1s for a pose to be read
export const FRAMES_PER_MOVE = 24; // on average no more than one move a second, small ones included
export const MAX_UPSET_FRAMES = 84; // serious moments stay short: 3.5s at most, then back to happy
export const MAX_GLANCES = 2;
export const MAX_STILL_FRAMES = 96; // 4s without any move reads as frozen
const GLANCE_GAZE = [-0.03, 0.17]; // up at the photo
const GLANCE_FRAMES = 18;
const FIRST_MOVE_FRAME = 3; // he snaps into his first pose at once: people decide to stay or scroll right here
// The opening. Until Dec 24, 2026 he stood in one presenting pose for the first 2.5 to 3 seconds of every video.
export const OPENING_TURN_FRAMES = 72; // his feeling flips on the surprising word within 3 seconds
export const NOT_OPENING_HANDS = Object.freeze(["show", "show-right", "tell", "hip"]);

export class PerformanceError extends Error {
  constructor(problems) {
    super(`Performance broke ${problems.length} rule(s):\n- ${problems.join("\n- ")}`);
    this.name = "PerformanceError";
    this.problems = problems;
  }
}

// `hold` is two empty hands in the air. It reads as a steering wheel only when he says so and turns it; used for a
// puppy, a game controller or "Mario Kart" (Dec 24, 2026) it made no sense.
const WHEEL_WORDS = /\b(steer\w*|wheels?|driv(e|es|ing))\b/i;

/** The frame each spoken word starts on. */
export function wordFrames(words) {
  return words.map((w) => Math.round((w.startMs / 1000) * FPS));
}

const overlap = (a, b, c, d) => Math.max(0, Math.min(b, d) - Math.max(a, c));

/** Spans where Shaz is on screen (a card shot covers him). */
export function visibleFrames(from, to, shots = []) {
  return to - from - shots.filter((s) => s.top?.type === "card").reduce((n, s) => n + overlap(from, to, s.startFrame, s.endFrameExclusive), 0);
}

/**
 * Checks the agent's acting against every hard rule and returns the tidy version, or throws PerformanceError with the
 * full list of problems so the agent can fix them. `recentOpenings`: the first gesture of the last few videos.
 */
export function validatePerformance(raw, { totalFrames, words, shots = [], recentOpenings = [] }) {
  const problems = [];
  const moves = raw?.moves;
  if (!Array.isArray(moves) || moves.length === 0) throw new PerformanceError(["'moves' must be a non-empty array"]);
  const starts = wordFrames(words);
  const known = (table, value, label) => {
    if (typeof value === "string" && Object.hasOwn(table, value)) return true;
    problems.push(`${label} '${value}' must be one of ${Object.keys(table).join(", ")}`);
    return false;
  };
  const tidy = moves.map((m, i) => {
    const label = `moves[${i}]`;
    if (!m || typeof m !== "object" || Array.isArray(m)) { problems.push(`${label} must be an object`); return null; }
    if (!Number.isInteger(m.at)) { problems.push(`${label}.at must be a whole frame number`); return null; }
    // A frame off by one or two is rounding, not a mistake: use the word itself.
    const at = i === 0 && m.at === 0 ? 0 : starts.find((s) => Math.abs(s - m.at) <= 2);
    if (at === undefined) problems.push(`${label}.at ${m.at} is not the start of a word; use a frame from the word list`);
    if (typeof m.doing !== "string" || !m.doing.trim()) problems.push(`${label}.doing must say what he is doing to the viewer`);
    const ok = [known(MOVES, m.move, `${label}.move`), known(HANDS, m.hands, `${label}.hands`), known(LEANS, m.lean, `${label}.lean`), known(FACES, m.face, `${label}.face`)];
    if (at === undefined || ok.includes(false)) return null;
    return { at, doing: String(m.doing ?? "").trim(), move: m.move, hands: m.hands, lean: m.lean, face: m.face, ...(m.glance === true ? { glance: true } : {}) };
  });
  if (problems.length || tidy.includes(null)) throw new PerformanceError(problems);

  if (tidy[0].at !== 0) problems.push("moves[0].at must be 0");
  if (!MOVES[tidy[0].move].big) problems.push("moves[0] opens the video, so it must be a big move (hit, pop or drop)");
  if (NOT_OPENING_HANDS.includes(tidy[0].hands)) problems.push(`moves[0] opens with '${tidy[0].hands}', which only presents the photo; open with what the news does to HIM (not ${NOT_OPENING_HANDS.join(", ")})`);
  if (recentOpenings.includes(tidy[0].hands)) problems.push(`moves[0] opens with '${tidy[0].hands}' like a recent video; open with something other than ${[...new Set(recentOpenings)].join(", ")}`);
  if (!tidy.some((m, i) => i > 0 && m.at <= OPENING_TURN_FRAMES && MOVES[m.move].big && m.face !== tidy[0].face)) {
    problems.push(`the opening never turns: put a big move with a different face on the surprising word, at frame ${OPENING_TURN_FRAMES} or earlier`);
  }
  tidy.forEach((m, i) => {
    const prev = tidy[i - 1];
    if (!prev) return;
    const gap = m.at - prev.at;
    const need = MOVES[prev.move].settle + 2;
    if (gap < need) problems.push(`moves[${i}] at ${m.at} starts ${gap} frames after moves[${i - 1}] (${prev.move}); he needs ${need} to finish it`);
    if (MOVES[m.move].big) {
      const lastBig = tidy.slice(0, i).findLast((p) => MOVES[p.move].big);
      if (lastBig && m.at - lastBig.at < MIN_BIG_GAP_FRAMES) problems.push(`moves[${i}] is a big move only ${m.at - lastBig.at} frames after the last one; leave at least ${MIN_BIG_GAP_FRAMES}`);
      if (m.hands === prev.hands) problems.push(`moves[${i}] is a big move into the same hands ('${m.hands}') he already has; pick another gesture or make it an ease`);
    } else if (m.hands === prev.hands && m.lean === prev.lean) {
      problems.push(`moves[${i}] changes neither hands nor lean from moves[${i - 1}], so nothing would move`);
    }
  });
  const ends = tidy.map((_, i) => tidy[i + 1]?.at ?? totalFrames);
  tidy.forEach((m, i) => {
    const seen = visibleFrames(m.at, ends[i], shots);
    if (seen > MAX_STILL_FRAMES) problems.push(`nothing moves for ${seen} frames after moves[${i}] at ${m.at}; add a small ease inside that stretch (at most ${MAX_STILL_FRAMES})`);
  });
  const wheels = tidy.flatMap((m, i) => (m.hands === "hold" && tidy[i - 1]?.hands !== "hold" ? [i] : []));
  if (wheels.length > 1) problems.push("'hold' is used for more than one moment; the steering wheel is a joke for once");
  for (const first of wheels) {
    let last = first;
    while (tidy[last + 1]?.hands === "hold") last += 1;
    const said = words.filter((_, w) => starts[w] >= tidy[first].at - 2 && starts[w] < ends[last]).map((w) => w.text).join(" ");
    if (!WHEEL_WORDS.test(said)) problems.push(`moves[${first}] uses 'hold' while he says "${said}"; it is only for a steering wheel he talks about. Pick a gesture that does something to the viewer`);
    if (last === first) problems.push(`moves[${first}] uses 'hold' but never turns the wheel; add an ease to another lean with the same hands`);
  }
  if (totalFrames - tidy.at(-1).at < 12) problems.push(`the last move starts ${totalFrames - tidy.at(-1).at} frames before the end; leave at least 12 so it lands`);
  const budget = Math.max(4, Math.floor(totalFrames / FRAMES_PER_MOVE));
  if (tidy.length > budget) problems.push(`${tidy.length} moves is too busy for ${totalFrames} frames; at most ${budget}`);

  // Variety, short serious moments, and a happy ending.
  for (let i = 0, run = 0; i < tidy.length; i += 1) {
    run = FACES[tidy[i].face].upset ? run + visibleFrames(tidy[i].at, ends[i], shots) : 0;
    if (run > MAX_UPSET_FRAMES && !(i + 1 < tidy.length && FACES[tidy[i + 1].face].upset)) {
      problems.push(`the upset stretch ending at frame ${ends[i]} lasts ${run} frames on screen; keep serious moments to ${MAX_UPSET_FRAMES} at most, then go back to a happy face`);
    }
  }
  const seconds = totalFrames / FPS;
  const wantHands = Math.min(7, Math.max(3, Math.floor(seconds / 4)));
  const wantFaces = Math.min(5, Math.max(3, Math.floor(seconds / 6)));
  const handSet = new Set(tidy.map((m) => m.hands));
  const faceSet = new Set(tidy.map((m) => m.face));
  if (handSet.size < wantHands) problems.push(`only ${handSet.size} different gestures; use at least ${wantHands}`);
  if (faceSet.size < wantFaces) problems.push(`only ${faceSet.size} different faces; use at least ${wantFaces}, one feeling per phrase`);
  for (const face of ["shocked"]) {
    if (tidy.filter((m) => m.face === face).length > 1) problems.push(`'${face}' is used more than once; save it for one moment`);
  }
  if (tidy.filter((m) => m.move === "pop").length > 3) problems.push("'pop' is used more than 3 times; save it for the biggest moments");
  if (tidy.filter((m) => m.glance).length > MAX_GLANCES) problems.push(`at most ${MAX_GLANCES} glances at the photo; his eyes belong on the viewer`);
  if (!CLOSING_FACES.includes(tidy.at(-1).face)) problems.push(`he must end on a happy face (${CLOSING_FACES.join(", ")}), not '${tidy.at(-1).face}'`);
  if (problems.length) throw new PerformanceError(problems);
  return { schemaVersion: PERFORMANCE_SCHEMA, totalFrames, moves: tidy };
}

// ---- timing ----

const odd = (frame) => frame - ((frame + 1) % 2); // drawings change on odd frames (twos, 1-based)
const PART = { la: "upper", ra: "upper", lf: "fore", rf: "fore", mh: "head", hr: "head", hy: "head" };
const MOVING = ["m", "mh", "hr", "hy", "la", "ra", "lf", "rf", "dy"];
const DRAG = 0.3;
const DRAG_MAX = 22;
const ARM_NUDGE = { la: 1, lf: 5, ra: -1, rf: -5 }; // a small move with the same hands still shifts the arms a little

function targetPose(move, nudged) {
  const { note: _note, tilt = 0, turnLeft = 0, L, R, ...arms } = HANDS[move.hands];
  const { m, hr = 0, hy = 0 } = LEANS[move.lean];
  const pose = { m, mh: m, hr: hr + tilt, hy, dy: 0, ...arms };
  // The body carries the arms: turn them back a little so a lean never pushes a hand out of the phone frame.
  if ((L === 1 || L === 2) && pose.lf < -90) pose.lf -= Math.max(0, m + 3) * 1.9;
  if (R >= 1 && R <= 3 && pose.rf > 90) pose.rf += Math.max(0, 1 - m) * 1.4;
  if (nudged) for (const k of Object.keys(ARM_NUDGE)) if (Math.abs(pose[k]) > 30 || Math.abs(pose[k.replace("a", "f")]) > 30) pose[k] += ARM_NUDGE[k];
  return { pose, L, R, turnLeft };
}

function handChanges(track, from, to, frame, openHand) {
  if (from === to) return;
  // Leaving or reaching the hip passes through an open hand, once the arm is already on its way.
  if (from === 9) track.push([frame, openHand], [frame + 2, to]);
  else if (to === 9) track.push([frame + 2, openHand], [frame + 4, to]);
  else track.push([frame, to]);
}

const valueAt = (track, frame) => {
  let v = track[0][1];
  for (const [at, next] of track) if (at <= frame) v = next;
  return v;
};
const inside = (spans, frame) => spans.some(([a, b]) => frame >= a && frame <= b);

/** Pauses in the speech where the mouth closes, as 1-based frame spans. */
export function quietSpans(words, totalFrames) {
  const spans = [];
  let end = 0;
  for (const w of [...words, { startMs: (totalFrames / FPS) * 1000 + 100, endMs: Infinity }]) {
    const start = Math.round((w.startMs / 1000) * FPS);
    if (start - end >= 5) spans.push([end + 2, start - 1]);
    end = Math.max(end, Math.round((w.endMs / 1000) * FPS));
  }
  spans.push([totalFrames - 3, totalFrames]);
  return spans;
}

/**
 * One full set of rig values per frame. `cues` are the raw lip-sync cues ({ timeSeconds, symbol }).
 */
export function buildPerformanceFrames({ moves, totalFrames, words, cues }) {
  const nudged = moves.map((m, i) => i > 0 && m.hands === moves[i - 1].hands && !(i > 1 && m.hands === moves[i - 2].hands && i % 2));
  const targets = moves.map((m, i) => targetPose(m, nudged[i]));
  const first = targets[0];
  // Frame 1 is the opposite of his first pose (arms down against arms up, close against far), so the snap reads.
  const before = targetPose({ hands: moves[0].hands === "down" ? "open" : "down", lean: first.pose.m > 1 ? "back" : "very-close" }, false);
  const start = before.pose;
  const steps = moves.map((m, i) => ({
    ...MOVES[m.move],
    start: i === 0 ? FIRST_MOVE_FRAME : odd(Math.max(FIRST_MOVE_FRAME, m.at + 1 - MOVES[m.move].lead)),
    pose: targets[i].pose,
  }));

  const left = [[1, before.L]];
  const leftTurn = [[1, 0]];
  const right = [[1, before.R]];
  const face0 = FACES[moves[0].face];
  const eyes = [[1, face0.E]];
  const brows = [[1, face0.B]];
  const browHeight = [[1, face0.by]];
  const pupils = [[1, face0.P ?? 1]];
  const mood = [[1, Boolean(face0.upset)]];
  const gaze = [[1, [0, 0]]];
  const blinks = [];
  moves.forEach((m, i) => {
    const s = steps[i].start;
    const face = FACES[m.face];
    const faceChanged = i > 0 && m.face !== moves[i - 1].face;
    const swap = s + (m.move === "drop" ? 2 : 4);
    const from = targets[i - 1] ?? before;
    handChanges(left, from.L, targets[i].L, swap, 12);
    leftTurn.push([swap, targets[i].turnLeft]);
    handChanges(right, from.R, targets[i].R, swap, 11);
    if (i > 0) {
      eyes.push([swap, face.E]);
      brows.push([swap, face.B]);
      browHeight.push([swap, face.by]);
      pupils.push([swap, face.P ?? 1]);
      mood.push([s, Boolean(face.upset)]);
    }
    // Blinks hide the change of thought. A slow turn closes his eyes a little longer. Never on the opening snap.
    if (i === 0) { /* eyes on the viewer from the first frame */ } else if (m.move === "slow") blinks.push([s + 2, s + 7]);
    else if (m.move === "drop") blinks.push([s, s + 1]);
    else if (steps[i].big || faceChanged) blinks.push([s + 2, s + 5]);
    if (m.glance) {
      gaze.push([s + 2, GLANCE_GAZE], [s + 2 + GLANCE_FRAMES, [0, 0]]);
      blinks.push([s + GLANCE_FRAMES + 2, s + GLANCE_FRAMES + 5]);
    }
  });
  // People blink every few seconds: fill long gaps, never in the middle of a move or a shocked stare.
  blinks.sort((a, b) => a[0] - b[0]);
  for (let i = 0; i <= blinks.length; i += 1) {
    const from = i === 0 ? 1 : blinks[i - 1][1];
    const to = i === blinks.length ? totalFrames : blinks[i][0];
    if (to - from <= 84) continue;
    const middle = odd(Math.round((from + to) / 2));
    if (valueAt(pupils, middle) === 4) continue;
    blinks.splice(i, 0, [middle, middle + 3]);
  }

  const track = (key, frame) => {
    let v = start[key];
    for (const step of steps) {
      if (frame <= step.start) break;
      const i = Math.floor((frame - step.start) / 2) - 1;
      const curve = step.curve[PART[key] ?? "body"];
      const done = i < 0 ? 0 : i >= curve.length ? 1 : curve[i];
      v += (step.pose[key] - v) * done + (i >= 0 ? step.dip?.[key]?.[i] ?? 0 : 0);
    }
    return v;
  };
  const swing = (a, b, frame) => track(a, frame) + track(b, frame) - track(a, frame - 2) - track(b, frame - 2);
  const trail = (a, b, frame) => Math.max(-DRAG_MAX, Math.min(DRAG_MAX, -DRAG * (0.6 * swing(a, b, frame) + 0.4 * swing(a, b, frame - 2))));

  const sounds = cues.map((c) => [Math.round(c.timeSeconds * FPS) + 1, c.symbol]);
  const quiet = quietSpans(words, totalFrames);
  const mouth = (frame) => {
    const upset = valueAt(mood, frame);
    if (inside(quiet, frame) || inside(quiet, frame + 1)) return upset ? 6 : 1;
    const drawing = (upset ? UPSET_MOUTH : HAPPY_MOUTH)[valueAt(sounds, frame + 1)];
    return drawing === 4 && valueAt(eyes, frame) === 3 ? 5 : drawing; // clenched teeth under smiling eyes looks sly
  };

  return Array.from({ length: totalFrames }, (_, i) => {
    const f = i + 1 - (i % 2); // held for two frames, like the artist's drawings
    const p = Object.fromEntries(MOVING.map((k) => [k, track(k, f)]));
    const [gx, gy] = valueAt(gaze, f);
    return {
      ...p,
      lw: trail("la", "lf", f) + valueAt(leftTurn, f),
      rw: trail("ra", "rf", f),
      gx,
      gy,
      by: valueAt(browHeight, f),
      E: inside(blinks, f) ? 5 : valueAt(eyes, f),
      P: valueAt(pupils, f),
      B: valueAt(brows, f),
      L: valueAt(left, f),
      R: valueAt(right, f),
      M: mouth(f),
    };
  });
}
