// The opening headline band: readable, inside the frame, and never fighting the captions.
import assert from "node:assert/strict";
import test from "node:test";

import { groupWordsIntoCues } from "../runtime/captions.mjs";
import { shotShowsCaptions } from "../runtime/render-story.mjs";
import sharp from "../runtime/sharp.mjs";
import { HEADLINE_BAND, headlineLines, renderHeadlineBand } from "../runtime/story-headline.mjs";

test("a headline splits into two even lines, and one word stays on one line", () => {
  assert.deepEqual(headlineLines("He cloned this game in 20 minutes"), ["HE CLONED THIS", "GAME IN 20 MINUTES"]);
  assert.deepEqual(headlineLines("Banned"), ["BANNED"]);
});

test("the band is there in full, with the words clear of every edge", async () => {
  for (const text of ["HE CLONED THIS GAME IN 20 MINUTES", "BANNED", "W".repeat(17) + " " + "M".repeat(16)]) {
    const band = await renderHeadlineBand({ text, width: 1080 });
    const { data, info } = await sharp(band).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    assert.equal(info.width, 1080);
    assert.equal(info.height, HEADLINE_BAND.height);
    let ink = 0;
    for (let y = 0; y < info.height; y += 1) {
      for (let x = 0; x < info.width; x += 1) {
        if (data[(y * info.width + x) * info.channels] > 128) continue;
        ink += 1;
        assert.ok(x >= 40 && x < 1040 && y >= 20 && y < info.height - 20, `"${text}" touches the edge at ${x},${y}`);
      }
    }
    assert.ok(ink > 5000, `"${text}" is barely visible (${ink} dark pixels)`);
  }
});

test("captions wait while the headline is up, and run on every other photo", () => {
  assert.equal(shotShowsCaptions({ top: { type: "photo", headline: "HE CLONED THIS GAME" } }), false);
  assert.equal(shotShowsCaptions({ top: { type: "photo" } }), true);
});

// "BETTER." BUDDY," shared one caption, so the reply showed on screen before Shaz got to it (2026-12-28).
test("a caption ends where a quote ends, not in the next sentence", () => {
  const words = 'ended up being better." Buddy, you'.split(" ").map((text, i) => ({ text, startMs: i * 300, endMs: i * 300 + 280 }));
  assert.deepEqual(groupWordsIntoCues(words).map((c) => c.words.map((w) => w.text).join(" ")), ["ended up being", 'better."', "Buddy,", "you"]);
});
