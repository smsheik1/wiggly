import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import JSZip from "jszip";
import { discoveryShelfDefinitions, getDiscoveryEntriesByFormat } from "../features/discovery/catalog";
import { getDiscoveryFormatProfile } from "../features/discovery/formatProof.server";
import { getFormatRepoPagePresentation } from "../features/discovery/formatRepoPage.server";
import { buildDiscoveryHandoffPrompt } from "../features/discovery/handoff";

const profile = getDiscoveryFormatProfile("lego-music-video")!;
assert.equal(profile.name, "Lego Music Video");
assert.equal(profile.version, "0.1.1");
assert.equal(profile.proofEntries.length, 2, "Two videos, one Repo—not two formats.");
assert.equal(getDiscoveryEntriesByFormat("jingle").some(e => e.format.slug === profile.slug), false);
assert.deepEqual(discoveryShelfDefinitions.find(s => s.id === "lego-music-videos")!.formats, ["lego-music-video"]);
assert.deepEqual(discoveryShelfDefinitions.find(s => s.id === "brand-jingles")!.formats, ["jingle"]);
const presentation = await getFormatRepoPagePresentation(profile.slug);
assert.equal(presentation.kind, "shared");
assert.deepEqual(presentation.package!.services.map(s => s.name), ["ElevenLabs", "Replicate", "Social Publisher (Buffer MCP or API)"]);
assert.ok(presentation.package!.assets.length >= 3);
assert.ok(presentation.package!.workflow.length >= 8);
assert.match(profile.handoff!.totalEstimate, /supplied media/);
const prompt = buildDiscoveryHandoffPrompt(profile, "https://wiggly.agentenamel.com");
assert.match(prompt, /Never use a paid provider without my explicit approval/);
assert.ok(prompt.length < 1_000);
const root = "public/format-repositories/lego-music-video-v1";
// Guardrail: v0.1.0 pinned Remotion 4.0.473 and an old ws override, so the kit's audit failed on ws, zod and semver.
// This reads the source manifest because CI has no local ZIP to open.
const sourceKitPackage = JSON.parse(readFileSync(`${root}/kit.package.json`, "utf8"));
assert.equal(sourceKitPackage.version, profile.version, "The kit package and format manifest versions must match.");
const remotionVersions = Object.entries<string>(sourceKitPackage.dependencies).filter(([name]) => name === "remotion" || name.startsWith("@remotion/"));
assert.equal(remotionVersions.length, 4);
for (const [name, version] of remotionVersions) {
  assert.equal(version, remotionVersions[0][1], `Upgrade every Remotion package together: ${name}`);
  assert.match(version, /^\d+\.\d+\.\d+$/, `Pin an exact Remotion version: ${name}`);
}
const [major, minor, patch] = remotionVersions[0][1].split(".").map(Number);
assert.ok(major * 1e6 + minor * 1e3 + patch >= 4_000_551, "Remotion below 4.0.551 pulls vulnerable ws, zod and semver releases.");
assert.equal(sourceKitPackage.overrides, undefined, "Do not hold transitive packages below the versions Remotion declares.");
const localZip = `${root}/downloads/wiggly-lego-music-video-format-kit.zip`;
if (existsSync(localZip)) {
  const bytes = readFileSync(localZip);
  const receipt = JSON.parse(readFileSync(`${root}/downloads/archive.json`, "utf8"));
  assert.equal(receipt.sha256, createHash("sha256").update(bytes).digest("hex"));
  const zip = await JSZip.loadAsync(bytes);
  const prefix = "wiggly-lego-music-video-format-kit/";
  const manifest = JSON.parse(await zip.file(`${prefix}KIT-MANIFEST.json`)!.async("string"));
  assert.equal(manifest.version, profile.version);
  const kitPackage = JSON.parse(await zip.file(`${prefix}v3/package.json`)!.async("string"));
  assert.ok(kitPackage.dependencies.tailwindcss, "The official renderer imports Tailwind CSS; the standalone artifact must declare it.");
  for (const item of manifest.inventory) {
    const asset = await zip.file(prefix + item.path)!.async("nodebuffer");
    assert.equal(createHash("sha256").update(asset).digest("hex"), item.sha256, item.path);
  }
  assert.ok(!Object.keys(zip.files).some(file => /(?:agent-runs|node_modules|secrets\.env|recover-lego|import-lego-music-video-proof)/.test(file)));
  for (const adapter of ["AGENTS.md", "CLAUDE.md", "GEMINI.md", ".github/copilot-instructions.md", ".cursor/rules/lego-music-video.mdc"]) {
    const text = await zip.file(prefix + adapter)!.async("string");
    assert.match(text, /SKILL\.md/);
    assert.doesNotMatch(text, /npm |generate --/);
  }
}
console.log("Lego rich page, separate Repo identity, launcher and complete ZIP inventory passed.");
