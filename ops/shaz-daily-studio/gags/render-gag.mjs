// Turns a checked gag sheet into pictures: a contact sheet to look at, or the finished video with captions and the voice.
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { renderSubtitlePhrase } from "../../../v3/public/format-repositories/shaz-puppet-runtime-v1/runtime/captions.mjs";
import { captionWords, storyCaptionCues, storyMuxArgs } from "../../../v3/public/format-repositories/shaz-puppet-runtime-v1/runtime/render-story.mjs";
import sharp from "../../../v3/public/format-repositories/shaz-puppet-runtime-v1/runtime/sharp.mjs";
import { FPS } from "../../../v3/public/format-repositories/shaz-puppet-runtime-v1/runtime/story-plan.mjs";
import { getDefaultStudioHome } from "../content-ledger.mjs";
import { H, W, drawFrame, drawStrokes, posesIn } from "./contract.mjs";
import { loadPoses } from "./shaz-poses.mjs";

const run = promisify(execFile);
const CAPTION_TOP = 70;
export const poseCacheDir = (env = process.env) => path.join(getDefaultStudioHome(env), "gag-poses");
const readJson = (f) => JSON.parse(fs.readFileSync(f, "utf8"));
const spread = async (items, n, fn) => { const todo = [...items.entries()]; await Promise.all(Array.from({ length: n }, async () => { while (todo.length) { const [i, v] = todo.shift(); await fn(v, i); } })); };

/** Contact sheet: the given frames side by side, each marked with its frame number. */
export async function renderSheet({ gag, frames, out, width = 370, columns = 5, crop = null, env = process.env }) {
  const poses = await loadPoses(posesIn(gag), { cacheDir: poseCacheDir(env) });
  const box = crop ?? { left: 0, top: 0, width: W, height: H }, height = Math.round(width * box.height / box.width), tiles = [];
  await spread(frames, 6, async (f, i) => {
    const full = await sharp(Buffer.from(drawFrame(gag, f, poses))).png({ compressionLevel: 1 }).toBuffer();
    const tag = Buffer.from(`<svg width="${width}" height="34"><rect width="92" height="34" fill="#000"/><text x="8" y="25" font-size="24" fill="#fff" font-family="Menlo">${f}</text></svg>`);
    tiles[i] = { input: await sharp(await sharp(full).extract(box).resize(width, height).png().toBuffer()).composite([{ input: tag, left: 0, top: height - 34 }]).png().toBuffer(), left: (i % columns) * (width + 6), top: Math.floor(i / columns) * (height + 6) };
  });
  await sharp({ create: { width: columns * (width + 6), height: Math.ceil(frames.length / columns) * (height + 6), channels: 3, background: "#888" } }).composite(tiles).png().toFile(out);
  return out;
}

/** Every drawing made for this gag, big and on its own, so crooked lines and gaps are easy to see. */
export async function renderDrawings({ gag, out, cell = 620, columns = 3 }) {
  const names = Object.keys(gag.drawings), tiles = [];
  if (!names.length) return null;
  await spread(names, 4, async (name, i) => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1800" height="1800" viewBox="-1800 -1800 3600 3600"><rect x="-1800" y="-1800" width="3600" height="3600" fill="#f4e9ff"/>${drawStrokes(gag.drawings[name], gag.drawings)}</svg>`;
    const flat = await sharp(Buffer.from(svg), { density: 144 }).png().toBuffer();
    const cut = await sharp(flat).trim({ background: "#f4e9ff", threshold: 4 }).png().toBuffer().catch(() => flat);
    const picture = await sharp(cut).resize(cell - 40, cell - 80, { fit: "contain", background: "#f4e9ff" }).png().toBuffer();
    const label = Buffer.from(`<svg width="${cell}" height="${cell}"><rect width="${cell}" height="${cell}" fill="#f4e9ff"/><text x="12" y="${cell - 14}" font-size="28" font-family="Menlo">${name.replace(/[<>&]/g, "")}</text></svg>`);
    tiles[i] = { input: await sharp(label).composite([{ input: picture, left: 20, top: 16 }]).png().toBuffer(), left: (i % columns) * (cell + 6), top: Math.floor(i / columns) * (cell + 6) };
  });
  const n = Math.min(columns, names.length);
  await sharp({ create: { width: n * (cell + 6), height: Math.ceil(names.length / columns) * (cell + 6), channels: 3, background: "#888" } }).composite(tiles).png().toFile(out);
  return out;
}

/** The frames worth looking at: the start of every change, thinned out evenly to `limit`, always with the first and last of each shot. */
export function framesToShow(gag, limit = 20) {
  const must = new Set(gag.shots.flatMap((s) => [s.from, s.to - 1])), all = [...new Set([...must, ...gag.shots.flatMap((s) => s.layers.flatMap((l) => l.keys.map(([f]) => f)))])].sort((a, b) => a - b);
  const extra = all.filter((f) => !must.has(f)), room = Math.max(0, limit - must.size), keep = new Set(Array.from({ length: Math.min(room, extra.length) }, (_, i) => extra[Math.floor(i * extra.length / Math.min(room, extra.length))]));
  return all.filter((f) => must.has(f) || keep.has(f));
}

/** Lays the gag over a finished story video. The sound is the plain voice, copied from the run, never mixed with anything. */
export async function renderGagVideo({ gag, runDirectory, base = path.join(runDirectory, "final-vertical.mp4"), out, env = process.env }) {
  const scriptFile = path.join(runDirectory, "script.json"), transcript = readJson(path.join(runDirectory, "transcript.json"));
  const cues = storyCaptionCues(captionWords({ transcript, script: fs.existsSync(scriptFile) ? readJson(scriptFile) : null }));
  const poses = await loadPoses(posesIn(gag), { cacheDir: poseCacheDir(env) }), captions = new Map();
  const dir = fs.mkdtempSync(path.join(path.dirname(out), ".gag-frames-")), silent = path.join(dir, "silent.mp4");
  try {
    await spread(Array.from({ length: gag.to - gag.from }, (_, i) => gag.from + i), 6, async (f) => {
      let picture = await sharp(Buffer.from(drawFrame(gag, f, poses))).png({ compressionLevel: 1 }).toBuffer();
      const ms = (f / FPS) * 1000, cue = cues.find((q) => ms >= q.startMs && ms < q.endMs);
      if (cue) {
        const active = cue.words.findLastIndex((w) => ms >= w.startMs), key = `${cues.indexOf(cue)}:${active}`;
        if (!captions.has(key)) captions.set(key, renderSubtitlePhrase({ phraseWords: cue.words, activeWordIndex: active }));
        picture = await sharp(picture).composite([{ input: await captions.get(key), left: 0, top: CAPTION_TOP }]).png({ compressionLevel: 1 }).toBuffer();
      }
      await sharp(picture).removeAlpha().png({ compressionLevel: 1 }).toFile(path.join(dir, `${String(f - gag.from).padStart(4, "0")}.png`));
    });
    // yuva420p on purpose: with plain yuv420p the overlay rounds every color down by one, which turned white slightly green.
    await run("ffmpeg", ["-v", "error", "-y", "-i", base, "-framerate", String(FPS), "-i", path.join(dir, "%04d.png"), "-filter_complex",
      `[1:v]scale=out_color_matrix=bt709:out_range=tv,format=yuva420p,setpts=PTS+${gag.from}/${FPS}/TB[g];[0:v][g]overlay=eof_action=pass:format=yuv420:enable='between(n,${gag.from},${gag.to - 1})'[v]`,
      "-map", "[v]", "-an", "-c:v", "libx264", "-preset", "fast", "-crf", "18", "-pix_fmt", "yuv420p", silent]);
    const voicePath = path.join(runDirectory, "user-audio.wav");
    const { stdout } = await run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", voicePath]);
    await run("ffmpeg", storyMuxArgs({ silentPath: silent, voicePath, seconds: Number(stdout), outputPath: out }));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  return out;
}
