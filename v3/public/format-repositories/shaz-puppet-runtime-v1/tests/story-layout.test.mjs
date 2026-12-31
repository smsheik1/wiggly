// Guardrails for the layout B story framing, checked with the real rig.
// YouTube Shorts covers the bottom-left with the channel name and caption (from y ~1498 down)
// and the right edge with the like/comment/share column (x > ~930). Shaz's face must stay clear.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import sharp from "sharp";

import { preparePerformance } from "../runtime/performance-rig.mjs";
import { PERFORMANCE_LAYOUT, STORY_LAYOUT as ROOM_LAYOUT, STORY_ROOM_FILE, STORY_ROOM_SIZE, storyBackground } from "../runtime/render-story.mjs";
import { loadManifest } from "../runtime/rig-v2-renderer.mjs";
import { loadPoseRegistry } from "../runtime/run-common.mjs";
import { loadPerformanceApprovalsSync } from "../runtime/pose-approvals.mjs";
import {
  STORY_LAYOUT,
  computeShazPlacement,
  photoWindow,
  prepareShazStage,
  rigPointToStory,
  storyMuxArgs,
  storyPhotoSource,
} from "../runtime/render-story.mjs";

const KIT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const YT_CHANNEL_NAME_TOP = 1498; // published Shorts guides clear the bottom 300-422 pixels
const YT_BUTTON_COLUMN_LEFT = 930;

async function alphaBox(buffer) {
  const { data, info } = await sharp(buffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let minX = Infinity; let minY = Infinity; let maxX = -1; let maxY = -1;
  for (let y = 0; y < info.height; y += 1) {
    for (let x = 0; x < info.width; x += 1) {
      if (data[(y * info.width + x) * 4 + 3] > 24) {
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
      }
    }
  }
  return { minX, minY, maxX, maxY };
}

async function diffBox(a, b) {
  const A = await sharp(a).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const B = await sharp(b).ensureAlpha().raw().toBuffer();
  let minX = Infinity; let minY = Infinity; let maxX = -1; let maxY = -1;
  for (let i = 0; i < B.length; i += 4) {
    const d = Math.abs(A.data[i] - B[i]) + Math.abs(A.data[i + 1] - B[i + 1]) + Math.abs(A.data[i + 2] - B[i + 2]) + Math.abs(A.data[i + 3] - B[i + 3]);
    if (d > 30) {
      const p = i / 4; const x = p % A.info.width; const y = Math.floor(p / A.info.width);
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
    }
  }
  return { minX, minY, maxX, maxY };
}

let stagePromise = null;
function stage() {
  stagePromise ??= (async () => {
    const manifest = await loadManifest(path.join(KIT_ROOT, "rig-v2", "runtime.json"));
    const registry = await loadPoseRegistry(KIT_ROOT, manifest);
    const neutralPose = registry.byId.get("neutral-listening");
    return { manifest, registry, neutralPose, ...(await prepareShazStage({ root: KIT_ROOT, manifest, neutralPose })) };
  })();
  return stagePromise;
}

test("Shaz is centered: his neutral body's middle sits on the frame's middle", async () => {
  const { drawRig, neutralPose, placement } = await stage();
  const box = await alphaBox(await drawRig(neutralPose, 1, null));
  const left = rigPointToStory({ x: box.minX, y: box.minY }, placement);
  const right = rigPointToStory({ x: box.maxX + 1, y: box.maxY }, placement);
  assert.ok(Math.abs((left.x + right.x) / 2 - STORY_LAYOUT.width / 2) <= 2, `body center ${(left.x + right.x) / 2}`);
  assert.ok(Math.abs(left.y - STORY_LAYOUT.shazTopY) <= 2, `top of Shaz at ${left.y}, expected ${STORY_LAYOUT.shazTopY}`);
});

test("Shaz's mouth is above the YouTube channel name and clear of the button column", async () => {
  const { drawRig, neutralPose, placement } = await stage();
  const closed = await drawRig(neutralPose, 1, "1");
  let mouth = null;
  for (const drawing of ["2", "3", "4", "5", "6"]) {
    const box = await diffBox(closed, await drawRig(neutralPose, 1, drawing));
    if (box.maxX < 0) continue;
    mouth = mouth
      ? { minX: Math.min(mouth.minX, box.minX), minY: Math.min(mouth.minY, box.minY), maxX: Math.max(mouth.maxX, box.maxX), maxY: Math.max(mouth.maxY, box.maxY) }
      : box;
  }
  assert.ok(mouth, "no mouth drawing changed any pixels");
  const bottom = rigPointToStory({ x: mouth.maxX, y: mouth.maxY }, placement);
  const top = rigPointToStory({ x: mouth.minX, y: mouth.minY }, placement);
  assert.ok(bottom.y < YT_CHANNEL_NAME_TOP, `mouth bottom at y=${bottom.y.toFixed(0)} is under the channel name (y ${YT_CHANNEL_NAME_TOP})`);
  assert.ok(top.y > STORY_LAYOUT.seamY + STORY_LAYOUT.captionHeight / 2, `mouth top at y=${top.y.toFixed(0)} is hidden by the photo or captions`);
  assert.ok(bottom.x < YT_BUTTON_COLUMN_LEFT, `mouth reaches x=${bottom.x.toFixed(0)}, under the button column`);
});

test("captions sit across the seam, inside the safe area", () => {
  const { captionTopY, captionHeight, seamY } = STORY_LAYOUT;
  assert.ok(captionTopY < seamY && captionTopY + captionHeight > seamY, "caption strip crosses the seam");
  assert.ok(captionTopY > 200, "captions clear the top-of-screen UI");
  assert.ok(captionTopY + captionHeight < YT_CHANNEL_NAME_TOP, "captions clear the channel name");
});

// Until 2026-12-24 a black "desk" strip covered the bottom 200 pixels to hide where he is cut off.
// He is always cut at the waist, like in the show: showing more of the rig's body makes him a long tube.
test("Shaz fills the frame down to the bottom, cut at the waist", async () => {
  const { manifest, placement } = await stage();
  const neutral = { m: 0, mh: 0, hr: 0, hy: 0, dy: 0, la: 4, lf: 4, lw: 0, ra: -26, rf: -4, rw: 0, gx: 0, gy: 0, by: 0.09, E: 1, P: 1, B: 9, L: 1, R: 1, M: 1 };
  const { input, raw } = await preparePerformance({ root: KIT_ROOT, manifest, frames: [neutral] }).draw(0);
  const performed = computeShazPlacement((await sharp(input, { raw }).trim().toBuffer({ resolveWithObject: true })).info, PERFORMANCE_LAYOUT);
  for (const [layout, place] of [[STORY_LAYOUT, placement], [PERFORMANCE_LAYOUT, performed]]) {
    const cutY = place.top + layout.rigHeight * place.scale;
    assert.ok(cutY >= layout.height + 4, `his waist cut at y=${cutY.toFixed(0)} would show`);
    assert.ok(cutY <= layout.height + 20, `he is bigger than he needs to be: waist cut at y=${cutY.toFixed(0)}`);
  }
});

// The gestures were authored for the 16:9 stage, where Shaz stands right of centre and reaches left.
// In the narrow vertical frame a wide arm may leave the side of the frame (like a real vertical
// close-up). What must never happen: a gesture climbing up into the photo.
test("no approved gesture climbs into the photo", async () => {
  const { drawRig, registry, placement } = await stage();
  const approved = loadPerformanceApprovalsSync({ root: KIT_ROOT }).approvedPoseIds;
  for (const poseId of approved) {
    const pose = registry.byId.get(poseId);
    const frames = pose.recipe.durationFrames || 1;
    for (const f of [...new Set([1, Math.ceil(frames / 4), Math.ceil(frames / 2), frames])]) {
      const box = await alphaBox(await drawRig(pose, f, null));
      const top = rigPointToStory({ x: box.minX, y: box.minY }, placement);
      assert.ok(top.y >= STORY_LAYOUT.seamY - 40, `${poseId} frame ${f} reaches up to y ${top.y.toFixed(0)}, into the photo`);
    }
  }
});

test("placement depends only on the neutral pose measurement (same numbers every call)", () => {
  const trim = { width: 900, height: 1200, trimOffsetLeft: -800, trimOffsetTop: -200 };
  assert.deepEqual(computeShazPlacement(trim), computeShazPlacement({ ...trim }));
  assert.equal(computeShazPlacement(trim).scale, STORY_LAYOUT.shazHeight / 1200);
});

test("photo framing keeps the slot's shape, stays inside the photo, and follows focus and zoom", () => {
  const aspect = STORY_LAYOUT.width / STORY_LAYOUT.seamY;
  for (const size of [{ width: 1280, height: 720 }, { width: 2820, height: 3420 }, { width: 1080, height: 860 }]) {
    for (const opts of [{}, { focus: { x: 0, y: 0 }, zoom: 2 }, { focus: { x: 1, y: 1 }, zoom: 1.4 }]) {
      const w = photoWindow(size, opts);
      assert.ok(Math.abs(w.width / w.height - aspect) < 0.02, `aspect ${w.width / w.height}`);
      assert.ok(w.left >= 0 && w.top >= 0 && w.left + w.width <= size.width && w.top + w.height <= size.height, JSON.stringify({ size, opts, w }));
    }
  }
  const tall = photoWindow({ width: 1000, height: 3000 }, { focus: { x: 0.5, y: 0.1 } });
  assert.equal(tall.top, 0, "focus near the top of a tall photo frames its top");
  const zoomed = photoWindow({ width: 1280, height: 720 }, { zoom: 2 });
  assert.ok(zoomed.height <= 361, "zoom 2 shows half the height");
});

test("the untouched original photo is used when the run kept one", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "story-src-"));
  await fs.mkdir(path.join(dir, "media", "original"), { recursive: true });
  await fs.writeFile(path.join(dir, "media", "broll-01.png"), "x");
  await fs.writeFile(path.join(dir, "media", "broll-02.png"), "x");
  await fs.writeFile(path.join(dir, "media", "original", "broll-01.jpg"), "x");
  assert.equal(storyPhotoSource(dir, "media/broll-01.png"), path.join(dir, "media", "original", "broll-01.jpg"));
  assert.equal(storyPhotoSource(dir, "media/broll-02.png"), path.join(dir, "media", "broll-02.png"));
});

test("story captions show spoken numbers as digits", async () => {
  const { storyCaptionCues } = await import("../runtime/render-story.mjs");
  const words = "fees add twenty-five euros until twenty-twenty-seven.".split(" ").map((text, i) => ({ text, startMs: i * 300, endMs: i * 300 + 250 }));
  assert.equal(storyCaptionCues(words).flatMap((c) => c.words.map((w) => w.text)).join(" "), "fees add 25 euros until 2027.");
});

test("story encode args cap bitrate so 30-36s videos clear the 15 MB deliverable gate", async () => {
  const { STORY_ENCODE_ARGS } = await import("../runtime/render-story.mjs");
  const argValue = (flag) => STORY_ENCODE_ARGS[STORY_ENCODE_ARGS.indexOf(flag) + 1];
  assert.ok(Number(argValue("-crf")) >= 20, `expected CRF >= 20, got ${argValue("-crf")}`);
  const maxrateK = Number.parseInt(argValue("-maxrate"), 10);
  assert.ok(Number.isFinite(maxrateK) && maxrateK <= 3200, `expected -maxrate <= 3200k, got ${argValue("-maxrate")}`);
  assert.ok(Boolean(argValue("-bufsize")), "expected -bufsize for VBV cap");
});

test("a run's own room is what gets drawn behind Shaz, from the photo to the bottom of the video", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "story-room-"));
  const root = fileURLToPath(new URL("..", import.meta.url));
  const pixel = async (y) => {
    const { data, info } = await (await storyBackground({ root, runDirectory: dir, layout: ROOM_LAYOUT })).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    return [...data.subarray((y * info.width + 5) * 3, (y * info.width + 5) * 3 + 3)];
  };
  const room = (width, height) => sharp({ create: { width, height, channels: 3, background: "#0000ff" } }).png().toFile(path.join(dir, STORY_ROOM_FILE));
  try {
    assert.notDeepEqual(await pixel(1200), [0, 0, 255]);
    await room(STORY_ROOM_SIZE.width, STORY_ROOM_SIZE.height);
    assert.deepEqual(await pixel(ROOM_LAYOUT.seamY), [0, 0, 255]);
    assert.deepEqual(await pixel(ROOM_LAYOUT.height - 1), [0, 0, 255]);
    await room(100, 100);
    await assert.rejects(pixel(1200), /must be 1080x1060/);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

// The daily videos used to play a pop on every cut; it was overused and made them sound AI made (2026-12-30).
test("the finished story video has the voice and no sound effects", () => {
  const args = storyMuxArgs({ silentPath: "silent.mp4", voicePath: "voice.wav", seconds: 31.2, outputPath: "story.mp4" });
  const inputs = args.filter((_, i) => args[i - 1] === "-i");
  assert.deepEqual(inputs, ["silent.mp4", "voice.wav"]);
  assert.ok(!args.includes("-filter_complex"), "nothing may be mixed under the voice");
  assert.equal("popVolume" in STORY_LAYOUT, false);
});
