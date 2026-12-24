# Wiggly Distribution Standard

This standard establishes the official contract for **preparing and posting videos to social media** across all Wiggly format repositories.

> **The packaged script does not post.** `runtime/publish.mjs` checks the video and the copy, then records `ready-to-post`. It makes no network call, with or without `BUFFER_API_KEY`. Posting happens only when the user's agent uses the user's own connected Buffer MCP tools, or when the user posts by hand. A kit must never say a video was posted unless the social publisher returned that result.

---

## 1. Motivation: Closing the Creative Loop

Until now, generative video pipelines stopped after rendering:
> *"Here is your MP4 file. Download it, open three different apps, re-type your captions, and manually upload."*

This turns the creator into a manual file-transfer bridge. 

The Wiggly Distribution Standard adds a checked, honest last step after the render:
1. **Produce:** The agent scripts, mixes audio, and renders 1080×1920 vertical video (`runtime/render.mjs`).
2. **Inspect:** The agent verifies duration, aspect ratio, audio mix, and visual framing.
3. **Approve (Human-in-the-Loop):** The creator watches the preview in chat and provides the "green light."
4. **Prepare:** The agent authors platform-adapted copy for YouTube Shorts, Instagram Reels, TikTok, and X, and `runtime/publish.mjs` checks it.
5. **Post:** The agent posts with the user's own connected Buffer MCP tools, or the user posts by hand.
6. **Record Provenance:** `outputs/<media>.distribution.json` says `ready-to-post` until a real publisher returns post IDs and URLs. Only those returned results may be recorded.

---

## 2. The 6-Stage Pipeline Contract

Every distributable video format repository implements a standard 6-stage pipeline in `pipeline.json`:

```json
{
  "stages": [
    { "id": "check-and-smoke", "output": "Verify local tools and run baseline proofs." },
    { "id": "choose-concept", "output": "Select characters, topic, and format.", "approvalRequired": true },
    { "id": "supply-assets", "output": "Provide gameplay, character audio, and background music." },
    { "id": "prepare-captions", "output": "Author word-timed synchronized subtitles." },
    { "id": "render-and-inspect", "output": "Render official MP4 and inspect contact sheet.", "approvalRequired": true },
    {
      "id": "distribute-episode",
      "output": "Author platform-tailored copy for YouTube Shorts, Instagram Reels, TikTok, and X, present for review, and check it with runtime/publish.mjs, which records ready-to-post in outputs/episode.distribution.json. The script does not post; post by hand or with the user's own connected Buffer tools.",
      "approvalRequired": true
    }
  ]
}
```

### The Non-Negotiable Rule: Explicit Human Approval Gate
* `distribute-episode` **must** declare `"approvalRequired": true`.
* An AI agent must **never** post to public social channels without presenting the rendered video preview and drafted platform copy for explicit user confirmation.

---

## 3. Security & Zero-Leakage BYOK (Bring Your Own Keys)

Following **Wiggly Rule 3** (*Declare requirements without storing secrets*):
* **No credentials live in repo files.** Repositories only declare provider interfaces and environment variable names (e.g. `BUFFER_API_KEY`).
* **Isolation:** When a format package is cloned, downloaded, or shared, it uses the consumer's local environment. It has **zero access** to the original author's social accounts or tokens.
* **The Same Honest Result Everywhere:** With or without a key, `runtime/publish.mjs`:
  - Validates the distribution payload and media integrity.
  - Records `status: "ready-to-post"` and `posted: false`.
  - Prints `NOT POSTED` and tells the user how to post.
  - Exits with code `0`, because the check passed. It exits with an error if the check fails.

---

## 4. Contract Specifications

### A. Distribution Input (`inputs/distribution.json`)
The agent generates platform-tailored metadata adapting the core topic to each platform's distinct algorithmic and audience conventions:

```json
{
  "schemaVersion": 1,
  "episode": "inputs/crossover.json",
  "media": "outputs/crossover.mp4",
  "mode": "shareNow",
  "platforms": {
    "youtube": {
      "enabled": true,
      "title": "SEO-optimized title under 100 chars #Shorts",
      "description": "Full description with keywords and tags.",
      "categoryId": "20",
      "privacy": "public"
    },
    "instagram": {
      "enabled": true,
      "type": "reel",
      "shouldShareToFeed": true,
      "caption": "Aesthetic line-broken caption with niche hashtags."
    },
    "twitter": {
      "enabled": true,
      "text": "Punchy hook or debate question under 280 characters."
    },
    "tiktok": {
      "enabled": false,
      "caption": "Casual hook with trending tags.",
      "allowDuet": true,
      "allowStitch": true
    }
  }
}
```

### B. Distribution Receipt (`outputs/<media>.distribution.json`)
`runtime/publish.mjs` records what was checked. It never records a post:

```json
{
  "schemaVersion": 1,
  "status": "ready-to-post",
  "posted": false,
  "timestamp": "2026-09-08T21:02:20.769Z",
  "media": "batman-vs-spiderman-crossover.mp4",
  "mediaSha256": "549934118d4ffbced9775b5590e14bbfda36e70e6ba145d44a08bc0603c5e136",
  "platforms": { "youtube": { "enabled": true, "title": "..." } },
  "note": "Checked and ready. Nothing was posted. Post it yourself, or ask your agent to post it with your own connected Buffer tools."
}
```

After Buffer confirms a post, the agent may add the post IDs and URLs that Buffer returned. Never invent an ID, a URL, or a `published`, `queued`, or `dispatched` status. `v3/tests/format-kit-publish-honesty.test.ts` enforces this for every packaged script.

---

## 5. Rollout & Backfill Checklist for Existing Repos

To upgrade existing format repos (e.g. `animal-conversations`, `roast-me-conversations`):
1. **Pipeline:** Add `distribute-episode` stage with `approvalRequired: true` to `pipeline.json`.
2. **Requirements:** Add `Social Publisher (Buffer MCP or API)` under `providers` in `requirements.json`.
3. **Runner:** Copy `runtime/publish.mjs` into the repo.
4. **Input:** Add `inputs/distribution.json` template.
5. **Tests:** Add `tests/distribution.test.mjs` verifying stage definitions and `--dry-run` validation.
6. **Instructions:** Update `SKILL.md` with the distribution step, onboarding flow, and behavioral guardrails.

---

## 6. The Conversational Agent Experience & Guardrails

Distribution is not merely a technical pipeline—it is a **human conversation**. The agent must handle users of all technical levels, distractions, and preferences without friction.

### A. Core Philosophy: Zero JSON Friction
The creator should never have to manually edit JSON files on disk just to post a video. The agent:
1. Reads the episode transcript and concept from `inputs/<episode>.json`.
2. Drafts platform-adapted copy in memory.
3. Presents the preview in chat.
4. Checks the post with `runtime/publish.mjs`, which does not post.
5. Posts with the user's connected Buffer MCP tools, or hands over the video and copy to post by hand.

### B. The Post-Render Offer (Proactive Trigger)
Immediately upon rendering and keyframe inspection, the agent asks:
> *"Your video is rendered and ready to watch! 🎬*  
> *Do you want to post this to YouTube, Instagram, or X? (We can blast all three, or just your favorites!)"*

### C. The 1-Time Onboarding Experience (First-Time Creators)
If the user wants to post but has not connected their social accounts yet, the agent delivers the 3-minute, zero-jargon onboarding guide:

> **⏱️ Time required:** ~3 minutes (one time only!)  
> **💡 Why it's worth it:** You spend 3 minutes connecting your channels once, and after that I can post your finished videos for you whenever you say so.
>
> **Baby Steps:**
> 1. Go to **[buffer.com](https://buffer.com)** (it's 100% free) and sign up or log in.
> 2. Click **Connect Channel** to link whichever accounts you want to post to (YouTube, Instagram, and/or X/Twitter).
> 3. Go to **[buffer.com/manage/apps](https://buffer.com/manage/apps)** and create an API Key, then use it to connect the Buffer MCP server in your agent settings.
>
> Once that's done, just tell me **"I'm back"** and I'll take it from there!

### D. Copy Drafting & Human Approval Gate
When connected (or upon the user saying "I'm back"), the agent presents the drafted copy for the selected platforms:
- **YouTube Shorts:** High-CTR title with hook (<100 chars), `#Shorts`, 3–4 hashtags, concise description.
- **Instagram Reels:** Engaging caption with clean vertical line breaks and 3–5 niche hashtags.
- **X (Twitter):** Viral quote, debate question, or hook under 280 characters.

> *"Here is what I'll post to your channels:*  
> *🔴 **YouTube Shorts:** [Title & Description]*  
> *🟣 **Instagram Reels:** [Caption]*  
> *⚪ **X / Twitter:** [Post Text]*  
> 
> *Ready to publish? Say **'Go'** or let me know if you'd like any tweaks!"*

### E. Live Publication & Provenance
Once the user confirms ("Go", "Yes", "Looks good"):
1. The agent posts with Buffer MCP `create_post`. If Buffer is not connected, it says nothing was posted and hands over the video and copy.
2. The post IDs and URLs Buffer returned are saved to `outputs/<episode>.distribution.json`.
3. Links are returned in chat only for platforms Buffer confirmed.

### F. Behavioral Guardrails (The Human Factor)

| User Behavior | Agent Response Protocol |
| :--- | :--- |
| **Confused / Non-Technical**<br>*"What is Buffer?", "Where do I click?"* | Explain in plain English without developer jargon. Break instructions into **one single micro-step at a time** instead of pasting walls of text. |
| **Off-Topic / Distracted**<br>*"Did you see the new Batman trailer?", "What model are you?"* | Be human and friendly! Respond warmly in 1–2 sentences, then gently tether back:<br>*"By the way, whenever you're ready, we can still post that episode to your socials—just say the word!"* |
| **Frustrated / Overwhelmed**<br>*"Ugh this is too much work", "Never mind", "Just give me the video"* | Instant de-escalation with zero guilt or friction:<br>*"No problem at all! You don't have to set anything up. Your video is already saved at `outputs/<episode>.mp4`—you can download it and post it manually whenever you like."* |
| **Selective Platforms**<br>*"Just post to Twitter", "Only YouTube"* | Respect their choice immediately. Never push them to connect or publish to platforms they didn't ask for. |

