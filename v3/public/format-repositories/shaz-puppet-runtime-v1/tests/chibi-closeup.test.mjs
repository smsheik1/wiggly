// Guardrails for the chibi close-up (the full-screen "different angle" cut on card shots).
import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import sharp from "sharp";

import { CHIBI_CLOSEUP, chibiArtBox, chibiCloseupPlacement, headlineLines, prepareChibiCloseup } from "../runtime/chibi-closeup.mjs";
import { STORY_LAYOUT } from "../runtime/render-story.mjs";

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
  assert.ok(CHIBI_CLOSEUP.captionTopY + STORY_LAYOUT.captionHeight <= p.top + 40, "captions must not cover chibi's face");
});

test("chibi close-up headlines wrap to at most two short lines", () => {
  for (const h of ["Tesla stock fell 8%", "SpaceX merger talks are off", "Wow"]) {
    const lines = headlineLines(h);
    assert.ok(lines.length <= 2, `${h} -> ${lines.length} lines`);
    assert.equal(lines.join(" "), h);
  }
});

test("chibi close-up paints a full 1080x1920 frame with chibi on it", async () => {
  const { closeupFrame, placement } = await prepareChibiCloseup({ root: KIT_ROOT });
  const png = await closeupFrame(CARD_SHOT, "Timeline 1_0013.png");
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
