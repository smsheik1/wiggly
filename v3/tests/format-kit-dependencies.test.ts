// Guardrail: standalone format kits must ship patched dependencies and pass their own packaged checks.
// Bug class: twelve published kits pinned Remotion 4.0.473 or an old sharp, so a buyer's `npm audit` failed on
// ws, zod, semver, sharp and cross-spawn. Two of those kits also failed their own `npm test` because
// kit-smoke.mjs still described an older SKILL.md, and nothing here ran it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

const root = "public/format-repositories";
const kits = [
  "brainrot",
  "meme",
  "otaku-explainer",
  "reviews",
  "shaz-puppet-runtime",
  "talking-fish-news",
  "text-message",
  "three-d-breakdown",
  "tutorial-video",
  "video-meme",
  "visualizer",
  "were-sorry",
];
const readJson = (file: string) => JSON.parse(readFileSync(file, "utf8"));
const atLeast = (version: string, minimum: string) => {
  const [left, right] = [version, minimum].map((value) => value.split(".").map(Number));
  for (let index = 0; index < 3; index += 1) {
    if (left![index] !== right![index]) return left![index]! > right![index]!;
  }
  return true;
};
const isRemotion = (name: string) => name === "remotion" || name.startsWith("@remotion/");

for (const kit of kits) {
  const directory = `${root}/${kit}-v1`;
  const kitManifest = `${directory}/kit.package.json`;
  const manifest = readJson(existsSync(kitManifest) ? kitManifest : `${directory}/package.json`);
  assert.equal(manifest.version, readJson(`${directory}/format.json`).version, `${kit}: package and format versions must match.`);
  assert.equal(manifest.overrides, undefined, `${kit}: do not hold transitive packages below what the direct dependencies declare.`);

  const remotion = Object.entries<string>(manifest.dependencies).filter(([name]) => isRemotion(name));
  for (const [name, version] of remotion) {
    assert.match(version, /^\d+\.\d+\.\d+$/, `${kit}: pin an exact version of ${name}.`);
    assert.equal(version, remotion[0]![1], `${kit}: upgrade every Remotion package together.`);
    assert.ok(atLeast(version, "4.0.551"), `${kit}: ${name} below 4.0.551 pulls vulnerable ws, zod and semver releases.`);
  }

  const builder = `scripts/build-${kit}-format-kit.mjs`;
  if (existsSync(builder) && readFileSync(builder, "utf8").includes('"features/render"')) {
    assert.ok(manifest.dependencies.tailwindcss, `${kit}: AdRenderSurface CSS imports tailwindcss, so the kit cannot render without it.`);
  }

  const lockPath = `${directory}/package-lock.json`;
  if (existsSync(lockPath)) {
    const lock = readJson(lockPath);
    assert.equal(lock.version, manifest.version, `${kit}: refresh package-lock.json with the version bump.`);
    assert.deepEqual(lock.packages[""].dependencies, manifest.dependencies, `${kit}: package-lock.json is out of sync.`);
    for (const [name, spec] of Object.entries<string>(manifest.dependencies)) {
      const installed = lock.packages[`node_modules/${name}`]?.version;
      if (isRemotion(name)) assert.equal(installed, spec, `${kit}: locked ${name}`);
      if (name === "sharp") assert.ok(atLeast(installed, "0.35.6"), `${kit}: sharp below 0.35.6 bundles vulnerable libheif and librsvg.`);
    }
  }

  const smoke = `${directory}/kit-smoke.mjs`;
  if (existsSync(smoke)) {
    const result = spawnSync(process.execPath, [smoke], { encoding: "utf8" });
    assert.equal(result.status, 0, `${kit}: the packaged kit-smoke.mjs fails:\n${result.stderr}`);
  }
}

// Remotion 4.0.551 throws when OffthreadVideo receives `loop` without a duration, which broke Brainrot and Video Meme renders.
const adapter = readFileSync("remotion-entry/RemotionAdScene.tsx", "utf8");
const videoAdapter = adapter.slice(adapter.indexOf("const RemotionVideoAsset"), adapter.indexOf("export function getRenderMusicBed"));
assert.match(videoAdapter, /loop: _loop,/, "Keep the preview-only loop prop out of OffthreadVideo.");
assert.doesNotMatch(videoAdapter, /\bloop=/);

console.log("Format kit dependency guardrails passed.");
