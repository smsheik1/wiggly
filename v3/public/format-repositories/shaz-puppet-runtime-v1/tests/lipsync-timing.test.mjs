import assert from "node:assert/strict";
import test from "node:test";

import { parseCherryTsv, SHAZ_FIVE_MOUTH_V1 } from "../runtime/lipsync.mjs";

const REST = SHAZ_FIVE_MOUTH_V1.X;

// Bug class (2026-12-04): the "tail hold" rule re-triggered on its own output, so after any word the mouth
// stayed open through the whole pause. Mouth/voice sync fell from 0.41 to 0.02.
test("the mouth closes within 2 frames of the voice stopping and stays closed through the pause", () => {
  // speech 0.0-0.5s, silence 0.5-1.5s, speech again 1.5-1.8s
  const tsv = "0.000 C\n0.250 D\n0.500 X\n1.500 C\n1.800 X\n";
  const { frameDrawings } = parseCherryTsv(tsv, { fps: 24, totalFrames: 48 });
  const pause = frameDrawings.slice(14, 34); // 0.58s-1.42s: well inside the silence
  assert.ok(pause.every((d) => d === REST), `mouth open during the pause: ${pause.join(",")}`);
});

test("a short pause between words is shown, not filled with an open mouth", () => {
  const tsv = "0.000 C\n0.300 X\n0.420 D\n0.700 X\n";
  const { frameDrawings } = parseCherryTsv(tsv, { fps: 24, totalFrames: 24 });
  assert.ok(frameDrawings.slice(7, 9).includes(REST), `3-frame gap at 0.30-0.42s vanished: ${frameDrawings.join(",")}`);
});

test("the mouth opens 1 frame before the sound (Cherry runs ~1 frame late), not more", () => {
  const tsv = "0.000 X\n0.500 D\n1.000 X\n"; // sound starts at frame 12
  const { frameDrawings } = parseCherryTsv(tsv, { fps: 24, totalFrames: 36 });
  assert.equal(frameDrawings[10], REST);
  assert.equal(frameDrawings[11], SHAZ_FIVE_MOUTH_V1.D);
});

// Bug class: Shaz talked through a clenched toothy grin; the rig's tiny off-centre "o" read as a gasp.
test("talking mouths: grin only for real teeth sounds, never the 'o' drawing", () => {
  const teeth = Object.entries(SHAZ_FIVE_MOUTH_V1).filter(([, d]) => d === "4").map(([sym]) => sym).sort();
  assert.deepEqual(teeth, ["G", "I"]);
  assert.ok(!Object.values(SHAZ_FIVE_MOUTH_V1).includes("3"), "drawing 3 (the off-centre 'o') is not used for speech");
});
