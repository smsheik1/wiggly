#!/usr/bin/env node
// Packs Shaz News together with the puppet runtime it draws with, as one installable ZIP.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { include as includePuppetFile } from "../shaz-puppet-runtime-v1/build-kit.mjs";

const root = path.dirname(fileURLToPath(import.meta.url));
const puppetRoot = path.resolve(root, "../shaz-puppet-runtime-v1");
const { version } = JSON.parse(await readFile(path.join(root, "format.json"), "utf8"));
const kitName = "wiggly-shaz-news-format-kit";
const archive = `${kitName}-${version}.zip`;
const downloads = path.join(root, "downloads");
const output = path.join(downloads, archive);
const timestamp = new Date("2000-01-01T00:00:00Z");
// The website's example videos stay on the website.
const excluded = new Set(["downloads", "kit-entrypoints", "goldens", "goldens.json", "build-kit.mjs", "node_modules"]);
const commands = ["check-script", "speak", "init", "validate", "preview", "render", "inspect", "finalize", "smoke"];
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function listFiles(directory, base = directory) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await listFiles(absolute, base));
    else files.push(path.relative(base, absolute));
  }
  return files.sort();
}

const scratch = await mkdtemp(path.join(tmpdir(), "shaz-news-kit-"));
const staged = path.join(scratch, kitName);
try {
  await mkdir(downloads, { recursive: true });
  await cp(root, path.join(staged, "shaz-news-v1"), {
    recursive: true,
    filter: (source) => !excluded.has(path.relative(root, source).split(path.sep)[0]) && path.basename(source) !== ".DS_Store",
  });
  await cp(puppetRoot, path.join(staged, "shaz-puppet-runtime-v1"), { recursive: true, filter: includePuppetFile });
  await cp(path.join(root, "kit-entrypoints"), staged, { recursive: true });
  await writeFile(path.join(staged, "package.json"), `${JSON.stringify({
    name: kitName,
    private: true,
    version,
    type: "module",
    workspaces: ["shaz-news-v1", "shaz-puppet-runtime-v1"],
    scripts: {
      check: "node verify-entrypoints.mjs && node shaz-news-v1/runner.mjs check",
      ...Object.fromEntries(commands.map((command) => [command, `node shaz-news-v1/runner.mjs ${command}`])),
      test: "npm --workspace wiggly-shaz-news-format-kit-core test",
    },
    engines: { node: ">=20" },
  }, null, 2)}\n`);
  const files = [];
  for (const file of await listFiles(staged)) files.push({ path: file, sha256: digest(await readFile(path.join(staged, file))) });
  const puppet = JSON.parse(await readFile(path.join(puppetRoot, "format.json"), "utf8"));
  await writeFile(path.join(staged, "KIT-MANIFEST.json"), `${JSON.stringify({
    schemaVersion: 1, kit: kitName, formatVersion: version, officialFormat: "shaz-news-v1",
    officialRuntime: `shaz-puppet-runtime-v1 ${puppet.version}`, commands: ["check", ...commands], files,
  }, null, 2)}\n`);
  const packed = await listFiles(staged);
  for (const file of packed) await utimes(path.join(staged, file), timestamp, timestamp);
  await rm(output, { force: true });
  const zip = spawnSync("zip", ["-q", "-X", output, "-@"], { cwd: scratch, input: packed.map((file) => path.join(kitName, file)).join("\n"), encoding: "utf8" });
  if (zip.status !== 0) throw new Error(zip.stderr || "zip failed");
  const bytes = await readFile(output);
  const sha256 = digest(bytes);
  await writeFile(`${output}.sha256`, `${sha256}  ${archive}\n`);
  await writeFile(path.join(downloads, "latest-release.json"), `${JSON.stringify({ kit: kitName, version, archive, sha256 }, null, 2)}\n`);
  console.log(JSON.stringify({ output, megabytes: Math.round(bytes.length / 1e6), files: packed.length, sha256 }, null, 2));
} finally {
  await rm(scratch, { recursive: true, force: true });
}
