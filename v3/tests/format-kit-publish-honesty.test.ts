// Guardrail: a kit's packaged publish script must never claim a post it did not make.
// Bug class: sixteen kits shipped runtime/publish.mjs with no network code. With BUFFER_API_KEY set they still
// recorded "published", "queued" or "dispatched" (four even invented post IDs), so people believed videos were live.
// If a kit ever gets a real publisher, prove its posts here before relaxing these checks for that kit.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const root = path.resolve("public/format-repositories");
const kits = readdirSync(root).filter((kit) => existsSync(path.join(root, kit, "runtime/publish.mjs")));
assert.ok(kits.length >= 16, "Expected to find the packaged publish scripts.");

const falseClaim = /\b(published|publishedAt|queued|dispatch(ed|ing)|postId|sent)\b|publishing complete/i;
const falseDocs = /live receipts|headless publishing|simultaneous multi-platform publishing|(dispatch|publish) live via|via the packaged `runtime\/publish\.mjs`|create_post` \(or/i;
const temp = mkdtempSync(path.join(tmpdir(), "wiggly-publish-honesty-"));

// A stand-in for ffprobe, so this test needs no media tools and checks only what the script claims.
const bin = path.join(temp, "bin");
mkdirSync(bin);
const probe = path.join(bin, "ffprobe");
writeFileSync(probe, `#!/bin/sh\necho '{"streams":[{"codec_type":"video","width":1080,"height":1920}],"format":{"duration":"10"}}'\n`);
chmodSync(probe, 0o755);

try {
  await Promise.all(kits.flatMap((kit) => ["", "test-key-not-real"].map(async (key) => {
    const label = `${kit} ${key ? "with" : "without"} BUFFER_API_KEY`;
    const directory = path.join(temp, kit, key ? "key" : "no-key");
    mkdirSync(directory, { recursive: true });
    const config = path.join(directory, "distribution.json");
    const media = path.join(directory, "video.mp4");
    writeFileSync(media, "not a real video");
    writeFileSync(config, JSON.stringify({
      schemaVersion: 1,
      platforms: {
        youtube: { enabled: true, title: "Test title", categoryId: "20" },
        twitter: { enabled: true, text: "Test text" },
        instagram: { enabled: true, caption: "Test caption" },
        tiktok: { enabled: true, caption: "Test caption" },
      },
    }));

    const { stdout, stderr } = await run(process.execPath, [path.join(root, kit, "runtime/publish.mjs"), config, media], {
      cwd: directory,
      env: { ...process.env, BUFFER_API_KEY: key, FFPROBE: probe, PATH: `${bin}${path.delimiter}${process.env.PATH}` },
    });
    const receiptText = readFileSync(`${media}.distribution.json`, "utf8");
    const receipt = JSON.parse(receiptText);
    assert.equal(receipt.status, "ready-to-post", label);
    assert.equal(receipt.posted, false, label);
    assert.doesNotMatch(receiptText, falseClaim, `${label}: the saved record claims a post.`);
    assert.match(stdout, /NOT POSTED/, `${label}: say plainly that nothing was posted.`);
    assert.doesNotMatch(stdout + stderr, falseClaim, `${label}: the output claims a post.`);
  })));
} finally {
  rmSync(temp, { recursive: true, force: true });
}

for (const kit of kits) {
  for (const name of ["SKILL.md", "README.md", "pipeline.json", "requirements.json"]) {
    const file = path.join(root, kit, name);
    const claim = existsSync(file) && readFileSync(file, "utf8").match(falseDocs);
    assert.ok(!claim, `${kit}/${name} says the packaged script posts: "${claim && claim[0]}"`);
  }
}

console.log(`Publish honesty guardrails passed for ${kits.length} kits.`);
