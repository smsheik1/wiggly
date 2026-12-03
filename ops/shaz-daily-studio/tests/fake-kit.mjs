// Test stand-in for the kit runner steps the daily studio calls:
// init (voice + transcript), validate (frame count), render-story (layout B video + report).
import fsSync from "node:fs";
import path from "node:path";

export const FAKE_STORY_VIDEO_BYTES = Buffer.from("mp4");

export function fakeKitStep(runDir, sub, { transcript, reportStatus = "pass" } = {}) {
  if (!runDir) return;
  fsSync.mkdirSync(runDir, { recursive: true });
  if (sub === "init") {
    const transcriptPath = path.join(runDir, "transcript.json");
    if (transcript || !fsSync.existsSync(transcriptPath)) {
      fsSync.writeFileSync(
        transcriptPath,
        JSON.stringify(transcript ?? { words: [{ text: "Hi", startMs: 0, endMs: 300 }] }),
      );
    }
  }
  if (sub === "validate") {
    fsSync.writeFileSync(path.join(runDir, "validation-receipt.json"), JSON.stringify({ totalFrames: 720 }));
  }
  if (sub === "render-story") {
    fsSync.writeFileSync(path.join(runDir, "story.mp4"), FAKE_STORY_VIDEO_BYTES);
    fsSync.writeFileSync(path.join(runDir, "story-render-report.json"), JSON.stringify({ schemaVersion: 1, status: reportStatus }));
  }
}

export const fakePlanStory = async () => ({ plan: { shots: [] }, attempts: [{ ok: true }] });
