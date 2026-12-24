import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { buildAlarmText, checkMissedRun, chicagoClock, lastRunDate, main, readActiveRun } from "../missed-run-alarm.mjs";

// Bug class (Dec 5-7, 2026): the 8am starter was off, its schedule never fired, and three days
// passed with no video and no warning. The alarm must speak up when no run started today.

// 2026-12-07 10:00 Central (CST, UTC-6) = 16:00 UTC.
const MORNING = new Date("2026-12-07T16:00:00Z");

test("alarms when no run started today", () => {
  const r = checkMissedRun({ now: MORNING, runNames: ["daily-2026-12-04-l7kmxsii", "daily-2026-12-04-jlg4xbii"] });
  assert.equal(r.action, "alarm");
  assert.equal(r.date, "2026-12-07");
});

test("stays quiet when today's run exists", () => {
  const r = checkMissedRun({ now: MORNING, runNames: ["daily-2026-12-07-abc123"] });
  assert.equal(r.action, "ok");
  assert.deepEqual(r.runs, ["daily-2026-12-07-abc123"]);
});

test("does not alarm before 9:30 Central (a late wake must not flag a run that has not happened yet)", () => {
  // 7:00 Central next day: launchd catching up after sleep.
  const r = checkMissedRun({ now: new Date("2026-12-08T13:00:00Z"), runNames: [] });
  assert.equal(r.action, "too-early");
});

test("a batch that is running right now is not a missed run; a stuck one is", () => {
  const started = (min) => ({ pid: 1, startedAt: new Date(MORNING.getTime() - min * 60_000).toISOString() });
  assert.equal(checkMissedRun({ now: MORNING, runNames: [], activeRun: started(1) }).action, "running");
  assert.equal(checkMissedRun({ now: MORNING, runNames: [], activeRun: started(200) }).action, "alarm");
});

test("a lock left behind by a dead process does not count as running", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alarm-lock-"));
  const lock = path.join(dir, "studio.lock");
  fs.writeFileSync(lock, JSON.stringify({ pid: 2 ** 30, startedAt: new Date().toISOString() }));
  assert.equal(readActiveRun(lock), null);
  fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }));
  assert.equal(readActiveRun(lock).pid, process.pid);
  assert.equal(readActiveRun(path.join(dir, "none")), null);
});

test("uses the Chicago date, not UTC, late in the evening", () => {
  // 23:00 Central on Dec 7 is already Dec 8 in UTC.
  assert.equal(chicagoClock(new Date("2026-12-08T05:00:00Z")).date, "2026-12-07");
});

test("alarm text names the cause and the fix, and escapes HTML", () => {
  const text = buildAlarmText({ date: "2026-12-07", lastDate: lastRunDate(["daily-2026-12-04-x", "daily-2026-12-03-y"]) });
  assert.match(text, /No Shaz video today \(2026-12-07\)/);
  assert.match(text, /Last run: 2026-12-04/);
  assert.match(text, /launchd/);
  assert.match(text, /shaz-studio-daily\.log/);
  assert.match(text, /launchctl list \| grep shaz/);
  assert.doesNotMatch(text, /Antigravity/);
  assert.match(text, /posts live/);
  assert.match(text, /&amp;&amp;/);
});

test("main sends one Telegram message when a run is missing, none when it is there", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alarm-"));
  fs.mkdirSync(path.join(dir, "daily-2026-12-04-x"));
  const sent = [];
  const send = async (m) => { sent.push(m); };
  const quiet = () => {};
  await main({ argv: [], now: MORNING, runsDir: dir, activeRun: null, send, log: quiet });
  assert.equal(sent.length, 1);

  await main({ argv: ["--dry-run"], now: MORNING, runsDir: dir, activeRun: null, send, log: quiet });
  assert.equal(sent.length, 1, "dry run must not send");

  fs.mkdirSync(path.join(dir, "daily-2026-12-07-y"));
  await main({ argv: [], now: MORNING, runsDir: dir, activeRun: null, send, log: quiet });
  assert.equal(sent.length, 1, "no message when today's run exists");
});

test("a missing runs folder fails loudly instead of passing quietly", async () => {
  await assert.rejects(main({ argv: [], now: MORNING, runsDir: "/nonexistent/agent-runs", send: async () => {}, log: () => {} }), /runs folder not found/);
});
