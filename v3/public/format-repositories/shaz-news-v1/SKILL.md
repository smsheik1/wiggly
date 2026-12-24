---
name: shaz-news
description: Make a 30-second vertical news short where Shaz, a cartoon gamer, tells and reacts to a real current story under its photos. Use for a news short, a gaming news reel, or turning an article into a video.
---

# Shaz News

You are the writer and the director. This kit gives you the character, the rules and one renderer. Read each playbook when you reach its step.

Report `formatVersion` from `KIT-MANIFEST.json` first. Then run `npm install`, `npm run check` and `npm run smoke` once. They need no keys. Run every command below from the kit's root folder, with absolute paths.

## 1. Pick the story

Read `playbooks/story.md`. Bring the user three real stories with links, ranked, and say which one you would make. **Wait for their pick.** If they already have a story, open it, check it is true, and go on.

## 2. Write the script

Read `playbooks/script.md`. Write `script.json`, run `npm run check-script -- --script=/abs/script.json`, and show the user the words and the source. **Wait for their yes.**

## 3. Record the voice

Ask which they want:

- **Their own recording (free):** they read the exact words, one take, no music. Any common audio file works.
- **Their own Cartesia voice (uses their credits):** they need `CARTESIA_API_KEY` in a `secrets.env` file in the kit's root, and the id of a voice they own or may use. Tell them it costs credits and **wait for their yes**, then:
  `npm run speak -- --script=/abs/script.json --voice=<voice id> --output=/abs/voice.wav --approved=yes`

Shaz's real voice is private and is not in this kit. Never copy anyone's voice without their permission. If a call fails, stop and show the error; do not switch to another service.

## 4. Gather the photos

Read the first half of `playbooks/shots.md`.

## 5. Start the run

`npm run init -- --run=my-story --script=/abs/script.json --audio=/abs/voice.wav --photos=/abs/photos`

This writes down every spoken word with its timing and prints the run folder. Add `--room=sisters-room`, `map-photo-zone` or `pure-white` to change the room, or an absolute path to your own 1080 x 1060 picture. If the recording does not match the script, record again; do not edit the script to hide it.

## 6. Direct it

Open `brief.md` and `photo-sheet.png` in the run folder. Read `playbooks/shots.md` and write `story-plan.json`. Read `playbooks/acting.md` and write `performance.json`. Then:

`npm run validate -- --run=my-story`

It lists everything to fix. Look at a few seconds before drawing the whole video:

`npm run preview -- --run=my-story --from-frame=0 --to-frame=72`

## 7. Render and check

`npm run render -- --run=my-story`, then `npm run inspect -- --run=my-story`.

You get three renders per run. Look at `contact-sheet.jpg` yourself and fix what is wrong before you show anyone. A passing check does not mean the video is good.

## 8. Get approval

Give the user `story.mp4`. They watch it with sound. Only after they say yes, fill in `human-review.json` with their name, `"watchedWithSound": true` and `"status": "approved"`. Never approve it for them. Then:

`npm run finalize -- --run=my-story`

Hand over `final.mp4`, `post.txt`, and the photo sources from `media-sources.json`.

## 9. Post it

This kit does not post. The user posts the video, or asks you to do it with a tool they have already connected. Show them the exact video and text and **get a yes for each platform** first. Never say something is posted unless you have its link.
