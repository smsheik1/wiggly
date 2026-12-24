import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { checkScript, finalize, init, inspect, runDirectory, spokenText, validate } from "../runner.mjs";
import { sha256 } from "../../shaz-puppet-runtime-v1/runtime/run-common.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const fixture = path.join(root, "fixtures/smoke");
const json = async (file) => JSON.parse(await fs.readFile(file, "utf8"));
const example = {
  schemaVersion: "shaz-script-v1", sourceUrl: "https://example.com/story", title: "GTA 6 runs on a pregnancy test", targetDurationSeconds: 30,
  research: { primaryInsight: "A modder streamed GTA 6 to a pregnancy test.", counterintuitiveAngle: "A stick got the game before PC players did.", concreteFactOrStory: "It began at one picture every two seconds." },
  hook: { formula: "setup-payoff-tease", text: "Somebody got GTA 6 playing on a pregnancy test. PC players are still waiting, and a stick you pee on got it first." },
  beats: [
    { id: "beat-01", connector: "THEREFORE", text: "The Xbox feeding it started at one picture every two seconds, so police chases looked like vacation slideshows.", impliedQuestion: "Is it any better now?" },
    { id: "beat-02", connector: "BUT", text: "It's faster now, but so tiny that everyone in Vice City looks like an ultrasound. Imagine your girlfriend finding it in the bathroom, and you have to explain the father is Rockstar.", impliedQuestion: "What comes first?" },
  ],
  landing: { type: "question", text: "What's coming first, GTA 6 on PC or an actual baby?" },
};
const change = (edit) => { const copy = structuredClone(example); edit(copy); return copy; };

test("a good script passes and its words are read in order", () => {
  assert.equal(checkScript(example).status, "pass");
  assert.match(spokenText(example), /^Somebody got GTA 6.*actual baby\?$/);
});

test("weak scripts are refused with a reason", () => {
  assert.throws(() => checkScript(change((s) => { s.hook.text = s.hook.text.replace("test. PC", "test, and PC"); })), /first sentence has/);
  assert.throws(() => checkScript(change((s) => { s.landing.text = "And that is how a stick beat the PC players."; })), /end on a question/);
  assert.throws(() => checkScript(change((s) => { delete s.sourceUrl; })), /sourceUrl/);
  assert.throws(() => checkScript(change((s) => { s.beats.pop(); })), /word count/);
  assert.throws(() => checkScript(change((s) => { s.targetDurationSeconds = 45; })), /targetDurationSeconds/);
});

test("photos without a source, or too few, never start a run", async (t) => {
  const photos = await fs.mkdtemp(path.join(await fs.realpath(process.env.TMPDIR ?? "/tmp"), "news-photos-"));
  t.after(() => fs.rm(photos, { recursive: true, force: true }));
  const args = { run: "shaz-news-photo-test", script: path.join(fixture, "script.json"), audio: path.join(fixture, "voice.wav"), photos };
  await fs.copyFile(path.join(fixture, "photos/01-closeup.jpg"), path.join(photos, "a.jpg"));
  await assert.rejects(init(args), /at least 5 photos/);
  for (const name of ["b.jpg", "c.jpg", "d.jpg", "e.jpg"]) await fs.copyFile(path.join(photos, "a.jpg"), path.join(photos, name));
  await assert.rejects(init(args), /missing .*sources\.json/);
  await fs.writeFile(path.join(photos, "sources.json"), JSON.stringify({ "a.jpg": "https://example.com" }));
  await assert.rejects(init(args), /does not say where these came from: b\.jpg/);
  await assert.rejects(fs.access(runDirectory(args)), "a refused run leaves nothing behind");
});

test("a recording that says something else is refused", async (t) => {
  const args = { run: `shaz-news-mismatch-${process.pid}` };
  const folder = await fs.mkdtemp(path.join(await fs.realpath(process.env.TMPDIR ?? "/tmp"), "news-script-"));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  await fs.writeFile(path.join(folder, "script.json"), JSON.stringify(example));
  await assert.rejects(init({ ...args, script: path.join(folder, "script.json"), audio: path.join(fixture, "voice.wav"), photos: path.join(fixture, "photos") }), /script/i);
  await assert.rejects(fs.access(runDirectory(args)), "a refused run leaves nothing behind");
});

test("a run is directed from its brief, and nothing is delivered without a person's yes", async (t) => {
  const args = { run: `shaz-news-test-${process.pid}` };
  const directory = runDirectory(args);
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  await init({ ...args, room: "sisters-room", script: path.join(fixture, "script.json"), audio: path.join(fixture, "voice.wav"), photos: path.join(fixture, "photos") });
  const brief = await fs.readFile(path.join(directory, "brief.md"), "utf8");
  for (const needed of ["Breaking", "phrase end", "media/broll-05.png", "`claws`", "very-close"]) assert.ok(brief.includes(needed), needed);
  await fs.access(path.join(directory, "room.png"));
  await assert.rejects(validate(args), /missing story-plan\.json/);

  for (const file of ["story-plan.json", "performance.json"]) await fs.copyFile(path.join(fixture, file), path.join(directory, file));
  assert.equal((await validate(args)).status, "pass");
  const acting = await json(path.join(fixture, "performance.json"));
  acting.moves[0].hands = "show";
  await fs.writeFile(path.join(directory, "performance.json"), JSON.stringify(acting));
  await assert.rejects(validate(args), /only presents the photo/);

  const video = path.join(directory, "story.mp4");
  await fs.writeFile(video, "a stand-in for a finished video");
  const outputSha256 = await sha256(video);
  const review = { status: "pending", reviewedOutputSha256: outputSha256, reviewer: "", watchedWithSound: false };
  await fs.writeFile(path.join(directory, "quality-report.json"), JSON.stringify({ status: "pass", outputSha256 }));
  await fs.writeFile(path.join(directory, "human-review.json"), JSON.stringify(review));
  await assert.rejects(finalize(args), /has not approved/);
  await fs.writeFile(path.join(directory, "human-review.json"), JSON.stringify({ ...review, status: "approved", reviewer: "Sam", watchedWithSound: true }));
  const delivery = await finalize(args);
  assert.equal(delivery.posted, false);
  assert.match(await fs.readFile(path.join(directory, "post.txt"), "utf8"), /Source: https:\/\/www\.nasa\.gov/);
  await fs.writeFile(video, "a different video");
  await assert.rejects(finalize(args), /older video/);
  await assert.rejects(inspect(args), /story-render-report/);
});

test("nothing private ships in the kit", async () => {
  for (const file of ["runner.mjs", "brief.mjs", "SKILL.md", "README.md", "requirements.json", "playbooks/story.md", "playbooks/script.md", "playbooks/shots.md", "playbooks/acting.md"]) {
    const text = await fs.readFile(path.join(root, file), "utf8");
    assert.doesNotMatch(text, /\/Users\/|telegram|28ca280b|buffer_/i, file);
  }
});
