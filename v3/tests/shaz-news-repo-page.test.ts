import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { discoveryShelfDefinitions, getDiscoveryEntriesByFormat } from "../features/discovery/catalog";
import { getDiscoveryFormatProfile } from "../features/discovery/formatProof.server";
import { getFormatRepoPagePresentation } from "../features/discovery/formatRepoPage.server";
import { buildDiscoveryHandoffPrompt } from "../features/discovery/handoff";

const root = "public/format-repositories/shaz-news-v1";
const json = (file: string) => JSON.parse(readFileSync(`${root}/${file}`, "utf8"));
const profile = getDiscoveryFormatProfile("shaz-news");
assert.ok(profile);
assert.equal(profile.name, "Shaz News");
assert.equal(profile.version, json("format.json").version);
assert.equal(json("package.json").version, profile.version);

const release = json("downloads/latest-release.json");
assert.equal(release.version, profile.version);
assert.ok(profile.repositoryHref?.endsWith(`/v${release.version}/${release.archive}`), "The page must offer the packaged version.");
assert.equal(readFileSync(`${root}/downloads/${release.archive}.sha256`, "utf8"), `${release.sha256}  ${release.archive}\n`);

const examples = getDiscoveryEntriesByFormat("shaz-news");
assert.equal(examples.length, 2, "Two different stories prove the kit is reusable.");
for (const { media } of examples) for (const file of [media.src, media.poster!]) assert.ok(existsSync(`public${file}`), file);
assert.deepEqual(discoveryShelfDefinitions.find((shelf) => shelf.id === "shaz-news")?.formats, ["shaz-news"]);

const page = await getFormatRepoPagePresentation("shaz-news");
if (page.kind !== "shared" || !page.package) throw new Error("Shaz News uses the shared Repo page.");
assert.deepEqual(page.package.services.map((service) => service.keys), [["CARTESIA_API_KEY"]]);
assert.match(page.package.services[0]!.purpose, /private/, "Say plainly that Shaz's own voice is not included.");
assert.equal(page.package.assets.filter((asset) => asset.image).length, 3);
assert.ok(page.package.proof.contactSheet);
assert.ok(page.package.workflow.filter((step) => step.approval).length >= 4, "Story, script, voice and video each need a yes.");
assert.match(buildDiscoveryHandoffPrompt(profile, "https://wiggly.agentenamel.com"), /Never use a paid provider without my explicit approval/);

// Bug class: sixteen kits ship a publish script that writes "published" without posting anything.
assert.ok(!existsSync(`${root}/runtime/publish.mjs`), "This kit does not post, so it must not claim to.");
assert.match(readFileSync(`${root}/SKILL.md`, "utf8"), /This kit does not post/);
console.log("Shaz News discovery cards, page, download and handoff passed.");
