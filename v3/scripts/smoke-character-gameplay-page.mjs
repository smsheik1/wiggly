import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "playwright";

const origin = process.env.REPO_SMOKE_BASE_URL || "http://localhost:3020";
const slug = "character-gameplay-conversations";
const root = "/format-repositories/character-gameplay-conversations-v1";
const archive = "https://github.com/smsheik1/wiggly-character-gameplay-conversations/releases/download/v0.3.0/character-gameplay-conversations-0.3.0.zip";
const expectedHash = "0894effb3176d41c2710e4fd11e883d424771c8e9ebdefba8c355010efbb41e8";
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const screenshots = mkdtempSync(path.join(tmpdir(), "wiggly-character-page-"));
const browser = await chromium.launch({ headless: true, channel: process.env.PLAYWRIGHT_CHANNEL });
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, permissions: ["clipboard-read", "clipboard-write"] });
  const page = await context.newPage();
  // A cold production load can expose the server-rendered input before its client handlers initialize.
  // Streaming example videos keep the network busy, so retry the search until it filters instead of waiting for idle.
  await page.goto(`${origin}/discover`, { waitUntil: "domcontentloaded" });
  const search = page.getByRole("searchbox", { name: "Search finished ads" });
  let filtered = false;
  for (let attempt = 0; attempt < 10 && !filtered; attempt++) {
    await search.fill("");
    await search.fill("Batman Arkham Conversations");
    filtered = await page.waitForFunction(() => document.querySelectorAll("article").length === 3, null, { timeout: 3_000 }).then(() => true, () => false);
  }
  assert.ok(filtered, "Discover search must filter to the three Batman Arkham examples.");
  assert.equal(await page.locator('h3[id^="shelf-"]').innerText(), "Batman Arkham Conversations");
  const cardVideo = page.locator("article video").first();
  const cardDimensions = await cardVideo.evaluate(video => ({ width: video.clientWidth, height: video.clientHeight }));
  assert.ok(Math.abs(cardDimensions.width / cardDimensions.height - 9 / 16) < 0.01);
  await page.screenshot({ path: path.join(screenshots, "discover.png") });
  await page.getByRole("button", { name: "Play Robin Asked Bruce How He Sleeps with sound" }).click();
  await page.waitForFunction(() => { const v = document.querySelector("article video"); return v && !v.paused && !v.muted && v.currentTime > 0.1; });
  assert.ok(Math.abs(await cardVideo.evaluate(v => v.duration) - 58.92) < 0.5);
  assert.deepEqual(await cardVideo.evaluate(v => [v.videoWidth, v.videoHeight]), [1080, 1920]);
  await page.getByRole("link", { name: "Open format", exact: true }).first().click();
  await page.waitForURL(`**/formats/${slug}`);
  for (const id of ["accounts-youll-connect", "included-assets", "examples", "workflow", "proof-quality", "repo-files", "run-with-agent"]) assert.equal(await page.locator(`#${id}`).count(), 1, id);
  assert.match(await page.locator("#proof-quality").innerText(), /User accepted the preview/);
  await page.locator("#accounts-youll-connect summary").click();
  assert.match(await page.locator("#accounts-youll-connect").innerText(), /Yeat/);
  const hero = page.locator("video").first();
  await hero.waitFor();
  const dimensions = await hero.evaluate(video => ({ width: video.clientWidth, height: video.clientHeight }));
  assert.ok(Math.abs(dimensions.width / dimensions.height - 9 / 16) < 0.01);
  assert.match(await page.locator("#run-with-agent").innerText(), /1080 × 1920/);
  await page.screenshot({ path: path.join(screenshots, "repo-desktop.png") });
  const copyButton = page.locator("#run-with-agent").getByRole("button", { name: /Copy Agent Prompt|Copied prompt!/ });
  await copyButton.click();
  await page.locator("#run-with-agent").getByText("Copied prompt!").first().waitFor();
  const clipboard = await page.evaluate(() => navigator.clipboard.readText());
  assert.ok(clipboard.includes(archive));
  assert.ok(clipboard.includes(`${origin}/formats/${slug}`));
  assert.match(clipboard, /Never use a paid provider without my explicit approval/);
  const download = await page.request.get(archive);
  assert.equal(download.status(), 200);
  assert.equal(hash(await download.body()), expectedHash);
  await page.locator("#repo-files summary").filter({ hasText: /^README.md$/ }).click();
  assert.match(await page.locator("#repo-files details[open] pre").innerText(), /Public baseline/);
  await page.locator("#repo-files summary").filter({ hasText: /^MUSIC-CREDITS.md$/ }).click();
  assert.match(await page.locator("#repo-files details[open] pre").last().innerText(), /Yeat/);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => scrollTo(0, 0));
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await page.screenshot({ path: path.join(screenshots, "repo-mobile.png") });
  await page.goto(`${origin}/s/character-gameplay-how-batman-sleeps`, { waitUntil: "domcontentloaded" });
  assert.equal(await page.locator('a[href="/formats/character-gameplay-conversations"]').count() > 0, true);
  assert.ok(Math.abs(await page.locator("video").first().evaluate(v => v.clientWidth / v.clientHeight) - 9 / 16) < 0.01);
  console.log(JSON.stringify({ status: "pass", origin, archiveSha256: expectedHash, screenshots, checks: ["Discover search and 9:16 framing", "Playback control and 1080x1920 59-second media", "Standard Repo sections", "Desktop/mobile layout", "Actual clipboard handoff", "Downloaded ZIP checksum", "Readable files", "Share-to-Repo navigation"], limits: "Playback state and dimensions are technical browser checks, not direct audiovisual creative review." }, null, 2));
} finally {
  await browser.close();
}
