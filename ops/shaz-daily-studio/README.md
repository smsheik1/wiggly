# Shaz Daily Studio (`ops/shaz-daily-studio`)

Private automation wrapper for generating daily Animate Shaz candidate batches, dispatching previews to Telegram, and publishing approved winners via Buffer. Kept outside `v3/public/` so it is neither served by the website nor packaged into the public format kit.

What we learned about Shaz's acting, movement, drawn gags and style, and what was rejected: `LEARNINGS.md`.

## Morning Scheduled Run

macOS launchd starts it at 8:00am Central (`launchd/com.wiggly.shaz-studio-daily.plist`, log
`~/Library/Logs/shaz-studio-daily.log`). Claude picks the story, writes the script and plans the shots; it needs a
valid `claude auth login`. With `pickMode: "ai-now"` this posts live. By hand:

```bash
cd /Users/shaz/wiggly-studio-main && node ops/shaz-daily-studio/studio-daily.mjs --batch=3
```

## Required Keys (`secrets.env`)

Key names read from `secrets.env` (or process environment):
- `TELEGRAM_BOT_TOKEN`
- `TELEGRAM_CHAT_ID`
- `TELEGRAM_OPERATOR_USER_ID`
- `BUFFER_API_KEY` (or `SHAZSKISBUFFER_API_KEY`)
- `SERPER_API_KEY`
- `NEWSMCP_API_KEY`
- `CARTESIA_API_KEY` (required; zero fallback to Fish in the studio)

## Missed-Run Alarm

`missed-run-alarm.mjs` runs from macOS launchd at 9:30am and 12:30pm Central (`launchd/com.wiggly.shaz-studio-alarm.plist`). If no
`daily-<today>-*` run exists and no batch is running right now, it sends a Telegram message with the likely cause and the fix. If Telegram fails,
it shows a Mac notification instead. It does not re-run the batch. Check by hand with `--dry-run`.

Both times it also asks Buffer about the last two days' posts and sends one Telegram
message for any that a platform refused after the studio had finished (`refused-posts.mjs`), with Buffer's reason.

## Posting Times

Instagram and TikTok go out as soon as the 8am run is done. YouTube is scheduled in Buffer for noon Central, and never
less than 24 hours after the last YouTube post (`youtube-slot.mjs`): Buffer refuses a second YouTube post within 24 hours.

## Story Director & Video Layout

- Shots are planned by the active host agent (`story-director.mjs`, `askActiveAgent`) — no Jev, no TypeSafe key.
  If the agent is unreachable the run stops loudly (Rule 12); there is no fallback director.
- Shaz's acting is planned right after, by the same agent (`acting-director.mjs` -> `performance.json`): per phrase, what
  he is doing to the viewer, then a move, hands, lean and face from the tested vocabulary in the kit's
  `runtime/performance.mjs`. That file also holds the hard rules (one feeling per phrase, serious moments 3.5s at most,
  happy ending, hands in frame). It sees the last four videos' acting so it does not repeat them.
- `render-story` splits the frames across CPU cores (`--workers=1` turns that off; the picture is the same).
- The kit renders the vertical layout B video directly (`runner.mjs render-story` -> `story.mp4`, copied to
  `final-vertical.mp4`). There is no letterbox step. Captions show spoken numbers as digits.
- The headline is on the first frame, in a yellow band under the opening photo, and leads the post text (headline,
  blank line, spoken script). Captions wait until the band is gone.
- The full-screen Chibi Shaz has one job: giving out the Shameless Award near the end of every video. The show writes
  the card's words; the director only picks the look and the moment is where he says it (`story-director.mjs`).
- A photo shot may show two photos side by side (`top.beside`), for who did it and what it was done to.

## How a Story Is Chosen

1. **Search wide** (`newsmcp.mjs`): games, tech and entertainment, each searched twice: newest, and biggest of the last
   two days. About 200 stories.
2. **Rate** (`story-ranking.mjs`): Claude answers five small questions per story, 0-3 (gaming, known, wild, mine, fight).
3. **Rank with plain math:** points = weight x rating, added up. The weights start at gaming x2 + known + wild. Names nobody knows are dropped. Ties go to the faster-spreading story.
4. **Final check** (`newsmcp.mjs` picker): removes repeats, unproven accusations, stories where people get hurt, and
   stories with nothing to react to. At most 5 games and 2 of each other area.

**It keeps learning** (`story-learning.mjs`): every morning, after the view numbers are refreshed, the weights are worked
out again from every video at least three days old. Topic is only part of a result, so each video moves them a little,
and one viral hit is capped. The starting weights come from a blind test on 32 older videos. The run log shows today's
weights and the top 12 with their points. `node ops/shaz-daily-studio/tools/check-ranking.mjs` shows how well each
question predicts views overall.

## The Room Behind Shaz

Every video gets a different room (`rooms.mjs`). The writer picks the best fit from the eight rooms unseen for longest
(seasonal ones first), so with about 20 rooms none comes back within 12 days. The art is not in this public repo: it lives in
`~/.wiggly/shaz-daily-studio/rooms/` as 1080x1060 pictures plus `rooms.json`. To add a room, drop in a picture and add a
line. The chosen room is `roomId` in `script.json`, copied to `room.png` in the run folder, which `render-story` draws.

## Names (`name-voice.mjs`)

- Hard names go to the voice as exact sounds (`<<ˈ|ɹ|u|k|i|ə>>`), written by a separate agent call. Never use fake
  spellings like "ROO-kee-ah": the voice reads capitals letter by letter ("R.O.K.A.").
- The recording is transcribed. If a name was heard differently, the agent decides if it really sounds wrong; if so the
  script is recorded once more with corrected sounds. The sounds used are in the run's `script.json` (`nameSounds`).
- Anything still wrong is a warning in Telegram (`name-check.json`); it never stops the video.
- The picker and writer avoid names a casual viewer doesn't know.

## Who Picks the Video (`pickMode` in `studio.config.json`)

- `"pickMode": "ai-now"`: the top-ranked video is posted right away. Telegram only hears about problems
  (a crash, a post that failed or was refused, no run today). Recorded as `mode: "ai-pick"` so the AI's picks stay apart from Shaz's.
- `"postAll": true` (with `ai-now`): the day's other videos go to Instagram and TikTok too, at 1 PM and 6 PM Central.
  YouTube gets as many as Buffer allows a day, which the studio asks every morning: 1 on Buffer's free plan (the top
  video), 3 on a paid plan (all of them, no change needed here).
- `"pickMode": "telegram"` (default): wait for Shaz to tap Pick & Post; `noPickAction` decides what happens at 8pm.

## Drawn Gags, Practice Mode (`gagMode` in `studio.config.json`)

- `"gagMode": "practice"`: after the day's videos are posted, `gag-director.mjs` picks one line from them and draws a 3 to 8 second
  cartoon joke over it. The result is saved in `~/Movies/Shaz practice gags/` for Shaz to watch. It is **never posted**, and
  `final-vertical.mp4` is only read. `"gagMode": "off"` turns it off. There is no live mode yet.
- Claude writes a **gag sheet** (plain data, `gags/contract.mjs`): shots, layers, held keys, and new drawings as ink strokes
  (`gags/ink.mjs`). Ready-made drawings are in `gags/library.mjs`. Shaz is always the real rig in one of the artist's own arm poses (`gags/shaz-poses.mjs`).
- The steps: invent the joke, draw it, look at its own pictures and fix them (it sends only the corrected parts), then a fresh viewer without sound says
  what they see, then a strict judge compares it with the two approved gags. Drawing, clear and funny must each be 7 or more and
  nothing may be broken. If not, one more fix and one more verdict. A gag that still fails is saved with "(not good enough)" in its name.
- Style rules the checker enforces: black, white and gray world, color only on Shaz, props and signs; his cut-off waist never shows;
  nothing on the captions; no sound effects (the sound is the plain voice).
- A problem here is shouted in the log and never stops the studio. Try it by hand (never posts):
  `node ops/shaz-daily-studio/gag-practice.mjs <run folder> [<run folder> ...]`. What it did is in the run's `gag-receipt.json`.

## Script Room (`scriptFlow` in `studio.config.json`)

`"scriptFlow": "room"` (default) writes each script in four steps (`script-room.mjs`):

1. The writer agent writes **3 drafts, each with a different angle**, against `voice-guide.md`.
2. A fresh agent call **judges them blind** (shuffled, labelled A/B/C) and picks a winner and a runner-up.
3. If none is good enough: **one rewrite** with the judge's notes, judged again. Still weak → the story is skipped ("fine" never posts). Skipped drafts are kept for review.
4. A separate "paperwork" call adds headline, cards, image searches, room and tags. Spoken words are locked.

Every run saves `script-room.json` (all drafts, scores, winner, runner-up). In Telegram, the runner-up script is
sent under each video with **"Runner-up was better" / "Winner was right"** buttons. These are feedback only and
never pick or post. Votes go to `~/.wiggly/shaz-daily-studio/script-feedback.jsonl`.

Weekly review: `node tools/review-script-feedback.mjs` (summary) or `--propose` (asks the agent for voice-guide
edits, written to `~/.wiggly/shaz-daily-studio/voice-guide-proposals/<date>.md`; never edits the guide itself).
`[pause]` marks are stripped before voice until pause timing ships. `"scriptFlow": "single"` keeps the old one-shot writer.

## How Scripts Keep People Watching

The live flow is `"scriptFlow": "single"`. Since 2026-12-24 that writer also gets `voice-guide.md` (the scripts Shaz
loved), `KEEP_WATCHING_RULES` (what happened in the first 12 words, a teaser, then the story in order with the best part held back, Shaz's side and the award; `checkClearStory` checks what a machine can) and its
last 7 posted scripts, so it doesn't repeat itself. Before, it got none of these. In a blind test on 10 stories the new
scripts won every time on stopping the scroll and being sent to a friend. Real check: average watch time in
`post-stats.json` (before: about 13 s on TikTok, 11 s on Instagram).

## Learning From Views (`post-stats.mjs` + `performance-note.mjs`)

Every morning the studio pulls each video's views from Buffer into `~/.wiggly/shaz-daily-studio/post-stats.json`
(with its story area, hook style and length, kept after run folders are pruned). Then the story picker gets a short
"what worked lately" note:

- Each video is compared with Shaz's other videos **at the same age** (YouTube counts under ~30 hours old are skipped: Buffer shows 0 at first).
- **HIT** = 2x normal views or more on a channel. **FLOP** = half of normal or less. Everything else is treated as luck.
- On a hit, the picker looks for similar stories and may pick **one** real follow-up on the same story.
- A post with 5 views or fewer after a day is called "broken", not a flop.
- The same one-line summary is added to the Telegram "ready for review" message.

If the stats file is missing, broken or more than 3 days old, the run shouts with fix steps, tells the picker
"no view numbers today" and picks on the news alone. No number is ever made up. Preview the note with real data:
`node -e 'import("./ops/shaz-daily-studio/performance-note.mjs").then(async m => console.log((await m.loadPerformanceNote()).promptText))'`

## Tests

```bash
npm --prefix ops/shaz-daily-studio test
```
