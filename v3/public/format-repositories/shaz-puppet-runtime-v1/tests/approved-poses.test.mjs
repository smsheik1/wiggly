import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  deriveMultiShotPlan,
  resolvePuppetPoseId,
  validateMultiShotPlan,
} from "../runtime/multi-shot-timeline.mjs";
import {
  getApprovedPerformancePoses,
  isPoseApprovedForPerformance,
  loadPerformanceApprovalsSync,
} from "../runtime/pose-approvals.mjs";

const KIT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UNAPPROVED_POSES = ["key-point", "chin-stroke-swagger"];
const EXPECTED_APPROVED = [
  "neutral-listening",
  "present",
  "think",
  "aha",
  "point",
  "confident",
  "shrug",
  "excited-celebration",
  "point-at-screen",
];

test("performance-approvals.json exposes approved poses (including Q1 approved poses) and binds SHA-256 hashes", () => {
  const manifest = loadPerformanceApprovalsSync({ root: KIT_ROOT });
  assert.deepEqual(manifest.approvedPoseIds, EXPECTED_APPROVED);
  assert.deepEqual(getApprovedPerformancePoses({ root: KIT_ROOT }), EXPECTED_APPROVED);

  for (const id of EXPECTED_APPROVED) {
    assert.equal(isPoseApprovedForPerformance(id), true, `expected ${id} approved`);
  }
  for (const id of UNAPPROVED_POSES) {
    assert.equal(isPoseApprovedForPerformance(id), false, `expected ${id} NOT approved`);
  }
});

test("loadPerformanceApprovalsSync throws loudly when an approved pose recipe checksum mismatches", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "shaz-pose-approvals-"));
  try {
    const index = JSON.parse(await fs.readFile(path.join(KIT_ROOT, "poses", "index.json"), "utf8"));
    const approvals = JSON.parse(await fs.readFile(path.join(KIT_ROOT, "poses", "performance-approvals.json"), "utf8"));
    approvals.poses[0].recipeSha256 = "0".repeat(64);

    const tmpIndexPath = path.join(tmpDir, "index.json");
    const tmpApprovalsPath = path.join(tmpDir, "performance-approvals.json");
    await fs.writeFile(tmpIndexPath, JSON.stringify(index, null, 2));
    await fs.writeFile(tmpApprovalsPath, JSON.stringify(approvals, null, 2));

    assert.throws(
      () => loadPerformanceApprovalsSync({ approvalsPath: tmpApprovalsPath, indexPath: tmpIndexPath }),
      /recipeSha256 mismatch/i,
    );
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("resolvePuppetPoseId removes silent pose swaps and validateMultiShotPlan enforces approval unless explicitly opted in", async () => {
  assert.equal(resolvePuppetPoseId("facepalm"), "facepalm");
  assert.equal(resolvePuppetPoseId("arms-crossed"), "arms-crossed");
  assert.equal(resolvePuppetPoseId("phone-use-sequence"), "phone-use-sequence");
  assert.equal(resolvePuppetPoseId("chin-stroke"), "chin-stroke");

  const assets = JSON.parse(await fs.readFile(path.join(KIT_ROOT, "assets.json"), "utf8"));
  const poseIndex = JSON.parse(await fs.readFile(path.join(KIT_ROOT, "poses", "index.json"), "utf8"));
  const poseRegistry = { byId: new Map(poseIndex.poses.map((p) => [p.id, p])) };
  const basePlan = {
    schemaVersion: "shaz-multi-shot-v1",
    title: "Approval check",
    audioFile: "user-audio.wav",
    totalDurationFrames: 48,
    shots: [
      {
        id: "shot-01",
        shotType: "talk-to-camera",
        poseId: "chin-stroke-swagger",
        startFrame: 0,
        endFrameExclusive: 48,
        backgroundId: "sisters-room",
      },
    ],
  };

  assert.throws(
    () => validateMultiShotPlan(basePlan, { audioDurationSeconds: 2.0, defaultBackgroundId: "sisters-room", assets, poseRegistry }),
    /not approved/i,
  );

  const optedIn = validateMultiShotPlan(basePlan, {
    audioDurationSeconds: 2.0,
    defaultBackgroundId: "sisters-room",
    assets,
    poseRegistry,
    allowUnapprovedPoses: true,
  });
  assert.equal(optedIn.shots[0].poseId, "chin-stroke-swagger");
});
