// Guardrail: every v3 dependency must be recorded in the ROOT lock file too.
// Bug class: stripe was added to v3/package.json + v3/package-lock.json only,
// so the root `npm ci` in CI failed with "Missing: stripe@... from lock file".
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

const v3Dir = path.resolve(import.meta.dirname, "..");
const read = (file: string) => JSON.parse(readFileSync(file, "utf8"));
const pkg = read(path.join(v3Dir, "package.json"));
const rootLock = read(path.join(v3Dir, "..", "package-lock.json"));

const sections = ["dependencies", "devDependencies", "optionalDependencies"] as const;
const workspace = rootLock.packages?.v3;
assert.ok(workspace, "root package-lock.json has no v3 workspace entry");

const problems: string[] = [];
for (const section of sections) {
  for (const [name, spec] of Object.entries<string>(pkg[section] ?? {})) {
    if (workspace[section]?.[name] !== spec) {
      problems.push(`${name}: root lock lists ${section} "${workspace[section]?.[name]}", v3/package.json says "${spec}"`);
      continue;
    }
    const installed = rootLock.packages[`v3/node_modules/${name}`] ?? rootLock.packages[`node_modules/${name}`];
    if (!installed && section !== "optionalDependencies") problems.push(`${name}: missing from root package-lock.json`);
  }
}

assert.deepEqual(problems, [], `Lock files are out of sync. Run \`npm install\` at the repo root and in v3, then commit both lock files:\n${problems.join("\n")}`);
console.log("lockfile-sync: root lock file covers every v3 dependency");
