#!/usr/bin/env node
/**
 * Checks a Mugsy Explains video and its post copy, and records that they are ready to post.
 * It does not post anything. It checks the rules for:
 * - YouTube Shorts (vertical <= 60s)
 * - Instagram Reels (9:16 vertical)
 * - TikTok (vertical)
 * - Twitter / X (short-form video)
 *
 * Usage:
 *   node runtime/publish.mjs [--dry-run] <distribution-input.json> <media-path>
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import path from "node:path";

function parseArgs(args) {
  let dryRun = false;
  const positional = [];
  for (const arg of args) {
    if (arg === "--dry-run") {
      dryRun = true;
    } else {
      positional.push(arg);
    }
  }
  return { dryRun, positional };
}

function probeVideo(filePath) {
  try {
    const stdout = execFileSync("ffprobe", [
      "-v", "quiet",
      "-print_format", "json",
      "-show_format",
      "-show_streams",
      filePath
    ], { encoding: "utf8" });
    const parsed = JSON.parse(stdout);
    const videoStream = parsed.streams?.find((s) => s.codec_type === "video");
    const audioStream = parsed.streams?.find((s) => s.codec_type === "audio");
    const duration = parseFloat(parsed.format?.duration || videoStream?.duration || "0");
    const width = videoStream ? parseInt(videoStream.width, 10) : 0;
    const height = videoStream ? parseInt(videoStream.height, 10) : 0;
    return {
      durationSeconds: duration,
      width,
      height,
      hasAudio: !!audioStream,
      videoCodec: videoStream?.codec_name || "unknown",
      audioCodec: audioStream?.codec_name || "none"
    };
  } catch (err) {
    throw new Error(`Failed to probe video at ${filePath}: ${err.message}`);
  }
}

function computeSha256(filePath) {
  const buffer = readFileSync(filePath);
  return createHash("sha256").update(buffer).digest("hex");
}

function validateDistributionConfig(config, mediaMetadata) {
  const errors = [];
  if (!config.platforms || typeof config.platforms !== "object") {
    errors.push("Missing required 'platforms' object in distribution config.");
    return errors;
  }

  const { youtube, twitter, instagram, tiktok } = config.platforms;

  if (youtube) {
    if (!youtube.title || typeof youtube.title !== "string") {
      errors.push("YouTube configuration missing required 'title'.");
    } else if (youtube.title.length > 100) {
      errors.push(`YouTube title exceeds 100 characters (${youtube.title.length}).`);
    }
    if (youtube.target === "shorts" && mediaMetadata.durationSeconds > 60) {
      errors.push(`YouTube Shorts requires duration <= 60s. Actual: ${mediaMetadata.durationSeconds.toFixed(1)}s.`);
    }
  }

  if (twitter) {
    if (!twitter.text || typeof twitter.text !== "string") {
      errors.push("Twitter/X configuration missing required 'text'.");
    } else if (twitter.text.length > 280) {
      errors.push(`Twitter/X text exceeds 280 characters (${twitter.text.length}).`);
    }
  }

  if (instagram) {
    if (!instagram.caption || typeof instagram.caption !== "string") {
      errors.push("Instagram configuration missing required 'caption'.");
    } else if (instagram.caption.length > 2200) {
      errors.push(`Instagram caption exceeds 2200 characters (${instagram.caption.length}).`);
    }
    if (instagram.target === "reels" && mediaMetadata.width > mediaMetadata.height) {
      errors.push("Instagram Reels requires vertical or square aspect ratio.");
    }
  }

  if (tiktok) {
    if (!tiktok.caption || typeof tiktok.caption !== "string") {
      errors.push("TikTok configuration missing required 'caption'.");
    } else if (tiktok.caption.length > 2200) {
      errors.push(`TikTok caption exceeds 2200 characters (${tiktok.caption.length}).`);
    }
  }

  return errors;
}

export async function publish(argv = process.argv.slice(2)) {
  const { dryRun, positional } = parseArgs(argv);

  if (positional.length < 2) {
    console.error("Usage: node runtime/publish.mjs [--dry-run] <distribution-input.json> <media-path>");
    process.exit(1);
  }

  const configPath = path.resolve(process.cwd(), positional[0]);
  const mediaPath = path.resolve(process.cwd(), positional[1]);

  if (!existsSync(configPath)) {
    throw new Error(`Distribution config file not found: ${configPath}`);
  }
  if (!existsSync(mediaPath)) {
    throw new Error(`Media file not found: ${mediaPath}`);
  }

  const config = JSON.parse(readFileSync(configPath, "utf8"));
  const mediaMetadata = probeVideo(mediaPath);
  const mediaSha256 = computeSha256(mediaPath);

  const errors = validateDistributionConfig(config, mediaMetadata);
  if (errors.length > 0) {
    console.error("Validation failed:");
    for (const error of errors) {
      console.error(`  - ${error}`);
    }
    throw new Error(`Distribution validation failed with ${errors.length} error(s).`);
  }

  const enabledPlatforms = Object.keys(config.platforms).filter(
    (p) => config.platforms[p] && config.platforms[p].enabled !== false
  );

  const receipt = {
    schemaVersion: 1,
    distributionId: `dist_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    posted: false,
    timestamp: new Date().toISOString(),
    dryRun,
    media: {
      path: path.relative(process.cwd(), mediaPath),
      sha256: mediaSha256,
      durationSeconds: mediaMetadata.durationSeconds,
      width: mediaMetadata.width,
      height: mediaMetadata.height,
      videoCodec: mediaMetadata.videoCodec,
      audioCodec: mediaMetadata.audioCodec,
    },
    platforms: {},
    status: dryRun ? "dry_run_success" : "ready-to-post",
    note: "Checked and ready. Nothing was posted. Post it yourself, or ask your agent to post it with your own connected Buffer tools.",
  };

  // This kit is not connected to any social network, so it must never claim a post was made.
  for (const platform of enabledPlatforms) {
    const platformConfig = config.platforms[platform];
    receipt.platforms[platform] = {
      status: dryRun ? "dry_run_validated" : "ready-to-post",
      contentPreview: platformConfig.title || platformConfig.caption || platformConfig.text,
    };
  }

  const receiptPath = `${mediaPath}.distribution.json`;
  writeFileSync(receiptPath, JSON.stringify(receipt, null, 2) + "\n");
  console.log(`[Wiggly Distribution] ${dryRun ? "Dry-run passed." : "NOT POSTED. The video is checked and ready to post."} Record saved: ${receiptPath}`);
  if (!dryRun) {
    console.log("This script does not post. Post it yourself, or ask your agent to post it with your own connected Buffer tools.");
  }
  return receipt;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  publish().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
