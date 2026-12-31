// The gag director: turns one line of a finished video into a short drawn joke. Rule 13: Claude is the author of the joke
// and of every drawing (a "gag sheet", plain data). This file only gives it the method, the words and the drawing tools,
// checks the sheet, shows it its own pictures to fix, and asks fresh eyes whether the result is good enough.
import fs from "node:fs";
import path from "node:path";

import { AgentOutputError, askActiveAgent } from "../../v3/lib/agent-bridge.ts";
import { wordFrames } from "../../v3/public/format-repositories/shaz-puppet-runtime-v1/runtime/performance.mjs";
import { FPS } from "../../v3/public/format-repositories/shaz-puppet-runtime-v1/runtime/story-plan.mjs";
import { CAPTION_BOTTOM, GAG_SCHEMA, GagError, MAX_FRAMES, MIN_FRAMES, validateGag } from "./gags/contract.mjs";
import { LIBRARY } from "./gags/library.mjs";
import { framesToShow, renderDrawings, renderGagVideo, renderSheet } from "./gags/render-gag.mjs";
import { GAG_FACES, GAG_HANDS, GAG_LOOKS } from "./gags/shaz-poses.mjs";

export const GAG_FILE = "gag.json";
export const GAG_VIDEO_FILE = "gag-practice.mp4";
export const GAG_RECEIPT_FILE = "gag-receipt.json";
export const OPENING_FRAMES = 96; // the first 4 seconds stay as they are: they decide whether people keep watching
const EXAMPLES = path.join(import.meta.dirname, "gags", "examples");
const readJson = (f) => JSON.parse(fs.readFileSync(f, "utf8"));
const example = (name) => fs.readFileSync(path.join(EXAMPLES, name), "utf8").trim();

export class GagDirectorError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = "GagDirectorError";
  }
}

/** Where a gag may go: between the opening and the award (or the closing question), starting and ending on the video's own cuts. */
export function gagWindow(plan) {
  const last = plan.shots.at(-1), award = plan.shots.findLast((s) => s.top?.type === "card" && s.top.card?.icon === "trophy");
  const allowedTo = Math.min(last.startFrame, award?.startFrame ?? Infinity);
  const cuts = plan.shots.map((s) => s.startFrame).filter((f) => f >= OPENING_FRAMES && f <= allowedTo);
  return { allowedFrom: cuts[0] ?? allowedTo, allowedTo, cuts };
}

/** Everything the author needs to know about one finished video. */
export function readStory(runDirectory) {
  const plan = readJson(path.join(runDirectory, "story-plan.json")), script = readJson(path.join(runDirectory, "script.json"));
  const { words } = readJson(path.join(runDirectory, "transcript.json"));
  return { runDirectory, runId: path.basename(runDirectory), title: script.title, words, plan, window: gagWindow(plan) };
}

function timedWords({ words, window }, from = 0, to = Infinity) {
  const starts = wordFrames(words), out = [];
  let row = [];
  words.forEach((w, i) => {
    if (starts[i] < from - 30 || starts[i] >= to + 30) return;
    row.push(`${starts[i]} ${w.text}`);
    if (row.length === 8 || /[.?!]$/.test(w.text)) { out.push(`  ${row.join("  |  ")}`); row = []; }
  });
  if (row.length) out.push(`  ${row.join("  |  ")}`);
  return [...out, `  Cuts a gag may start or end on: ${window.cuts.join(", ")}`];
}

const JOKE_RULES = [
  "WHO WATCHES: kids and teens who play games. The narrator is Shaz: shameless, playful, light-hearted, never mean, never a villain.",
  "WHAT A GAG IS: for 3 to 8 seconds the photos are replaced by a hand-drawn cartoon, while Shaz's voice keeps telling the story.",
  "",
  "WHAT MAKES ONE GOOD",
  "- It takes ONE line and shows it as a physical situation, so the news suddenly makes sense and is funny. It is not decoration.",
  "- A character with an attitude wants something, does it to Shaz (or in front of him), and it gets WORSE. Then a turn at the end.",
  "- It plays with the sound off: someone who hears nothing still laughs. No joke that lives only in a pun or in text.",
  "- Small and clear: one place or two, two characters, one object. The funniest part is usually a still, deadpan look before the bad thing happens.",
  "- The drawn character acts. Shaz reacts: he is the audience's friend, caught in the middle.",
  "- Look for a comparison already in the words ('like a cat pushing your glass off the table'); a line that says something absurd that can be taken literally ('credited as a speed bump'); or a company or a rule that can become a character.",
  "",
  "NEVER",
  "- Never draw a real person, or a famous game or film character (they belong to someone). Invent: an animal, an object with a face, a made-up boss. A company can be an animal with a name plate.",
  "- Never joke about war, death, illness, a tragedy, someone's job loss or someone being hurt for real. If a story is about those, do not use it.",
  "- Nothing sexual, no blood, no real weapons pointed at people, no politics, no religion, no nationality jokes.",
  "- Do not show something that contradicts the news or claims something the script does not say.",
];

export function buildIdeaPrompt({ stories, recent = [] }) {
  return [
    "You write the visual gags for a daily cartoon news short. Pick the ONE line, out of today's finished videos, that makes the funniest drawn gag.",
    "",
    ...JOKE_RULES,
    "",
    "WHAT CAN BE DRAWN: simple bold cartoon characters and things, in black, white and gray, in ink. Shaz himself is a finished puppet seen from the waist up:",
    `he can only do these things with his hands: ${Object.entries(GAG_HANDS).map(([k, v]) => `${k} (${v})`).join("; ")}. He cannot walk, hold things, eat or touch anything,`,
    "and he always stands behind a counter, a desk or a wall, or sits in his car. So give the action to the other character and the objects.",
    `Ready-made: ${Object.entries(LIBRARY).map(([k, v]) => `${k} (${v.note.split(".")[0]})`).join("; ")}. A NEW character or object is better than using these again.`,
    "",
    "TWO GAGS THE BOSS LOVED:",
    ...["cat.json", "speed-bump.json"].map((f) => { const g = readJson(path.join(EXAMPLES, f)); return `- "${g.line}" -> ${g.joke}`; }),
    ...(recent.length ? ["", "ALREADY DONE. Use different characters and a different kind of joke:", ...recent.map((r) => `- ${r}`)] : []),
    "",
    "TODAY'S VIDEOS (frame each word starts on; 24 frames = 1 second):",
    ...stories.flatMap((s, i) => ["", `VIDEO ${i + 1}: ${s.title}`, ...timedWords(s)]),
    "",
    "First think of at least six gags across the videos. Throw away the obvious ones, the ones that need sound, and the ones Shaz's puppet cannot do. Keep the one that is funniest AND easiest to read.",
    `The gag starts on one of that video's cuts and ends on a later one, ${MIN_FRAMES} to ${MAX_FRAMES} frames apart, and its action must match the words being said at each moment.`,
    "",
    "Return ONLY this JSON object:",
    '{ "ideas": ["the six or more, one short sentence each"], "video": 1, "from": 0, "to": 0, "line": "the exact words it covers", "joke": "what happens and why it is funny, 2-3 sentences",',
    '  "soundOff": "what someone sees with the sound off, step by step", "characters": "who and what must be drawn: shape, attitude, the 2-4 details that make them recognisable",',
    '  "beats": [ { "from": 0, "to": 0, "words": "words spoken then", "picture": "where, who is where, what moves, Shaz\'s face" } ] }',
    'If no line in any video makes a good gag, return { "none": "why" } instead. A weak gag is worse than none.',
  ].join("\n");
}

const DRAWING_GUIDE = [
  "HOW THE PICTURE WORKS",
  `The picture is 1080 wide and 1920 tall; x goes right, y goes down. The captions sit above y=${CAPTION_BOTTOM}: draw nothing important there. YouTube's buttons cover everything below y=1500 and right of x=930: no action or faces there.`,
  "Everything important happens between y=300 and y=1480. Make things BIG: a face should be at least 250 wide. Fill the picture; do not leave the characters tiny in the middle.",
  "A gag has shots; a shot has layers, back to front (the last one is in front). Each layer has keys: [frame, settings]. A setting stays until a later key changes it.",
  "NOTHING is blended between keys: that is the style (drawings hold, then change). To move something, give a key every 2 or 3 frames with a new position.",
  "x,y = where the layer's own 0,0 goes. s = size, sy = height only (for squash and stretch), r = degrees clockwise, hide = 1 or 0.",
  "",
  "DRAWING SOMETHING NEW (\"drawings\"): a list of strokes, back to front. Points are \"x,y x,y ...\": a plain point is smooth, \"x,y!\" is a sharp corner.",
  "Smooth points make round shapes: 8 to 12 points around a head. Put a ! at the end of every straight edge.",
  '- ["shape", points, fill, lineWidth]: closed shape with an ink outline (fill "#fff", outline 13 if left out).',
  '- ["flat", points, fill]: closed area with no outline: solid black hair, gray patches, shadows.',
  '- ["line", points, width, taperStart, taperEnd]: an ink line that gets thin at the ends. Features and folds: width 7 to 13.',
  '- ["limb", points, width, fill]: arm, leg, tail, neck: a soft tube along the points (width 60 to 100).',
  '- ["oval", x, y, rx, ry, fill, lineWidth, rotate]: eyes, paws, buttons, wheels.',
  '- ["text", words, x, y, size, color, rotate]: hand lettering on a sign or screen.',
  '- ["inside", points, [strokes]]: draws the strokes only inside that shape (stripes, patches, eyelids).',
  '- ["use", drawingName, x, y, size, rotate]: puts another drawing inside this one (size -1 mirrors it). Draw one eye once and use it twice.',
  "Draw each thing around its own 0,0, with 0,0 where it touches the ground, 400 to 700 tall, so you can place and tip it easily.",
  'To animate a character, make separate drawings of what changes (e.g. "hen calm", "hen shock", built from the same "hen body" with "use") and switch them with { "draw": "hen shock" } in a key.',
  "",
  "THE STYLE (a professional cartoon team's look, never a rough doodle)",
  '- Pure black #141414, white #fff and two grays (#b4b4b4, #e4e4e4). Only Shaz, his things and signs have color; a colored object must have a name starting with "prop".',
  "- One bold outline (13) around every shape, thinner lines inside (7 to 9). Few, confident shapes with a clear silhouette.",
  "- Solid black areas give weight: hair, a tie, a nose, a shoe. Every character needs some.",
  "- Faces carry the joke: big white eyes with big black pupils, eyelids, brows. Half-closed lids = deadpan. Pupils that both look the same way.",
  "- Parts must overlap: necks go into the body, arms start inside the shoulder, hands cover the end of the arm. Never leave a gap or a floating part.",
  "- No dots, no paper texture, no speech needed. At most one short comic word (CRASH!) and one bubble.",
  "",
  "SHAZ (a layer with \"shaz\": true): x,y is the middle of his waist, where he is cut off. At s 0.84 he is about 870 tall and 830 wide, 1010 with both hands up. His face is about 640 above his waist.",
  "The cut must never show: put a \"counter\" layer (or his y at 1920 or lower) in front of him, its top at or above his y, also when he hops up. Give him 25 pixels to spare.",
  'pose = "hands/face/look", for example "hips/flat/left-down".',
  `  hands: ${Object.entries(GAG_HANDS).map(([k, v]) => `${k} (${v})`).join("; ")}`,
  `  face: ${Object.entries(GAG_FACES).map(([k, v]) => `${k} (${v.note})`).join("; ")}`,
  `  look (where his eyes go; left = our left): ${Object.keys(GAG_LOOKS).join(", ")}. Make him look at the thing that is happening.`,
  "He reads best around x 480 with the other character on our right, or the other way round; do not cover his face or mouth, and do not let a character's head overlap his face.",
  "",
  "READY-MADE LAYERS (\"lib\": name) and their settings:",
  ...Object.entries(LIBRARY).map(([k, v]) => `- ${k}: ${v.note}. Settings: ${Object.keys(v.settings).join(", ") || "none"}`),
  "",
  "TIMING",
  "- The key moment lands exactly on the word that says it, or 2 frames before it.",
  "- Before a big move: a small move the other way for 2 to 4 frames. On the hit: stretch one frame, squash the next, then settle within 8 frames.",
  "- Between moves hold still for half a second or more, with only a blink, a tail or a look, so people can read it. Never everything moving at once.",
  "- Leave the last joke on the screen for at least 16 frames.",
];

export function buildDrawPrompt({ story, idea }) {
  return [
    "You are the animator of a daily cartoon news short. Draw this gag, frame by frame, as one JSON gag sheet. A program turns your sheet into the pictures; you will be shown them and can fix them afterwards.",
    "",
    `THE GAG (video "${story.title}", frames ${idea.from} to ${idea.to}):`,
    JSON.stringify({ line: idea.line, joke: idea.joke, soundOff: idea.soundOff, characters: idea.characters, beats: idea.beats }, null, 1),
    "",
    "The words around it, with the frame each one starts on (24 frames = 1 second):",
    ...timedWords(story, idea.from, idea.to),
    "",
    ...DRAWING_GUIDE,
    "",
    "A SAMPLE OF GOOD DRAWING (how one of the loved characters is built; learn the construction, do not reuse the cat):",
    example("drawing-sample.json"),
    "",
    "TWO WHOLE GAG SHEETS THE BOSS LOVED (learn the timing, the reactions and the size of things; do not copy the jokes):",
    example("cat.json"),
    example("speed-bump.json"),
    "",
    "Work out every position before you write it: where is each thing's top, bottom, left and right in the picture? Does anything hide a face? Does the hand really reach the object?",
    "",
    "Return ONLY the gag sheet, one JSON object:",
    `{ "schemaVersion": "${GAG_SCHEMA}", "line": "...", "joke": "...", "soundOff": "...", "from": ${idea.from}, "to": ${idea.to}, "drawings": { "name": [strokes] },`,
    '  "shots": [ { "from": 0, "to": 0, "layers": [ { "shaz": true, "keys": [[0, { "x": 480, "y": 1364, "s": 0.84, "pose": "hips/grin/right" }]] }, { "lib": "counter", "keys": [[0, { "y": 1330 }]] }, { "draw": "name", "keys": [[0, { "x": 800, "y": 1340 }]] } ] } ] }',
    `Shots follow each other without a gap from ${idea.from} to ${idea.to}. A layer's first key is at its shot's first frame; every later key is a whole frame number inside the shot.`,
  ].join("\n");
}

const pictureList = (files) => files.map((f) => `- ${f.path} (${f.what})`);

const CHANGES_FORMAT = [
  'Send only what changes, never the whole sheet: "changes": { "drawings": { "name": [the whole corrected drawing] or null to delete it }, "layers": { "2.3": { the whole corrected layer 3 of shot 2, or null to delete it } }, "shots": { "2": { the whole corrected shot 2 } } }.',
  "Leave out what stays the same. Shots and layers are counted from 1, as they are in the sheet now. To add or reorder layers, or to change where a shot starts or ends, send whole shots.",
];

/** Puts an author's corrections into a sheet: whole drawings, whole layers or whole shots, by name or number. */
export function applyChanges(gag, changes) {
  const out = structuredClone(gag), problems = [], known = ["drawings", "layers", "shots"];
  if (!changes || typeof changes !== "object" || Array.isArray(changes)) throw new GagError(['"changes" must be an object with drawings, layers or shots']);
  for (const k of Object.keys(changes)) if (!known.includes(k)) problems.push(`"changes" may only have ${known.join(", ")}, not "${k}"`);
  for (const [name, d] of Object.entries(changes.drawings ?? {})) if (d === null) delete out.drawings[name]; else Object.defineProperty(out.drawings, name, { value: d, enumerable: true, configurable: true, writable: true });
  const gone = [];
  for (const [at, layer] of Object.entries(changes.layers ?? {})) {
    const [, s, l] = /^(\d+)\.(\d+)$/.exec(at) ?? [], layers = out.shots?.[s - 1]?.layers;
    if (!layers?.[l - 1]) { problems.push(`there is no layer "${at}"; write it as "shot.layer", counted from 1`); continue; }
    if (layer === null) gone.push([layers, l - 1]); else layers[l - 1] = layer;
  }
  for (const [layers, i] of gone.sort((a, b) => b[1] - a[1])) layers.splice(i, 1);
  for (const [at, shot] of Object.entries(changes.shots ?? {})) {
    if (!out.shots?.[at - 1] || !shot) problems.push(`there is no shot "${at}" to replace`); else out.shots[at - 1] = shot;
  }
  if (problems.length) throw new GagError(problems);
  return out;
}

export function buildFixPrompt({ story, idea, gag, pictures, notes = [] }) {
  return [
    buildDrawPrompt({ story, idea }),
    "",
    "YOU HAVE ALREADY DRAWN IT. This is your sheet:",
    JSON.stringify(gag),
    "",
    "These are the pictures it makes. Open and study EVERY one before you answer:",
    ...pictureList(pictures),
    ...(notes.length ? ["", "Someone who saw it for the first time said this. Fix all of it:", ...notes.map((n) => `- ${n}`)] : []),
    "",
    "Look as a strict animation director who has never seen the sheet. For each picture: what do I really see? Check:",
    "- Is each character instantly recognisable and well drawn: no gaps, no floating or crooked parts, eyes looking the right way, nothing lumpy?",
    "- Does anything cover a face, a mouth, or the object the joke is about? Does anything leave the picture that should not?",
    "- Do hands and paws really touch what they push? Do things stand ON the counter, not above or below its edge?",
    "- Is Shaz's cut-off waist always hidden? Is he looking at what is happening?",
    "- Do long things (a sword, a tail, smoke, a sign) cross Shaz's face in ANY frame, also while they move? Move them or him.",
    "- Are the characters big enough? Is the picture empty or badly balanced?",
    "- With the sound off, do the pictures in order tell the joke? Is the last picture the funniest?",
    "",
    "Fix what a viewer would notice, worst first; leave alone what already works.",
    'Return ONLY this JSON object: { "faults": ["frame 000: what is wrong and how you fix it"], "changes": { ... } }',
    ...CHANGES_FORMAT,
    'If there is truly nothing left to improve, return { "faults": [], "changes": null }.',
  ].join("\n");
}

export const buildBlindPrompt = ({ pictures }) => [
  "These pictures are frames of a silent cartoon of a few seconds, in order (the number in the corner of each is the frame; 24 frames = 1 second). Open them:",
  ...pictureList(pictures),
  "",
  "You know nothing else about it. Say what you see, not what might be meant.",
  'Return ONLY this JSON object: { "whatHappens": "step by step, 2-4 sentences", "joke": "the joke as you understand it, or \'I do not get it\'", "confusing": ["anything you could not recognise or that looked broken, with its frame number"] }',
].join("\n");

export const buildJudgePrompt = ({ story, gag, blind, pictures, approved }) => [
  "You decide whether a drawn gag is good enough for a cartoon news short that thousands of kids and teens watch. The boss is picky: a gag that looks amateur or that people do not get must not go out.",
  "",
  "THE STANDARD. These gags were approved. Open them first:",
  ...pictureList(approved),
  "",
  "THE NEW GAG. Open these:",
  ...pictureList(pictures),
  "",
  `The story: ${story.title}. While it plays, Shaz's voice says: "${gag.line}"`,
  `Meant joke: ${gag.joke}`,
  `Somebody who saw only the pictures, without sound, said: ${JSON.stringify(blind)}`,
  "",
  "Judge honestly:",
  "1. drawing (1-10): as clean and professional as the approved ones? 7 = could sit next to them.",
  "2. clear (1-10): did the person who saw it silently get it?",
  "3. funny (1-10): would a 13-year-old smile? 7 = as good as the approved ones.",
  "4. broken: list every real fault with its frame: a covered face, a gap, a floating part, a hand that misses, Shaz's cut-off waist showing, unreadable text. Leave out matters of taste.",
  "5. off limits: does it show a real person, a famous character, or joke about something it should not (war, death, someone really hurt)?",
  "",
  'Return ONLY this JSON object: { "drawing": 0, "clear": 0, "funny": 0, "broken": ["frame 000: ..."], "offLimits": null, "advice": ["the few changes that would help most"], "verdict": "one sentence" }',
].join("\n");

export const PASS_MARK = 7;
/** Good enough only when every mark is at the standard and nothing is broken or off limits. */
export function passes(j) {
  const marks = [j?.drawing, j?.clear, j?.funny];
  if (marks.some((m) => typeof m !== "number") || !Array.isArray(j?.broken)) throw new GagDirectorError(`the judge's answer is missing its marks: ${JSON.stringify(j).slice(0, 300)}`);
  return marks.every((m) => m >= PASS_MARK) && j.broken.length === 0 && !j.offLimits;
}

/** The jokes of the last gags, newest first. */
export function readRecentGags(runsDir, limit = 12) {
  return fs.readdirSync(runsDir).sort().reverse()
    .map((n) => path.join(runsDir, n, GAG_FILE)).filter((f) => fs.existsSync(f)).slice(0, limit).map((f) => readJson(f).joke);
}

export function checkIdea(idea, stories) {
  if (idea?.none) return null;
  const story = stories[Number(idea?.video) - 1], problems = [];
  if (!story) throw new GagError([`"video" must be 1 to ${stories.length}`]);
  for (const k of ["line", "joke", "soundOff", "characters"]) if (typeof idea[k] !== "string" || !idea[k].trim()) problems.push(`"${k}" is missing`);
  for (const k of ["from", "to"]) if (!story.window.cuts.includes(idea[k])) problems.push(`"${k}" must be one of video ${idea.video}'s cuts: ${story.window.cuts.join(", ")}`);
  if (!(idea.to - idea.from >= MIN_FRAMES && idea.to - idea.from <= MAX_FRAMES)) problems.push(`the gag must last ${MIN_FRAMES} to ${MAX_FRAMES} frames, not ${idea.to - idea.from}`);
  if (problems.length) throw new GagError(problems);
  return story;
}

async function takePictures(gag, dir, tag) {
  // Kept after every round, so a run cut short (a usage limit, a crash) does not lose the drawing.
  fs.writeFileSync(path.join(dir, `${tag}-sheet.json`), `${JSON.stringify(gag)}\n`);
  const frames = framesToShow(gag, 20), jobs = [];
  for (let i = 0; i < frames.length; i += 10) {
    const part = frames.slice(i, i + 10), file = path.join(dir, `${tag}-frames-${i / 10 + 1}.png`);
    jobs.push(renderSheet({ gag, frames: part, out: file }).then(() => ({ path: file, what: `frames ${part[0]} to ${part.at(-1)}, in order` })));
  }
  const shots = await Promise.all(jobs), file = path.join(dir, `${tag}-drawings.png`);
  const drawings = await renderDrawings({ gag, out: file });
  return { shots, all: drawings ? [...shots, { path: file, what: "each new drawing, big" }] : shots };
}

/**
 * Makes one gag out of the finished videos and lays it over a COPY of the video it belongs to. Nothing here posts, and
 * final-vertical.mp4 is only read. Returns { status: "made" | "not-good-enough" | "no-idea", ... }; throws when something broke.
 */
export async function makeGag({
  runDirectories, config = {}, recent = readRecentGags(path.dirname(runDirectories[0])), maxLooks = 2, deadlineMs = 75 * 60_000,
  askAgentFn = askActiveAgent, renderVideoFn = renderGagVideo, takePicturesFn = takePictures, log = console.log, now = Date.now,
}) {
  const started = now(), stories = runDirectories.map(readStory), steps = [];
  const agent = config.directorAgent || "claude";
  const ask = async (step, prompt, check, { readDirs = null, tries = 3, redo = null } = {}) => {
    let problems = null, last = null, rejected = null;
    for (let i = 1; i <= tries; i += 1) {
      if (now() - started > deadlineMs) throw new GagDirectorError(`the gag took longer than ${Math.round(deadlineMs / 60_000)} minutes; stopped at "${step}"`);
      const t0 = now();
      try {
        last = null;
        last = await askAgentFn(problems ? [prompt, "", ...(redo?.sheet
          ? ["YOUR SHEET IS NOW THIS, with your last answer in it:", JSON.stringify(redo.sheet), "", "It breaks these rules:", ...problems.map((p) => `- ${p}`), "", 'Return ONLY { "faults": ["what you correct"], "changes": { ... } } to correct them.', ...CHANGES_FORMAT]
          : ["YOUR LAST ANSWER WAS REJECTED. Fix every problem and return the whole answer again:", ...problems.map((p) => `- ${p}`), rejected ? `Your last answer: ${rejected}` : "It was not one valid JSON object."])].join("\n") : prompt, {
          agent, ...(config.directorModel ? { model: config.directorModel } : {}), effort: config.directorEffort || "high",
          timeoutMs: Math.max(config.agentTimeoutMs || 0, 1_200_000), requireJson: true, ...(readDirs ? { readDirs } : { isolated: true }),
        });
        const value = check(last);
        steps.push({ step, try: i, ok: true, seconds: Math.round((now() - t0) / 1000) });
        log(`  🎨 ${step}: done in ${steps.at(-1).seconds}s`);
        return value;
      } catch (err) {
        if (!(err instanceof GagError || err instanceof AgentOutputError || err?.name === "AgentOutputError")) throw err;
        problems = err.problems ?? ["your output was not one valid JSON object"];
        rejected = last ? JSON.stringify(last) : null;
        steps.push({ step, try: i, ok: false, problems, seconds: Math.round((now() - t0) / 1000) });
        log(`  🎨 ${step}: try ${i} broke ${problems.length} rule(s): ${problems[0]}`);
      }
    }
    throw new GagDirectorError(`"${step}" still broke the rules after ${tries} tries:\n- ${problems.join("\n- ")}`);
  };

  const { idea, story } = await ask("inventing the joke", buildIdeaPrompt({ stories, recent }), (a) => ({ idea: a, story: checkIdea(a, stories) }));
  if (!story) return { status: "no-idea", why: idea.none, steps };
  log(`  🎨 the joke, for "${story.title}": ${idea.joke}`);

  const dir = path.join(story.runDirectory, "gag"), receipt = { schemaVersion: 1, status: "drawing", agent, model: config.directorModel ?? null, idea, steps };
  fs.mkdirSync(dir, { recursive: true });
  const save = (status, extra = {}) => fs.writeFileSync(path.join(story.runDirectory, GAG_RECEIPT_FILE), `${JSON.stringify(Object.assign(receipt, { status }, extra), null, 2)}\n`);
  /** Checks a whole sheet, or corrections to `redo.sheet`. A sheet that breaks a rule stays in `redo`, so only the broken part is sent again. */
  const check = (answer, redo) => {
    const sheet = answer?.changes ? applyChanges(redo.sheet, answer.changes) : answer;
    if (!sheet?.shots) throw new GagError(["there is no gag sheet in your answer"]);
    redo.sheet = sheet;
    const gag = validateGag(sheet, story.window);
    if (gag.from !== idea.from || gag.to !== idea.to) throw new GagError([`from and to must stay ${idea.from} and ${idea.to}`]);
    return gag;
  };
  try {
    const first = {}, looks = [], verdicts = [];
    Object.assign(receipt, { looks, verdicts });
    let gag = await ask("drawing it", buildDrawPrompt({ story, idea }), (a) => check(a, first), { redo: first }), pictures, notes = [];
    const approved = ["cat", "speed-bump"].map((n) => ({ path: path.join(dir, `approved-${n}.png`), what: `approved gag "${n}"`, gag: readJson(path.join(EXAMPLES, `${n}.json`)) }));
    pictures = await takePicturesFn(gag, dir, "look-1");
    // Fixes its own drawing first; then fresh eyes judge it, and their notes get one more round.
    const fix = async (n) => {
      const redo = {};
      const { faults, gag: better } = await ask(`fixing what it sees (${n})`, buildFixPrompt({ story, idea, gag, pictures: pictures.all, notes }), (a) => {
        if (!Array.isArray(a?.faults)) throw new GagError(['"faults" must be a list']);
        if (!a.changes && a.faults.length) throw new GagError(['you listed faults but sent no "changes"']);
        if (!a.changes) return { faults: [], gag: null };
        const base = redo.sheet ?? gag;
        return { faults: a.faults, gag: check(a, Object.assign(redo, { sheet: base })) };
      }, { readDirs: [dir], redo });
      looks.push({ round: n, faults });
      if (better) { gag = better; pictures = await takePicturesFn(gag, dir, `look-${n + 1}`); }
      return Boolean(better);
    };
    const judge = async (n) => {
      if (!fs.existsSync(approved[0].path)) await Promise.all(approved.map((a) => (takePicturesFn === takePictures ? renderSheet({ gag: a.gag, frames: framesToShow(a.gag, 15), out: a.path }) : fs.writeFileSync(a.path, ""))));
      const shown = pictures.shots;
      const blind = await ask(`fresh eyes, no sound (${n})`, buildBlindPrompt({ pictures: shown }), (a) => { if (typeof a?.whatHappens !== "string") throw new GagError(['"whatHappens" is missing']); return a; }, { readDirs: [dir] });
      const marks = await ask(`the verdict (${n})`, buildJudgePrompt({ story, gag, blind, pictures: shown, approved }), (a) => { try { passes(a); } catch (e) { throw new GagError([e.message]); } return a; }, { readDirs: [dir] });
      log(`  🎨 verdict ${n}: drawing ${marks.drawing}, clear ${marks.clear}, funny ${marks.funny}, ${marks.broken.length} broken. ${marks.verdict ?? ""}`);
      return { ...marks, blind, pass: passes(marks) };
    };
    for (let n = 1; n < maxLooks; n += 1) if (!await fix(n)) break;
    verdicts.push(await judge(1));
    if (!verdicts[0].pass && !verdicts[0].offLimits) {
      notes = [...verdicts[0].broken, ...(verdicts[0].blind.confusing ?? []), ...(verdicts[0].advice ?? [])];
      if (await fix(maxLooks)) verdicts.push(await judge(2));
    }
    const verdict = verdicts.at(-1), status = verdict.pass ? "made" : "not-good-enough";
    fs.writeFileSync(path.join(story.runDirectory, GAG_FILE), `${JSON.stringify(gag)}\n`);
    // A gag that failed is still rendered: practice is for looking at what it gets wrong.
    const video = await renderVideoFn({ gag, runDirectory: story.runDirectory, out: path.join(story.runDirectory, GAG_VIDEO_FILE) });
    save(status, { minutes: Math.round((now() - started) / 60_000) });
    return { status, video, gag, idea, verdict, title: story.title, runId: story.runId, runDirectory: story.runDirectory, steps };
  } catch (err) {
    save("failed", { error: err?.message || String(err) });
    throw err;
  }
}
