import assert from "node:assert/strict";
import test from "node:test";

import { publishVideoToAllChannels, youtubePostsPerDay } from "../buffer-publisher.mjs";
import { extraVideoSlot, youtubeSlot } from "../youtube-slot.mjs";

// Bug class (Dec 15, 17 and 24, 2026): Buffer refused the YouTube post because it came a few minutes less than 24 hours
// after the day before.

const iso = (d) => d?.toISOString() ?? null;

test("a morning run waits for noon Central, in winter and in summer time", () => {
  assert.equal(iso(youtubeSlot({ now: new Date("2026-12-25T14:20:31Z"), lastPostAt: "2026-12-24T18:00:20Z" })), "2026-12-25T18:01:20.000Z");
  assert.equal(iso(youtubeSlot({ now: new Date("2026-12-25T14:20:31Z"), lastPostAt: "2026-12-24T17:54:25Z" })), "2026-12-25T18:00:00.000Z");
  assert.equal(iso(youtubeSlot({ now: new Date("2026-07-01T13:20:00Z") })), "2026-07-01T17:00:00.000Z");
});

test("never closer than 24 hours to the last post, even after noon", () => {
  assert.equal(iso(youtubeSlot({ now: new Date("2026-12-25T19:00:00Z"), lastPostAt: "2026-12-24T22:00:00Z" })), "2026-12-25T22:01:00.000Z");
});

test("posts now when noon has passed and the last post is old enough", () => {
  assert.equal(youtubeSlot({ now: new Date("2026-12-25T19:00:00Z"), lastPostAt: "2026-12-23T18:00:00Z" }), null);
  assert.equal(youtubeSlot({ now: new Date("2026-12-25T19:00:00Z") }), null);
});

function fakeBuffer(lastPosts, limit = 1) {
  const created = {};
  const fetchFn = async (_url, init) => {
    const { query, variables } = JSON.parse(init.body);
    const reply = (data) => new Response(JSON.stringify({ data }), { headers: { "content-type": "application/json" } });
    if (query.includes("GetChannels")) {
      return reply({ channels: ["instagram", "youtube", "tiktok"].map((service) => ({ id: service, name: service, service, isDisconnected: false })) });
    }
    if (query.includes("DailyLimit")) return reply({ dailyPostingLimits: [{ channelId: "youtube", limit }] });
    if (query.includes("LastPosts")) {
      assert.deepEqual(variables.input.filter.channelIds, ["youtube"]);
      return reply({ posts: { edges: lastPosts.map((node) => ({ node })) } });
    }
    if (query.includes("CreatePost")) {
      created[variables.input.channelId] = variables.input;
      return reply({ createPost: { __typename: "PostActionSuccess", post: { id: `p-${variables.input.channelId}`, status: "sending" } } });
    }
    return reply({ account: { id: "a", organizations: [{ id: "org", name: "Shaz" }] } });
  };
  return { created, fetchFn };
}
const publish = (fetchFn, extra) => publishVideoToAllChannels({
  videoUrl: "https://cdn.example.com/clip.mp4", title: "Sonic", caption: "Hi.", apiKey: "k", fetchFn,
  nowFn: () => new Date("2026-12-25T14:20:00Z"), ...extra,
});

test("only YouTube is held for its slot; a refused post does not count as the last one", async () => {
  const { created, fetchFn } = fakeBuffer([
    { status: "sent", sentAt: "2026-12-24T17:54:25Z", dueAt: null },
    { status: "error", sentAt: null, dueAt: "2026-12-25T14:00:00Z" },
  ]);
  const res = await publish(fetchFn, { spaceOutYouTube: true });
  assert.equal(created.youtube.mode, "customScheduled");
  assert.equal(created.youtube.dueAt, "2026-12-25T18:00:00.000Z");
  assert.equal(res.channelStates.youtube.dueAt, "2026-12-25T18:00:00.000Z");
  for (const service of ["instagram", "tiktok"]) {
    assert.equal(created[service].mode, "shareNow");
    assert.equal("dueAt" in created[service], false);
  }
});

test("a post already waiting in Buffer counts as the last one", async () => {
  const { created, fetchFn } = fakeBuffer([{ status: "scheduled", sentAt: null, dueAt: "2026-12-25T18:00:00Z" }]);
  await publish(fetchFn, { spaceOutYouTube: true });
  assert.equal(created.youtube.dueAt, "2026-12-26T18:01:00.000Z");
});

test("the day's other videos wait for 1 PM and 6 PM Central, and stay three hours apart after a late run", () => {
  const morning = new Date("2026-12-25T14:20:31Z");
  assert.deepEqual([0, 1].map((i) => iso(extraVideoSlot(i, morning))), ["2026-12-25T19:00:00.000Z", "2026-12-26T00:00:00.000Z"]);
  const evening = new Date("2026-12-25T23:00:00Z");
  assert.deepEqual([0, 1].map((i) => iso(extraVideoSlot(i, evening))), ["2026-12-26T02:00:00.000Z", "2026-12-26T05:00:00.000Z"]);
});

test("an extra video is scheduled on Instagram and TikTok, never sent to YouTube, and posts now once its time has passed", async () => {
  const run = async (postAt) => {
    const { created, fetchFn } = fakeBuffer([]);
    const res = await publishVideoToAllChannels({
      videoUrl: "https://example.com/v.mp4", title: "Extra", caption: "Words.", spaceOutYouTube: true, apiKey: "test-key", fetchFn,
      nowFn: () => new Date("2026-12-25T14:20:31Z"),
      checkpoint: { postAt, channels: { youtube: { service: "youtube", status: "skipped" } } },
    });
    assert.equal(res.success, true);
    assert.equal(created.youtube, undefined);
    assert.equal(res.channelStates.youtube.status, "skipped");
    return [created.instagram, created.tiktok];
  };
  for (const post of await run("2026-12-25T19:00:00.000Z")) {
    assert.equal(post.mode, "customScheduled");
    assert.equal(post.dueAt, "2026-12-25T19:00:00.000Z");
  }
  for (const post of await run("2026-12-25T13:00:00.000Z")) {
    assert.equal(post.mode, "shareNow");
    assert.equal(post.dueAt, undefined);
  }
});

test("with three YouTube posts a day, the third latest post is the one to stay clear of", async () => {
  const sent = ["2026-12-24T18:00:30Z", "2026-12-24T19:00:30Z", "2026-12-25T00:00:30Z"].map((sentAt) => ({ status: "sent", sentAt }));
  const { created, fetchFn } = fakeBuffer(sent, 3);
  assert.equal(await youtubePostsPerDay({ apiKey: "k", fetchFn }), 3);
  await publish(fetchFn, { spaceOutYouTube: true });
  assert.equal(created.youtube.dueAt, "2026-12-25T18:01:30.000Z");

  // The second video of the day, once the noon one is waiting in Buffer.
  const next = fakeBuffer([...sent, { status: "scheduled", dueAt: "2026-12-25T18:01:30Z" }], 3);
  await publish(next.fetchFn, { spaceOutYouTube: true, checkpoint: { postAt: "2026-12-25T19:00:00.000Z", channels: {} } });
  assert.equal(next.created.youtube.dueAt, "2026-12-25T19:01:30.000Z");
  assert.equal(next.created.tiktok.dueAt, "2026-12-25T19:00:00.000Z");
});
