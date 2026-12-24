# Shaz News

Turn a real news story into a 30-second vertical short. Shaz tells it, reacts to it and acts it out under the story's photos, with captions and lip-sync.

Your coding agent finds the story, writes the script and directs the video. This kit gives it the character, the playbooks and the renderer. Everything is drawn on your own Mac.

## You need

- An Apple silicon Mac with Node.js 20 or newer, ffmpeg and Xcode Command Line Tools
- A coding agent that can search the web and look at pictures
- A voice: your own recording, or your own Cartesia voice

Shaz's real voice is private and is not included.

## Start

Open this folder in your coding agent and say: "Make me a Shaz News video." It reads `SKILL.md` and starts by bringing you three stories.

To check the kit yourself, with no keys and no cost:

```bash
npm install
npm run check
npm run smoke
```

## What you get

- `final.mp4`: 1080 x 1920, about 30 seconds
- `post.txt`: the text to post with it
- `media-sources.json`: where every photo came from

You approve the story, the script and the finished video. The kit never posts anything.

News photos belong to the people who took them. Check that you may use them before you post. The Shaz character and his rooms are included for making Shaz News videos.
