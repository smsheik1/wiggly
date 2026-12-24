#!/usr/bin/env node
// Shaz News: the news workflow around the Animate Shaz puppet. The operating agent writes the script, the shots and the
// acting; this file prepares what it needs to see, checks its work, and hands it to the puppet's one renderer.
import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

import sharp from "../shaz-puppet-runtime-v1/runtime/sharp.mjs";
import { parseArgs, probeMedia, readJson, requireRunId, sha256, validateRun, writeJson } from "../shaz-puppet-runtime-v1/runtime/run-common.mjs";
import { countWords, validateScript } from "../shaz-puppet-runtime-v1/runtime/validate-script.mjs";
import { assertScriptAligned, extractScriptSegments } from "../shaz-puppet-runtime-v1/runtime/script-alignment.mjs";
import { PERFORMANCE_FILE, validatePerformance } from "../shaz-puppet-runtime-v1/runtime/performance.mjs";
import { FPS, validateStoryPlan } from "../shaz-puppet-runtime-v1/runtime/story-plan.mjs";
import { STORY_OUTPUT_FILE, STORY_PLAN_FILE, STORY_REPORT_FILE, STORY_ROOM_FILE, STORY_ROOM_SIZE, listStoryMedia } from "../shaz-puppet-runtime-v1/runtime/render-story.mjs";
import { CLOSEUP_LAYOUTS, CLOSEUP_LOOKS } from "../shaz-puppet-runtime-v1/runtime/chibi-closeup.mjs";
import { CHIBI_HOLDS } from "../shaz-puppet-runtime-v1/runtime/chibi-choreography.mjs";
import { synthesizeShazVoice } from "../shaz-puppet-runtime-v1/runtime/voice.mjs";
import { BRIEF_FILE, PHOTO_SHEET_FILE, buildPhotoSheet, writeBrief } from "./brief.mjs";

export const root = path.dirname(fileURLToPath(import.meta.url));
export const puppetRoot = path.resolve(root, "../shaz-puppet-runtime-v1");
const puppetRunner = path.join(puppetRoot, "runner.mjs");
const ATTEMPT_LIMIT = 3;
const MIN_PHOTOS = 5;
const MAX_OPENING_WORDS = 14;
const FULL_LENGTH = { seconds: 30, minWords: 70, maxWords: 88 };
const PHOTO_TYPES = /\.(png|jpe?g|webp)$/i;

const USAGE = `Usage:
  node runner.mjs check
  node runner.mjs smoke
  node runner.mjs check-script --script=/abs/script.json
  node runner.mjs speak --script=/abs/script.json --voice=<your Cartesia voice id> --output=/abs/voice.wav --approved=yes
  node runner.mjs init --run=<id> --script=/abs/script.json --audio=/abs/voice.wav --photos=/abs/photos [--room=<room id>|/abs/room.png]
  node runner.mjs validate --run=<id>
  node runner.mjs preview --run=<id> --from-frame=N --to-frame=M
  node runner.mjs render --run=<id>
  node runner.mjs inspect --run=<id>
  node runner.mjs finalize --run=<id>`;

function puppet(args) {
  const result = spawnSync(process.execPath, [puppetRunner, ...args], { cwd: puppetRoot, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) throw new Error((result.stderr || result.stdout || `puppet ${args[0]} failed`).trim());
  return result.stdout;
}

function absolute(value, flag) {
  if (typeof value !== "string" || !path.isAbsolute(value)) throw new Error(`--${flag} must be an absolute path`);
  if (!fsSync.existsSync(value)) throw new Error(`--${flag} not found: ${value}`);
  return value;
}

// Runs live in the puppet's own agent-runs folder, so its renderer can split one video across CPU cores.
export function runDirectory(args) {
  return path.join(puppetRoot, "agent-runs", requireRunId(args.run));
}

function existingRun(args) {
  const directory = runDirectory(args);
  if (!fsSync.existsSync(directory)) throw new Error(`unknown run: ${args.run}`);
  return directory;
}

export function spokenText(script) {
  return [script.hook?.text, ...(script.beats ?? []).map((beat) => beat.text), script.landing?.text].filter(Boolean).join(" ");
}

/** Every rule a machine can check about a script. The playbook covers the rest: whether it is funny. */
export function checkScript(script) {
  const full = script?.targetDurationSeconds >= 20; // shorter ones are test clips
  if (full && script.targetDurationSeconds !== FULL_LENGTH.seconds) throw new Error(`targetDurationSeconds must be ${FULL_LENGTH.seconds}`);
  validateScript(script, full ? FULL_LENGTH : {});
  const problems = [];
  const opening = script.hook.text.split(/(?<=[.!?]["\u201d]?)\s+/u)[0];
  if (countWords(opening) > MAX_OPENING_WORDS) {
    problems.push(`the first sentence has ${countWords(opening)} words; use at most ${MAX_OPENING_WORDS} and say the wildest part outright`);
  }
  if (full && !/\?["\u201d]?$/.test(script.landing.text.trim())) problems.push("the script must end on a question viewers can answer in a few words");
  if (!/^https?:\/\//.test(script.sourceUrl ?? "")) problems.push("sourceUrl must link to the story this script is about");
  if (problems.length) throw new Error(`Script broke ${problems.length} rule(s):\n- ${problems.join("\n- ")}`);
  return { status: "pass", words: countWords(spokenText(script)), openingWords: countWords(opening), sentences: extractScriptSegments(script).length };
}

/** photos/sources.json says where every picture came from: { "file.jpg": "https://page it came from" }. */
async function readPhotos(directory) {
  const files = (await fs.readdir(directory)).filter((name) => PHOTO_TYPES.test(name)).sort();
  if (files.length < MIN_PHOTOS) throw new Error(`need at least ${MIN_PHOTOS} photos (png, jpg or webp) in ${directory}; found ${files.length}`);
  const sourcesPath = path.join(directory, "sources.json");
  if (!fsSync.existsSync(sourcesPath)) throw new Error(`missing ${sourcesPath}: say where every photo came from, as { "file.jpg": "https://..." }`);
  const sources = await readJson(sourcesPath);
  const missing = files.filter((name) => typeof sources[name] !== "string" || !sources[name].trim());
  if (missing.length) throw new Error(`sources.json does not say where these came from: ${missing.join(", ")}`);
  const photos = [];
  for (const name of files) {
    const file = path.join(directory, name);
    const { width, height } = await sharp(file).metadata();
    if (width < 600 || height < 400) throw new Error(`${name} is ${width}x${height}; photos must be at least 600x400 to stay sharp`);
    photos.push({ name, file, source: sources[name] });
  }
  return photos;
}

/** A built-in room, cut to the space behind Shaz, or the user's own picture of exactly that size. */
async function placeRoom(directory, room) {
  if (!room) return "living-room";
  const output = path.join(directory, STORY_ROOM_FILE);
  if (path.isAbsolute(room)) {
    const { width, height } = await sharp(absolute(room, "room")).metadata();
    if (width !== STORY_ROOM_SIZE.width || height !== STORY_ROOM_SIZE.height) {
      throw new Error(`your room is ${width}x${height}; it must be ${STORY_ROOM_SIZE.width}x${STORY_ROOM_SIZE.height}`);
    }
    await sharp(room).png().toFile(output);
    return "custom";
  }
  const { backgrounds } = await readJson(path.join(puppetRoot, "assets.json"));
  const background = backgrounds.find(({ id }) => id === room);
  if (!background) throw new Error(`unknown room '${room}'; use ${backgrounds.map(({ id }) => id).join(", ")} or an absolute path to a picture`);
  if (room !== "living-room") {
    await sharp(path.join(puppetRoot, background.path)).resize(STORY_ROOM_SIZE.width, STORY_ROOM_SIZE.height, { fit: "cover" }).png().toFile(output);
  }
  return room;
}

export async function init(args) {
  const directory = runDirectory(args);
  if (fsSync.existsSync(directory)) throw new Error(`run ${args.run} already exists; choose a new --run name`);
  const script = await readJson(absolute(args.script, "script"));
  checkScript(script);
  const audio = absolute(args.audio, "audio");
  const photos = await readPhotos(absolute(args.photos, "photos"));
  puppet(["init", `--run=${args.run}`, `--input=${path.join(puppetRoot, "fixtures/talk-to-camera/input.json")}`, `--audio=${audio}`]);
  try {
    await writeJson(path.join(directory, "script.json"), script);
    await fs.mkdir(path.join(directory, "media"), { recursive: true });
    const items = [];
    for (const [index, photo] of photos.entries()) {
      const file = `media/broll-${String(index + 1).padStart(2, "0")}.png`;
      await sharp(photo.file).rotate().png().toFile(path.join(directory, file));
      items.push({ file, original: photo.name, source: photo.source, sha256: await sha256(path.join(directory, file)) });
    }
    await writeJson(path.join(directory, "media-sources.json"), { schemaVersion: 1, items });
    const room = await placeRoom(directory, args.room);
    const { timeline } = await validateRun({ root: puppetRoot, runDirectory: directory });
    const transcript = await readJson(path.join(directory, "transcript.json"));
    assertScriptAligned({ script, transcript }); // the recording must say the script
    const { words } = transcript;
    await buildPhotoSheet({ directory, items });
    await writeBrief({ directory, script, spoken: spokenText(script), words, totalFrames: timeline.totalFrames, items });
    const report = {
      status: "ready-to-direct", run: args.run, room, seconds: Number((timeline.totalFrames / FPS).toFixed(1)), runDirectory: directory,
      read: [BRIEF_FILE, PHOTO_SHEET_FILE], write: [STORY_PLAN_FILE, PERFORMANCE_FILE],
    };
    console.log(JSON.stringify(report, null, 2));
    return report;
  } catch (error) {
    await fs.rm(directory, { recursive: true, force: true });
    throw error;
  }
}

export async function validate(args) {
  const directory = existingRun(args);
  checkScript(await readJson(path.join(directory, "script.json")));
  for (const file of [STORY_PLAN_FILE, PERFORMANCE_FILE]) {
    if (!fsSync.existsSync(path.join(directory, file))) throw new Error(`missing ${file}; write it from ${BRIEF_FILE} first`);
  }
  const { timeline } = await validateRun({ root: puppetRoot, runDirectory: directory });
  const { words } = await readJson(path.join(directory, "transcript.json"));
  const totalFrames = timeline.totalFrames;
  const rawPlan = await readJson(path.join(directory, STORY_PLAN_FILE));
  if (rawPlan.performed !== true) throw new Error(`${STORY_PLAN_FILE} needs "performed": true; Shaz's acting lives in ${PERFORMANCE_FILE}`);
  const plan = validateStoryPlan(rawPlan, {
    totalFrames, words, media: listStoryMedia(directory), approvedPoses: [], chibiPoses: Object.keys(CHIBI_HOLDS),
    closeupLooks: CLOSEUP_LOOKS.map(({ id }) => id), closeupLayouts: Object.keys(CLOSEUP_LAYOUTS),
  });
  const { moves } = validatePerformance(await readJson(path.join(directory, PERFORMANCE_FILE)), { totalFrames, words, shots: plan.shots });
  return { status: "pass", run: args.run, seconds: Number((totalFrames / FPS).toFixed(1)), shots: plan.shots.length, moves: moves.length };
}

async function render(args) {
  const directory = existingRun(args);
  await validate(args);
  const statePath = path.join(directory, "news-state.json");
  const state = fsSync.existsSync(statePath) ? await readJson(statePath) : { schemaVersion: 1, attempts: 0 };
  if (state.attempts >= ATTEMPT_LIMIT) throw new Error(`render attempt limit reached (${ATTEMPT_LIMIT}); stop and tell the user what is still wrong`);
  state.attempts += 1;
  await writeJson(statePath, state);
  puppet(["render-story", `--run=${args.run}`]);
  return { status: "rendered", attempt: state.attempts, video: path.join(directory, STORY_OUTPUT_FILE) };
}

async function preview(args) {
  existingRun(args);
  await validate(args);
  puppet(["render-story", `--run=${args.run}`, `--from-frame=${args["from-frame"]}`, `--to-frame=${args["to-frame"]}`, "--out=preview.mp4"]);
  return { status: "preview", video: path.join(runDirectory(args), "preview.mp4") };
}

/** Measures the finished file itself: size, length against the voice, loudness and frozen stretches. */
export async function inspect(args) {
  const directory = existingRun(args);
  const video = path.join(directory, STORY_OUTPUT_FILE);
  const report = await readJson(path.join(directory, STORY_REPORT_FILE));
  const outputSha256 = await sha256(video);
  const probe = probeMedia(video);
  const picture = probe.streams.find((stream) => stream.codec_type === "video");
  const sound = probe.streams.find((stream) => stream.codec_type === "audio");
  const listen = spawnSync("ffmpeg", ["-hide_banner", "-i", video, "-vf", "freezedetect=n=0.0005:d=2", "-af", "volumedetect", "-f", "null", "-"], { encoding: "utf8" });
  if (listen.status !== 0) throw new Error(`ffmpeg could not read ${video}`);
  const meanVolume = Number(/mean_volume: (-?[\d.]+) dB/.exec(listen.stderr)?.[1]);
  const checks = [
    ["the video belongs to the current plan", report.planSha256 === await sha256(path.join(directory, STORY_PLAN_FILE)) && report.outputSha256 === outputSha256],
    ["the video belongs to the current acting", report.performanceSha256 === await sha256(path.join(directory, PERFORMANCE_FILE))],
    ["1080x1920 at 24 fps", picture?.width === 1080 && picture?.height === 1920 && picture?.r_frame_rate === "24/1"],
    ["the video is as long as the voice", Math.abs(Number(picture?.duration) - report.totalFrames / FPS) < 0.1],
    ["the voice can be heard", Boolean(sound) && meanVolume > -30],
    ["the picture never freezes for 2 seconds", !/freeze_start/.test(listen.stderr)],
  ].map(([label, pass]) => ({ label, pass }));
  const seconds = Number(picture.duration);
  const sheet = spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-i", video, "-vf", `fps=${12 / seconds},scale=270:-1,tile=6x2`, "-frames:v", "1", path.join(directory, "contact-sheet.jpg")], { encoding: "utf8" });
  if (sheet.status !== 0) throw new Error(`contact sheet failed: ${sheet.stderr}`);
  const quality = { schemaVersion: 1, status: checks.every(({ pass }) => pass) ? "pass" : "fail", outputSha256, seconds, meanVolumeDb: meanVolume, checks };
  await writeJson(path.join(directory, "quality-report.json"), quality);
  await writeJson(path.join(directory, "human-review.json"), {
    schemaVersion: 1, status: "pending", reviewedOutputSha256: outputSha256, reviewer: "", watchedWithSound: false, notes: "",
  });
  if (quality.status !== "pass") throw new Error(`inspection failed:\n- ${checks.filter(({ pass }) => !pass).map(({ label }) => label).join("\n- ")}`);
  return { status: "pass", contactSheet: path.join(directory, "contact-sheet.jpg"), review: path.join(directory, "human-review.json") };
}

export async function finalize(args) {
  const directory = existingRun(args);
  const video = path.join(directory, STORY_OUTPUT_FILE);
  const outputSha256 = await sha256(video);
  const quality = await readJson(path.join(directory, "quality-report.json"));
  const review = await readJson(path.join(directory, "human-review.json"));
  const problems = [];
  if (quality.status !== "pass" || quality.outputSha256 !== outputSha256) problems.push("inspect has not passed on this exact video");
  if (review.status !== "approved") problems.push("a person has not approved the video");
  if (review.reviewedOutputSha256 !== outputSha256) problems.push("the review is for an older video");
  if (!String(review.reviewer ?? "").trim()) problems.push("the review must say who watched it");
  if (review.watchedWithSound !== true) problems.push("the video must be watched with sound");
  if (problems.length) throw new Error(`Not ready to deliver:\n- ${problems.join("\n- ")}`);
  const script = await readJson(path.join(directory, "script.json"));
  const tags = (script.hashtags ?? []).join(" ");
  await fs.copyFile(video, path.join(directory, "final.mp4"));
  await fs.writeFile(path.join(directory, "post.txt"), `${[script.headline ?? script.title, spokenText(script), `Source: ${script.sourceUrl}`, tags].filter(Boolean).join("\n\n")}\n`);
  const { version } = await readJson(path.join(root, "format.json"));
  const delivery = { schemaVersion: 1, status: "ready", formatVersion: version, video: "final.mp4", postText: "post.txt", outputSha256, source: script.sourceUrl, reviewer: review.reviewer, posted: false };
  await writeJson(path.join(directory, "delivery.json"), delivery);
  return { ...delivery, runDirectory: directory };
}

async function speak(args) {
  const script = await readJson(absolute(args.script, "script"));
  checkScript(script);
  if (!args.voice) throw new Error("--voice is required: use the id of a voice you own or may use. Shaz's own voice is private and does not ship with this kit.");
  if (args.approved !== "yes") throw new Error("This uses the user's Cartesia credits. Ask them first, then run it again with --approved=yes.");
  if (typeof args.output !== "string" || !path.isAbsolute(args.output)) throw new Error("--output must be an absolute path");
  const { outputPath, durationSeconds } = await synthesizeShazVoice({ text: spokenText(script), outputPath: args.output, provider: "cartesia", voiceId: String(args.voice) });
  return { status: "spoken", audio: outputPath, seconds: durationSeconds };
}

async function check() {
  for (const file of ["SKILL.md", "format.json", "requirements.json", "pipeline.json", "quality.json", "playbooks/story.md", "playbooks/script.md", "playbooks/shots.md", "playbooks/acting.md"]) {
    if (!fsSync.existsSync(path.join(root, file))) throw new Error(`missing kit file: ${file}`);
  }
  puppet(["check"]);
  return { status: "pass", formatVersion: (await readJson(path.join(root, "format.json"))).version };
}

/** A real nine-second video from the packaged fixture: no keys, no network, no cost. */
async function smoke() {
  await check();
  const args = { run: "shaz-news-smoke" };
  const fixture = path.join(root, "fixtures/smoke");
  const directory = runDirectory(args);
  await fs.rm(directory, { recursive: true, force: true });
  await init({ ...args, script: path.join(fixture, "script.json"), audio: path.join(fixture, "voice.wav"), photos: path.join(fixture, "photos") });
  for (const file of [STORY_PLAN_FILE, PERFORMANCE_FILE]) await fs.copyFile(path.join(fixture, file), path.join(directory, file));
  await render(args);
  await inspect(args);
  return { status: "pass", video: path.join(directory, STORY_OUTPUT_FILE), note: "Smoke proves the kit runs here. It is not a finished video." };
}

const COMMANDS = {
  check, smoke, speak, init, validate, preview, render, inspect, finalize,
  "check-script": async (args) => checkScript(await readJson(absolute(args.script, "script"))),
};

if (process.argv[1] && import.meta.url === pathToFileURL(fsSync.realpathSync(process.argv[1])).href) {
  const [command, ...rest] = process.argv.slice(2);
  try {
    if (!Object.hasOwn(COMMANDS, command ?? "")) throw new Error(USAGE);
    const result = await COMMANDS[command](parseArgs(rest));
    if (command !== "init") console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
