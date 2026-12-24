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

// The line-by-line player is the page's main example, so its lines must match the finished videos.
const pageSource = readFileSync("app/formats/[slug]/page.tsx", "utf8");
assert.ok(pageSource.indexOf("<ShazNewsActing") < pageSource.indexOf("<FormatRepoPackageConnections"), "Show him acting before the costs.");
const player = readFileSync("features/discovery/ShazNewsActing.tsx", "utf8");
assert.match(player, /id="examples"/, "The hero button points here.");
for (const { id } of examples) {
  assert.ok(player.includes(`"${id}"`), `${id} is missing from the player.`);
  const { source, lines } = json(`goldens/${id.replace("shaz-news-", "")}/acting.json`);
  assert.match(source, /^https:\/\//);
  assert.equal(lines[0].seconds, 0);
  lines.forEach((line: { seconds: number; words: string; doing: string }, index: number) => {
    assert.ok(line.words && line.doing, `${id} line ${index} is empty.`);
    assert.ok(line.seconds < 31 && (index === 0 || line.seconds > lines[index - 1].seconds), `${id} line ${index} is out of order.`);
  });
}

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
assert.match(readFileSync("public/format-repositories/shaz-puppet-runtime-v1/runtime/publish.mjs", "utf8"), /posted: false/, "The engine packed into this kit must not claim a post either.");
console.log("Shaz News discovery cards, page, download and handoff passed.");
