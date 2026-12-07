#!/usr/bin/env node
// Missed-run alarm. The 8am batch is started by the Antigravity app, which only fires while the app is open.
// When it was closed (Dec 5-7, 2026) no video was made for three days and nothing said so. This check runs
// from the Mac's own scheduler (launchd, see launchd/com.wiggly.shaz-studio-alarm.plist) at 9:30am Central
// and messages Telegram if no run started today. A run that started and then failed is not its job: the
// studio reports its own failures.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { escapeTelegramHtml, sendTelegramMessage } from "./telegram-approval.mjs";

const STUDIO_ROOT = path.dirname(fileURLToPath(import.meta.url));
export const RUNS_DIR = path.resolve(STUDIO_ROOT, "../../v3/public/format-repositories/shaz-puppet-runtime-v1/agent-runs");
export const ALARM_AFTER = Object.freeze({ hour: 9, minute: 30 });
const TZ = "America/Chicago";

/** Chicago calendar date (YYYY-MM-DD) and minutes since midnight. */
export function chicagoClock(now = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }).formatToParts(now).map((p) => [p.type, p.value]),
  );
  return { date: `${parts.year}-${parts.month}-${parts.day}`, minutes: Number(parts.hour) * 60 + Number(parts.minute) };
}

/**
 * Decides what to do. The studio names runs `daily-<UTC date>-...`; at 8am Central the UTC date equals the
 * Chicago date, so today's run starts with `daily-<Chicago date>-`.
 * Returns { action: "too-early" | "ok" | "alarm", date, runs }.
 */
export function checkMissedRun({ now = new Date(), runNames = [] } = {}) {
  const { date, minutes } = chicagoClock(now);
  // launchd fires a missed 9:30 slot when the Mac wakes; before 9:30 Central today's run may not have happened yet.
  if (minutes < ALARM_AFTER.hour * 60 + ALARM_AFTER.minute) return { action: "too-early", date, runs: [] };
  const runs = runNames.filter((n) => n.startsWith(`daily-${date}-`));
  return { action: runs.length ? "ok" : "alarm", date, runs };
}

export function lastRunDate(runNames = []) {
  const dates = runNames.map((n) => /^daily-(\d{4}-\d{2}-\d{2})-/.exec(n)?.[1]).filter(Boolean).sort();
  return dates.at(-1) ?? null;
}

export function buildAlarmText({ date, lastDate }) {
  const e = escapeTelegramHtml;
  return [
    `🚨 <b>No Shaz video today (${e(date)})</b>`,
    `The 8am batch never started. Last run: ${e(lastDate ?? "none found")}.`,
    "",
    "<b>Most likely:</b> the Antigravity app is closed, so its 8am schedule did not fire.",
    "",
    "<b>Fix:</b>",
    "1. Open the Antigravity app on the Mac and leave it open.",
    "2. In Antigravity, check that the schedule \"Animate Shaz Daily Studio\" is on.",
    "3. Tomorrow's 8am run will then go ahead. Missed days are not made up.",
    "",
    "<b>Want today's video anyway?</b> In Terminal run (this posts live):",
    "<code>cd /Users/shaz/wiggly-studio-main &amp;&amp; node ops/shaz-daily-studio/studio-daily.mjs --batch=3</code>",
  ].join("\n");
}

function listRuns(dir) {
  if (!fs.existsSync(dir)) {
    throw new Error(`runs folder not found: ${dir}. Check the alarm points at /Users/shaz/wiggly-studio-main.`);
  }
  return fs.readdirSync(dir).filter((n) => n.startsWith("daily-"));
}

export async function main({ argv = process.argv.slice(2), now = new Date(), runsDir = RUNS_DIR, send = sendTelegramMessage, log = console.log } = {}) {
  const dryRun = argv.includes("--dry-run");
  const runNames = listRuns(runsDir);
  const result = checkMissedRun({ now, runNames });
  if (result.action !== "alarm") {
    log(`[missed-run-alarm] ${result.date}: ${result.action}${result.runs.length ? ` (${result.runs.join(", ")})` : ""}`);
    return result;
  }
  const text = buildAlarmText({ date: result.date, lastDate: lastRunDate(runNames) });
  if (dryRun) {
    log(`[missed-run-alarm] ${result.date}: ALARM (dry run, not sent)\n${text}`);
    return { ...result, sent: false };
  }
  await send({ text });
  log(`[missed-run-alarm] ${result.date}: ALARM sent to Telegram`);
  return { ...result, sent: true };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(async (err) => {
    console.error(`[missed-run-alarm] FAILED: ${err.message}`);
    // Telegram itself may be what broke: also show a Mac notification so the failure is never silent.
    const { execFileSync } = await import("node:child_process");
    const msg = `Shaz alarm could not check or send: ${err.message}`.replace(/["\\]/g, "'").slice(0, 200);
    try { execFileSync("osascript", ["-e", `display notification "${msg}" with title "Shaz studio alarm" sound name "Basso"`]); } catch {}
    process.exit(1);
  });
}
