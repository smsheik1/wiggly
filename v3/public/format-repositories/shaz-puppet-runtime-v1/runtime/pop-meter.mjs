// Pop meter: measures how much Shaz's picture jumps at each pose change in a story plan.
//
// It redraws only Shaz (no photos, captions or desk) for a few frames either side of every shot change,
// using the same pose-frame rule as render-story, with the mouth held on the rest drawing so lip-sync does
// not count as movement. For each pair of neighbouring frames it reports the mean pixel change (0-100).
// A pop is a cut whose change is far bigger than the frames right around it (a one-frame jump).
//
// Usage: node runtime/pop-meter.mjs --run=<runId> [--window=2] [--json]
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

import { validateRun, readJson } from "./run-common.mjs";
import { prepareShazStage, STORY_PLAN_FILE } from "./render-story.mjs";
import { buildShotPoseTrack } from "./pose-continuity.mjs";

const KIT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SAMPLE_WIDTH = 480;
const REST_MOUTH = "1";
// A pop is a big change in ONE frame coming out of (or going into) stillness. A smooth change moves on both
// sides of the cut, so the jump is compared with the calmer side: a still hold followed by an arm that is
// suddenly out and still moving is a pop.
export const POP_MIN_CHANGE = 1.5; // smaller changes are too small to see as a jump
export const POP_SPIKE = 3; // the cut changes at least this many times more than the frames around it
export const NEIGHBOURS = 2; // frames each side used as "around it"
// Frames that change less than this are holds (frozen or the still resting pose), not movement.
export const STILL_BELOW = 0.05;

export function frameChange(a, b) {
  if (a.length !== b.length) throw new Error(`frame sizes differ (${a.length} vs ${b.length})`);
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) sum += Math.abs(a[i] - b[i]);
  return (sum / a.length / 255) * 100;
}

/**
 * Pure summary step, kept separate so it can be tested without drawing anything.
 * Each cut carries `change` (the jump at the cut) and `before` / `after` (changes of the NEIGHBOURS frames
 * each side).
 */
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
export function summarizePops({ cuts }) {
  const labelled = cuts.map((c) => {
    const around = Math.min(mean(c.before), mean(c.after));
    const spike = c.change / Math.max(around, STILL_BELOW);
    return { ...c, aroundMean: around, spike, pop: c.change >= POP_MIN_CHANGE && spike >= POP_SPIKE };
  });
  return {
    pops: labelled.filter((c) => c.pop).length,
    worstCut: labelled.reduce((w, c) => (!w || c.change > w.change ? c : w), null),
    cuts: labelled,
  };
}

export async function measurePops({ root = KIT_ROOT, runDirectory, window = NEIGHBOURS }) {
  const plan = await readJson(path.join(runDirectory, STORY_PLAN_FILE));
  const v = await validateRun({ root, runDirectory });
  const neutralPose = v.registry.byId.get("neutral-listening");
  const { drawRig } = await prepareShazStage({ root, manifest: v.manifest, neutralPose });

  // Which pose, runtime, and recipe frame Shaz shows on every non-card frame of the video.
  const acting = Array.isArray(plan.acting) && plan.acting.length > 0 ? plan.acting : plan.shots;
  const frames = buildShotPoseTrack({ shots: plan.shots, acting: plan.acting, registry: v.registry, neutralPose });

  const cache = new Map();
  const sample = async (g) => {
    const entry = frames[g];
    if (!entry) return null;
    if (!cache.has(entry.cacheKey)) {
      const activePose = { ...entry.pose, poseRuntime: entry.runtime };
      const png = await drawRig(activePose, entry.frame, REST_MOUTH);
      cache.set(entry.cacheKey, await sharp(png).flatten({ background: "#808080" }).resize(SAMPLE_WIDTH).greyscale().raw().toBuffer());
    }
    return cache.get(entry.cacheKey);
  };

  const change = async (g) => {
    const prevSample = await sample(g - 1);
    const currSample = await sample(g);
    if (!prevSample || !currSample) return null;
    return frameChange(prevSample, currSample);
  };
  const cuts = [];
  for (let i = 1; i < acting.length; i += 1) {
    const at = acting[i].startFrame;
    if (at <= 0 || at >= frames.length || !frames[at - 1] || !frames[at]) continue;
    const atChange = await change(at);
    if (atChange === null) continue;
    const before = [];
    const after = [];
    for (let d = 1; d <= window; d += 1) {
      if (at - d >= 1) {
        const diff = await change(at - d);
        if (diff !== null) before.push(diff);
      }
      if (at + d < frames.length) {
        const diff = await change(at + d);
        if (diff !== null) after.push(diff);
      }
    }
    cuts.push({ frame: at, from: acting[i - 1].pose, to: acting[i].pose, change: atChange, before, after });
  }
  return summarizePops({ cuts });
}

export function formatPopReport(report) {
  return [
    `Pops: ${report.pops} of ${report.cuts.length} pose changes (jump >= ${POP_MIN_CHANGE} and >= ${POP_SPIKE}x the calmer side of the cut)`,
    "",
    ...report.cuts.map((c) => `${c.pop ? "POP " : "ok  "} frame ${String(c.frame).padStart(4)}  ${c.from} -> ${c.to}: jump ${c.change.toFixed(2)}, calmer side ${c.aroundMean.toFixed(2)} (${c.spike.toFixed(1)}x)`),
  ].join("\n");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=").slice(1).join("=");
  const runId = arg("run");
  if (!runId) {
    console.error("Usage: node runtime/pop-meter.mjs --run=<runId> [--window=2] [--json]");
    process.exit(2);
  }
  const report = await measurePops({ runDirectory: path.join(KIT_ROOT, "agent-runs", runId), window: Number(arg("window") ?? NEIGHBOURS) });
  console.log(process.argv.includes("--json") ? JSON.stringify(report, null, 2) : formatPopReport(report));
}
