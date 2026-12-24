// What the directing agent needs to see: every photo on one labelled sheet, and a brief with the timed words, the
// legal cut frames and the acting vocabulary. The lists come straight from the puppet runtime, so they cannot go stale.
import fs from "node:fs/promises";
import path from "node:path";

import sharp from "../shaz-puppet-runtime-v1/runtime/sharp.mjs";
import {
  CLOSING_FACES, FACES, FRAMES_PER_MOVE, HANDS, LEANS, MAX_GLANCES, MAX_STILL_FRAMES, MAX_UPSET_FRAMES, MIN_BIG_GAP_FRAMES,
  MOVES, NOT_OPENING_HANDS, OPENING_TURN_FRAMES, PERFORMANCE_FILE, PERFORMANCE_SCHEMA, wordFrames,
} from "../shaz-puppet-runtime-v1/runtime/performance.mjs";
import {
  CARD_ICONS, CARD_THEMES, FPS, MAX_CARD_SHOTS, MAX_SHOT_FRAMES, MIN_DISTINCT_PHOTOS, MIN_SHOT_FRAMES, STORY_MOTIONS, STORY_PLAN_SCHEMA, buildCutPoints,
} from "../shaz-puppet-runtime-v1/runtime/story-plan.mjs";
import { STORY_PLAN_FILE } from "../shaz-puppet-runtime-v1/runtime/render-story.mjs";
import { CLOSEUP_LAYOUTS, CLOSEUP_LOOKS } from "../shaz-puppet-runtime-v1/runtime/chibi-closeup.mjs";
import { CHIBI_HOLDS } from "../shaz-puppet-runtime-v1/runtime/chibi-choreography.mjs";

export const BRIEF_FILE = "brief.md";
export const PHOTO_SHEET_FILE = "photo-sheet.png";

export async function buildPhotoSheet({ directory, items }) {
  const [columns, width, height, label] = [3, 480, 360, 44];
  const tiles = [];
  for (const [index, { file }] of items.entries()) {
    const left = (index % columns) * width;
    const top = Math.floor(index / columns) * (height + label);
    const text = `<svg width="${width}" height="${label}" xmlns="http://www.w3.org/2000/svg"><rect width="100%" height="100%"/><text x="12" y="31" font-family="Arial, sans-serif" font-size="26" font-weight="bold" fill="#ffe600">${file}</text></svg>`;
    const picture = await sharp(path.join(directory, file)).resize(width, height, { fit: "contain", background: "#111" }).png().toBuffer();
    tiles.push({ input: Buffer.from(text), left, top }, { input: picture, left, top: top + label });
  }
  const rows = Math.ceil(items.length / columns);
  await sharp({ create: { width: columns * width, height: rows * (height + label), channels: 3, background: "#111" } })
    .composite(tiles).png().toFile(path.join(directory, PHOTO_SHEET_FILE));
}

const notes = (entries) => Object.entries(entries).map(([id, { note }]) => `- \`${id}\`: ${note}`);

export async function writeBrief({ directory, script, spoken, words, totalFrames, items }) {
  const starts = wordFrames(words);
  const cuts = new Map(buildCutPoints(words, totalFrames).map((point) => [point.afterIndex, point]));
  const lines = words.map((word, index) => {
    const cut = cuts.get(index);
    return `${String(starts[index]).padStart(4)}  ${word.text}${cut ? (cut.phraseEnd ? `   | CUT ${cut.frame} (phrase end)` : `   | cut ${cut.frame}`) : ""}`;
  });
  const upset = Object.entries(FACES).filter(([, face]) => face.upset).map(([id]) => `\`${id}\``).join(", ");
  await fs.writeFile(path.join(directory, BRIEF_FILE), `# Directing brief: ${script.title}

${totalFrames} frames at ${FPS} fps (${(totalFrames / FPS).toFixed(1)} seconds). Look at \`${PHOTO_SHEET_FILE}\`, then write two files in this folder.

## Script

${spoken}

## Timed words

These are what the computer heard, so a name may be misspelled. Captions use the script's spelling. Each line is the frame a word starts on. \`CUT\` marks the frame where a phrase ends; \`cut\` is a legal cut inside a phrase.

\`\`\`text
${lines.join("\n")}
\`\`\`

## Photos

${items.map(({ file, source }) => `- \`${file}\` from ${source}`).join("\n")}

## 1. \`${STORY_PLAN_FILE}\`: what is on screen above Shaz

- Shots run back to back from 0 to ${totalFrames}. Each lasts ${MIN_SHOT_FRAMES}-${MAX_SHOT_FRAMES} frames and starts on a listed cut frame, a phrase end whenever one is in reach.
- Use at least ${Math.min(MIN_DISTINCT_PHOTOS, items.length)} different photos, never the same one or the same camera move twice in a row.
- Camera moves: ${STORY_MOTIONS.join(", ")}. \`focus\` is the point to centre on (0-1), \`zoom\` is 1-2.5.
- At most ${MAX_CARD_SHOTS} full-screen cartoon card, never first or last: \`{"type":"card","card":{"badge":"<=16 characters","headline":"<=28 characters","quote":"<=140 characters","theme":"${CARD_THEMES.join("|")}","icon":"${CARD_ICONS.join("|")}"},"chibiPose":"${Object.keys(CHIBI_HOLDS).join("|")}","closeup":{"look":"<look>","layout":"${Object.keys(CLOSEUP_LAYOUTS).join("|")}"}}\`
- Card looks: ${CLOSEUP_LOOKS.map(({ id, mood }) => `\`${id}\` (${mood})`).join("; ")}

\`\`\`json
{
  "schemaVersion": "${STORY_PLAN_SCHEMA}",
  "performed": true,
  "shots": [
    { "id": "shot-01", "startFrame": 0, "endFrameExclusive": 60,
      "top": { "type": "photo", "media": "media/broll-01.png", "motion": "zoom-in", "focus": { "x": 0.5, "y": 0.4 }, "zoom": 1.2 },
      "why": "what in this photo matches the words" }
  ]
}
\`\`\`

## 2. \`${PERFORMANCE_FILE}\`: how Shaz acts

- The first move is at 0. Every other move is at the start frame of a word.
- At most ${Math.max(4, Math.floor(totalFrames / FRAMES_PER_MOVE))} moves. Big ones (hit, pop, drop) at least ${MIN_BIG_GAP_FRAMES} frames apart. Never still for more than ${MAX_STILL_FRAMES} frames.
- Leave each move time to finish: ${Object.entries(MOVES).map(([id, { settle }]) => `${id} ${settle + 2}`).join(", ")} frames.
- A big move changes hands. An \`ease\` or \`slow\` changes hands or lean. A new face needs a move.
- By frame ${OPENING_TURN_FRAMES} he turns: a big move into different hands and the opposite feeling. Never open with ${NOT_OPENING_HANDS.map((id) => `\`${id}\``).join(", ")}.
- Upset faces (${upset}) last at most ${MAX_UPSET_FRAMES} frames. End on ${CLOSING_FACES.map((id) => `\`${id}\``).join(", ")}.
- \`"glance": true\` flicks his eyes up to the photo, at most ${MAX_GLANCES} times.

\`\`\`json
{
  "schemaVersion": "${PERFORMANCE_SCHEMA}",
  "moves": [
    { "at": 0, "words": "the phrase", "doing": "what he is doing to the viewer", "move": "hit", "hands": "claws", "lean": "close", "face": "disbelief" }
  ]
}
\`\`\`

### move
${notes(MOVES).join("\n")}

### hands
${notes(HANDS).join("\n")}

### lean
${notes(LEANS).join("\n")}

### face
${notes(FACES).join("\n")}
`);
}
