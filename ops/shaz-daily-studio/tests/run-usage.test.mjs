import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  createRunUsageTracker,
  readMediaSourcingUsage,
  updateRunUsage,
  writeRunUsage,
} from "../run-usage.mjs";

test("createRunUsageTracker, readMediaSourcingUsage, and updateRunUsage track real provider calls", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "run-usage-test-"));
  try {
    await fs.writeFile(
      path.join(tmpDir, "media-sources.json"),
      JSON.stringify({ schemaVersion: 1, telemetry: { serperQueries: 4, serperDownloads: 6 } }),
    );

    const tracker = createRunUsageTracker({ runId: "run-1", writerAgent: "agy" });
    tracker.recordNewsMcp(1);
    tracker.recordArticleFetch(1);
    tracker.recordAgentWriter({ calls: 2, attempts: 2 });
    tracker.recordCartesia({ calls: 1, characters: 380 });
    tracker.recordStoryDirector(7);
    tracker.recordSerper(await readMediaSourcingUsage(tmpDir));

    await writeRunUsage(tmpDir, tracker.snapshot());
    await updateRunUsage(tmpDir, (p) => {
      p.telegram.calls += 1;
      p.convex.uploads += 1;
      p.buffer.creates += 2;
    });

    const saved = JSON.parse(await fs.readFile(path.join(tmpDir, "run-usage.json"), "utf8"));
    assert.equal(saved.providers.storyDirector.calls, 7);
    assert.equal(saved.providers.serper.queries, 4);
    assert.equal(saved.providers.serper.downloads, 6);
    assert.equal(saved.providers.telegram.calls, 1);
    assert.equal(saved.providers.convex.uploads, 1);
    assert.equal(saved.providers.buffer.creates, 2);
    assert.equal(saved.totalExternalCalls, 1 + 1 + 2 + 1 + 7 + 4 + 6 + 1 + 1 + 2);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
