#!/usr/bin/env node
// Missed-run alarm. The 8am batch is started by launchd (launchd/com.wiggly.shaz-studio-daily.plist). When the
// old starter died (Dec 5-7, 2026) no video was made for three days and nothing said so. This check runs
// from its own launchd job (launchd/com.wiggly.shaz-studio-alarm.plist) at 9:30am Central
// and messages Telegram if no run started today. A run that started and then failed is not its job: the
// studio reports its own failures. It also reports posts a platform refused after the studio had finished
// (refused-posts.mjs), at 9:30 and again at 12:30, once YouTube's noon post is out.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { getBufferPostsStatus } from "./buffer-publisher.mjs";
import { getDefaultStudioHome } from "./content-ledger.mjs";
import { reportRefusedPosts } from "./refused-posts.mjs";
import { escapeTelegramHtml, sendTelegramMessage } from "./telegram-approval.mjs";

const STUDIO_ROOT = path.dirname(fileURLToPath(import.meta.url));
export const RUNS_DIR = path.resolve(STUDIO_ROOT, "../../v3/public/format-repositories/shaz-puppet-runtime-v1/agent-runs");
export const ALARM_AFTER = Object.freeze({ hour: 9, minute: 30 });
const TZ = "America/Chicago";
// A run holding the lock longer than this is stuck, not busy.
export const MAX_RUN_MS = 3 * 60 * 60 * 1000;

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
 * Returns { action: "too-early" | "ok" | "running" | "alarm", date, runs }.
 * "running": the batch holds the studio lock right now. When the Mac wakes late, launchd starts the 8:00 batch
 * and this 9:30 check together, minutes before the first run folder exists.
 */
export function checkMissedRun({ now = new Date(), runNames = [], activeRun = null } = {}) {
  const { date, minutes } = chicagoClock(now);
  // launchd fires a missed 9:30 slot when the Mac wakes; before 9:30 Central today's run may not have happened yet.
  if (minutes < ALARM_AFTER.hour * 60 + ALARM_AFTER.minute) return { action: "too-early", date, runs: [] };
  const runs = runNames.filter((n) => n.startsWith(`daily-${date}-`));
  if (runs.length) return { action: "ok", date, runs };
  const age = activeRun ? now.getTime() - Date.parse(activeRun.startedAt) : Number.NaN;
  return { action: age < MAX_RUN_MS ? "running" : "alarm", date, runs };
}

/** The studio lock's owner if that process is alive, else null. */
export function readActiveRun(lockPath = path.join(getDefaultStudioHome(), "studio.lock")) {
  try {
    const lock = JSON.parse(fs.readFileSync(lockPath, "utf8"));
    process.kill(lock.pid, 0);
    return lock;
  } catch {
    return null;
  }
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
    "<b>Most likely:</b> the Mac's own scheduler (launchd) did not start the 8am job, or it stopped before making a video.",
    "",
    "<b>Fix:</b>",
    "1. See what happened. In Terminal run: <code>tail -40 /Users/shaz/Library/Logs/shaz-studio-daily.log</code>",
    "2. Check the job is on: <code>launchctl list | grep shaz</code> should list com.wiggly.shaz-studio-daily.",
    "3. If the log says the Claude login expired, run: <code>/Users/shaz/.local/bin/claude auth login</code>",
    "4. Tomorrow's 8am run will then go ahead. Missed days are not made up.",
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

async function reportMissedRun({ dryRun, runNames, now, activeRun, send, log }) {
  const result = checkMissedRun({ now, runNames, activeRun });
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

export async function main({ argv = process.argv.slice(2), now = new Date(), runsDir = RUNS_DIR, activeRun = readActiveRun(), send = sendTelegramMessage, getStatus = getBufferPostsStatus, log = console.log } = {}) {
  const dryRun = argv.includes("--dry-run");
  const runNames = listRuns(runsDir);
  // Two separate checks: a problem in one must not hide the other, and either one still fails out loud.
  const [missed, refused] = await Promise.allSettled([
    reportMissedRun({ dryRun, runNames, now, activeRun, send, log }),
    reportRefusedPosts({ runsDir, runNames, now, getStatus, send, dryRun, log }),
  ]);
  for (const { status, reason } of [missed, refused]) if (status === "rejected") throw reason;
  return missed.value;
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
