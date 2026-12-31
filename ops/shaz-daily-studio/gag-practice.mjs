// Practice mode for the drawn gags. After the day's videos are posted, it makes ONE gag and saves the video in a folder for
// Shaz to watch. It never posts anything, never changes a finished video, and a problem here never stops the studio.
//
// By hand (never posts): node ops/shaz-daily-studio/gag-practice.mjs <run folder> [<run folder> ...]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { makeGag } from "./gag-director.mjs";
import { shoutFailure } from "./notices.mjs";

export const GAG_MODES = Object.freeze(["off", "practice"]);
export const practiceDir = (env = process.env) => (env.WIGGLY_GAG_DIR?.trim() ? path.resolve(env.WIGGLY_GAG_DIR.trim()) : path.join(os.homedir(), "Movies", "Shaz practice gags"));

const day = (now) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(now);
const fileName = (title) => String(title).replace(/[^\p{L}\p{N} '-]+/gu, " ").replace(/\s+/g, " ").trim().slice(0, 70);

/** Returns what happened; never throws. */
export async function practiceGag({ runDirectories, config = {}, env = process.env, now = new Date(), makeGagFn = makeGag, log = console.log }) {
  if (config.gagMode !== "practice" || !runDirectories.length) return { status: "off" };
  log("\n🎨 Practice gag: making one drawn joke out of today's videos (nothing is posted)...");
  try {
    const result = await makeGagFn({ runDirectories, config });
    if (result.status === "no-idea") {
      log(`🎨 No practice gag today: ${result.why}`);
      return result;
    }
    const folder = practiceDir(env), mark = result.status === "made" ? "" : " (not good enough)";
    fs.mkdirSync(folder, { recursive: true });
    const saved = path.join(folder, `${day(now)} ${fileName(result.title)}${mark}.mp4`);
    fs.copyFileSync(result.video, saved);
    log(`🎨 Practice gag saved${mark}: ${saved}`);
    return { ...result, saved };
  } catch (err) {
    shoutFailure("The practice gag", err, "Today's videos are not affected: they were finished before this step started.\nTry it again by hand (never posts): node ops/shaz-daily-studio/gag-practice.mjs <run folder>");
    return { status: "failed", error: err?.message || String(err) };
  }
}

async function main(argv) {
  const { loadStudioConfig } = await import("./studio-daily.mjs");
  const runDirectories = argv.map((p) => path.resolve(p));
  if (!runDirectories.length) throw new Error("Usage: node gag-practice.mjs <run folder> [<run folder> ...]");
  return practiceGag({ runDirectories, config: { ...await loadStudioConfig(), gagMode: "practice" } });
}

// Not awaited at the top level: studio-daily.mjs imports this file, so waiting here would lock the two together.
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main(process.argv.slice(2)).then((r) => { process.exitCode = r.status === "failed" ? 1 : 0; }, (err) => { console.error(err); process.exitCode = 1; });
}
