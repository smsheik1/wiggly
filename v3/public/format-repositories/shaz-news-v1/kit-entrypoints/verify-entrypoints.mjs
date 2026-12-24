#!/usr/bin/env node
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = (file) => readFile(new URL(file, import.meta.url), "utf8");
const [manifest, packageJson, format] = (await Promise.all(["./KIT-MANIFEST.json", "./package.json", "./shaz-news-v1/format.json"].map(read))).map((text) => JSON.parse(text));
const [agents, claude, cursor] = await Promise.all(["./AGENTS.md", "./CLAUDE.md", "./.cursor/rules/wiggly-format.mdc"].map(read));

assert.equal(manifest.formatVersion, packageJson.version);
assert.equal(manifest.formatVersion, format.version);
assert.match(agents, /shaz-news-v1\/SKILL\.md/);
for (const adapter of [claude, cursor]) {
  assert.match(adapter, /AGENTS\.md/);
  assert.ok(adapter.length < 400, "agent adapters stay thin");
}
console.log(`entrypoints passed for Shaz News ${manifest.formatVersion}`);
