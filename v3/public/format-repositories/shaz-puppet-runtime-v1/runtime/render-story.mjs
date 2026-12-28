// Layout B "story" video: the story photo full-width on top, Shaz centered below, captions on the seam.
// A card shot cuts to a different angle instead: a full-screen chibi close-up (runtime/chibi-closeup.mjs).
// 1080x1920, 24 fps, voice length. Reads <run>/story-plan.json (written by the director agent) and
// paints it. Passive: it never chooses shots, photos or poses. Shaz is drawn only by renderRigFrame.
import fs from "node:fs/promises";
import fsSync from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import sharp from "./sharp.mjs";
import { renderRigFrame } from "./rig-v2-renderer.mjs";
import { prepareKenBurnsSource, renderKenBurnsFrame } from "./broll-renderer.mjs";
import { CLOSEUP_LAYOUTS, CLOSEUP_LOOKS, headlinePopFrames, prepareChibiCloseup, resolveCloseup } from "./chibi-closeup.mjs";
import { buildChibiSchedule, deriveChibiRoutine, CHIBI_HOLDS } from "./chibi-choreography.mjs";
import { PERFORMANCE_STAGE_VIEW } from "./render-sequence.mjs";
import { groupWordsIntoCues, renderSubtitlePhrase } from "./captions.mjs";
import { numeralizeCaptionWords } from "./caption-numbers.mjs";
import { assertScriptAligned } from "./script-alignment.mjs";
import { loadPerformanceApprovalsSync } from "./pose-approvals.mjs";
import { validateRun, sha256, writeJson, readJson, probeMedia, measuredAudioDuration } from "./run-common.mjs";
import { FPS, validateStoryPlan } from "./story-plan.mjs";
import { HEADLINE_BAND, renderHeadlineBand } from "./story-headline.mjs";
import { recipeFrameForShot } from "./pose-frames.mjs";
import { buildLifeTrack, lifeKey, withLife } from "./life-layer.mjs";
import { buildFaceTrack, faceKey, withFaceExpression } from "./face-layer.mjs";
import { buildShotPoseTrack } from "./pose-continuity.mjs";
import { buildMouthBounceTrack, parseCherryTsv, withMouthBounce } from "./lipsync.mjs";
import { PERFORMANCE_FILE, buildPerformanceFrames, validatePerformance } from "./performance.mjs";
import { PERFORMANCE_HEIGHT, PERFORMANCE_WIDTH, preparePerformance } from "./performance-rig.mjs";

/**
 * The one place the vertical story framing lives (Rule 11: the rig keeps scale 1 and no offset;
 * all framing happens here, after the rig is drawn).
 * Clear of the YouTube Shorts overlay: the mouth stays above the channel name (y ~1498)
 * and the face stays clear of the like/comment column on the right (x > ~930).
 */
export const STORY_LAYOUT = Object.freeze({
  width: 1080,
  height: 1920,
  seamY: 860, // photo fills y 0 -> 860
  seamHeight: 8,
  shazHeight: 1060, // top of his hair to his waist, where the drawing is cut off: that cut must land below the video
  shazCenterX: 540,
  shazTopY: 868,
  captionTopY: 765, // caption strip (200px tall) sits across the seam
  captionHeight: 200,
  backgroundId: "living-room",
  backgroundCrop: { left: 1312, top: 0, width: 1215, height: 2160 },
  rigWidth: 2560,
  rigHeight: 1440,
  besideGap: 16, // the line between two photos shown side by side
  photoOversample: 1.25, // photos are prepared a bit larger than the slot so camera moves stay sharp
  popVolume: 0.6,
});

/** A performed Shaz leans and gestures more, so he stands a little lower to keep his hands and hair clear of the photo. */
export const PERFORMANCE_LAYOUT = Object.freeze({
  ...STORY_LAYOUT, shazHeight: 1044, shazTopY: 885, shazCenterX: 560, rigWidth: PERFORMANCE_WIDTH, rigHeight: PERFORMANCE_HEIGHT,
});

const TRANSPARENT = { r: 0, g: 0, b: 0, alpha: 0 };
export const STORY_PLAN_FILE = "story-plan.json";
export const STORY_OUTPUT_FILE = "story.mp4";
export const STORY_REPORT_FILE = "story-render-report.json";
// Keep 30-36s photo-dense renders safely below the 15.00 MB vertical deliverable cap.
export const STORY_ENCODE_ARGS = Object.freeze([
  "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-maxrate", "3200k", "-bufsize", "6400k", "-pix_fmt", "yuv420p",
]);

// Parts drawn side by side are kept lossless and encoded once at the end with STORY_ENCODE_ARGS, so the finished
// video is the same as one drawn in a single process: no extra quality loss and no seams between parts.
const SEGMENT_ENCODE_ARGS = Object.freeze(["-c:v", "libx264", "-preset", "ultrafast", "-qp", "0", "-pix_fmt", "yuv420p"]);
const RUNNER_PATH = fileURLToPath(new URL("../runner.mjs", import.meta.url));
const MIN_SEGMENT_FRAMES = 48;

/** How many processes draw one video. Leaves cores and memory for everything else on the machine. */
export function defaultStoryWorkers({ cores = os.availableParallelism(), memoryBytes = os.totalmem() } = {}) {
  return Math.max(1, Math.min(6, Math.floor(cores * 0.6), Math.floor(memoryBytes / 2 ** 31)));
}

/** Splits [0, totalFrames) into back-to-back spans, one per worker. */
export function planStorySegments(totalFrames, workers) {
  const count = Math.max(1, Math.min(workers, Math.floor(totalFrames / MIN_SEGMENT_FRAMES)));
  return Array.from({ length: count }, (_, i) => ({
    fromFrame: Math.round((totalFrames * i) / count),
    toFrame: Math.round((totalFrames * (i + 1)) / count),
  }));
}

/** Draws every segment in its own process, then joins them into `outputPath`. Any failed part fails the render. */
async function renderSegments({ runDirectory, segments, totalFrames, closeupLook, life, outputPath }) {
  const dir = await fs.mkdtemp(path.join(runDirectory, ".story-segments-"));
  const children = [];
  try {
    const parts = segments.map((seg, i) => ({ ...seg, file: path.join(dir, `part-${String(i).padStart(2, "0")}.mp4`) }));
    await Promise.all(parts.map((part) => new Promise((resolve, reject) => {
      // stdin stays open on purpose: the part stops itself when this process goes away (see runner.mjs).
      const child = spawn(process.execPath, [
        RUNNER_PATH, "render-story", `--run=${path.basename(runDirectory)}`, `--segment=${part.fromFrame}-${part.toFrame}`, `--out=${part.file}`,
        ...(closeupLook ? [`--look=${closeupLook}`] : []), ...(life ? [] : ["--life=off"]),
      ], { stdio: ["pipe", "ignore", "pipe"], env: { ...process.env, VIPS_CONCURRENCY: "1" } });
      children.push(child);
      child.stdin.on("error", () => {});
      let err = "";
      child.stderr.on("data", (d) => { err += d; });
      child.on("error", reject);
      child.on("close", (code, signal) => (code === 0
        ? resolve()
        : reject(new Error(`story frames ${part.fromFrame}-${part.toFrame} failed (${signal ?? code}): ${err.trim().slice(-600)}`))));
    })));
    const list = path.join(dir, "parts.txt");
    await fs.writeFile(list, parts.map((p) => `file '${path.basename(p.file)}'\n`).join(""));
    execFileSync("ffmpeg", [
      "-hide_banner", "-loglevel", "error", "-y", "-f", "concat", "-i", list, "-an", ...STORY_ENCODE_ARGS, outputPath,
    ]);
    const written = Number(execFileSync("ffprobe", [
      "-v", "error", "-select_streams", "v:0", "-count_packets", "-show_entries", "stream=nb_read_packets", "-of", "csv=p=0", outputPath,
    ], { encoding: "utf8" }).trim());
    if (written !== totalFrames) throw new Error(`story render joined ${written} frames, expected ${totalFrames}`);
  } catch (err) {
    await fs.rm(outputPath, { force: true }).catch(() => {});
    throw err;
  } finally {
    for (const child of children) if (child.exitCode === null) child.kill();
    await fs.rm(dir, { recursive: true, force: true });
  }
}

/** A picture as plain pixels, ready to composite. PNG round trips on every frame cost more than the drawing. */
async function toPixels(image) {
  const { data, info } = await image.raw().toBuffer({ resolveWithObject: true });
  return { input: data, raw: { width: info.width, height: info.height, channels: info.channels } };
}

/**
 * Where Shaz goes. Measured once from the neutral pose and then fixed for the whole video,
 * so gestures never make him jump around (no per-frame trim => no jitter).
 */
export function computeShazPlacement(trim, layout = STORY_LAYOUT) {
  const scale = layout.shazHeight / trim.height;
  return {
    scale,
    scaledWidth: Math.round(layout.rigWidth * scale),
    scaledHeight: Math.round(layout.rigHeight * scale),
    left: Math.round(layout.shazCenterX - trim.width * scale * 0.5 + trim.trimOffsetLeft * scale),
    top: Math.round(layout.shazTopY + trim.trimOffsetTop * scale),
  };
}

/**
 * Draws Shaz with the one renderer (renderRigFrame) and places him with the fixed story framing.
 * Placement is measured once from the neutral pose, so it is the same on every frame.
 */
export async function prepareShazStage({ root, manifest, neutralPose, layout = STORY_LAYOUT }) {
  const assetCache = new Map();
  const propCache = new Map();
  const drawRig = async (pose, frame, mouthDrawing) => (await renderRigFrame({
    manifest,
    frame,
    assetRoot: path.join(root, "rig-v2", "assets"),
    propRoot: path.join(root, "assets", "props"),
    assetCache,
    propCache,
    poseRuntime: pose.poseRuntime,
    background: TRANSPARENT,
    stageView: PERFORMANCE_STAGE_VIEW,
    mouthDrawing,
    outputWidth: layout.rigWidth,
    outputHeight: layout.rigHeight,
  })).buffer;
  const { info: trim } = await sharp(await drawRig(neutralPose, 1, null)).trim().toBuffer({ resolveWithObject: true });
  const placement = computeShazPlacement(trim, layout);
  return { drawRig, placement, placeShaz: shazPlacer(placement, layout), trim };
}

/** Scales a full rig picture (a buffer, or plain pixels as { input, raw }) and cuts it to the story frame. */
function shazPlacer(placement, layout) {
  return async (picture) => {
    const source = Buffer.isBuffer(picture) ? sharp(picture) : sharp(picture.input, { raw: picture.raw });
    const scaled = await toPixels(source.resize(placement.scaledWidth, placement.scaledHeight));
    const l = Math.max(0, -placement.left);
    const t = Math.max(0, -placement.top);
    const w = Math.min(placement.scaledWidth - l, layout.width - Math.max(0, placement.left));
    const h = Math.min(placement.scaledHeight - t, layout.height - Math.max(0, placement.top));
    const piece = await toPixels(sharp(scaled.input, { raw: scaled.raw }).extract({ left: l, top: t, width: w, height: h }));
    return { ...piece, left: Math.max(0, placement.left), top: Math.max(0, placement.top) };
  };
}

// The pose a performed Shaz is measured in: standing straight, arms down.
const PERFORMANCE_NEUTRAL = Object.freeze({
  m: 0, mh: 0, hr: 0, hy: 0, dy: 0, la: 4, lf: 4, lw: 0, ra: -26, rf: -4, rw: 0, gx: 0, gy: 0, by: 0.09, E: 1, P: 1, B: 9, L: 1, R: 1, M: 1,
});

/** Shaz acting (performance.json) through the same renderer: draw(g) gives frame g, placed in the story frame. */
async function preparePerformedShaz({ root, runDirectory, manifest, plan, totalFrames, words, layout }) {
  const file = path.join(runDirectory, PERFORMANCE_FILE);
  if (!fsSync.existsSync(file)) throw new Error(`missing ${PERFORMANCE_FILE} in ${runDirectory}; the acting agent must write it first`);
  const performance = validatePerformance(await readJson(file), { totalFrames, words, shots: plan.shots });
  const { cues } = parseCherryTsv(await fs.readFile(path.join(runDirectory, "cherry-lipsync.tsv"), "utf8"), { totalFrames, fps: FPS });
  const frames = buildPerformanceFrames({ moves: performance.moves, totalFrames, words, cues });
  const shaz = preparePerformance({ root, manifest, frames: [...frames, PERFORMANCE_NEUTRAL] });
  const neutral = await shaz.draw(totalFrames);
  const { info: trim } = await sharp(neutral.input, { raw: neutral.raw }).trim().toBuffer({ resolveWithObject: true });
  const placement = computeShazPlacement(trim, layout);
  const place = shazPlacer(placement, layout);
  return { placement, keyAt: shaz.keyAt, draw: async (g) => place(await shaz.draw(g)) };
}

/** Maps a point in the 2560x1440 rig frame to the 1080x1920 story frame. */
export function rigPointToStory(point, placement) {
  return { x: placement.left + point.x * placement.scale, y: placement.top + point.y * placement.scale };
}

/**
 * The part of a photo shown in the top slot: the slot's shape, centered on the focus point,
 * zoomed in by `zoom`, never outside the photo.
 */
export function photoWindow({ width, height }, { focus = { x: 0.5, y: 0.5 }, zoom = 1 } = {}, layout = STORY_LAYOUT) {
  const aspect = layout.width / layout.seamY;
  let w = width;
  let h = width / aspect;
  if (h > height) {
    h = height;
    w = height * aspect;
  }
  w /= zoom;
  h /= zoom;
  const left = Math.min(Math.max(0, focus.x * width - w / 2), width - w);
  const top = Math.min(Math.max(0, focus.y * height - h / 2), height - h);
  return { left: Math.round(left), top: Math.round(top), width: Math.round(w), height: Math.round(h) };
}

/**
 * The file the photo is drawn from: the untouched original when the run kept one
 * (media/original/broll-NN.*), otherwise the normalized media/broll-NN.png.
 */
export function storyPhotoSource(runDirectory, media) {
  const base = path.basename(media, path.extname(media));
  const originalDir = path.join(runDirectory, "media", "original");
  if (fsSync.existsSync(originalDir)) {
    const original = fsSync.readdirSync(originalDir).find((f) => path.basename(f, path.extname(f)) === base);
    if (original) return path.join(originalDir, original);
  }
  return path.join(runDirectory, media);
}

/** A run may bring its own room behind Shaz: <run>/room.png, everything from the seam to the bottom of the video. */
export const STORY_ROOM_FILE = "room.png";
export const STORY_ROOM_SIZE = Object.freeze({
  width: STORY_LAYOUT.width,
  height: STORY_LAYOUT.height - STORY_LAYOUT.seamY,
});

/** The full frame behind Shaz: the run's own room, or the layout's registered background. */
export async function storyBackground({ root, runDirectory, layout }) {
  const { width: W, height: H } = layout;
  const room = path.join(runDirectory, STORY_ROOM_FILE);
  if (!fsSync.existsSync(room)) {
    return sharp(path.join(root, "assets", "backgrounds", `${layout.backgroundId}.png`)).extract(layout.backgroundCrop).resize(W, H);
  }
  const { width, height } = await sharp(room).metadata();
  const want = { width: W, height: H - layout.seamY };
  if (width !== want.width || height !== want.height) {
    throw new Error(`${STORY_ROOM_FILE} is ${width}x${height}; the room behind Shaz must be ${want.width}x${want.height}`);
  }
  const picture = await sharp(room).flatten({ background: "#ffffff" }).png().toBuffer();
  const placed = await sharp({ create: { width: W, height: H, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } } })
    .composite([{ input: picture, left: 0, top: layout.seamY }]).png().toBuffer();
  return sharp(placed);
}

/** The run's photos, in order (media/broll-NN.png). */
export function listStoryMedia(runDirectory) {
  const dir = path.join(runDirectory, "media");
  if (!fsSync.existsSync(dir)) return [];
  return fsSync.readdirSync(dir)
    .filter((f) => /^broll-\d+\.png$/.test(f))
    .sort()
    .map((f) => `media/${f}`);
}

/** Caption words: the script's spelling on the transcript's timing when the script aligns. */
function captionWords({ transcript, script }) {
  if (!script) return transcript.words;
  return assertScriptAligned({ script, transcript }).words;
}

export function poseFrameFor(pose, poseId, localFrame) {
  const recipeFrames = pose.recipe.durationFrames || 1;
  if (poseId === "neutral-listening" || recipeFrames <= 1) return { neutral: true, frame: 1 };
  return { neutral: false, frame: recipeFrameForShot(poseId, localFrame, recipeFrames) };
}

/**
 * Renders <run>/story.mp4 from <run>/story-plan.json. Throws loudly on any broken rule,
 * any missing photo, or a finished video whose length does not match the voice.
 */
/**
 * Whether a shot shows the running captions. Chibi close-ups do not: their headline already pops in word by word
 * as Shaz says it, and two blocks of moving text fight for the eye (2026-12-08). The opening headline is the same.
 */
export function shotShowsCaptions(shot) {
  return shot.top?.type !== "card" && !shot.top?.headline;
}

/** On-screen caption cues: spoken numbers as digits ("twenty-seven percent" -> "27%"). */
export function storyCaptionCues(words) {
  return groupWordsIntoCues(numeralizeCaptionWords(words));
}

/**
 * preview = { fromFrame, toFrame, out }: draw only that span (plus its slice of the voice) into <run>/<out>,
 * through this same render path, so one shot can be checked without re-rendering the whole video.
 * workers: how many processes draw the video (1 = this one only). The result is the same either way.
 * segment = { fromFrame, toFrame, out }: internal, one worker's part (silent, lossless).
 */
export async function renderStory({ root, runDirectory, layout = STORY_LAYOUT, preview = null, closeupLook = null, life = true, workers = defaultStoryWorkers(), segment = null }) {
  // life: natural eye blinks on top of poses (runtime/life-layer.mjs). Head/brow/hair offsets are disabled
  // because moving the head without the body/arms caused a bobblehead look (2026-12-09). Poses never mix.
  // closeupLook: show a chosen look instead of the date's (for trying looks out); unknown ids fail loudly.
  const forcedLook = closeupLook ? CLOSEUP_LOOKS.find((l) => l.id === closeupLook) : null;
  if (closeupLook && !forcedLook) throw new Error(`unknown close-up look '${closeupLook}'; one of ${CLOSEUP_LOOKS.map((l) => l.id).join(", ")}`);
  const planPath = path.join(runDirectory, STORY_PLAN_FILE);
  if (!fsSync.existsSync(planPath)) throw new Error(`missing ${STORY_PLAN_FILE} in ${runDirectory}; the director must write it first`);
  const rawPlan = await readJson(planPath);
  const v = await validateRun({ root, runDirectory });
  if (!v.lipSync?.frameDrawings) throw new Error("story render needs lip-sync; initialize the run with audio and lip-sync on");
  const totalFrames = v.timeline.totalFrames;
  const transcript = await readJson(path.join(runDirectory, "transcript.json"));
  const scriptPath = path.join(runDirectory, "script.json");
  const script = fsSync.existsSync(scriptPath) ? await readJson(scriptPath) : null;
  const media = listStoryMedia(runDirectory);
  const approvals = loadPerformanceApprovalsSync({ root });
  const plan = validateStoryPlan(rawPlan, {
    totalFrames,
    words: transcript.words,
    media,
    approvedPoses: approvals.approvedPoseIds,
    chibiPoses: Object.keys(CHIBI_HOLDS),
    closeupLooks: CLOSEUP_LOOKS.map((l) => l.id),
    closeupLayouts: Object.keys(CLOSEUP_LAYOUTS),
  });

  const span = segment ?? preview;
  if (span && !(Number.isInteger(span.fromFrame) && Number.isInteger(span.toFrame) && span.fromFrame >= 0 && span.fromFrame < span.toFrame && span.toFrame <= totalFrames)) {
    throw new Error(`story frames ${span.fromFrame}-${span.toFrame} are outside this video (0-${totalFrames})`);
  }
  // Other processes find the run by its id in this kit, so custom layouts and runs kept elsewhere draw here.
  const splittable = layout === STORY_LAYOUT
    && path.resolve(runDirectory) === path.resolve(path.dirname(RUNNER_PATH), "agent-runs", path.basename(runDirectory));
  const segments = span || !splittable ? [] : planStorySegments(totalFrames, workers);

  // Performed plans get the performance framing, unless the caller asked for a layout of its own.
  if (plan.performed && layout === STORY_LAYOUT) layout = PERFORMANCE_LAYOUT;
  const { width: W, height: H, seamY: SEAM } = layout;
  const neutralPose = v.registry.byId.get("neutral-listening");
  const performed = plan.performed
    ? await preparePerformedShaz({ root, runDirectory, manifest: v.manifest, plan, totalFrames, words: transcript.words, layout })
    : null;
  const { drawRig, placement, placeShaz } = performed ?? await prepareShazStage({ root, manifest: v.manifest, neutralPose, layout });

  const bg = await toPixels(await storyBackground({ root, runDirectory, layout }));
  const seam = await toPixels(sharp({ create: { width: W, height: layout.seamHeight, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } } }));
  const shazBottom = placement.top + layout.rigHeight * placement.scale;
  if (shazBottom < H + 4) {
    throw new Error(`Shaz's waist-up drawing ends at y=${shazBottom.toFixed(0)}, above the bottom of the video (y=${H}); it would show`);
  }
  const spokenWords = captionWords({ transcript, script });
  const cues = storyCaptionCues(spokenWords);
  const spokenDigits = numeralizeCaptionWords(spokenWords);

  // Prepare each photo once: crop to the slot shape at the planned focus/zoom, a bit oversized.
  const srcW = Math.round(W * layout.photoOversample);
  // A shot with a headline shows its photo above the headline band, so the band never covers the subject.
  const photoHeight = (top) => (top.headline ? SEAM - HEADLINE_BAND.height : SEAM);
  const photoSourceHeight = (top) => Math.round(photoHeight(top) * layout.photoOversample);
  const photoCache = new Map();
  const preparePhoto = async (top) => {
    const srcH = photoSourceHeight(top);
    const key = JSON.stringify([top.media, top.focus, top.zoom, top.beside, srcH]);
    if (!photoCache.has(key)) {
      const crop = async (photo, width) => {
        const file = storyPhotoSource(runDirectory, photo.media);
        if (!fsSync.existsSync(file)) throw new Error(`story photo missing on disk: ${file}`);
        const oriented = await sharp(file).rotate().png().toBuffer();
        const meta = await sharp(oriented).metadata();
        const win = photoWindow({ width: meta.width, height: meta.height }, photo, { width, seamY: srcH });
        return sharp(oriented).extract(win).resize(width, srcH, { fit: "fill" }).png().toBuffer();
      };
      let sourceBuffer;
      if (top.beside) {
        // Two photos next to each other: who did it, and what it was done to.
        const half = Math.round((srcW - layout.besideGap * layout.photoOversample) / 2);
        const [left, right] = await Promise.all([crop(top, half), crop(top.beside, half)]);
        sourceBuffer = await sharp({ create: { width: srcW, height: srcH, channels: 3, background: "#111111" } })
          .composite([{ input: left, left: 0, top: 0 }, { input: right, left: srcW - half, top: 0 }]).png().toBuffer();
      } else {
        sourceBuffer = await crop(top, srcW);
      }
      photoCache.set(key, await prepareKenBurnsSource({
        sourceBuffer,
        sourceWidth: srcW, sourceHeight: srcH,
      }));
    }
    return photoCache.get(key);
  };

  // One close-up painter per layout the plan uses (the director picks the layout per card shot).
  const closeupPainters = new Map();
  const closeupPainter = async (closeupLayout) => {
    if (!closeupPainters.has(closeupLayout.id)) closeupPainters.set(closeupLayout.id, await prepareChibiCloseup({ root, layout: closeupLayout }));
    return closeupPainters.get(closeupLayout.id);
  };

  const silentPath = segment ? segment.out : path.join(runDirectory, ".story-video.mp4");
  let g = 0;
  const drawHere = async () => {
    // Encode straight from memory (no frame files on disk).
    const ffmpeg = spawn("ffmpeg", [
      "-hide_banner", "-loglevel", "error", "-y",
      "-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${W}x${H}`, "-r", String(FPS), "-i", "pipe:0",
      ...(segment ? SEGMENT_ENCODE_ARGS : STORY_ENCODE_ARGS), silentPath,
    ], { stdio: ["pipe", "ignore", "pipe"] });
    let ffmpegErr = "";
    ffmpeg.stderr.on("data", (d) => { ffmpegErr += d; });
    const ffmpegDone = new Promise((resolve, reject) => {
      ffmpeg.on("error", reject);
      ffmpeg.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg failed (${code}): ${ffmpegErr.slice(0, 400)}`))));
    });
    let pipeError = null;
    ffmpeg.stdin.on("error", (err) => { pipeError = err; });
    const writeFrame = async (buf) => {
      if (pipeError) throw pipeError;
      if (!ffmpeg.stdin.write(buf)) await new Promise((resolve) => ffmpeg.stdin.once("drain", resolve));
    };

    const lifeTrack = life
      ? buildLifeTrack({ words: transcript.words, totalFrames })
      : null;
    const faceTrack = performed ? null : buildFaceTrack(plan.face, totalFrames);
    const mouthBounceTrack = performed ? null : buildMouthBounceTrack(v.lipSync.frameDrawings);
    const poseTrack = performed ? null : buildShotPoseTrack({
      shots: plan.shots,
      acting: plan.acting,
      registry: v.registry,
      neutralPose,
    });
    const shazCache = new Map();
    const shazPicture = async (key, draw) => {
      if (!shazCache.has(key)) {
        shazCache.set(key, await draw());
        if (shazCache.size > 128) shazCache.delete(shazCache.keys().next().value);
      }
      return shazCache.get(key);
    };
    const posedShaz = (frame) => {
      const mouth = v.lipSync.frameDrawings[frame] ?? null;
      const entry = poseTrack[frame];
      const faceNow = faceTrack[frame] ?? null;
      const lifeNow = lifeTrack?.[frame] ?? null;
      const bounceNow = mouthBounceTrack[frame] ?? null;
      const facedRuntime = faceNow ? withFaceExpression(entry.runtime, faceNow) : entry.runtime;
      const livedRuntime = lifeNow ? withLife(facedRuntime, lifeNow) : facedRuntime;
      const poseRuntime = bounceNow ? withMouthBounce(livedRuntime, bounceNow) : livedRuntime;
      const key = `${entry.cacheKey}:${mouth ?? "src"}${faceKey(faceNow)}${lifeKey(lifeNow)}${bounceNow ? `|mb${bounceNow[0]}x${bounceNow[1]}` : ""}`;
      return shazPicture(key, async () => placeShaz(await drawRig({ ...entry.pose, poseRuntime }, entry.frame, mouth)));
    };
    const capCache = new Map();
    let closeupCount = 0;
    try {
      for (const shot of plan.shots) {
        const durationFrames = shot.endFrameExclusive - shot.startFrame;
        if (span && (shot.endFrameExclusive <= span.fromFrame || shot.startFrame >= span.toFrame)) {
          g += durationFrames;
          if (shot.top.type === "card") closeupCount += 1; // later close-ups keep the same rotating look
          continue;
        }
        const schedule = shot.top.type === "card"
          ? buildChibiSchedule({ routine: deriveChibiRoutine(shot.top.chibiPose, durationFrames), durationFrames })
          : null;
        const photo = shot.top.type === "photo" ? await preparePhoto(shot.top) : null;
        const headline = shot.top.headline ? await toPixels(sharp(await renderHeadlineBand({ text: shot.top.headline, width: W }))) : null;
        // Close-up headline words pop in on the frame Shaz says them (like the hand-animated reference).
        const wordFrames = schedule ? headlinePopFrames(shot.top.card.headline, spokenDigits, { shotStartFrame: shot.startFrame, shotDurationFrames: durationFrames, fps: FPS }) : null;
        // Each close-up gets a designed look and layout: the director's choice (top.closeup), else a look that
        // rotates by day (and steps on within a video), so chibi never looks the same twice running.
        const closeupChoice = schedule
          ? resolveCloseup({ top: shot.top, runId: path.basename(runDirectory), closeupIndex: closeupCount++, forcedLook })
          : null;
        const painter = closeupChoice ? await closeupPainter(closeupChoice.layout) : null;
        for (let f = 0; f < durationFrames; f += 1, g += 1) {
          if (span && (g < span.fromFrame || g >= span.toFrame)) continue;
          let base = null;
          let layers = [];
          if (schedule) {
            // Different angle: the whole frame is the chibi close-up; big Shaz is off screen for this shot.
            base = await painter.closeupFrame(shot, schedule[f], f, wordFrames, closeupChoice.look);
          } else {
            const shaz = performed ? await shazPicture(performed.keyAt(g), () => performed.draw(g)) : await posedShaz(g);
            const top = await renderKenBurnsFrame({
              prepared: photo, rawOutput: true, sourceWidth: srcW, sourceHeight: photoSourceHeight(shot.top), targetWidth: W, targetHeight: photoHeight(shot.top),
              motion: shot.top.motion, localFrame: f, durationFrames,
            });
            layers = [
              shaz,
              { input: top.data, raw: top.raw, left: 0, top: 0 },
              ...(headline ? [{ ...headline, left: 0, top: photoHeight(shot.top) }] : []),
              { ...seam, left: 0, top: SEAM - layout.seamHeight },
            ];
          }
          const ms = (g / FPS) * 1000;
          const cueIndex = cues.findIndex((c) => ms >= c.startMs && ms < c.endMs);
          if (cueIndex >= 0 && shotShowsCaptions(shot)) {
            const cue = cues[cueIndex];
            let wi = -1;
            cue.words.forEach((w, i) => { if (ms >= w.startMs) wi = i; });
            const ck = `${cueIndex}:${wi}`;
            if (!capCache.has(ck)) {
              capCache.set(ck, await renderSubtitlePhrase({ phraseWords: cue.words, activeWordIndex: wi }));
              if (capCache.size > 64) capCache.delete(capCache.keys().next().value);
            }
            layers.push({ input: capCache.get(ck), left: 0, top: layout.captionTopY });
          }
          await writeFrame(await (base ? sharp(base) : sharp(bg.input, { raw: bg.raw })).composite(layers).raw().toBuffer());
        }
      }
    } catch (err) {
      ffmpeg.stdin.end();
      await ffmpegDone.catch(() => {});
      await fs.rm(silentPath, { force: true }).catch(() => {});
      throw err;
    }
    ffmpeg.stdin.end();
    try {
      await ffmpegDone;
    } catch (err) {
      await fs.rm(silentPath, { force: true }).catch(() => {});
      throw err;
    }
  };
  if (segments.length > 1) {
    await renderSegments({ runDirectory, segments, totalFrames, closeupLook, life, outputPath: silentPath });
    g = totalFrames;
  } else {
    await drawHere();
  }
  if (segment) return { outputPath: silentPath, report: { status: "segment", ...segment }, plan };
  if (preview) {
    const out = path.join(runDirectory, preview.out);
    const from = preview.fromFrame / FPS;
    try {
      execFileSync("ffmpeg", [
        "-hide_banner", "-loglevel", "error", "-y", "-i", silentPath, "-ss", from.toFixed(4),
        "-t", ((preview.toFrame - preview.fromFrame) / FPS).toFixed(4), "-i", v.audioPath,
        "-map", "0:v:0", "-map", "1:a:0", "-c:v", "copy", "-c:a", "aac", "-shortest", out,
      ]);
    } finally {
      await fs.rm(silentPath, { force: true });
    }
    return { outputPath: out, report: { status: "preview", ...preview }, plan };
  }
  if (g !== totalFrames) throw new Error(`story render wrote ${g} frames, expected ${totalFrames}`);

  // Voice + a soft pop on every cut.
  const outputPath = path.join(runDirectory, STORY_OUTPUT_FILE);
  const pops = plan.shots.slice(1).map((s) => Math.round((s.startFrame / FPS) * 1000));
  const sfx = path.join(root, "assets", "audio", "sfx", "pop.wav");
  const audioDuration = measuredAudioDuration(probeMedia(v.audioPath));
  let filter = `[2:a]asplit=${pops.length}${pops.map((_, i) => `[p${i}]`).join("")};`;
  pops.forEach((t, i) => { filter += `[p${i}]adelay=${t}|${t},volume=${layout.popVolume}[s${i}];`; });
  filter += `[1:a]${pops.map((_, i) => `[s${i}]`).join("")}amix=inputs=${pops.length + 1}:duration=first:dropout_transition=0:normalize=0[aout]`;
  try {
    execFileSync("ffmpeg", [
      "-hide_banner", "-loglevel", "error", "-y",
      "-i", silentPath, "-i", v.audioPath, "-i", sfx,
      "-filter_complex", filter, "-map", "0:v:0", "-map", "[aout]",
      "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2",
      "-t", Number(audioDuration).toFixed(6), "-movflags", "+faststart", outputPath,
    ]);
  } finally {
    await fs.rm(silentPath, { force: true });
  }

  // Length must match the voice (within one frame), or the video is wrong.
  const probe = probeMedia(outputPath);
  const videoStream = probe.streams?.find((st) => st.codec_type === "video");
  const videoSeconds = Number(videoStream?.duration || probe.format?.duration || 0);
  const voiceSeconds = measuredAudioDuration(probeMedia(v.audioPath));
  if (Math.abs(videoSeconds - voiceSeconds) > 1 / FPS + 0.01) {
    throw new Error(`story video is ${videoSeconds.toFixed(3)}s but the voice is ${voiceSeconds.toFixed(3)}s`);
  }
  if (videoStream?.width !== layout.width || videoStream?.height !== layout.height) {
    throw new Error(`story video is ${videoStream?.width}x${videoStream?.height}, expected ${layout.width}x${layout.height}`);
  }

  const report = {
    schemaVersion: 1,
    status: "pass",
    renderedAt: new Date().toISOString(),
    renderer: "runtime/render-story.mjs#renderStory",
    planSha256: await sha256(planPath),
    outputSha256: await sha256(outputPath),
    totalFrames,
    workers: Math.max(1, segments.length),
    durationSeconds: Number(videoSeconds.toFixed(3)),
    shots: plan.shots.length,
    photosUsed: new Set(plan.shots.filter((s) => s.top.type === "photo").flatMap((s) => [s.top.media, ...(s.top.beside ? [s.top.beside.media] : [])])).size,
    photosAvailable: media.length,
    ...(performed ? { performanceSha256: await sha256(path.join(runDirectory, PERFORMANCE_FILE)) } : {}),
    placement,
    layout,
  };
  await writeJson(path.join(runDirectory, STORY_REPORT_FILE), report);
  return { outputPath, report, plan };
}
