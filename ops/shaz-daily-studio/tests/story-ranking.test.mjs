// Guardrails for the story ranking (2026-12-23): Claude answers small questions, arithmetic decides the order.
import assert from "node:assert/strict";
import test from "node:test";
import { AgentOutputError, AgentUnavailableError } from "../../../v3/lib/agent-bridge.ts";
import { buildRatingPrompt, rateStories, shortlist, storyScore } from "../story-ranking.mjs";
import { rankCorrelation } from "../tools/check-ranking.mjs";

const story = (eventId, area = "games") => ({ eventId, title: `Story ${eventId}`, snippet: "", area, newsrooms: 3 });
const rated = (eventId, area, gaming, known, wild) => {
  const ratings = { gaming, known, wild, mine: 0, fight: 3 };
  return { ...story(eventId, area), ratings, score: storyScore(ratings) };
};

test("gaming counts double, then known and wild; a fight adds nothing until the views say so", () => {
  assert.equal(storyScore({ gaming: 3, known: 2, wild: 1, mine: 3, fight: 3 }), 9);
  assert.equal(storyScore({ gaming: 0, known: 3, wild: 3, mine: 0, fight: 0 }), 6);
});

test("the shortlist drops names nobody knows, leads with the score, and always gives other areas a look", () => {
  const games = Array.from({ length: 20 }, (_, i) => rated(`g${i}`, "games", 3, 2, 1));
  const list = shortlist([rated("kpop", "entertainment", 0, 0, 3), rated("kanye", "entertainment", 0, 3, 2), ...games, rated("disc", "games", 3, 3, 3)]);
  assert.equal(list[0].eventId, "disc");
  assert.equal(list.at(-1).eventId, "kanye");
  assert.equal(list.length, 15);
});

test("skipped or broken rows are asked for once more; too many missing stops loudly", async () => {
  const stories = ["a", "b", "c"].map((id) => story(id));
  const prompts = [];
  const result = await rateStories({
    stories,
    askAgentFn: async (prompt) => {
      prompts.push(prompt);
      return prompts.length === 1 ? { rows: [[1, 3, 3, 1, 0, 0], [2, 9, 0, 0, 0, 0], [7, 1, 1, 1, 1, 1]] } : { rows: [[1, 0, 1, 0, 0, 0], [2, 1, 1, 1, 1, 1]] };
    },
  });
  assert.deepEqual(result.map((s) => [s.eventId, s.score]), [["a", 10], ["b", 1], ["c", 4]]);
  assert.doesNotMatch(prompts[1], /Story a/, "only the missing stories are rated again");
  await assert.rejects(rateStories({ stories, askAgentFn: async () => ({ rows: [] }) }), AgentOutputError);
  await assert.rejects(rateStories({ stories, askAgentFn: async () => { throw new AgentUnavailableError("down"); } }), AgentUnavailableError);
});

test("the rating prompt never shows views, so the check stays blind", () => {
  assert.doesNotMatch(buildRatingPrompt([{ ...story("a"), views: 98765 }]), /98765/);
  assert.equal(rankCorrelation([1, 2, 3], [10, 20, 30]), 1);
  assert.equal(rankCorrelation([1, 2, 3], [3, 2, 1]), -1);
});
