// The room behind Shaz changes every video, so the feed never looks like the same video twice (2026-12-23).
//
// The art lives on this Mac, not in the public repo: ~/.wiggly/shaz-daily-studio/rooms/<id>.png plus rooms.json,
// a list of { id, about, months? }. To add a room: drop in a 1080x1060 picture and add one line to rooms.json.
import fs from "node:fs/promises";
import path from "node:path";
import { getDefaultLedgerPath, getDefaultStudioHome } from "./content-ledger.mjs";
import { getDefaultPostStatsPath } from "./post-stats.mjs";

/** The writer picks the best fit from this many rooms: the ones unseen for longest. */
export const ROOM_CHOICES = 8;

export function getRoomsDir(env = process.env) {
  return path.join(getDefaultStudioHome(env), "rooms");
}

/** Rooms in season, longest unseen first. Never-used rooms come first (seasonal ones before the rest). */
export function longestUnseen(rooms, lastUsed, now = new Date()) {
  const inSeason = rooms.filter((room) => !room.months || room.months.includes(now.getMonth() + 1));
  const day = Math.floor(now / 86_400_000);
  const turned = inSeason.map((_room, i) => inSeason[(i + day * ROOM_CHOICES) % inSeason.length]);
  return turned.sort((a, b) => (lastUsed.get(a.id) ?? 0) - (lastUsed.get(b.id) ?? 0) || Boolean(b.months) - Boolean(a.months));
}

/** When each room was last seen in a published video. The run folder fills in what the stats don't have yet. */
async function readLastUsed({ statsPath, ledgerPath, runDirectoryOf }) {
  const read = async (file) => JSON.parse(await fs.readFile(file, "utf8").catch((err) => {
    if (err.code === "ENOENT") return "{}";
    throw err;
  }));
  const [stats, ledger] = await Promise.all([read(statsPath), read(ledgerPath)]);
  const seen = (stats.videos || []).map((v) => ({ room: v.room, at: v.publishedAt }));
  for (const { published } of ledger.entries || []) {
    if (!published?.runId || !published.at) continue;
    seen.push({ room: (await read(path.join(runDirectoryOf(published.runId), "script.json"))).roomId, at: published.at });
  }
  const lastUsed = new Map();
  for (const { room, at } of seen) if (room) lastUsed.set(room, Math.max(lastUsed.get(room) ?? 0, Date.parse(at)));
  return lastUsed;
}

/** Today's rooms to choose from, best first. Never stops a video: any problem is said out loud and returns []. */
export async function roomChoices({ env = process.env, now = new Date(), ledgerPath = getDefaultLedgerPath(env), runDirectoryOf, warn = console.warn } = {}) {
  const dir = getRoomsDir(env);
  try {
    const rooms = JSON.parse(await fs.readFile(path.join(dir, "rooms.json"), "utf8"));
    const lastUsed = await readLastUsed({ statsPath: getDefaultPostStatsPath(env), ledgerPath, runDirectoryOf });
    const choices = [];
    for (const room of longestUnseen(rooms, lastUsed, now)) {
      const file = path.join(dir, `${room.id}.png`);
      if (await fs.access(file).then(() => true, () => false)) choices.push({ ...room, file });
      else warn(`  ⚠️ ROOMS: ${file} is missing, so that room is skipped.`);
      if (choices.length === ROOM_CHOICES) break;
    }
    if (!choices.length) throw new Error("no rooms to choose from");
    return choices;
  } catch (err) {
    warn(`  ⚠️ ROOMS: could not pick a new room (${err.message}). This video uses the usual living room.`);
    return [];
  }
}
