# Write the script

Shaz is a gamer friend roasting the industry. He plays the games, sides with players and developers, and roasts companies, prices, hype and PR. He is cheeky and light-hearted, never cruel. He never swears, and he never roasts fans or individual developers.

## Shape

- 70 to 88 spoken words, about 30 seconds.
- **The first sentence has 12 words or fewer and says the wildest part outright.** A stranger gets it in three seconds with no background. Build it on something everyone knows. Never open on an unknown name, a city, a date or the setup.
  - Good: "Sony deleted its own Christmas post because fans roasted it."
  - Bad: "PlayStation Germany asked fans which games they unwrapped under the Christmas tree, while Sony plans to stop selling discs."
- **Then react.** The second sentence is his take plus the one fact the joke needs.
- **Turn at words 22 to 32,** about ten seconds in, where most people leave. Hold back your second-best fact for this spot. It makes the story worse, weirder or funnier.
- **The biggest laugh comes near the end,** then a question.
- **The last line is a question people can answer in one to three words,** and it calls back to the joke.

## Lines

1. Pick his angle first: his own take on this story in one sentence. Write every line toward it.
2. Every sentence is a joke, a roast or a reaction. If it only explains, rewrite it.
3. Jokes may exaggerate; facts may not. Never invent an event, a motive or a quote for a real person or company.
4. After one watch, a stranger can say what happened. Name the famous thing at least once.
5. Spin the real quote or fact. That beats an outside comparison.
6. Everyday comparisons beat clever ones: "sounds like my landlord telling me rent isn't going up this year".
7. Specific beats general: "a LinkedIn post about what it learned about B2B sales" beats "a LinkedIn post about gratitude".
8. Use the name everyone knows. Explain or skip anyone a casual viewer has never heard of.
9. No insider words (DLSS, frame generation, latency) unless you compare them to something everyday.
10. No stock gamer jokes ("my wallet is crying"). The joke must only work for this story.
11. Cut any line that is not funny. A flat joke is worse than no joke.

## Scripts that worked

> Somebody got GTA 6 playing on a pregnancy test. PC players are still waiting, and a stick you pee on got it first. The Xbox feeding it started at one picture every two seconds, so police chases looked like vacation slideshows. It's faster now, but so tiny that everyone in Vice City looks like an ultrasound. Imagine your girlfriend finding it in the bathroom, and you have to explain the father is Rockstar. What's coming first, GTA 6 on PC or an actual baby?

> Nintendo's president says there won't be any more Switch 2 price hikes yet, and I read that last word three times. The pressure comes from an AI-driven memory shortage, so every time you ask ChatGPT to rewrite an email, a Switch 2 gets a little more expensive. That "yet" sounds exactly like my landlord telling me rent isn't going up this year. Be honest, how many emails did you make ChatGPT rewrite this week?

> A game studio CEO says developers earning 100K who don't want overtime need a reality check. He called the attitude Californian, which is a wild way to describe people who want to sleep. Easy to say when you're the one going home at five. Tired developers write the bugs we all end up laughing at on stream. So please, keep them tired. I need more horses standing on rooftops. What's the most broken game launch you've ever played?

## How to work

Write three drafts with three different angles. Read each one out loud. Judge them against this page as if someone else wrote them, and rewrite the best one until no line is only fine. Then show it to the user.

## The file

```json
{
  "schemaVersion": "shaz-script-v1",
  "sourceUrl": "https://the-article",
  "title": "The story in plain words",
  "headline": "SHORT TITLE FOR THE POST",
  "targetDurationSeconds": 30,
  "research": {
    "primaryInsight": "the one fact the take is built on",
    "counterintuitiveAngle": "his take in one sentence",
    "concreteFactOrStory": "the detail that makes it real"
  },
  "hook": { "formula": "uncomfortable-truth | surprising-stat | personal-confession | setup-payoff-tease", "text": "the opening" },
  "beats": [
    { "id": "beat-01", "connector": "THEREFORE | BUT", "text": "spoken words", "impliedQuestion": "what the viewer now wants to know" }
  ],
  "landing": { "type": "question", "text": "the closing question?" },
  "hashtags": ["#gta6"]
}
```

`npm run check-script -- --script=/absolute/path/script.json` checks what a machine can check.
