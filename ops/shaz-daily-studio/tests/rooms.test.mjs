// Guardrails (2026-12-23): every published video used the same living room, because the writer's choice was ignored.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { ROOM_CHOICES, longestUnseen, roomChoices } from "../rooms.mjs";
import { buildPaperworkPrompt } from "../script-room.mjs";

const ROOMS = Array.from({ length: 20 }, (_, i) => ({ id: `room-${i}`, about: `about ${i}` }));

test("over a month, no room comes back within a week, whichever choice the writer takes", () => {
  const lastUsed = new Map();
  const shown = [];
  for (let day = 0; day < 30; day += 1) {
    const now = new Date(Date.UTC(2027, 0, 1 + day, 14));
    const choices = longestUnseen(ROOMS, lastUsed, now).slice(0, ROOM_CHOICES);
    const pick = choices[(day * 7) % ROOM_CHOICES].id;
    assert.ok(!shown.slice(-7).includes(pick), `${pick} came back too soon on day ${day}`);
    shown.push(pick);
    lastUsed.set(pick, now.getTime());
  }
});

test("a seasonal room only shows up in its months", () => {
  const rooms = [...ROOMS, { id: "christmas", about: "trees", months: [12] }];
  assert.equal(longestUnseen(rooms, new Map(), new Date("2026-12-24T14:00:00Z"))[0].id, "christmas");
  const has = (date) => longestUnseen(rooms, new Map(), new Date(date)).some((r) => r.id === "christmas");
  assert.equal(has("2026-12-24T14:00:00Z"), true);
  assert.equal(has("2027-01-10T14:00:00Z"), false);
});

test("reads what was published (stats and run folders), skips missing art out loud, never stops a video", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rooms-"));
  try {
    const env = { WIGGLY_STUDIO_HOME: dir };
    const art = path.join(dir, "rooms");
    await fs.mkdir(art);
    const warnings = [];
    const options = { env, runDirectoryOf: (id) => path.join(dir, id), warn: (m) => warnings.push(m) };
    assert.deepEqual(await roomChoices(options), []);
    assert.match(warnings.pop(), /usual living room/);

    const rooms = ROOMS.slice(0, 3);
    await fs.writeFile(path.join(art, "rooms.json"), JSON.stringify(rooms));
    for (const id of ["room-0", "room-1"]) await fs.writeFile(path.join(art, `${id}.png`), "x");
    await fs.mkdir(path.join(dir, "yesterday"));
    await fs.writeFile(path.join(dir, "yesterday", "script.json"), JSON.stringify({ roomId: "room-0" }));
    await fs.writeFile(path.join(dir, "published-topics.json"), JSON.stringify({ entries: [{ published: { runId: "yesterday", at: "2027-01-01T14:00:00Z" } }] }));
    assert.deepEqual((await roomChoices(options)).map((r) => r.id), ["room-1", "room-0"]);
    assert.match(warnings.join(), /room-2\.png is missing/);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("the writer is offered today's rooms by name", () => {
  const script = { hook: { text: "a" }, beats: [], landing: { text: "b" } };
  assert.match(buildPaperworkPrompt({ storyContext: "s", script, rooms: ROOMS.slice(0, 2) }), /"roomId": .*room-0 \(about 0\) \| room-1/);
  assert.doesNotMatch(buildPaperworkPrompt({ storyContext: "s", script }), /roomId|backgroundId/);
});
