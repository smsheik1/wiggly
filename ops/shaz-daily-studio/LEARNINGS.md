# What We Learned Making Shaz Videos

Lessons from building the daily shorts, November 2026 to January 2027. `README.md` says how the studio runs and
`voice-guide.md` says how Shaz talks. This file says what makes a video look and feel like Shaz, and what was tried and
rejected, so nobody has to learn it twice. Read it before changing the acting, the rig, the drawn gags or the style.

This repo is public: keep the team's artwork, private links, account numbers and channel statistics out of this file.

## Who Shaz is

- Shameless and happily unbothered. He knows he did it badly and says it anyway, with an easy smile. Never a villain, never
  truly guilty, never gloomy. Kids watch.
- His cheeky face: lower eyelids raised, eyebrows up, a small talking smile. Angry eyebrows with half-shut eyes read as
  scheming and scare kids. Clenched teeth under smiling half-lids do the same, so shape those words by hand.
- Mild bathroom or baby humour is fine. Jokes about people being hurt, and unproven accusations about real people, are not.

## Acting

The artist gets only the audio and finds the acting in it. Work the same way.

1. For each phrase, ask **what he is doing to the listener** (confiding, pleading, scolding, bragging, dodging). Most of
   our misses came from picking a general mood, or from acting out the loudest word. Loudness is a weak cue.
2. Give each phrase a different feeling. Serious moments last 1 to 3 seconds, then back to happy. The switch is what
   keeps people watching.
3. Find one pose per **thought**, not per phrase. If the thought has not changed, use the face and small head tips.
4. Eyes stay on the viewer. Looking away needs a reason in the line, and he comes back.
5. Keep the face quiet: about one expression change per line, on the word that matters. The finished video is already busy.
6. Every gesture must read with the sound off. His hands are empty, so never mime an object. The steering-wheel hands were
   funny once because he named it and turned it; reused for other things they just looked odd.
7. Stillness before a joke is funnier than a gesture.
8. If the joke is an action, he has to really do it. Cutting around a hard pose was noticed at once.

The best take so far had a feeling per phrase, a dead-still honest beat right after a comic freeze, and a camera move tied
to the change of mood. We don't know which of the three did it, so keep all three.

**The opening matters most.** The first pose is his reaction to the news, and his mood flips on the surprising word within
three seconds. Closing questions work when the gesture carries the meaning: two choices, two hands.

## Movement

Measured from the human artist's own animation keys. Everything is on twos (one drawing for two frames, 24 fps).

- Few, big, eased moves with true holds between them. About one second between moves is normal. Many small bobs look jittery.
- Share of the move done at each drawing:

| Part | Progress per drawing |
| --- | --- |
| Body, collar, small arm moves | .09 .52 .89 .98 1 |
| Head and forearm (half a step later) | .04 .20 .50 .80 .96 1 |
| Hand (last) | .03 .14 .36 .64 .86 .97 1 |
| Big swing, upper arm / forearm | .2 .9 1 / .07 .2 .75 1 |

- On small head tips the head moves with the body, not after it.
- Big moves wind up the other way first, and cover most of the distance in one drawing. Save the biggest hits for
  shouted lines; casual lines need far less.
- A blink starts on the second drawing of a move and lasts about 4 frames. Change the expression inside it.
- Swap the hand shape on drawing 2 or 3. The hand trails the arm and settles last.
- Overshoot is rare. Keep it for one big surprise.
- The neck never sinks into the collar: work out the head position from the lean, and wind up by moving the body, not the head.
- Camera moves are rare punctuation. The pull-back on an opening face takes about 8 frames, and the gesture starts only
  after it lands. Camera belongs to the stage, never to the rig root (Rule 11).

## The rig

- **Never reshape the artist's work in code.** Each time Shaz "looked off" (waist, hanging arm, shoulders), it was something we
  had added or invented on top of the art. Passing tests did not catch it; the eye did.
- Use the artist's own arm poses. Invented arm angles break the anatomy.
- Layer order, back to front: left forearm, left hand, body, pouch, strings, collar, right forearm, right hand, head.
- Shoulders move with the arm pose. Check every gesture at every lean, not one frame.
- He is always cut at the waist by the bottom of the frame. Below it the puppet is a plain tube. To fill space, move the
  camera closer. Never hide the edge with a box, and never show the tube.
- Put a frame beside a real artist frame at the same size **before** showing it to anyone.
- The rig was built for talking. It can hold food: both hands at the ends of something bigger than his hands, and the mouth
  buried in it on the bite. It is still slow work, so let a drawn character do the action while Shaz reacts.

## Drawn gags

The goal is a small animation studio inside the daily run: new drawings, every day, good enough to feel made by a real team.

- Pick a line with a physical picture in it ("like a cat pushing your glass off the table").
- **A drawn character does the action. Shaz, the real rig, reacts.** Faces of Shaz drawn from scratch in code were rejected.
- The world is black, white and flat gray. Only Shaz, props and signs are in color. This beat the full-color version.
- The joke must work with no sound.
- Put the drawn character beside Shaz, not in front of his face. If something falls, cut to a close-up.
- Keep the caption space at the top and the app's buttons at the bottom and right clear.
- Real people are never drawn as themselves.
- Rough timing to the voice first, then line, then color. Look through the team's drawings of the same action before posing.
- Smile-shaped open mouths make a shout look happy. Shock and whining need corners down.

**How the studio checks itself:** draw, look at its own pictures, fix, show a fresh viewer with no sound, then a strict judge.
Sending only the corrected parts instead of the whole drawing saves a lot of time and usage. Run one gag at a time.

**Where it stands (1 January 2027): practice mode, nothing with a gag is posted.**

| Day | Gag | Result |
| --- | --- | --- |
| 30 Dec (trial) | Rooster samurai lags at 17 FPS | Drawing 7, clear 9, funny 8. Held back for small drawing faults |
| 31 Dec | Alarm bell and raccoon burglar | Failed: "Prompt is too long" during the first fix. **Not fixed yet** |
| 1 Jan | Raccoon inspector steals the car | Drawing 7, clear 8, funny 7. Held back for small drawing faults |

Open question: the judge blocks a gag for any fault at all, even with passing scores. If the gags it holds back look good
enough to a person, loosen that one rule and nothing else.

## Style: do not look like AI

Being called AI hurts the channel, however nice the picture is. Rejected for that reason:

- **Manga dots and paper texture.** It is a popular AI look right now.
- **Sound effects, including the pop on every cut.** The daily videos are voice only. A test keeps the pop out.

Before proposing a style, ask whether it is a current AI trend.

Also rejected: the same background every day (people tune out), and a black desk across the bottom of the frame.

## Stories and scripts

- Gaming stories did best in our test on older videos, then things people already know, then wild ones. Needing a "fight" did not
  help. Topic is only a modest part of a video's result, so the weights move slowly.
- **Clear beats clever.** A script made of one "it's like..." joke after another confused viewers. Say what happened first, tell
  it in order, hold back the best part, use one comparison at most.
- No names a casual viewer doesn't know. Say what the person is instead.
- Hard names go to the voice as exact sounds, never as fake spellings.
- Full-screen Chibi Shaz has one job: handing out the Shameless Award. Repeating facts made him pointless.
- People should come back for Shaz, not only for the news. He picks a side and says so.

## Measuring

- Judge a change by **stayed to watch**, then **average percentage viewed**, then **returning viewers**. Plain Shorts views count
  every start, so they say little. The first two are in YouTube Studio, not in `post-stats.json`.
- Wait for about ten posts before deciding. Three posts prove nothing.
- A judge made by us preferring our own new version is not proof. Only real viewers are.

## Working method

- Improve with real data after posting. Recommend one thing with evidence instead of asking open questions.
- "Studying" the artist is not a result. Turn it into something a person can watch.
- To check a fix, render only the shot that changed, before and after.
- Blind tests: make the take from the audio alone, lock it, then compare with the artist.
- If YouTube posts are refused, check Buffer's status page and the plan's posting limit before changing code.
- Only one computer may run the 8am job. A second copy would post every video twice.
- Never run `studio-daily.mjs` without `--dry-run` when testing. A plain run posts live.
