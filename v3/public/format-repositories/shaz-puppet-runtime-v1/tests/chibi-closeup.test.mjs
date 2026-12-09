// Guardrails for the chibi close-up (the full-screen "different angle" cut on card shots).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import sharp from "sharp";

import { CHIBI_CLOSEUP, CLOSEUP_LAYOUTS, CLOSEUP_LOOKS, resolveCloseup, POP, pickCloseupLook, loadChibiHd, chibiArtBox, chibiCloseupPlacement, headlineLines, headlinePopFrames, popScale, prepareChibiCloseup } from "../runtime/chibi-closeup.mjs";
import { renderStory, shotShowsCaptions } from "../runtime/render-story.mjs";

const KIT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const YT_CHANNEL_NAME_TOP = 1340;
const CARD_SHOT = {
  id: "shot-test",
  top: { type: "card", chibiPose: "point-emphasis", card: { badge: "TSLA MONDAY", headline: "Tesla stock fell 8%", theme: "warm-red", icon: "trophy" } },
};

test("chibi close-up fills the frame: chibi is drawn big, his face clears the YouTube channel name", async () => {
  const box = await chibiArtBox(path.join(KIT_ROOT, "assets", "chibi"));
  const p = chibiCloseupPlacement(box);
  assert.ok(p.scale >= 2.5, `chibi should be a close-up (>= 2.5x his art), got ${p.scale.toFixed(2)}x`);
  assert.ok(p.left >= 0 && p.left + p.width <= CHIBI_CLOSEUP.width, "chibi fits across the frame");
  // His head is the top ~55% of the art; it must sit above the channel-name overlay.
  assert.ok(p.top + p.height * 0.55 < YT_CHANNEL_NAME_TOP, `chibi face reaches y=${Math.round(p.top + p.height * 0.55)}`);
  // The art is cut off at the chest: that edge must be hidden behind the floor band.
  assert.ok(p.top + p.height >= CHIBI_CLOSEUP.floorTopY, "chibi's cut-off chest would show above the floor");
});

test("chibi close-ups show no running captions; every other shot does", () => {
  assert.equal(shotShowsCaptions({ top: { type: "card" } }), false);
  assert.equal(shotShowsCaptions({ top: { type: "photo" } }), true);
  const src = fs.readFileSync(path.join(KIT_ROOT, "runtime", "render-story.mjs"), "utf8");
  assert.match(src, /cueIndex >= 0 && shotShowsCaptions\(shot\)/, "render-story must ask shotShowsCaptions before drawing captions");
});

test("every close-up layout keeps chibi's face clear of the YouTube overlays and hides his cut-off chest", async () => {
  const box = await chibiArtBox(path.join(KIT_ROOT, "assets", "chibi"));
  for (const layout of Object.values(CLOSEUP_LAYOUTS)) {
    const p = chibiCloseupPlacement(box, layout);
    assert.ok(p.top + p.height * 0.55 < YT_CHANNEL_NAME_TOP, `${layout.id}: chibi face reaches y=${Math.round(p.top + p.height * 0.55)}`);
    assert.ok(p.top + p.height >= layout.floorTopY, `${layout.id}: chibi's cut-off chest would show above the floor`);
  }
  const classic = chibiCloseupPlacement(box, CLOSEUP_LAYOUTS.classic);
  const punch = chibiCloseupPlacement(box, CLOSEUP_LAYOUTS["punch-in"]);
  assert.ok(punch.scale >= classic.scale * 1.3, "punch-in must be a clearly closer shot than classic");
});

test("the director's look and layout choice is used; --look still wins; otherwise the look rotates by date", () => {
  const card = { type: "card", closeup: { look: "night-oval", layout: "punch-in" } };
  const chosen = resolveCloseup({ top: card, runId: "daily-2026-12-08-abc" });
  assert.equal(chosen.look.id, "night-oval");
  assert.equal(chosen.layout.id, "punch-in");
  const forced = resolveCloseup({ top: card, runId: "daily-2026-12-08-abc", forcedLook: CLOSEUP_LOOKS[0] });
  assert.equal(forced.look.id, CLOSEUP_LOOKS[0].id);
  const auto = resolveCloseup({ top: { type: "card" }, runId: "daily-2026-12-08-abc" });
  assert.equal(auto.look.id, pickCloseupLook("daily-2026-12-08-abc").id);
  assert.equal(auto.layout.id, "classic");
  assert.throws(() => resolveCloseup({ top: { closeup: { layout: "sideways" } }, runId: "x" }), /unknown close-up layout/);
  assert.throws(() => resolveCloseup({ top: { closeup: { look: "disco" } }, runId: "x" }), /unknown close-up look/);
  for (const l of CLOSEUP_LOOKS) assert.ok(l.mood && l.mood.length > 5, `${l.id} needs a mood so the director can pick it`);
});

test("chibi close-up headlines wrap evenly and stay inside the 1080px frame without clipping", async () => {
  for (const h of ["Tesla stock fell 8%", "SpaceX merger talks are off", "Wow", "NEW ANNOUNCEMENT TODAY HERE!"]) {
    const lines = headlineLines(h);
    assert.ok(lines.length <= 2, `${h} -> ${lines.length} lines`);
    assert.equal(lines.join(" "), h);
  }
  assert.deepEqual(headlineLines("NEW ANNOUNCEMENT TODAY HERE!"), ["NEW ANNOUNCEMENT", "TODAY HERE!"]);
  const { closeupFrame } = await prepareChibiCloseup({ root: KIT_ROOT });
  const wideShot = { id: "shot-wide", top: { type: "card", card: { badge: "BREAKING", headline: "NEW ANNOUNCEMENT TODAY HERE!" } } };
  for (const look of [CLOSEUP_LOOKS[0], CLOSEUP_LOOKS[5]]) {
    const png = await closeupFrame(wideShot, "Timeline 1_0013.png", 60, [6, 10, 14, 18], look);
    const band = await sharp(png).extract({ left: 0, top: CHIBI_CLOSEUP.headlineY, width: CHIBI_CLOSEUP.width, height: 280 }).raw().toBuffer({ resolveWithObject: true });
    // Outermost 12px margins must remain background colour (headline never touches or clips off frame edges).
    const bgHex = look.background.replace("#", "");
    const bgRgb = [parseInt(bgHex.slice(0, 2), 16), parseInt(bgHex.slice(2, 4), 16), parseInt(bgHex.slice(4, 6), 16)];
    for (let y = 0; y < band.info.height; y += 1) {
      for (const x of [0, 5, CHIBI_CLOSEUP.width - 6, CHIBI_CLOSEUP.width - 1]) {
        const idx = (y * band.info.width + x) * band.info.channels;
        assert.deepEqual([band.data[idx], band.data[idx + 1], band.data[idx + 2]], bgRgb, `${look.id}: headline spilled to x=${x}, y=${y}`);
      }
    }
  }
});

test("chibi close-up paints a full 1080x1920 frame with chibi on it", async () => {
  const { closeupFrame, placement } = await prepareChibiCloseup({ root: KIT_ROOT });
  const png = await closeupFrame(CARD_SHOT, "Timeline 1_0013.png", 60, [4, 18, 22, 45]);
  const meta = await sharp(png).metadata();
  assert.equal(meta.width, CHIBI_CLOSEUP.width);
  assert.equal(meta.height, CHIBI_CLOSEUP.height);
  // Chibi's skin tone must be present in his face area (proves the art was drawn, not just the background).
  const { data, info } = await sharp(png)
    .extract({ left: placement.left, top: placement.top, width: placement.width, height: Math.round(placement.height * 0.6) })
    .raw().toBuffer({ resolveWithObject: true });
  let skin = 0;
  for (let i = 0; i < data.length; i += info.channels) {
    const [r, g, b] = [data[i], data[i + 1], data[i + 2]];
    if (r > 230 && g > 170 && g < 215 && b > 120 && b < 175) skin += 1;
  }
  assert.ok(skin > 20000, `expected chibi's face in the close-up, found ${skin} skin pixels`);
});

test("close-up stickers pop like the hand-animated reference: on twos, small -> overshoot -> settle", () => {
  assert.equal(POP.hold, 2, "animated on twos");
  const steps = [0, 1, 2, 3, 4, 5, 6, 20].map((f) => popScale(f));
  assert.deepEqual(steps, [0.45, 0.45, 1.15, 1.15, 1, 1, 1, 1]);
  assert.equal(popScale(-1), 0, "not on screen before its pop");
});

test("close-up headline words land on the frame Shaz says them, in reading order", () => {
  const fps = 24;
  const at = (text, frame) => ({ text, startMs: (frame / fps) * 1000 });
  const spoken = [at("and", 289), at("Tesla's", 290), at("stock", 305), at("dropped", 314), at("8%", 332), at("Monday.", 336)];
  const frames = headlinePopFrames("Tesla stock fell 8%", spoken, { shotStartFrame: 287, fps });
  assert.equal(frames[1], 305 - 287, "'stock' pops when it is said");
  assert.equal(frames[3], 332 - 287, "'8%' pops when it is said");
  assert.ok(frames[2] > frames[1] && frames[2] < frames[3], "unspoken 'fell' pops a beat after 'stock'");
  for (let i = 1; i < frames.length; i += 1) assert.ok(frames[i] > frames[i - 1], "words appear in reading order");

  // Guardrail (2026-12-09): a headline word spoken 15s later in another shot must not pull pop frames past the close-up.
  const bounded = headlinePopFrames("Tesla merger canceled", [at("later", 300), at("Tesla", 700), at("canceled", 720)], {
    shotStartFrame: 200,
    shotDurationFrames: 72,
    fps,
  });
  assert.ok(bounded.every((f) => f < 72), `expected all words inside 72-frame shot, got ${bounded}`);
});

test("close-up headline is built word by word: before a word's pop it is not drawn", async () => {
  const { closeupFrame } = await prepareChibiCloseup({ root: KIT_ROOT });
  const shot = { ...CARD_SHOT, id: "shot-build" };
  const crop = { left: 60, top: CHIBI_CLOSEUP.headlineY, width: 960, height: 240 };
  const ink = async (f) => {
    const { data, info } = await sharp(await closeupFrame(shot, "Timeline 1_0013.png", f, [4, 18, 22, 45])).extract(crop).raw().toBuffer({ resolveWithObject: true });
    let n = 0;
    for (let i = 0; i < data.length; i += info.channels) if (data[i] < 60 && data[i + 1] < 60 && data[i + 2] < 60) n += 1;
    return n;
  };
  const early = await ink(10); // only "Tesla" landed
  const late = await ink(60); // every word landed
  assert.ok(early > 500, "first word is drawn");
  assert.ok(late > early * 2.5, `headline should build up word by word (${early} -> ${late} ink pixels)`);
});

test("chibi close-up uses the upscaled art, big enough that it is only ever shrunk (no fuzzy blow-up)", async () => {
  const box = await chibiArtBox(path.join(KIT_ROOT, "assets", "chibi"));
  const hd = loadChibiHd({ root: KIT_ROOT, box });
  const placement = chibiCloseupPlacement(box);
  assert.ok(hd.width >= placement.width && hd.height >= placement.height, `HD art ${hd.width}x${hd.height} is smaller than the ${placement.width}x${placement.height} it is shown at`);
  for (const f of fs.readdirSync(path.join(KIT_ROOT, "assets", "chibi")).filter((x) => x.endsWith(".png"))) {
    const meta = await sharp(path.join(hd.dir, f)).metadata();
    assert.deepEqual([meta.width, meta.height, meta.hasAlpha], [hd.width, hd.height, true], `${f} has the wrong size or no transparency`);
  }
});

test("chibi close-up fails loudly when the upscaled art is missing or made from another crop", async () => {
  const box = await chibiArtBox(path.join(KIT_ROOT, "assets", "chibi"));
  assert.throws(() => loadChibiHd({ root: KIT_ROOT, box: { ...box, left: box.left - 1 } }), /re-upscale/);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "chibi-hd-"));
  fs.mkdirSync(path.join(tmp, "assets", "chibi"), { recursive: true });
  fs.mkdirSync(path.join(tmp, "assets", "chibi-hd"), { recursive: true });
  fs.copyFileSync(path.join(KIT_ROOT, "assets", "chibi-hd", "source.json"), path.join(tmp, "assets", "chibi-hd", "source.json"));
  fs.writeFileSync(path.join(tmp, "assets", "chibi", "new-frame.png"), "");
  assert.throws(() => loadChibiHd({ root: tmp, box }), /missing new-frame\.png/);
  fs.rmSync(path.join(tmp, "assets", "chibi-hd", "source.json"));
  assert.throws(() => loadChibiHd({ root: tmp, box }), /source\.json missing/);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("chibi close-up never looks the same two days running", () => {
  const ids = [];
  for (let day = 1; day <= 28; day += 1) ids.push(pickCloseupLook(`daily-2026-02-${String(day).padStart(2, "0")}-abcd1234`).id);
  for (let i = 1; i < ids.length; i += 1) assert.notEqual(ids[i], ids[i - 1], `day ${i + 1} repeats the look ${ids[i]}`);
  assert.equal(new Set(ids.slice(0, CLOSEUP_LOOKS.length)).size, CLOSEUP_LOOKS.length, "a week shows every look");
  assert.notEqual(pickCloseupLook("daily-2026-02-01-x", 0).id, pickCloseupLook("daily-2026-02-01-x", 1).id, "a second close-up in one video gets another look");
});

test("chibi close-up looks are really different from each other", () => {
  const combos = CLOSEUP_LOOKS.map((l) => `${l.shape.kind}/${l.sticker.kind}/${l.background}/${l.flip}`);
  assert.equal(new Set(combos).size, CLOSEUP_LOOKS.length, "two looks are the same design");
  assert.ok(new Set(CLOSEUP_LOOKS.map((l) => l.shape.kind)).size >= 3, "at least 3 shapes behind chibi");
  assert.ok(new Set(CLOSEUP_LOOKS.map((l) => l.sticker.kind)).size >= 3, "at least 3 sticker styles");
  assert.ok(CLOSEUP_LOOKS.some((l) => l.flip) && CLOSEUP_LOOKS.some((l) => !l.flip), "chibi faces both ways");
});

test("every close-up look keeps chibi on screen and paints him", async () => {
  const { closeupFrame, placement } = await prepareChibiCloseup({ root: KIT_ROOT });
  for (const look of CLOSEUP_LOOKS) {
    const left = CHIBI_CLOSEUP.chibiCenterX + look.shiftX - placement.width / 2;
    assert.ok(left >= 0 && left + placement.width <= CHIBI_CLOSEUP.width, `${look.id}: chibi runs off the side`);
    const png = await closeupFrame({ ...CARD_SHOT, id: `look-${look.id}` }, "Timeline 1_0013.png", 60, [4, 18, 22, 45], look);
    const meta = await sharp(png).metadata();
    assert.equal(meta.width, CHIBI_CLOSEUP.width, look.id);
    assert.equal(meta.height, CHIBI_CLOSEUP.height, look.id);
  }
});

test("asking for a close-up look that does not exist fails loudly (no quiet fallback)", async () => {
  await assert.rejects(renderStory({ root: KIT_ROOT, runDirectory: "/nonexistent-run", closeupLook: "not-a-look" }), /unknown close-up look 'not-a-look'/);
});
