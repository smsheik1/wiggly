import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { assertStudioInstalled, bundledStudiosRoot } from "../features/mcp/draft-worker";

// Guardrail: the my-pixar-story studio must ship inside the repo at studios/.
// CI once ran for weeks with 16 MCP tests failing on ERR_MODULE_NOT_FOUND because
// studios/ was never committed. A missing studio must fail here with a clear message.

test("the my-pixar-story studio is committed and installed inside the release", () => {
  const studio = assertStudioInstalled("my-pixar-story", bundledStudiosRoot());
  assert.equal(studio.directory, path.join(bundledStudiosRoot(), "my-pixar-story-v2"));
});

test("a missing studio folder fails with the files and the fix", () => {
  const empty = mkdtempSync(path.join(tmpdir(), "wiggly-no-studio-"));
  assert.throws(
    () => assertStudioInstalled("my-pixar-story", empty),
    (error: Error) =>
      /Missing studio files: scripts\/run-customer\.mjs, graph\/graph\.mjs/.test(error.message) &&
      /git checkout -- studios\//.test(error.message) &&
      /npm ci --prefix/.test(error.message),
  );
});

test("a studio without installed packages fails with the npm ci fix", () => {
  const root = mkdtempSync(path.join(tmpdir(), "wiggly-bare-studio-"));
  const studio = path.join(root, "my-pixar-story-v2");
  for (const file of ["scripts/run-customer.mjs", "graph/graph.mjs", "package-lock.json"]) {
    mkdirSync(path.dirname(path.join(studio, file)), { recursive: true });
    writeFileSync(path.join(studio, file), "");
  }
  assert.throws(() => assertStudioInstalled("my-pixar-story", root), /has no installed packages[\s\S]*npm ci --prefix/);
});
