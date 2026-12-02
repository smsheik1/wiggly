#!/usr/bin/env node
// Re-direct a finished daily run with the story director and render it in layout B.
// Zero paid regeneration: reuses the run's voice, script and photos. Sends nothing anywhere.
// Usage: node tools/story-try.mjs --run=<sourceRunId> [--runs-root=/abs/agent-runs]
import crypto from "node:crypto";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { planStoryWithAgent } from "../story-director.mjs";
import { loadStudioConfig } from "../studio-daily.mjs";
import { validateRun } from "../../../v3/public/format-repositories/shaz-puppet-runtime-v1/runtime/run-common.mjs";

const STUDIO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const KIT_ROOT = path.resolve(STUDIO_ROOT, "../../v3/public/format-repositories/shaz-puppet-runtime-v1");

function arg(name) {
  const hit = process.argv.slice(2).find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
}

async function copyIfExists(from, to) {
  if (fsSync.existsSync(from)) await fs.cp(from, to, { recursive: true });
}

export async function tryStory({ sourceRunId, runsRoot = path.join(KIT_ROOT, "agent-runs"), kitRoot = KIT_ROOT }) {
  const sourceDir = path.join(runsRoot, sourceRunId);
  const audio = path.join(sourceDir, "user-audio.wav");
  if (!fsSync.existsSync(audio)) throw new Error(`source run has no user-audio.wav: ${sourceDir}`);
  const runId = `${sourceRunId}-story-${crypto.randomBytes(3).toString("hex")}`;
  const inputPath = path.join(kitRoot, "agent-runs", `.${runId}-input.json`);
  await fs.mkdir(path.dirname(inputPath), { recursive: true });
  await fs.writeFile(inputPath, JSON.stringify({
    schemaVersion: "shaz-sequence-input-v1",
    title: "Story",
    backgroundId: "living-room",
    sequencePreset: "talk-to-camera",
  }));
  try {
    execFileSync("node", [path.join(kitRoot, "runner.mjs"), "init", `--run=${runId}`, `--input=${inputPath}`, `--audio=${audio}`], { cwd: kitRoot, stdio: "inherit" });
  } finally {
    await fs.rm(inputPath, { force: true });
  }
  const runDirectory = path.join(kitRoot, "agent-runs", runId);
  await copyIfExists(path.join(sourceDir, "media"), path.join(runDirectory, "media"));
  for (const f of ["script.json", "story.json", "media-sources.json"]) {
    await copyIfExists(path.join(sourceDir, f), path.join(runDirectory, f));
  }

  const v = await validateRun({ root: kitRoot, runDirectory });
  const read = (f) => JSON.parse(fsSync.readFileSync(path.join(runDirectory, f), "utf8"));
  const started = Date.now();
  const { plan, attempts } = await planStoryWithAgent({
    runDirectory,
    kitRoot,
    script: fsSync.existsSync(path.join(runDirectory, "script.json")) ? read("script.json") : null,
    story: fsSync.existsSync(path.join(runDirectory, "story.json")) ? read("story.json") : {},
    transcript: read("transcript.json"),
    totalFrames: v.timeline.totalFrames,
    config: await loadStudioConfig(),
  });
  const directSeconds = Math.round((Date.now() - started) / 1000);
  execFileSync("node", [path.join(kitRoot, "runner.mjs"), "render-story", `--run=${runId}`], { cwd: kitRoot, stdio: ["ignore", "ignore", "inherit"] });
  return { runId, runDirectory, video: path.join(runDirectory, "story.mp4"), shots: plan.shots.length, attempts: attempts.length, directSeconds };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const sourceRunId = arg("run");
  if (!sourceRunId) {
    console.error("usage: node tools/story-try.mjs --run=<sourceRunId> [--runs-root=/abs/agent-runs]");
    process.exit(2);
  }
  tryStory({ sourceRunId, runsRoot: arg("runs-root") ?? undefined })
    .then((r) => console.log(JSON.stringify(r, null, 2)))
    .catch((err) => {
      console.error(`\n❌ STORY TRY FAILED: ${err.message}`);
      process.exit(1);
    });
}
