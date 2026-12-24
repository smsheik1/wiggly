import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { main } from "../missed-run-alarm.mjs";
import { reportRefusedPosts } from "../refused-posts.mjs";

// Bug class (Dec 24, 2026): Buffer took the YouTube post, refused it minutes later, and the log said it was published.

const NOW = new Date("2026-12-24T18:30:00Z"); // 12:30 Central
const RUN = "daily-2026-12-24-abc";
function setup(postedAt = "2026-12-24T14:27:00Z") {
  const runsDir = fs.mkdtempSync(path.join(os.tmpdir(), "refused-"));
  fs.mkdirSync(path.join(runsDir, RUN));
  fs.mkdirSync(path.join(runsDir, "daily-2026-12-24-unpublished"));
  const channel = (postId) => ({ status: "posted", postId, postedAt });
  fs.writeFileSync(path.join(runsDir, RUN, "publish-state.json"), JSON.stringify({
    title: "Sonic <3", channels: { instagram: channel("ig"), youtube: channel("yt"), tiktok: { status: "failed" } },
  }));
  const sent = [];
  const asked = [];
  return {
    sent, asked,
    args: {
      runsDir, runNames: fs.readdirSync(runsDir), now: NOW, log: () => {},
      send: async (m) => { sent.push(m.text); },
      getStatus: async ({ postIds }) => {
        asked.push(postIds);
        return { posts: postIds.map((id) => (id === "yt" ? { id, status: "error", error: "daily posting limit" } : { id, status: "sent", error: null })) };
      },
    },
  };
}

test("tells Telegram once which channel refused which video, why, and how to fix it", async () => {
  const { sent, asked, args } = setup();
  await reportRefusedPosts(args);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /YouTube<\/b>: Sonic &lt;3/);
  assert.match(sent[0], /daily posting limit/);
  assert.match(sent[0], /publish\.buffer\.com/);
  assert.doesNotMatch(sent[0], /Instagram/);
  await reportRefusedPosts(args);
  assert.equal(sent.length, 1, "the same refusal is not reported twice");
  assert.deepEqual(asked, [["ig", "yt"], ["ig"]]);
});

test("a dry run sends nothing and does not use up the alert; old posts are left alone", async () => {
  const { sent, args } = setup();
  assert.equal((await reportRefusedPosts({ ...args, dryRun: true })).length, 1);
  assert.equal(sent.length, 0);
  await reportRefusedPosts(args);
  assert.equal(sent.length, 1);
  const old = setup("2026-12-20T14:27:00Z");
  await reportRefusedPosts(old.args);
  assert.equal(old.asked.length, 0);
});

test("the alarm job runs this check, and a Buffer failure fails loudly without hiding a missed run", async () => {
  const { sent, args } = setup();
  const run = (extra) => main({ argv: [], activeRun: null, ...args, ...extra });
  await run();
  assert.equal(sent.length, 1);
  const down = async () => { throw new Error("Buffer is down"); };
  await assert.rejects(run({ now: new Date("2026-12-25T18:30:00Z"), getStatus: down }), /Buffer is down/);
  assert.equal(sent.length, 2);
  assert.match(sent[1], /No Shaz video today/);
});

test("the alarm is set for 9:30 and for after YouTube's noon post", () => {
  const plist = fs.readFileSync(new URL("../launchd/com.wiggly.shaz-studio-alarm.plist", import.meta.url), "utf8");
  const times = [...plist.matchAll(/<key>Hour<\/key>\s*<integer>(\d+)<\/integer>\s*<key>Minute<\/key>\s*<integer>(\d+)<\/integer>/g)].map((m) => `${m[1]}:${m[2]}`);
  assert.deepEqual(times, ["9:30", "12:30"]);
});
