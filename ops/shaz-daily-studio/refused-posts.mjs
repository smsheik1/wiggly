// Posts that Buffer accepted and later refused. Buffer answers "created" at once and only finds out minutes (or, for a
// scheduled post, hours) later that a platform said no, so the studio cannot see it. On Dec 24, 2026 the log said
// "Successfully published" to YouTube and nothing had gone up. The alarm job runs this at 9:30 and 12:30.
import fs from "node:fs";
import path from "node:path";

import { escapeTelegramHtml } from "./telegram-approval.mjs";

const LOOK_BACK_MS = 48 * 60 * 60 * 1000;
export const ALERTED_FILE = "refused-alert.json";
const NAMES = { instagram: "Instagram", youtube: "YouTube", tiktok: "TikTok" };

const readJson = (file) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null);

/** Recent posts nobody was told about yet: [{ runDir, title, service, postId }]. */
export function recentPosts({ runsDir, runNames, now = new Date() }) {
  const posts = [];
  for (const name of runNames) {
    const runDir = path.join(runsDir, name);
    const state = readJson(path.join(runDir, "publish-state.json"));
    if (!state) continue;
    const alerted = new Set(readJson(path.join(runDir, ALERTED_FILE))?.postIds ?? []);
    for (const [service, entry] of Object.entries(state.channels ?? {})) {
      const age = now.getTime() - Date.parse(entry?.postedAt);
      if (entry?.status === "posted" && entry.postId && age < LOOK_BACK_MS && !alerted.has(entry.postId)) {
        posts.push({ runDir, title: state.title, service, postId: entry.postId });
      }
    }
  }
  return posts;
}

export function buildRefusedText(refused) {
  const e = escapeTelegramHtml;
  return [
    "🚨 <b>A Shaz short did not go up</b>",
    ...refused.map((p) => `• <b>${e(NAMES[p.service] ?? p.service)}</b>: ${e(p.title)}\n  Buffer says: ${e(p.error || "no reason given")}`),
    "",
    "<b>Fix:</b>",
    "1. Open https://publish.buffer.com and click the channel named above.",
    "2. Find the failed post and click <b>Retry</b>.",
    "3. If it says the daily limit is reached, wait until 24 hours after the last post there.",
  ].join("\n");
}

/** Asks Buffer about recent posts and sends one message for the refused ones. Each refusal is reported once. */
export async function reportRefusedPosts({ runsDir, runNames, now = new Date(), getStatus, send, dryRun = false, log = console.log }) {
  const posts = recentPosts({ runsDir, runNames, now });
  if (!posts.length) return [];
  const { posts: statuses } = await getStatus({ postIds: posts.map((p) => p.postId) });
  const byId = new Map(statuses.map((s) => [s.id, s]));
  const refused = posts.filter((p) => byId.get(p.postId)?.status === "error").map((p) => ({ ...p, error: byId.get(p.postId).error }));
  if (!refused.length) return [];
  const text = buildRefusedText(refused);
  if (dryRun) {
    log(`[refused-posts] would send:\n${text}`);
    return refused;
  }
  await send({ text });
  for (const { runDir, postId } of refused) {
    const file = path.join(runDir, ALERTED_FILE);
    fs.writeFileSync(file, `${JSON.stringify({ postIds: [...(readJson(file)?.postIds ?? []), postId] }, null, 2)}\n`);
  }
  log(`[refused-posts] told Telegram about ${refused.length} refused post(s)`);
  return refused;
}
